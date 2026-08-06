#!/usr/bin/env node
/**
 * Stamp tenant_id onto page_permissions rows that are missing it.
 *
 *   node src/scripts/backfill-pagepermission-tenant.js            # dry run
 *   node src/scripts/backfill-pagepermission-tenant.js --apply
 *
 * Why this is needed: rbacController looks permissions up by user_id alone
 * (`PagePermission.findOne({ user_id })`), so a row without tenant_id works fine
 * in a single shared database. Once each tenant has its own database, a row with
 * no tenant_id has nothing to say which database it belongs in — the migration
 * correctly refuses to guess and leaves it behind, and the user silently loses
 * their custom page access.
 *
 * The owner is unambiguous: the row names a user, and the user names a tenant.
 * That is a lookup, not a guess, which is why it is safe to automate here and
 * not inside the migration itself.
 *
 * Run this BEFORE migrate-to-tenant-databases.js.
 */
require('dotenv').config();
const mongoose = require('mongoose');

const APPLY = process.argv.includes('--apply');

(async () => {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI missing in .env');
  await mongoose.connect(process.env.MONGODB_URI, process.env.DB_NAME ? { dbName: process.env.DB_NAME } : undefined);
  const db = mongoose.connection;

  const orphans = await db.collection('pagepermissions')
    .find({ $or: [{ tenant_id: { $exists: false } }, { tenant_id: null }, { tenant_id: '' }] })
    .toArray();

  console.log(`\n${APPLY ? 'APPLY' : 'DRY RUN'} — ${orphans.length} page permission row(s) with no tenant_id\n`);
  if (!orphans.length) { await mongoose.disconnect(); return; }

  let fixed = 0;
  const unresolved = [];

  for (const row of orphans) {
    const user = await db.collection('users').findOne({ id: row.user_id }, { projection: { id: 1, email: 1, tenant_id: 1 } });
    if (!user?.tenant_id) {
      unresolved.push(`${row._id} → user ${row.user_id} ${user ? 'has no tenant_id' : 'not found'}`);
      console.log(`  SKIP  ${row.user_id}  (${user ? 'user has no tenant_id' : 'user not found'})`);
      continue;
    }
    const tenant = await db.collection('tenants').findOne({ id: user.tenant_id }, { projection: { slug: 1 } });
    console.log(`  ${APPLY ? 'set ' : 'would set'}  ${user.email || row.user_id} → ${user.tenant_id}${tenant ? ` (${tenant.slug})` : ' (tenant not found!)'}`);
    if (!tenant) { unresolved.push(`${row._id} → tenant ${user.tenant_id} does not exist`); continue; }
    if (APPLY) {
      await db.collection('pagepermissions').updateOne({ _id: row._id }, { $set: { tenant_id: user.tenant_id } });
      fixed++;
    }
  }

  console.log(`\n${APPLY ? `Updated ${fixed} row(s).` : 'Dry run — nothing written. Re-run with --apply.'}`);
  if (unresolved.length) {
    console.log(`${unresolved.length} row(s) could not be attributed and were left alone:`);
    unresolved.forEach((u) => console.log(`  ${u}`));
  }
  await mongoose.disconnect();
  process.exit(unresolved.length ? 1 : 0);
})().catch((err) => { console.error('BACKFILL ERROR', err.message); process.exit(1); });
