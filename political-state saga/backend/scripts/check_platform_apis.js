#!/usr/bin/env node
/**
 * Preflight: can this tenant reach all four BluGate platforms?
 *
 *     node scripts/check_platform_apis.js <tenant-slug-or-id>
 *     node scripts/check_platform_apis.js                      <- lists tenants
 *
 * WHAT CHANGED
 * ------------
 * This used to read RAPIDAPI_KEY / RAPIDAPI_FACEBOOK_KEY /
 * RAPIDAPI_INSTAGRAM_KEY / YOUTUBE_API_KEY out of .env and call four providers
 * directly, so it answered for the whole process and said nothing about any
 * particular tenant. x, instagram, facebook and youtube all go through BluGate
 * now, with the credential held per tenant, so the question only has an answer
 * inside a tenant scope.
 *
 * The probes are the same four the super-admin "Test" button runs
 * (blugateConfigController), so a PASS here and a PASS there mean the same thing.
 *
 * google-trends and google-ai-mode are NOT checked: they stay on direct RapidAPI
 * by decision and keep their own env keys, reported at the end.
 *
 * PRINTS NO CREDENTIALS. SPENDS REAL QUOTA: one metered call per platform.
 */
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const mongoose = require('mongoose');

const PASS = '✅ PASS';
const FAIL = '❌ FAIL';
const SKIP = '⬜ SKIP';

const ARG_TENANT = process.argv[2] || '';

// [slug, label, endpointKey, params] — mirrors the controller's probe table.
const PROBES = [
  ['x', 'X/Twitter', 'USER_BY_NAME', { username: 'x' }],
  ['instagram', 'Instagram', 'USER_INFO', { username: 'instagram' }],
  ['facebook', 'Facebook', 'PAGE_DETAILS', { url: 'https://www.facebook.com/facebook' }],
  ['youtube', 'YouTube', 'SEARCH', { part: 'snippet', q: 'test', maxResults: 1, type: 'video' }],
];

const results = [];
const log = (label, status, detail) => {
  results.push({ label, status, detail });
  console.log(`  ${status.padEnd(8)} ${label.padEnd(12)} ${detail}`);
};

(async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set');
  await mongoose.connect(uri, process.env.DB_NAME ? { dbName: process.env.DB_NAME } : undefined);

  const Tenant = require('../src/models/Tenant');
  const { runWithTenant } = require('../src/config/tenantContext');
  const { openTenant } = require('../src/config/tenantConnections');
  const blugate = require('../src/services/blugate');

  const tenants = await Tenant.find({ type: { $in: Tenant.OWNED_TYPES } })
    .select('id slug name type').lean();

  if (!ARG_TENANT) {
    console.log('Pass a tenant. Owned tenants:\n');
    tenants.forEach((t) => console.log(`  ${t.slug || '(no slug)'}\t${t.id}\t${t.name || ''}`));
    console.log(`\n  node scripts/check_platform_apis.js ${tenants[0]?.slug || '<slug>'}`);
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

  console.log(`\n🔍  BluGate platform preflight — ${tenant.slug || tenant.id} (${tenant.name || 'unnamed'})\n`);
  console.log('──────────── PLATFORM PROBES ────────────');

  await runWithTenant({ tenant, tenantId: tenant.id, connection: await openTenant(tenant) }, async () => {
    for (const [slug, label, endpointKey, params] of PROBES) {
      if (!(await blugate.isConfigured(slug))) {
        log(label, SKIP, 'no BluGate credentials for this tenant');
        continue;
      }
      const started = Date.now();
      try {
        const data = await blugate.call(slug, endpointKey, params, { timeout: 20000 });
        const keys = data && typeof data === 'object' ? Object.keys(data).slice(0, 5).join(', ') : typeof data;
        log(label, PASS, `${endpointKey} OK in ${Date.now() - started}ms — ${keys}`);
      } catch (err) {
        log(label, FAIL, `${err.code || 'ERROR'}: ${String(err.message).slice(0, 120)}`);
      }
    }
  });

  console.log('\n──────────── SUMMARY ────────────');
  const failed = results.filter((r) => r.status === FAIL);
  const skipped = results.filter((r) => r.status === SKIP);

  if (skipped.length) {
    console.log(`  ${skipped.length} platform(s) not configured: ${skipped.map((r) => r.label).join(', ')}`);
    console.log('  → Super admin → Tenants → BluGate Keys.');
  }
  if (failed.length) {
    console.log(`  ${failed.length} platform(s) failing: ${failed.map((r) => r.label).join(', ')}`);
    console.log('  A BLUGATE_NOT_CONFIGURED here means the credentials are stored but the gateway rejected them.');
  } else if (!skipped.length) {
    console.log('  🎉  All four platforms configured and responding.');
  }

  // The two Google services deliberately stay on direct RapidAPI, so their
  // keys are still env-level and shared. Reported, not probed.
  console.log('\n──────── DIRECT RAPIDAPI (not BluGate) ────────');
  for (const k of ['RAPIDAPI_KEY', 'GOOGLE_AI_MODE_RAPIDAPI_KEY', 'RAPIDAPI_TRENDS_HOST']) {
    console.log(`  ${k.padEnd(30)} ${process.env[k] ? 'set' : 'NOT SET'}`);
  }
  console.log('');

  await mongoose.disconnect();
  if (failed.length) process.exitCode = 1;
})().catch(async (err) => {
  console.error('Preflight failed:', err.message);
  try { await mongoose.disconnect(); } catch { /* already down */ }
  process.exit(1);
});
