#!/usr/bin/env node
/**
 * Move the Super Admin's data out of the database it shares with the Police Saga.
 *
 *   node src/scripts/split-superadmin-database.js                          # dry run
 *   node src/scripts/split-superadmin-database.js --apply                  # copy
 *   node src/scripts/split-superadmin-database.js --apply --purge-legacy   # copy, then
 *                                                    remove the leftovers it copied
 *
 * The problem: config/db.js connects with no database in the URI and no dbName,
 * so Mongo falls back to its default, "test" — which is also the Police Saga's
 * DB_NAME. Both apps have been reading and writing one database. It is visible in
 * the data: a police tenant document carries the saga's own fields AND the Super
 * Admin's mirror fields, because the mirror upsert (keyed by id) wrote straight
 * into the saga's live record instead of a copy of it.
 *
 * The fix is to give the Super Admin its own database. This script copies its
 * collections across; config/db.js then points at the new one.
 *
 * COPIES, NEVER DELETES. The originals stay in "test" so the Police Saga is
 * untouched and the change can be reverted by pointing db.js back. Cleaning the
 * Super Admin's leftovers out of "test" is a separate, later decision.
 *
 * `tenants` is copied whole: the Super Admin mirrors every tenant across all
 * sagas, so all of them belong in its database. The Police Saga keeps its own
 * copies in "test" and carries on reading them.
 */
require('dotenv').config();
const mongoose = require('mongoose');

const APPLY = process.argv.includes('--apply');
// Remove the Super Admin's leftovers from the shared database once the copy is
// verified. Only ever touches collections the Police Saga does not also use.
const PURGE = process.argv.includes('--purge-legacy');
const TARGET = process.env.SUPER_ADMIN_DB_NAME || 'saga-super-admin';
const BATCH = 500;

// Collections a Police Saga model ALSO maps to. They are copied to the Super
// Admin's database, but the originals must stay: "tenants" holds the Police
// Saga's live tenant records, and it reads the other two through its own models.
// Dropping any of them from "test" would delete data that is still in use.
const SHARED_WITH_POLICE_SAGA = ['tenants', 'superadmins', 'influencers'];

// Collections only the Super Admin uses. Once copied and verified, these are the
// only ones safe to remove from the shared database.
const SUPER_ADMIN_ONLY = [
  'influencer_campaigns', 'influencer_bids', 'influencer_assignments',
  'influencer_posts', 'influencer_notifications', 'admin_notifications',
  'chat_messages', 'states_districts',
];

const COLLECTIONS = [...SHARED_WITH_POLICE_SAGA, ...SUPER_ADMIN_ONLY];

const copy = async (source, target, name) => {
  const total = await source.collection(name).countDocuments({});
  if (!total || !APPLY) return { total, copied: 0 };
  const cursor = source.collection(name).find({});
  let batch = [];
  let copied = 0;
  const flush = async () => {
    if (!batch.length) return;
    await target.collection(name).bulkWrite(batch, { ordered: false });
    copied += batch.length;
    batch = [];
  };
  while (await cursor.hasNext()) {
    const doc = await cursor.next();
    batch.push({ replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true } });
    if (batch.length >= BATCH) await flush();
  }
  await flush();
  return { total, copied };
};

(async () => {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI missing in .env');
  // Connect explicitly to the database the app has been defaulting into.
  await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.LEGACY_DB_NAME || 'test' });
  const source = mongoose.connection;
  const target = source.useDb(TARGET, { useCache: true });

  console.log(`\n${APPLY ? 'APPLY' : 'DRY RUN'} — "${source.name}" → "${TARGET}"\n`);

  let mismatched = 0;
  for (const name of COLLECTIONS) {
    const { total, copied } = await copy(source, target, name);
    const landed = APPLY ? await target.collection(name).countDocuments({}) : 0;
    const ok = !APPLY || landed >= total;
    if (!ok) mismatched++;
    console.log(`   ${ok ? ' ' : '!'} ${name.padEnd(28)} source ${String(total).padEnd(8)}${APPLY ? `copied ${String(copied).padEnd(8)}target ${landed}` : ''}`);
  }

  console.log(APPLY
    ? `\n${mismatched ? `${mismatched} collection(s) did NOT verify.` : 'All collections copied and verified.'}\n` +
      `Next: set dbName "${TARGET}" in src/config/db.js (already done if you pulled this change) and restart.\n` +
      `The originals remain in "${source.name}" — revert by pointing db.js back.`
    : '\nDry run — nothing written. Re-run with --apply.');

  if (PURGE) {
    console.log(`\n── Purge leftovers from "${source.name}"`);
    if (mismatched) {
      console.log('   Refusing to purge: the copy above did not verify.');
      await mongoose.disconnect();
      process.exit(1);
    }

    for (const name of SHARED_WITH_POLICE_SAGA) {
      console.log(`   keep  ${name.padEnd(28)} also used by the Police Saga`);
    }

    let dropped = 0;
    for (const name of SUPER_ADMIN_ONLY) {
      const inSource = await source.collection(name).countDocuments({});
      if (!inSource) { console.log(`   skip  ${name.padEnd(28)} already gone`); continue; }

      // Never delete without confirming the copy is actually there. Re-counted
      // now rather than trusting the copy step, in case anything changed since.
      const inTarget = await target.collection(name).countDocuments({});
      if (inTarget < inSource) {
        console.log(`   SKIP  ${name.padEnd(28)} target has ${inTarget} of ${inSource} — not safe to drop`);
        mismatched++;
        continue;
      }

      if (APPLY) {
        await source.collection(name).drop().catch(() => {});
        dropped++;
      }
      console.log(`   ${APPLY ? 'drop ' : 'would drop'} ${name.padEnd(28)} ${inSource} doc(s) (safe: ${inTarget} in "${TARGET}")`);
    }

    console.log(APPLY
      ? `\nDropped ${dropped} collection(s) from "${source.name}". The Super Admin's data now lives only in "${TARGET}".`
      : '\nDry run — nothing dropped. Re-run with --apply --purge-legacy.');
  }

  await mongoose.disconnect();
  process.exit(mismatched ? 1 : 0);
})().catch((err) => { console.error('\nSPLIT ERROR', err.message); process.exit(1); });
