/**
 * One-time migration: rename the legacy `bsk`-named analysis fields/values on
 * existing Grievance documents to the new generic `client` naming.
 *   analysis.bsk_sentiment  → analysis.client_sentiment
 *   analysis.bsk_relevance  → analysis.client_relevance
 *   analysis.stance:  pro_bsk/anti_bsk(/_indirect) → pro_client/anti_client(/_indirect)
 *
 * Safe to run multiple times (idempotent). Touches all tenants' grievances.
 * Run:  node src/scripts/migrate-legacy-analysis-fields.js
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
const Grievance = require('../models/Grievance');

const STANCE_MAP = {
  pro_bsk: 'pro_client',
  anti_bsk: 'anti_client',
  pro_bsk_indirect: 'pro_client_indirect',
  anti_bsk_indirect: 'anti_client_indirect',
};

(async () => {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI missing in .env');
  await connectDB();
  console.log('✓ Mongo connected');

  // 1. Rename the two analysis sub-fields (only where the old field still exists).
  const r1 = await Grievance.collection.updateMany(
    { 'analysis.bsk_sentiment': { $exists: true } },
    { $rename: { 'analysis.bsk_sentiment': 'analysis.client_sentiment' } }
  );
  const r2 = await Grievance.collection.updateMany(
    { 'analysis.bsk_relevance': { $exists: true } },
    { $rename: { 'analysis.bsk_relevance': 'analysis.client_relevance' } }
  );
  console.log(`renamed client_sentiment on ${r1.modifiedCount} docs, client_relevance on ${r2.modifiedCount} docs`);

  // 2. Map the legacy stance values.
  let stanceTotal = 0;
  for (const [oldV, newV] of Object.entries(STANCE_MAP)) {
    const r = await Grievance.collection.updateMany(
      { 'analysis.stance': oldV },
      { $set: { 'analysis.stance': newV } }
    );
    if (r.modifiedCount) console.log(`  stance ${oldV} → ${newV}: ${r.modifiedCount}`);
    stanceTotal += r.modifiedCount;
  }
  console.log(`remapped stance on ${stanceTotal} docs`);

  // 3. Map legacy beneficiary values (bsk/bjp → client).
  let benTotal = 0;
  for (const oldV of ['bsk', 'bjp']) {
    const r = await Grievance.collection.updateMany(
      { 'analysis.beneficiary': oldV },
      { $set: { 'analysis.beneficiary': 'client' } }
    );
    benTotal += r.modifiedCount;
  }
  console.log(`remapped beneficiary on ${benTotal} docs`);

  await mongoose.disconnect();
  console.log('✅ migration complete');
  process.exit(0);
})().catch((e) => { console.error('MIGRATION ERROR:', e.message); process.exit(1); });
