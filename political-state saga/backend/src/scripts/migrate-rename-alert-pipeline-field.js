/**
 * One-time migration: rename `bsk_pipeline` -> `relevance_pipeline` on Alert documents.
 *
 * The field is legacy lineage from the single-client pipeline. Nothing writes it any more,
 * but intelligence reports still READ it for the historical `topic`, so the key has to move
 * with the schema or those rows quietly fall back to `source_category`.
 *
 * Runs across EVERY tenant database — alerts are tenant-scoped, so a single-database pass
 * would silently migrate one tenant and leave the rest behind.
 *
 * Idempotent: a document that already has the new key is skipped by the filter.
 *
 *   node src/scripts/migrate-rename-alert-pipeline-field.js            # dry run
 *   node src/scripts/migrate-rename-alert-pipeline-field.js --apply
 */
require('dotenv').config();
const mongoose = require('mongoose');

const APPLY = process.argv.includes('--apply');

(async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set');

  // Tenant lives on the DEFAULT connection: a script that only opens createConnection()
  // makes model queries buffer for 10s and then throw.
  await mongoose.connect(uri, process.env.DB_NAME ? { dbName: process.env.DB_NAME } : undefined);

  const Tenant = require('../models/Tenant');
  const { forEachTenant } = require('../config/tenantContext');
  const { openTenant } = require('../config/tenantConnections');

  const tenants = await Tenant.find({ type: { $in: Tenant.OWNED_TYPES } }).lean();
  console.log(`${APPLY ? 'APPLYING' : 'DRY RUN'} across ${tenants.length} tenant(s)\n`);

  let grand = 0;
  for (const t of tenants) {
    // forTenant takes the tenant RECORD, not its id: it reads db_name, then
    // slug, then id off it to resolve the database. Passing the id string made
    // all three undefined and threw "cannot resolve a database name".
    const conn = await openTenant(t);
    const coll = conn.collection('alerts');
    const filter = { bsk_pipeline: { $exists: true } };
    const n = await coll.countDocuments(filter);

    if (!n) { console.log(`  ${t.slug || t.id}: nothing to move`); continue; }

    if (APPLY) {
      const res = await coll.updateMany(filter, { $rename: { bsk_pipeline: 'relevance_pipeline' } });
      console.log(`  ${t.slug || t.id}: moved ${res.modifiedCount} of ${n}`);
      // The old index goes with the old key. Missing index = not an error.
      try {
        await coll.dropIndex('bsk_pipeline.processed_1_created_at_-1');
        console.log(`  ${t.slug || t.id}: dropped the legacy index`);
      } catch (err) {
        if (!/index not found/i.test(err.message)) console.warn(`  ${t.slug || t.id}: ${err.message}`);
      }
    } else {
      console.log(`  ${t.slug || t.id}: would move ${n}`);
    }
    grand += n;
  }

  console.log(`\n${APPLY ? 'Moved' : 'Would move'} ${grand} alert(s).`);
  if (!APPLY && grand) console.log('Re-run with --apply to write.');
  void forEachTenant;
  await mongoose.disconnect();
  process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
