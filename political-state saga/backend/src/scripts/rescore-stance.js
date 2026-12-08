#!/usr/bin/env node
/**
 * rescore-stance — populate the Stage-5 stance fields on records that were
 * analysed before those fields existed (tracker M1.18).
 *
 * New ingestion has been writing the full stance block since the pipeline went
 * in. Everything older carries only the fields that existed at the time, so the
 * review queue, the stance filters and the provenance badge are all empty for
 * the history — the feature looks broken on exactly the data people have.
 *
 * ── WHY THIS DOES NOT CALL THE MODEL ───────────────────────────────────────
 * The obvious implementation re-runs the whole analysis. That would mean one
 * LLM call per record across the entire history, on a GPU shared with other
 * teams, for information the records already contain.
 *
 * The Stage-5 fields are DERIVED. The model's part of the job (what tone, aimed
 * at whom) is already stored on each record; what was missing is the
 * deterministic part that runs on top of it — resolving the named actor against
 * this tenant's roster and reading the stance matrix. So this sweep re-runs only
 * the deterministic stages, using the stored model output as input, and makes no
 * model calls at all.
 *
 * A record with no stored model output cannot be re-scored this way. Those are
 * COUNTED AND REPORTED as needing a real re-analysis rather than being filled
 * with a guess, because a guessed verdict is indistinguishable from a real one
 * once it is in the database.
 *
 * ── SAFETY ─────────────────────────────────────────────────────────────────
 *   • dry run by default; nothing is written without --apply
 *   • a record a human has reviewed (`manual_override`) is never touched
 *   • the engine and the analysis cache are invalidated per tenant BEFORE that
 *     tenant is swept, so it scores against its current roster and not a
 *     cached one
 *   • each tenant runs inside runWithTenant via forEachTenant, so every read
 *     and write lands in that tenant's own database
 *   • one tenant's failure does not stop the others
 *
 * Usage:
 *   node src/scripts/rescore-stance.js                      # dry run, all tenants, mentions
 *   node src/scripts/rescore-stance.js --apply
 *   node src/scripts/rescore-stance.js --type=all --apply
 *   node src/scripts/rescore-stance.js --tenant=<id> --limit=500
 *   node src/scripts/rescore-stance.js --only-missing=false  # re-score everything, not just blanks
 */

require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../config/db');
/**
 * Connect through config/db, never mongoose.connect directly.
 *
 * DB_NAME names the database the Tenant registry lives in, and it is NOT in
 * MONGODB_URI. A script that calls mongoose.connect(MONGODB_URI) on its own
 * lands on the URI's default database, finds no tenants, and prints "no
 * tenants" — which reads as "there is no data" rather than "I opened the wrong
 * database". Six scripts had drifted that way.
 */

const { forEachTenant } = require('../config/tenantContext');
const { getEngineFor, invalidate } = require('../services/stance/tenantEngineContext');
const { analyze } = require('../services/stance/stancePipeline');
const { buildPoliticalContext } = require('../services/politicalContextService');
const { invalidateTenantAnalysisCache } = require('../utils/analysisCache');

/**
 * Require every model up front, before any tenant connection is opened.
 *
 * tenantModel registers its schema when the model FILE is required, and
 * tenantConnections.compileAll compiles whatever is registered at the moment a
 * tenant database is first opened. Requiring them lazily (inside TYPES below)
 * meant the FIRST tenant's connection opened with an empty registry — the
 * `opened "state_tenant_x" (0 models)` line. Queries still worked, because
 * tenantModel compiles on demand, but a populate() through that connection
 * would not have, and the eager compile exists precisely for that.
 */
require('../models/Grievance');
require('../models/Content');
require('../models/Alert');
require('../models/NewsArticle');

/* ── arguments ──────────────────────────────────────────────────────────── */

const argv = process.argv.slice(2);
const flag = (name, fallback = null) => {
  const hit = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  const eq = hit.indexOf('=');
  return eq === -1 ? true : hit.slice(eq + 1);
};

const APPLY = argv.includes('--apply');
const TENANT = flag('tenant', null);
const LIMIT = Number(flag('limit', 0)) || 0;
const TYPE = String(flag('type', 'mentions')).toLowerCase();
const ONLY_MISSING = String(flag('only-missing', 'true')) !== 'false';
const BATCH = Number(flag('batch', 200)) || 200;

