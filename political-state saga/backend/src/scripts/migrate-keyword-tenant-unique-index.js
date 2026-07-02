/**
 * One-time index migration: make Keyword uniqueness PER TENANT.
 *
 * Legacy schema had `keyword: { unique: true }` → a global `keyword_1` unique
 * index, which prevented two tenants from using the same keyword and made
 * duplicate detection leak across tenants. We now use a compound unique index
 * { tenant_id: 1, keyword: 1 }. This script drops the old index; the new one is
 * created automatically by Mongoose on app start (autoIndex) or can be built via
 * Keyword.syncIndexes().
 *
 * Usage: node src/scripts/migrate-keyword-tenant-unique-index.js
 */
require('dotenv').config();
const mongoose = require('mongoose');

(async () => {
  await mongoose.connect(process.env.MONGODB_URI, process.env.DB_NAME ? { dbName: process.env.DB_NAME } : undefined);
  const col = mongoose.connection.db.collection('keywords');

  const indexes = await col.indexes();
  console.log('Existing indexes:', indexes.map((i) => i.name).join(', '));

  // Drop legacy global unique index on `keyword` if present.
  const legacy = indexes.find((i) => i.key && i.key.keyword === 1 && Object.keys(i.key).length === 1);
  if (legacy) {
    await col.dropIndex(legacy.name);
    console.log(`Dropped legacy index: ${legacy.name}`);
  } else {
    console.log('No legacy global keyword index found (nothing to drop).');
  }

  // Build the new compound unique index (idempotent).
  await col.createIndex({ tenant_id: 1, keyword: 1 }, { unique: true });
  console.log('Ensured compound unique index { tenant_id: 1, keyword: 1 }.');

  console.log('Final indexes:', (await col.indexes()).map((i) => i.name).join(', '));
  await mongoose.disconnect();
  console.log('Done.');
})().catch((e) => { console.error(e); process.exit(1); });
