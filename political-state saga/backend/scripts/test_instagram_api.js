#!/usr/bin/env node
/**
 * Diagnostic: Instagram through BluGate, for ONE tenant.
 *
 *     node scripts/test_instagram_api.js <tenant-slug-or-id> [username]
 *     node scripts/test_instagram_api.js                       <- lists tenants
 *
 * WHY IT TAKES A TENANT
 * ---------------------
 * It used to read `RAPIDAPI_INSTAGRAM_KEY` from .env and call instagram120
 * directly, so it gave the same answer for everyone. The credential now lives
 * encrypted in each tenant's own database and is resolved per request, which
 * means this check only means anything inside a tenant scope. Run without
 * arguments to see the slugs.
 *
 * PRINTS NO CREDENTIALS — not the key, not the client code, not a prefix of
 * either. What it reports is whether the gateway accepted the call.
 *
 * SPENDS REAL QUOTA: three metered calls per run (profile, posts, stories).
 */
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const mongoose = require('mongoose');

const ARG_TENANT = process.argv[2] || '';
const TEST_USERNAME = process.argv[3] || 'hyderabaddailynews';

// Keep the output readable: a provider payload is thousands of characters.
const preview = (value, max = 400) => {
  const s = JSON.stringify(value);
  if (!s) return String(value);
  return s.length > max ? `${s.slice(0, max)}…` : s;
};

const shapeOf = (value) => {
  if (value === null || value === undefined) return String(value);
  if (Array.isArray(value)) return `array(${value.length})`;
  if (typeof value !== 'object') return typeof value;
  return `object{${Object.keys(value).join(', ')}}`;
};

(async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set');

  // mongoose.connect, not createConnection: models/Tenant.js registers on the
  // default connection and the lookup has to go through the model so its
  // OWNED_TYPES scoping applies.
  await mongoose.connect(uri, process.env.DB_NAME ? { dbName: process.env.DB_NAME } : undefined);

  const Tenant = require('../src/models/Tenant');
  const { runWithTenant } = require('../src/config/tenantContext');
  const { openTenant } = require('../src/config/tenantConnections');
  const blugate = require('../src/services/blugate');
  const ig = require('../src/services/rapidApiInstagramService');

  const tenants = await Tenant.find({ type: { $in: Tenant.OWNED_TYPES } })
    .select('id slug name type').lean();

  if (!ARG_TENANT) {
    console.log('Pass a tenant. Owned tenants:\n');
    tenants.forEach((t) => console.log(`  ${t.slug || '(no slug)'}\t${t.id}\t${t.name || ''}`));
    console.log(`\n  node scripts/test_instagram_api.js ${tenants[0]?.slug || '<slug>'} ${TEST_USERNAME}`);
    await mongoose.disconnect();
    return;
  }

  const needle = ARG_TENANT.toLowerCase();
  const tenant = tenants.find((t) => String(t.slug || '').toLowerCase() === needle)
    || tenants.find((t) => String(t.id || '').toLowerCase() === needle);

  if (!tenant) {
    console.error(`❌ No owned tenant matches "${ARG_TENANT}". Run with no arguments to list them.`);
    await mongoose.disconnect();
    process.exitCode = 1;
    return;
  }

  console.log('=== Instagram via BluGate — diagnostic ===');
  console.log(`tenant:   ${tenant.slug || tenant.id} (${tenant.name || 'unnamed'})`);
  console.log(`username: @${TEST_USERNAME}`);
  console.log(`transport: ${preview(blugate.transport())}\n`);

  await runWithTenant({ tenant, tenantId: tenant.id, connection: await openTenant(tenant) }, async () => {
    // [1] Configuration. A false here is the answer, not a failure of the
    // script: it means no one has entered this tenant's BluGate credentials.
    const configured = await ig.isInstagramConfigured();
    console.log(`[1] configured for this tenant: ${configured}`);
    if (!configured) {
      console.log('    → Super admin → Tenants → BluGate Keys: set the API key and client code.');
      console.log('    Skipping the live calls; they would fail closed.');
      return;
    }

    // [2] Profile.
    console.log('\n[2] fetchUserProfile');
    try {
      const profile = await ig.fetchUserProfile(TEST_USERNAME);
      console.log(`    shape: ${shapeOf(profile)}`);
      console.log(`    data:  ${preview(profile)}`);
    } catch (err) {
      console.error(`    ❌ ${err.code || ''} ${err.message}`);
    }

    // [3] Posts. The provider changed with the BluGate migration, so the
    // KEY NAMES in this payload are what the monitor's parsers depend on.
    console.log('\n[3] fetchUserPosts');
    try {
      const posts = await ig.fetchUserPosts(TEST_USERNAME);
      console.log(`    shape: ${shapeOf(posts)}`);
      const edges = posts?.result?.edges || posts?.edges || posts?.items
        || (Array.isArray(posts) ? posts : []);
      console.log(`    extractable items: ${Array.isArray(edges) ? edges.length : 'none'}`);
      if (Array.isArray(edges) && edges.length) {
        console.log(`    first item: ${shapeOf(edges[0]?.node || edges[0])}`);
      }
    } catch (err) {
      console.error(`    ❌ ${err.code || ''} ${err.message}`);
    }

    // [4] Stories. Expected to be thin or empty — the account may simply have
    // none active, which is not the same as the endpoint being broken.
    console.log('\n[4] fetchUserStories');
    try {
      const stories = await ig.fetchUserStories(TEST_USERNAME);
      console.log(`    shape: ${shapeOf(stories)}`);
      console.log(`    data:  ${preview(stories, 200)}`);
    } catch (err) {
      console.error(`    ❌ ${err.code || ''} ${err.message}`);
    }
  });

  console.log('\n=== done ===');
  await mongoose.disconnect();
})().catch(async (err) => {
  console.error('Diagnostic failed:', err.message);
  try { await mongoose.disconnect(); } catch { /* already down */ }
  process.exit(1);
});