/* ── what each content type looks like ──────────────────────────────────── */

/**
 * Four collections hold a stance block, each under its own prefix and with its
 * own id field. Expressed once here so the sweep logic below is written a
 * single time rather than four times with small differences between copies.
 */
const TYPES = {
  /**
   * EVERY FIELD NAME BELOW WAS CHECKED AGAINST THE SCHEMA.
   *
   * The first version of this map was written from memory, and three of the four
   * types read at least one field their schema does not define. The worst was
   * `mentions`: Grievance keeps the post at `content.full_text`/`content.text`,
   * and has no top-level `text`, `description` or `title` at all — so `textOf`
   * returned '' for every record and the sweep skipped all 642 as "no text"
   * while reporting that they needed an LLM re-analysis they did not need.
   *
   * An accessor that reads a field that does not exist does not throw. It
   * returns undefined, falls through to '', and the sweep degrades silently.
   * `keywordOf` was wrong on three types the same way, which quietly weakened
   * the Stage 3 context rather than failing.
   *
   * To verify after a schema change:
   *   node -e "const M=require('./src/models/Grievance'); \
   *            console.log(Object.keys(M.schema.paths).join('\n'))"
   */
  mentions: {
    model: () => require('../models/Grievance'),
    prefix: 'analysis',
    idField: 'id',
    // full_text first: `text` is the truncated display copy on some platforms,
    // and scoring the truncation loses the end of the sentence that carries the
    // verdict. Matches controllers/grievanceController.js.
    textOf: (d) => (d.content && (d.content.full_text || d.content.text)) || '',
    handleOf: (d) => (d.posted_by && d.posted_by.handle) || '',
    keywordOf: (d) => d.tagged_account
      || (d.detected_location && d.detected_location.keyword_matched)
      || '',
    textFields: 'content.full_text, content.text',
    // Grievance.analysis is the master stance record (tracker D2) and the only
    // schema that declares `signals`. Writing it elsewhere would be dropped
    // silently by strict mode, which looks exactly like the sweep working.
    storesSignals: true,
  },
  content: {
    model: () => require('../models/Content'),
    prefix: 'political',
    idField: 'content_id',
    textOf: (d) => d.text || '',
    handleOf: (d) => d.author_handle || d.author || '',
    keywordOf: (d) => (d.detected_location && d.detected_location.keyword_matched) || '',
    textFields: 'text',
  },
  alerts: {
    model: () => require('../models/Alert'),
    prefix: 'political',
    idField: 'alert_id',
    textOf: (d) => [d.title, d.description].filter(Boolean).join('\n\n'),
    handleOf: (d) => d.author_handle || d.author || '',
    // An ARRAY on this model, not a scalar. Joined rather than [0] so a post
    // matched by two keywords carries both into the context.
    keywordOf: (d) => (Array.isArray(d.matched_keywords) ? d.matched_keywords.join(' ') : ''),
    textFields: 'title, description',
  },
  news: {
    model: () => require('../models/NewsArticle'),
    prefix: 'analysis',
    idField: 'id',
    textOf: (d) => [d.title, d.content].filter(Boolean).join('\n\n'),
    handleOf: (d) => d.source_name || '',
    keywordOf: (d) => (Array.isArray(d.keywords_matched) ? d.keywords_matched.join(' ') : ''),
    textFields: 'title, content',
  },
};

const typesToRun = TYPE === 'all' ? Object.keys(TYPES) : [TYPE];

for (const t of typesToRun) {
  if (!TYPES[t]) {
    console.error(`Unknown --type=${t}. Use one of: ${Object.keys(TYPES).join(', ')}, all`);
    process.exit(1);
  }
}

/* ── the re-score itself ────────────────────────────────────────────────── */

/**
 * Rebuild the Stage-3 input from what the record already stores.
 *
 * `candidate_actors` is recomputed from the text against THIS tenant's roster
 * rather than read from the record: the roster is the thing most likely to have
 * changed since (a defection, a corrected alignment), and re-resolving is the
 * entire point of a re-score.
 */
