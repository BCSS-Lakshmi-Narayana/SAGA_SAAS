/**
 * What is actually stored in the analysis block, per tenant, per collection.
 *
 * WHY THIS EXISTS
 * ---------------
 * `rescore-stance.js` reported 642 of 642 mentions as "needs a real
 * re-analysis", meaning none of them store the model output the deterministic
 * matrix re-runs over. That is either:
 *
 *   • history that predates the stance pipeline — expected, and the fix is a
 *     re-analysis job costing one LLM call per post; or
 *   • a live write path that is still dropping the political fields — in which
 *     case re-analysing would produce the same empty result and the sweep would
 *     have to be run again afterwards.
 *
 * Those two look identical from the outside, and the second one is worth
 * knowing about BEFORE spending GPU hours. So this counts which fields are
 * present rather than assuming.
 *
 * READ-ONLY. No writes, no LLM calls, no model loading beyond the schemas.
 *
 * Usage:
 *   node src/scripts/diagnose-stance-coverage.js
 *   node src/scripts/diagnose-stance-coverage.js --tenant=<id>
 *   node src/scripts/diagnose-stance-coverage.js --samples=3    # print redacted samples
 */

require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../config/db');

/**
 * Require every model up front.
 *
 * tenantModel registers its schema when the model FILE is required, and
 * tenantConnections.compileAll compiles whatever is registered at the moment a
 * tenant's database is first opened. A script that requires its models lazily
 * therefore opens the first tenant's connection with an empty registry — which
 * is why rescore-stance printed `opened "state_tenant_bjp" (0 models)`. Queries
 * still work (tenantModel compiles on demand), but a populate() of a ref would
 * not, because the connection does not know the other model.
 */
require('../models/Grievance');
require('../models/Content');
require('../models/Alert');
require('../models/NewsArticle');

const { forEachTenant } = require('../config/tenantContext');

const argv = process.argv.slice(2);
const flag = (name, fallback = null) => {
  const hit = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  const eq = hit.indexOf('=');
  return eq === -1 ? true : hit.slice(eq + 1);
};
const TENANT = flag('tenant');
const SAMPLES = Math.max(0, Number(flag('samples', '0')) || 0);

/** The four collections that carry a stance block, each under its own prefix. */
/**
 * The SAME map the sweep uses — imported, not copied.
 *
 * This file had its own copy of the accessors. The moment rescore-stance's were
 * corrected, the copy went stale and this report claimed mentions had 0% text
 * while the sweep read all 642 fine. A drift detector with its own drifting
 * definition is worse than none, so there is now one definition.
 *
 * `textFields` is derived from each type's declared list so the TEXT line below
 * reports exactly the fields the sweep would read.
 */
const { TYPES: SWEEP_TYPES } = require('./rescore-stance');

const TYPES = Object.fromEntries(Object.entries(SWEEP_TYPES).map(([name, spec]) => [name, {
  ...spec,
  textFields: String(spec.textFields || '').split(',').map((f) => f.trim()).filter(Boolean),
}]));

/**
 * The fields that decide what can be done with a record.
 *
 * `stance`, `generic_sentiment` and `target_tone` are the three the sweep tests:
 * any one of them means the matrix can be re-run without a model. The rest say
 * WHY they are missing — a record with `sentiment` but no `generic_sentiment`
 * was analysed by the old pipeline, which is a different problem from a record
 * with no analysis at all.
 */
const FIELDS = [
  // what the sweep needs
  'stance', 'generic_sentiment', 'target_tone',
  // the legacy generic verdict, under its old name
  'sentiment', 'risk_level', 'category',
  // the rest of the political block
  'client_sentiment', 'target_entity', 'relevance_score', 'beneficiary',
  // provenance and review state
  'stance_source', 'analyzed_at', 'needs_review', 'manual_override', 'rescored_at',
  // the signal layer (T4.5)
  'signals',
  // the legacy bsk-era names, which migrate-legacy-analysis-fields renames
  'bsk_sentiment', 'bsk_relevance',
];

const pct = (n, total) => (total ? `${Math.round((n / total) * 100)}%`.padStart(4) : '   —');

/**
 * "Has a usable value", expressed in a way Mongo will accept for THIS path.
 *
 * Excluding the empty string is the point — `stance: ''` is present in the
 * database and falsy in JavaScript, so a report that counts it as covered
 * contradicts the sweep that skips it. But `$nin: [null, '']` cannot be cast
 * against a Boolean or Number path: Mongoose rejects the whole query with
 * `Cast to Boolean failed for value ""`, which took out every count for the
 * tenant rather than just that one field. So the '' exclusion is applied only
 * where it can mean something: String and Mixed paths.
 */
const usableTest = (Model, path) => {
  const schemaPath = Model.schema.path(path);
  const instance = schemaPath && schemaPath.instance;
  if (instance === 'String' || !schemaPath) return { $exists: true, $nin: [null, ''] };
  return { $exists: true, $ne: null };
};

