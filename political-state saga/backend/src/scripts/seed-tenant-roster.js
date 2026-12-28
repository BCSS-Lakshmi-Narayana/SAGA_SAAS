#!/usr/bin/env node
/**
 * Onboarding step 4, from the command line: load a tenant's political roster.
 *
 *     node src/scripts/seed-tenant-roster.js --tenant ysrcp --file rosters/ysrcp.json --dry-run
 *     node src/scripts/seed-tenant-roster.js --tenant ysrcp --file rosters/ysrcp.json
 *     node src/scripts/seed-tenant-roster.js --tenant ysrcp --file more.csv --merge
 *     node src/scripts/seed-tenant-roster.js --tenant ysrcp --file full.json --replace
 *
 * FLAGS
 *   --tenant <slug|id>   required
 *   --file <path>        required; .json or .csv
 *   --dry-run            parse, normalise and run the gate; write NOTHING
 *   --merge              upsert by key, leave rows the file does not mention (DEFAULT)
 *   --replace            deactivate every existing row not in the file
 *   --force              write even if the validation gate fails (leaves roster_set false)
 *
 * WHAT IT WILL NOT DO
 * ───────────────────
 *   • It will not touch a tenant this app does not own. Lookups go through the Tenant
 *     MODEL, which scopes to OWNED_TYPES — the `tenants` collection is shared with Super
 *     Admin and holds POLICE tenants too.
 *   • It will not set `onboarding.roster_set` unless the gate passes. That flag is what the
 *     app reads to decide a tenant may be analysed, and a roster with a camp error does not
 *     fail loudly — it produces well-formed WRONG verdicts for every post.
 *   • It will not guess an alignment. A party the tenant has not classified is an error.
 *     ⚠ BJP is the ally in one state and the opposition in the next. Re-derive per tenant.
 *   • `--replace` DEACTIVATES rather than deletes, so stored verdicts keep resolving the
 *     entity key they were scored against.
 *
 * FILE FORMATS — see rosters/EXAMPLE-roster.json and rosters/EXAMPLE-roster.csv.
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : null;
};
const has = (name) => process.argv.includes(name);

const TENANT = arg('--tenant');
const FILE = arg('--file');
const DRY = has('--dry-run');
const REPLACE = has('--replace');
const FORCE = has('--force');

const die = (msg) => { console.error(`\n${msg}\n`); process.exit(1); };

(async () => {
  if (!TENANT) die('--tenant <slug|id> is required');
  if (!FILE) die('--file <path.json|path.csv> is required');

  const filePath = path.resolve(FILE);
  if (!fs.existsSync(filePath)) die(`file not found: ${filePath}`);

  const ext = path.extname(filePath).toLowerCase();
  const format = ext === '.csv' ? 'csv' : (ext === '.json' ? 'json' : null);
  if (!format) die(`unsupported extension "${ext}" — use .json or .csv`);

  const text = fs.readFileSync(filePath, 'utf8');

  const uri = process.env.MONGODB_URI;
  if (!uri) die('MONGODB_URI is not set');
  await mongoose.connect(uri, process.env.DB_NAME ? { dbName: process.env.DB_NAME } : undefined);

  const Tenant = require('../models/Tenant');
  const PoliticalEntity = require('../models/PoliticalEntity');
  const { runWithTenant } = require('../config/tenantContext');
  const { openTenant, dbNameFor } = require('../config/tenantConnections');
  const { prepare } = require('../services/stance/rosterImport');
  const { validateRoster } = require('../services/stance/rosterValidator');
  const engineCtx = require('../services/stance/tenantEngineContext');
  const { syncCandidatesFromRoster, planFromRoster } = require('../services/rosterCandidateSync');

  // Through the MODEL: OWNED_TYPES keeps police tenants out of reach.
  const tenant = await Tenant.findOne({ $or: [{ slug: TENANT }, { id: TENANT }] })
    .select('id slug name type political_config onboarding')
    .lean();

  if (!tenant) {
    die(`no tenant "${TENANT}" of a type this app owns (${Tenant.OWNED_TYPES.join(', ')}).\n`
      + 'If that slug is a police tenant, it is not this app\'s to configure.');
  }

  console.log(`\ntenant   ${tenant.slug} (${tenant.id})  type=${tenant.type}`);
  console.log(`database ${dbNameFor(tenant)}`);
  console.log(`file     ${filePath}  [${format}]`);
  console.log(`mode     ${DRY ? 'DRY RUN' : (REPLACE ? 'REPLACE' : 'MERGE')}${FORCE ? ' +FORCE' : ''}`);

  const baseConfig = tenant.political_config || {};

  /* ─── 1. parse + normalise ───────────────────────────────────────────────────────── */
  const prepared = prepare({ text, format, tenantId: tenant.id, config: baseConfig });

  console.log(`\nPARSE: ${prepared.rows.length} row(s) ready, ${prepared.rejected.length} rejected`);
  if (prepared.config) {
    console.log('   the file also carries a political_config patch:');
    for (const [k, v] of Object.entries(prepared.config)) {
      console.log(`     ${k} = ${JSON.stringify(v)}`);
    }
  }
  for (const w of prepared.warnings) console.log(`   warn  ${w}`);
  for (const e of prepared.errors) console.error(`   ERROR ${e}`);

  if (prepared.errors.length && !FORCE) {
    die(`${prepared.errors.length} parse error(s). Nothing was written.\n`
      + 'Fix the file (or pass --force to write only the rows that are valid).');
  }
  if (!prepared.rows.length) die('no writable rows. Nothing was written.');

  /* ─── 2. the gate, against what the roster WOULD become ──────────────────────────── */
  const effectiveConfig = { ...baseConfig, ...(prepared.config || {}) };

  let existing = [];
  const context = { tenant, tenantId: tenant.id, connection: await openTenant(tenant) };
  await runWithTenant(context, async () => {
    existing = await PoliticalEntity.find({ tenant_id: tenant.id, active: true }).lean();
  });

  // Simulate the post-write roster so the gate judges the OUTCOME, not the input.
  const byKey = new Map();
  if (!REPLACE) for (const e of existing) byKey.set(e.key, e);
  for (const r of prepared.rows) byKey.set(r.key, r);
  const projected = [...byKey.values()];

  const gate = validateRoster({ entities: projected, config: effectiveConfig });

  console.log(`\nGATE: ${gate.ok ? 'PASS' : 'FAIL'}  `
    + `(${gate.stats.entities} entities, ${gate.stats.aliases} aliases, `
    + `${gate.stats.allies} ally / ${gate.stats.opposition} opp / ${gate.stats.neutral} neutral, `
    + `${gate.stats.derived} derived, primary=${gate.stats.primaryTarget || 'NONE'})`);
  for (const e of gate.errors) console.error(`   ERROR ${e.code}: ${e.message}`);
  for (const w of gate.warnings) console.log(`   warn  ${w.code}: ${w.message.slice(0, 140)}`);

  if (DRY) {
    console.log(`\nDRY RUN — nothing was written.`);
    console.log(`   would ${REPLACE ? 'replace the roster with' : 'upsert'} ${prepared.rows.length} row(s)`);
    if (existing.length) console.log(`   ${existing.length} row(s) already present`);
    console.log(`   would ${gate.ok ? 'SET' : 'leave'} onboarding.roster_set ${gate.ok ? 'true' : 'false'}`);
    const { plan, conflicts } = planFromRoster(projected);
    console.log(`   would sync ${plan.length} candidate(s) from the roster's assembly-seat holders`);
    conflicts.forEach((c) => console.log(`   seat conflict ${c}`));
    await mongoose.disconnect();
    process.exit(gate.ok ? 0 : 1);
  }

  if (!gate.ok && !FORCE) {
    await mongoose.disconnect();
    die(`the validation gate FAILED. Nothing was written.\n`
      + 'These are not style warnings — each one produces well-formed WRONG verdicts for every\n'
      + 'post, with nothing in the output to show it happened. Fix them, or pass --force to\n'
      + 'write the rows anyway (onboarding.roster_set stays false, so analysis stays off).');
  }

  /* ─── 3. write ───────────────────────────────────────────────────────────────────── */
  let upserted = 0;
  let deactivated = 0;

  await runWithTenant(context, async () => {
    for (const r of prepared.rows) {
      const prev = existing.find((e) => e.key === r.key);
      const update = { ...r };

      // A camp change is dated rather than overwritten: it silently rewrites the meaning of
      // every future verdict about this entity, so it must leave a trail (risk R24).
      if (prev && prev.alignment && prev.alignment !== r.alignment) {
        update.alignment_previous = prev.alignment;
        update.alignment_changed_at = new Date();
        console.log(`   CAMP CHANGE ${r.key}: ${prev.alignment} -> ${r.alignment}`);
      }
      update.updated_at = new Date();

      await PoliticalEntity.updateOne(
        { tenant_id: tenant.id, key: r.key },
        { $set: update, $setOnInsert: { created_at: new Date() } },
        { upsert: true },
      );
      upserted += 1;
    }

    if (REPLACE) {
      const keep = prepared.rows.map((r) => r.key);
      // Deactivate, never delete: stored verdicts reference the key they were scored against.
      const res = await PoliticalEntity.updateMany(
        { tenant_id: tenant.id, key: { $nin: keep }, active: true },
        { $set: { active: false, updated_at: new Date() } },
      );
      deactivated = res.modifiedCount || 0;
    }
  });

  console.log(`\nWROTE: ${upserted} upserted${REPLACE ? `, ${deactivated} deactivated` : ''}`);

  /* ─── 4. config patch + the roster_set flag ──────────────────────────────────────── */
  const tenantSet = {};
  if (prepared.config) {
    for (const [k, v] of Object.entries(prepared.config)) tenantSet[`political_config.${k}`] = v;
  }
  tenantSet['political_config.roster_as_of'] = new Date();

  if (gate.ok) {
    tenantSet['onboarding.roster_set'] = true;
    tenantSet['onboarding.roster_validated_at'] = new Date();
  } else {
    // Explicitly false, not merely left alone: a previously-passing roster that now fails
    // must stop being analysed.
    tenantSet['onboarding.roster_set'] = false;
  }

  await Tenant.updateOne({ id: tenant.id }, { $set: tenantSet });
  console.log(`   onboarding.roster_set = ${gate.ok}`);
  console.log(`   political_config.roster_as_of = now`);

  /* ─── 5. drop the cached engine, or the change takes up to the TTL to appear ─────── */
  engineCtx.invalidate(tenant.id);
  console.log('   engine cache invalidated');

  /* ─── 6. candidates follow the roster ─────────────────────────────────────────────── */
  let sync = null;
  await runWithTenant(context, async () => { sync = await syncCandidatesFromRoster(tenant.id); });
  console.log(`   candidates synced: ${JSON.stringify(sync)}`);

  await mongoose.disconnect();

  console.log(`\nDone. Verify with:`);
  console.log(`  node src/scripts/verify-stance-tenancy.js --tenant ${tenant.slug}`);
  process.exit(gate.ok ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