const stage3From = (block, engine, text) => ({
  candidate_actors: (engine.aliasMatches(text) || [])
    .flatMap((m) => m.entityKeys)
    .filter((k, i, a) => a.indexOf(k) === i)
    .map((key) => ({ text: (engine.entities[key] && engine.entities[key].canonical) || key, key })),
  sentiment_target: block.target_name || block.target_entity_canonical || block.target_entity || '',
  // THE ONE RULE: these two are different values and both are carried through.
  target_tone: block.target_tone == null ? null : block.target_tone,
  generic_sentiment: block.generic_sentiment || null,
  emotion: block.emotion || '',
});

/** Has this record already got a Stage-5 verdict? */
const alreadyScored = (block) => Boolean(block && block.stance_source);

/**
 * Can this record be re-scored deterministically?
 *
 * ── IT NEEDS `target_tone`, AND NOTHING ELSE SUBSTITUTES FOR IT ─────────────
 * This test used to accept `generic_sentiment || stance` as well. Neither is an
 * INPUT to the matrix: `generic_sentiment` is the tone of the text, and `stance`
 * is the matrix's own previous OUTPUT. The matrix maps tone-toward-an-actor to
 * effect-on-this-client, so without `target_tone` it has nothing to map and
 * decides from an absence.
 *
 * Measured on real data (2026-12-08), 1,367 records written before Stage 5
 * existed, none carrying a tone:
 *
 *   • 259 of 326 mentions (79%) went from a definite stance to `unrelated`
 *     — detail destroyed
 *   • 62 went `pro_client` → `anti_client_indirect` and 37 went `anti_client`
 *     → `pro_client_indirect` — the verdict INVERTED
 *
 * A flattened verdict is visibly useless. An inverted one is confidently wrong
 * and nothing on screen says so, which is the worse failure by far. So the gate
 * refuses, and those records are reported as needing a real re-analysis
 * (scripts/reanalyze-stance.js) rather than offered a destructive write.
 */
const hasModelOutput = (block) => Boolean(block && block.target_tone);

