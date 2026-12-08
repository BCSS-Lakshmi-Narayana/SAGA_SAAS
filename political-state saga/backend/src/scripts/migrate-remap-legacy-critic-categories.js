/**
 * One-time data cleanup: remap legacy custom source categories
 *   bsk_critic_tier_1 | bsk_critic_tier_2 | bsk_critic_tier_3  →  political
 *
 * These values were present in imported BSK data but are not part of the app's
 * standard category set (political, communal, trouble_makers, defamation,
 * narcotics, history_sheeters, others). This collapses them to 'political'.
 *
 * Scope: BSK tenant only (tenant-isolated). Updates both the Source.category
 * field and any linked POI socialMedia[].category entries.
 *
 * Usage: node src/scripts/migrate-remap-legacy-critic-categories.js
 */
require('dotenv').config();
const mongoose = require('mongoose');

const TENANT_ID = '5ac41ed6-b4cd-4ae4-9adc-118af857edaf'; // BSK
const LEGACY = ['bsk_critic_tier_1', 'bsk_critic_tier_2', 'bsk_critic_tier_3'];
const TARGET = 'political';

(async () => {
  await mongoose.connect(process.env.MONGODB_URI, process.env.DB_NAME ? { dbName: process.env.DB_NAME } : undefined);
  const db = mongoose.connection.db;
  console.log('DB:', db.databaseName);

  // ── BEFORE ──
  const beforeSources = await db.collection('sources').countDocuments({ tenant_id: TENANT_ID, category: { $in: LEGACY } });
  const beforePois = await db.collection('pois').countDocuments({ tenant_id: TENANT_ID, 'socialMedia.category': { $in: LEGACY } });
  console.log(`Before: ${beforeSources} sources, ${beforePois} POIs have legacy categories.`);

  // ── Migrate sources ──
  const srcRes = await db.collection('sources').updateMany(
    { tenant_id: TENANT_ID, category: { $in: LEGACY } },
    { $set: { category: TARGET } }
  );

  // ── Migrate linked POI socialMedia entries (array element update) ──
  const poiRes = await db.collection('pois').updateMany(
    { tenant_id: TENANT_ID, 'socialMedia.category': { $in: LEGACY } },
    { $set: { 'socialMedia.$[el].category': TARGET } },
    { arrayFilters: [{ 'el.category': { $in: LEGACY } }] }
  );

  console.log(`Sources matched=${srcRes.matchedCount} modified=${srcRes.modifiedCount}`);
  console.log(`POIs    matched=${poiRes.matchedCount} modified=${poiRes.modifiedCount}`);

  // ── AFTER (verify) ──
  const afterCats = await db.collection('sources').distinct('category', { tenant_id: TENANT_ID });
  const leftover = await db.collection('sources').countDocuments({ tenant_id: TENANT_ID, category: { $in: LEGACY } });
  console.log('After: sources.category distinct =', JSON.stringify(afterCats));
  console.log('After: leftover legacy sources =', leftover);

  await mongoose.disconnect();
  console.log('Done.');
})().catch((e) => { console.error(e); process.exit(1); });
