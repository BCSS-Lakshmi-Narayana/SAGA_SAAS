#!/usr/bin/env node
/**
 * One-time backfill: place existing alerts by copying `detected_location` from
 * the Content row each alert was raised from.
 *
 *     node src/scripts/backfill-alert-detected-location.js --dry-run     <- ALWAYS first
 *     node src/scripts/backfill-alert-detected-location.js
 *
 * WHY
 * ---
 * controllers/leaderPopularityController unions Grievance + Alert + NewsArticle
 * and matches every arm on `detected_location.constituency`. Grievances are
 * placed at ingest and articles by rssAnalysisService, but `Alert` had no such
 * field at all, so the alerts arm of that union returned zero rows for every
 * constituency while the aggregation reported success. The field now exists and
 * every alert producer fills it; this script fixes the rows written before that.
 *
 * COPIES, NEVER RE-CLASSIFIES. Each alert names the Content it came from
 * (`content_id`, falling back to `content_ref_id`), and that post has already
 * been through the classifier. Re-running the matcher here would spend a second
 * translation / lookup to answer a question already answered, and any drift
 * between the two runs would put an alert in a different constituency from the
 * very post it is about. So this is a join, not a classification: no LLM call,
 * no API call, no network beyond Mongo.
 *
 * ONLY COPIES A PLACED LOCATION. A Content row whose own location pass found
 * nothing is skipped rather than copied, because writing
 * `location_found: false` onto the alert would be indistinguishable from this
 * script having placed it — and the next run would then have no way to tell an
 * alert it had already considered from one it had not. Unplaced stays absent.
 *
 * SWEEPS EVERY TENANT DATABASE, with the same ownership and prefix guards as
 * migrate-keyword-kind-scope-index.js: a tenant's alerts and content live in
 * that tenant's own database, so a single-database run would fix one tenant and
 * silently leave the rest reporting empty constituencies.
 *
 * SAFE TO RE-RUN. It only touches alerts that still have no constituency, so a
 * second pass is a no-op over the rows the first one filled.
 */
require('dotenv').config();
const mongoose = require('mongoose');

// Guarded so a test can require this file and drive the core below against a
// fake db handle. Unguarded, `require()` alone opened a live Mongo connection.
const RUN = require.main === module;
const DRY = process.argv.includes('--dry-run');
const BATCH = 500;

/** The six fields Content persists. Nothing wider — see Alert.detected_location. */
const LOCATION_FIELDS = [
  'location_found', 'district', 'city', 'state', 'constituency', 'keyword_matched',
];

const pickLocation = (loc) => {
  const out = {};
  for (const f of LOCATION_FIELDS) if (loc[f] !== undefined) out[f] = loc[f];
  return out;
};

/**
 * Alerts with no constituency yet. Keyed on the CONSTITUENCY rather than on the
 * subdocument's presence: a row written by a producer that had no Content
 * location in hand carries the schema defaults (an object with an empty
 * constituency), and `{ detected_location: { $exists: false } }` would walk
 * straight past every one of them.
 */
const PENDING = {
  $or: [
    { 'detected_location.constituency': { $exists: false } },
    { 'detected_location.constituency': '' },
    { 'detected_location.constituency': null },
  ],
};

const backfillCollection = async (label, db) => {
  const alerts = db.collection('alerts');
  const contents = db.collection('contents');

  const total = await alerts.countDocuments();
  const pending = await alerts.countDocuments(PENDING);

  console.log(`\n-- ${label}`);
  console.log(`   ${total} alerts, ${pending} unplaced (${total ? ((pending / total) * 100).toFixed(1) : '0.0'}%)`);

  if (!pending) {
    console.log('   nothing to do');
    return { label, ok: true, placed: 0, noSource: 0, sourceUnplaced: 0 };
  }

  const cursor = alerts.find(PENDING, {
    projection: { _id: 0, id: 1, content_id: 1, content_ref_id: 1 },
  });

  let placed = 0;
  let noSource = 0;         // alert names no content, or that content is gone
  let sourceUnplaced = 0;   // content exists but its own location pass found nothing
  let batch = [];

  const flush = async () => {
    if (!batch.length) return;
    const ids = batch.map((a) => a.content_id || a.content_ref_id).filter(Boolean);
    const rows = ids.length
      ? await contents.find(
        { id: { $in: ids } },
        { projection: { _id: 0, id: 1, detected_location: 1 } },
      ).toArray()
      : [];
    const byId = new Map(rows.map((c) => [c.id, c.detected_location]));

    const ops = [];
    for (const a of batch) {
      const cid = a.content_id || a.content_ref_id;
      const loc = cid ? byId.get(cid) : null;
      if (!loc) { noSource++; continue; }
      if (!loc.constituency) { sourceUnplaced++; continue; }
      ops.push({
        updateOne: { filter: { id: a.id }, update: { $set: { detected_location: pickLocation(loc) } } },
      });
    }

    if (ops.length && !DRY) await alerts.bulkWrite(ops, { ordered: false });
    placed += ops.length;
    batch = [];
  };

  for await (const a of cursor) {
    batch.push(a);
    if (batch.length >= BATCH) await flush();
  }
  await flush();

  console.log(`   ${DRY ? '[dry-run] would place' : 'placed'} ${placed}`);
  console.log(`   skipped ${sourceUnplaced} (source post itself unplaced), ${noSource} (no source post)`);
  return { label, ok: true, placed, noSource, sourceUnplaced };
};