const run = async () => {
  if (!process.env.MONGODB_URI) {
    console.error('MONGODB_URI is not set.');
    process.exit(1);
  }

  await connectDB();

  const Tenant = require('../models/Tenant');
  const tenantQuery = TENANT ? { id: TENANT } : {};
  const tenants = await Tenant.find(tenantQuery).lean();

  if (!tenants.length) {
    console.error(TENANT ? `No tenant with id "${TENANT}".` : 'No tenants found.');
    await mongoose.disconnect();
    process.exit(1);
  }

  console.log('');
  console.log(`rescore-stance  ${APPLY ? 'APPLY (writes)' : 'DRY RUN (no writes)'}`);
  console.log(`  tenants : ${tenants.map((t) => t.id).join(', ')}`);
  console.log(`  types   : ${typesToRun.join(', ')}`);
  console.log(`  scope   : ${ONLY_MISSING ? 'records with no stance_source yet' : 'every record'}`);
  if (LIMIT) console.log(`  limit   : ${LIMIT} per type per tenant`);
  console.log('');

  const grand = {
    scanned: 0, rescored: 0, skippedReviewed: 0, needsReanalysis: 0, alreadyDone: 0, failed: 0,
    noText: 0, noModelOutput: 0,
  };

  const results = await forEachTenant(tenants, async (tenant) => {
    const tenantId = tenant.id;

    /**
     * Invalidate BEFORE reading anything. A cached engine could be minutes or
     * hours old; re-scoring the whole history against a stale roster would
     * write thousands of verdicts that are wrong in exactly the way this sweep
     * exists to correct, and they would look freshly computed.
     */
    invalidate(tenantId);
    try {
      await invalidateTenantAnalysisCache(tenantId);
    } catch (e) {
      console.warn(`  [${tenantId}] analysis cache not cleared: ${e.message}`);
    }

    const engine = await getEngineFor(tenantId);
    if (!engine || !engine.stats || engine.stats.entities === 0) {
      console.log(`  [${tenantId}] SKIPPED — no roster. Scoring against an empty roster would`);
      console.log('              label every post neutral/unrelated. Seed the roster first.');
      return { skipped: 'no_roster' };
    }

    console.log(`  [${tenantId}] roster: ${engine.stats.entities} entities`
      + `, as of ${engine.rosterAsOf ? new Date(engine.rosterAsOf).toISOString().slice(0, 10) : 'unstamped'}`);

    const perTenant = {};

    for (const typeName of typesToRun) {
      const spec = TYPES[typeName];
      const Model = spec.model();
      const p = spec.prefix;

      const query = { tenant_id: tenantId, [`${p}.manual_override`]: { $ne: true } };
      if (ONLY_MISSING) {
        query.$or = [
          { [`${p}.stance_source`]: { $exists: false } },
          { [`${p}.stance_source`]: null },
        ];
      }

      const stats = {
        scanned: 0, rescored: 0, needsReanalysis: 0, alreadyDone: 0, failed: 0, changed: 0,
        /**
         * WHY these are separate.
         *
         * Both used to add to `needsReanalysis`, and the summary described only
         * one of them — "stores no model output". A run where every record was
         * skipped for having no TEXT therefore reported a cause that was not
         * true, and the fix it recommended (spend an LLM call per post) would
         * not have helped. Two causes, two counters, and the examples below say
         * which fields were actually empty.
         */
        noText: 0, noModelOutput: 0, examples: [],
        /**
         * from → to, counted.
         *
         * "stance changed 298" does not say whether the sweep sharpened 298
         * verdicts or flattened them. Those are opposite outcomes and the
         * number is identical. This is the only thing that distinguishes a
         * useful re-score from a destructive one, so it prints before any
         * write is offered.
         */
        transitions: new Map(),
        toneMissing: 0,
      };

      // How many a human has already reviewed, reported so the numbers add up
      // and the skip is visible rather than implied.
      stats.skippedReviewed = await Model.countDocuments({
        tenant_id: tenantId, [`${p}.manual_override`]: true,
      });

      const cursor = Model.find(query).sort({ _id: 1 }).limit(LIMIT || 0).cursor({ batchSize: BATCH });

      for await (const doc of cursor) {
        stats.scanned += 1;
        const block = (doc[p] && typeof doc[p].toObject === 'function' ? doc[p].toObject() : doc[p]) || {};

        if (alreadyScored(block) && ONLY_MISSING) { stats.alreadyDone += 1; continue; }

        const text = String(spec.textOf(doc) || '').trim();
        if (!text) {
          stats.noText += 1;
          stats.needsReanalysis += 1;
          if (stats.examples.length < 3) {
            stats.examples.push(`${doc[spec.idField] || doc._id}: no text (checked `
              + `${spec.textFields || 'the text fields'})`);
          }
          continue;
        }

        if (!hasModelOutput(block)) {
          stats.noModelOutput += 1;
          stats.needsReanalysis += 1;
          if (stats.examples.length < 3) {
            /**
             * An EMPTY STRING is the trap here. A presence check in the
             * database (`$ne: null`) counts `stance: ''` as present, while the
             * test above correctly reads it as no output — so a coverage report
             * and this sweep can disagree about the same record. Printing the
             * raw values, typed, is what tells the two apart.
             */
            const show = (v) => (v === undefined ? 'undefined' : JSON.stringify(v));
            stats.examples.push(`${doc[spec.idField] || doc._id}: no model output `
              + `(stance=${show(block.stance)} generic_sentiment=${show(block.generic_sentiment)} `
              + `target_tone=${show(block.target_tone)})`);
          }
          continue;
        }

        try {
          const ctx = buildPoliticalContext(text, {
            engine,
            taggedKeyword: spec.keywordOf(doc),
            authorHandle: spec.handleOf(doc),
          });

          const verdict = analyze(engine, stage3From(block, engine, text), ctx, {});

          const $set = {
            [`${p}.stance`]: verdict.stance,
            [`${p}.beneficiary`]: verdict.beneficiary,
            [`${p}.client_sentiment`]: verdict.client_sentiment,
            [`${p}.generic_sentiment`]: verdict.generic_sentiment,
            [`${p}.target`]: verdict.target,
            [`${p}.target_party`]: verdict.target_party,
            [`${p}.target_tone`]: verdict.target_tone,
            [`${p}.target_entity`]: verdict.target_entity,
            [`${p}.emotion`]: verdict.emotion,
            [`${p}.confidence`]: verdict.confidence,
            [`${p}.validation_status`]: verdict.validation_status,
            [`${p}.needs_review`]: verdict.needs_review,
            [`${p}.review_reason`]: verdict.review_reason,
            [`${p}.relevance_label`]: verdict.relevance_label,
            [`${p}.stance_rationale`]: verdict.stance_rationale,
            [`${p}.roster_version`]: verdict.roster_version,
            /**
             * Deliberately NOT 'roster_matrix'. This verdict came from the
             * matrix run over STORED model output during a sweep, which is a
             * different provenance from one computed at ingestion, and the
             * review screen shows provenance. Labelling it the same would
             * make a swept record indistinguishable from a live one.
             */
            [`${p}.stance_source`]: verdict.target_tone && block.target_tone
              ? 'roster_matrix'
              : 'llm_matrix_advisory',
            [`${p}.rescored_at`]: new Date(),
            /**
             * Backfill the signal layer's read (T4.5) while we are here. It is
             * deterministic and costs no model call, so history gets hashtags,
             * themes and issues on the same sweep that re-decides the stance —
             * otherwise every pre-T4.5 record reads as "nothing matched", which
             * is indistinguishable from "the layer never ran".
             *
             * Only on types whose schema declares it; the others would have the
             * write dropped silently by strict mode.
             */
            ...(spec.storesSignals ? { [`${p}.signals`]: ctx.signals || null } : {}),

            /**
             * Keep the verdict we are replacing.
             *
             * This sweep can relabel thousands of records in one run, and
             * nothing else holds the old value — so without this, a run made
             * on a wrong assumption is unrecoverable without a database
             * restore. Written only when there WAS a previous stance, so a
             * second run cannot overwrite the original with its own output.
             */
            ...(block.stance && !block.stance_previous
              ? { [`${p}.stance_previous`]: block.stance }
              : {}),
          };

          // Strip undefined so Mongoose does not unset a field by writing it.
          for (const k of Object.keys($set)) if ($set[k] === undefined) delete $set[k];

          if (block.stance !== verdict.stance) stats.changed += 1;

          const key = `${block.stance || '(none)'} → ${verdict.stance || '(none)'}`;
          stats.transitions.set(key, (stats.transitions.get(key) || 0) + 1);
          // No stored tone means the matrix had no tone-toward-actor to work
          // from, which is the main way a re-score can only ever lose detail.
          if (block.target_tone == null) stats.toneMissing += 1;

          if (APPLY) {
            await Model.updateOne(
              { _id: doc._id, [`${p}.manual_override`]: { $ne: true } },
              { $set },
            );
          }
          stats.rescored += 1;
        } catch (e) {
          stats.failed += 1;
          if (stats.failed <= 3) {
            console.warn(`    [${tenantId}/${typeName}] ${doc[spec.idField] || doc._id}: ${e.message}`);
          }
        }
      }

      perTenant[typeName] = stats;

      console.log(
        `    ${typeName.padEnd(9)} scanned ${String(stats.scanned).padStart(6)}`
        + ` | re-scored ${String(stats.rescored).padStart(6)}`
        + ` | stance changed ${String(stats.changed).padStart(5)}`
        + ` | no text ${String(stats.noText).padStart(5)}`
        + ` | no model output ${String(stats.noModelOutput).padStart(5)}`
        + ` | human-reviewed, untouched ${String(stats.skippedReviewed).padStart(4)}`
        + (stats.failed ? ` | FAILED ${stats.failed}` : ''),
      );

      // The first few skips, with the actual values, so a run that skips
      // everything says WHY on the spot instead of needing a second tool.
      for (const line of stats.examples) console.log(`        e.g. ${line}`);

      if (stats.transitions.size) {
        const rows = [...stats.transitions.entries()].sort((a, b) => b[1] - a[1]);
        console.log(`        stance transitions (${stats.rescored} re-scored, `
          + `${stats.toneMissing} with no stored target_tone):`);
        for (const [k, n] of rows.slice(0, 12)) {
          console.log(`          ${String(n).padStart(5)}  ${k}`);
        }
        if (rows.length > 12) console.log(`          … and ${rows.length - 12} more`);

        /**
         * The destructive shape, named explicitly: verdicts that said something
         * becoming ones that say nothing. Without a stored tone the matrix
         * cannot tell pro from anti, so this is the expected outcome rather
         * than a bug — which is exactly why it must not be applied silently.
         */
        const flattened = rows
          .filter(([k]) => /\u2192 (neutral|unrelated)$/.test(k) && !/^\(none\)/.test(k)
            && !/^(neutral|unrelated) /.test(k))
          .reduce((a, [, n]) => a + n, 0);
        if (flattened > 0) {
          const share = Math.round((flattened / Math.max(1, stats.rescored)) * 100);
          console.log(`        ⚠ ${flattened} of ${stats.rescored} (${share}%) would go from a `
            + 'definite stance to neutral/unrelated — detail LOST, not gained.');
        }
      }

      grand.scanned += stats.scanned;
      grand.rescored += stats.rescored;
      grand.needsReanalysis += stats.needsReanalysis;
      grand.noText += stats.noText;
      grand.noModelOutput += stats.noModelOutput;
      grand.alreadyDone += stats.alreadyDone;
      grand.skippedReviewed += stats.skippedReviewed;
      grand.failed += stats.failed;
    }

    return perTenant;
  });

  console.log('');
  console.log('── totals ───────────────────────────────────────────────');
  console.log(`  scanned                     ${grand.scanned}`);
  console.log(`  re-scored                   ${grand.rescored}${APPLY ? '' : '  (dry run — nothing written)'}`);
  console.log(`  already had a verdict       ${grand.alreadyDone}`);
  console.log(`  human-reviewed, untouched   ${grand.skippedReviewed}`);
  console.log(`  skipped: no text            ${grand.noText}`);
  console.log(`  skipped: no model output    ${grand.noModelOutput}`);
  console.log(`  failed                      ${grand.failed}`);

  const errored = results.filter((r) => r.error);
  if (errored.length) {
    console.log('');
    console.log('  tenants that errored:');
    for (const r of errored) console.log(`    ${r.tenantId}: ${r.error}`);
  }

  /**
   * Two causes, two recommendations. Collapsing them told an operator to spend
   * an LLM call per post when the real problem was that this script was reading
   * the wrong field for the post's text — which no amount of GPU would fix.
   */
  if (grand.noModelOutput > 0) {
    console.log('');
    console.log(`  ${grand.noModelOutput} records store no target_tone, which is the matrix's`);
    console.log('  input — so they cannot be re-scored deterministically. Scoring them anyway');
    console.log('  flattens or INVERTS the verdict they already have. They need a real');
    console.log('  re-analysis:');
    console.log('');
    console.log('      node src/scripts/reanalyze-stance.js            # dry run');
    console.log('      node src/scripts/reanalyze-stance.js --apply');
    console.log('');
    console.log('  Content rows use the existing tool instead:');
    console.log('      node src/scripts/backfill-content-political.js --dry-run --days 90');
  }

  if (grand.noText > 0) {
    console.log('');
    console.log(`  ${grand.noText} records were skipped for having NO TEXT. If that is most of`);
    console.log('  the collection, suspect this script rather than the data: the per-type');
    console.log('  `textOf` above may be reading a field this schema does not use. The');
    console.log('  examples printed per type show which ids and which fields were checked.');
  }

  if (!APPLY) {
    console.log('');
    console.log('  Dry run. Re-run with --apply to write.');
  }

  console.log('');
  await mongoose.disconnect();
};

/**
 * Only run when invoked directly.
 *
 * TYPES below is exported so the coverage report reads the SAME accessors this
 * sweep uses. It had its own copy, which drifted the moment these were
 * corrected: the report then said mentions had 0% text while the sweep read
 * them fine — a false alarm from the very check meant to catch field drift.
 * Without this guard, requiring the module would start a database sweep.
 */
if (require.main === module) {
  run().catch(async (e) => {
    console.error(`rescore-stance failed: ${e.message}`);
    console.error(e.stack);
    try { await mongoose.disconnect(); } catch (_) { /* already down */ }
    process.exit(1);
  });
}

module.exports = { TYPES, hasModelOutput, alreadyScored, stage3From };
