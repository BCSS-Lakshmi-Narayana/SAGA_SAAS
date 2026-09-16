#!/usr/bin/env node
/**
 * Copy the states/districts reference data into this deployment's database.
 *
 *   SOURCE_MONGODB_URI="mongodb://…" node src/scripts/copy-states-districts.js            # dry run
 *   SOURCE_MONGODB_URI="mongodb://…" node src/scripts/copy-states-districts.js --apply    # copy
 *
 * `states_districts` is reference data — India's states/UTs and their districts —
 * that drives the State and District pickers on the tenant onboarding form. It has
 * always been seeded by hand rather than by a script, so moving the Super Admin to
 * a different cluster leaves the form with nothing to show ("Loading states…" and
 * then "No matches").
 *
 * This copies that one collection and nothing else. In particular it never touches
 * `tenants`: those records belong to whichever deployment created them and point at
 * per-tenant databases that do not exist on another cluster.
 *
 * Documents are upserted by _id, so a partial run can simply be repeated and a
 * second run is a no-op. Nothing is deleted from either side.
 *
 * The source connection string is taken from the environment rather than written
 * here, so no credential ends up in the repository.
 */
require('dotenv').config();
const mongoose = require('mongoose');

const COLLECTION = 'states_districts';
const APPLY = process.argv.includes('--apply');

const dbNameOf = (uri, fallback) => {
  const m = String(uri || '').match(/\.net(?::\d+)?(?:,[^/]*)?\/([^/?]+)/);
  return (m && m[1]) || fallback;
};

(async () => {
  const sourceUri = process.env.SOURCE_MONGODB_URI;
  const targetUri = process.env.MONGODB_URI;
  if (!sourceUri) throw new Error('SOURCE_MONGODB_URI is required (the database to copy FROM)');
  if (!targetUri) throw new Error('MONGODB_URI is not set (the database to copy INTO)');

  const sourceDb = process.env.SOURCE_DB_NAME || dbNameOf(sourceUri, 'saga-super-admin');
  const targetDb = process.env.SUPER_ADMIN_DB_NAME || dbNameOf(targetUri, 'saga-super-admin');

  const source = await mongoose.createConnection(sourceUri, { serverSelectionTimeoutMS: 20000 }).asPromise();
  const target = await mongoose.createConnection(targetUri, { serverSelectionTimeoutMS: 20000 }).asPromise();

  const from = source.useDb(sourceDb).db.collection(COLLECTION);
  const to = target.useDb(targetDb).db.collection(COLLECTION);

  const docs = await from.find({}).toArray();
  const before = await to.countDocuments();

  console.log(`\n${APPLY ? 'COPY' : 'DRY RUN'}  ${COLLECTION}`);
  console.log(`  from  ${sourceDb}  (${docs.length} documents)`);
  console.log(`  into  ${targetDb}  (${before} documents now)\n`);

  if (!docs.length) {
    console.log('  Source collection is empty — nothing to copy.\n');
    await Promise.all([source.close(), target.close()]);
    process.exit(1);
  }

  const districts = docs.reduce((n, d) => n + (Array.isArray(d.districts) ? d.districts.length : 0), 0);
  for (const d of docs.slice(0, 5)) {
    console.log(`     ${String(d.stateName || d._id).padEnd(28)} ${(d.districts || []).length} districts`);
  }
  if (docs.length > 5) console.log(`     … and ${docs.length - 5} more`);
  console.log(`\n  Total: ${docs.length} states / ${districts} districts`);

  if (!APPLY) {
    console.log('\n  Dry run — nothing written. Re-run with --apply to copy.\n');
    await Promise.all([source.close(), target.close()]);
    return;
  }

  // Upsert by _id: re-running replaces each document with the same content
  // rather than inserting duplicates, so the script is safe to repeat.
  const result = await to.bulkWrite(
    docs.map((doc) => ({ replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true } })),
    { ordered: false }
  );

  const after = await to.countDocuments();
  console.log(`\n  inserted ${result.upsertedCount}, replaced ${result.modifiedCount}`);
  console.log(`  ${targetDb}.${COLLECTION} now holds ${after} documents\n`);

  await Promise.all([source.close(), target.close()]);
})().catch((err) => {
  console.error('\nFAILED:', err.message, '\n');
  process.exit(1);
});