module.exports = { backfillCollection, pickLocation, PENDING, LOCATION_FIELDS };

if (RUN) (async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set');

  const mode = String(process.env.TENANT_DB_MODE || 'shared').toLowerCase();
  console.log(`mode=${mode}  dry-run=${DRY}`);

  // mongoose.connect, NOT createConnection: models/Tenant.js registers on the
  // DEFAULT connection, so `Tenant.find()` on a createConnection-only process
  // buffers for 10s and then throws.
  await mongoose.connect(uri, process.env.DB_NAME ? { dbName: process.env.DB_NAME } : undefined);
  const platform = mongoose.connection;
  const results = [];

  if (mode !== 'per-tenant') {
    results.push(await backfillCollection(`${platform.name} (shared)`, platform.db));
  } else {
    // Through the MODEL: models/Tenant.js scopes every query to OWNED_TYPES, which
    // is what keeps police tenants out of this app's reach. A raw
    // db.collection('tenants') read does not.
    const Tenant = require('../models/Tenant');
    const tenants = await Tenant.find({}).select('id slug db_name status type').lean();
    console.log(`found ${tenants.length} owned tenants (types: ${Tenant.OWNED_TYPES.join(', ')})`);

    const { dbNameFor } = require('../config/tenantConnections');
    const prefix = String(process.env.TENANT_DB_PREFIX || 'saga_tenant_');

    for (const t of tenants) {
      const label = `${t.slug || t.id}`;
      const dbName = dbNameFor(t);

      if (!dbName) {
        console.error(`\n-- [${label}]  SKIPPED - no resolvable database name`);
        results.push({ label, ok: false, reason: 'no resolvable database name' });
        continue;
      }
      if (!Tenant.OWNED_TYPES.includes(t.type)) {
        console.error(`\n-- ${dbName}  [${label}]  REFUSED (type="${t.type}")`);
        results.push({ label: dbName, ok: false, reason: `unowned tenant type "${t.type}"` });
        continue;
      }
      if (!dbName.startsWith(prefix)) {
        console.error(`\n-- ${dbName}  [${label}]  REFUSED`);
        console.error(`   database is outside TENANT_DB_PREFIX="${prefix}" - not this app's to backfill.`);
        results.push({ label: dbName, ok: false, reason: `outside prefix "${prefix}"` });
        continue;
      }

      const conn = await mongoose.createConnection(uri, { dbName }).asPromise();
      try {
        const cols = await conn.db.listCollections({ name: 'alerts' }).toArray();
        if (!cols.length) {
          console.log(`\n-- ${dbName}  no alerts collection, skipping`);
          results.push({ label: dbName, ok: true, skipped: 'no collection' });
        } else {
          results.push(await backfillCollection(`${dbName}  [${t.slug || t.id}]`, conn.db));
        }
      } catch (err) {
        console.error(`\n-- ${dbName}  ERROR ${err.message}`);
        results.push({ label: dbName, ok: false, reason: err.message });
      } finally {
        await conn.close();
      }
    }
  }

  await mongoose.disconnect();

  const failed = results.filter((r) => !r.ok);
  const placed = results.reduce((n, r) => n + (r.placed || 0), 0);
  console.log(`\n================  ${results.length - failed.length} ok, ${failed.length} needing attention  ================`);
  console.log(`${DRY ? 'would place' : 'placed'} ${placed} alert(s) in total`);
  for (const f of failed) console.log(`  ${f.label}: ${f.reason}`);
  if (DRY) console.log('\nDry run - nothing was changed. Re-run without --dry-run to apply.');
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