const run = async () => {
  if (!process.env.MONGODB_URI) {
    console.error('MONGODB_URI is not set.');
    process.exit(1);
  }

  await connectDB();

  const Tenant = require('../models/Tenant');
  const tenants = await Tenant.find(TENANT ? { id: TENANT } : {}).lean();
  if (!tenants.length) {
    console.error(TENANT ? `No tenant with id "${TENANT}".` : 'No tenants found.');
    await mongoose.disconnect();
    process.exit(1);
  }

  console.log('');
  console.log('diagnose-stance-coverage  READ-ONLY');
  console.log(`  tenants : ${tenants.map((t) => t.slug || t.id).join(', ')}`);
  console.log('');

  const grand = {};

  const results = await forEachTenant(tenants, async (tenant) => {
    const label = tenant.slug || tenant.id;
    console.log(`── ${label} ──────────────────────────────────────────`);

    for (const [typeName, spec] of Object.entries(TYPES)) {
      const Model = spec.model();
      const p = spec.prefix;

      let total = 0;
      try {
        total = await Model.countDocuments({ tenant_id: tenant.id });
      } catch (err) {
        console.log(`  ${typeName.padEnd(9)} query failed: ${err.message}`);
        continue;
      }

      if (!total) { console.log(`  ${typeName.padEnd(9)} empty`); continue; }

      /**
       * One count per field, and the test is "USABLE", not "present".
       *
       * `$exists: true, $ne: null` counts `stance: ''` as present. JavaScript
       * reads that same empty string as falsy, so this report and the sweep
       * that consumes these fields could disagree about the very same record —
       * one saying 100% covered, the other saying nothing is usable. $nin with
       * '' makes the two agree.
       */
      const counts = {};
      for (const f of FIELDS) {
        counts[f] = await Model.countDocuments({
          tenant_id: tenant.id,
          [`${p}.${f}`]: usableTest(Model, `${p}.${f}`),
        });
      }

      /**
       * Does the record carry readable TEXT? A record can be fully analysed and
       * still be unusable to a re-score, because the matrix re-reads the post.
       * Counted per candidate field, since a sweep that reads the wrong field
       * name reports "no text" on a collection that is entirely populated.
       */
      const textCounts = {};
      for (const f of (spec.textFields || [])) {
        textCounts[f] = await Model.countDocuments({
          tenant_id: tenant.id,
          [f]: usableTest(Model, f),
        });
      }

      // Does the record have ANY analysis block at all?
      const withBlock = await Model.countDocuments({
        tenant_id: tenant.id,
        [p]: { $exists: true, $ne: null },
      });

      const sweepable = await Model.countDocuments({
        tenant_id: tenant.id,
        $or: [
          { [`${p}.stance`]: usableTest(Model, `${p}.stance`) },
          { [`${p}.generic_sentiment`]: usableTest(Model, `${p}.generic_sentiment`) },
          { [`${p}.target_tone`]: usableTest(Model, `${p}.target_tone`) },
        ],
      });

      console.log(`  ${typeName.padEnd(9)} ${String(total).padStart(6)} records · `
        + `${pct(withBlock, total)} have a ${p} block · `
        + `${pct(sweepable, total)} re-scorable without an LLM`);

      for (const f of FIELDS) {
        if (!counts[f]) continue;
        console.log(`      ${f.padEnd(22)} ${String(counts[f]).padStart(6)}  ${pct(counts[f], total)}`);
      }
      const absent = FIELDS.filter((f) => !counts[f]);
      if (absent.length) console.log(`      (absent or empty: ${absent.join(', ')})`);

      if (Object.keys(textCounts).length) {
        const parts = Object.entries(textCounts)
          .map(([f, n]) => `${f}=${n} (${pct(n, total).trim()})`);
        console.log(`      TEXT          ${parts.join('  ')}`);
      }

      if (SAMPLES) {
        const docs = await Model.find({ tenant_id: tenant.id })
          .select({ [spec.idField]: 1, [p]: 1, _id: 0 })
          .limit(SAMPLES)
          .lean();
        for (const d of docs) {
          const block = d[p] || {};
          // Keys only, never the values — a sample must not print post text or
          // anything else about a real person into a terminal log.
          console.log(`      sample ${d[spec.idField]}: { ${Object.keys(block).sort().join(', ') || 'empty'} }`);
        }
      }

      const key = `${typeName}`;
      grand[key] = grand[key] || { total: 0, withBlock: 0, sweepable: 0 };
      grand[key].total += total;
      grand[key].withBlock += withBlock;
      grand[key].sweepable += sweepable;
    }
    console.log('');
  });

  console.log('── totals across tenants ────────────────────────────');
  for (const [typeName, g] of Object.entries(grand)) {
    console.log(`  ${typeName.padEnd(9)} ${String(g.total).padStart(6)} records · `
      + `${pct(g.withBlock, g.total)} analysed · ${pct(g.sweepable, g.total)} re-scorable without an LLM`);
  }
  console.log('');
  console.log('  "re-scorable without an LLM" is what rescore-stance can act on.');
  console.log('  Everything else needs a real re-analysis — one model call each.');
  console.log('');

  /**
   * forEachTenant catches per tenant so one failure does not stop the sweep —
   * right for a long job, but it means a query bug prints one line and the
   * totals come out empty, which reads like "no data". Exit non-zero so a
   * failure cannot be mistaken for a clean run.
   */
  const errored = results.filter((r) => r.error);
  if (errored.length) {
    console.log('  TENANTS THAT ERRORED — the numbers above are incomplete:');
    for (const r of errored) console.log(`    ${r.tenantId}: ${r.error}`);
    console.log('');
    await mongoose.disconnect();
    process.exit(1);
  }

  await mongoose.disconnect();
};

run().catch(async (err) => {
  console.error(err);
  try { await mongoose.disconnect(); } catch (_) { /* already closed */ }
  process.exit(1);
});
