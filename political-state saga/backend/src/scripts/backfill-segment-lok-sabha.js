#!/usr/bin/env node
/**
 * One-time backfill: stamp `lok_sabha` onto every tenant's existing assembly
 * segments, from the bundled state map.
 *
 *     node src/scripts/backfill-segment-lok-sabha.js --dry-run     <- ALWAYS first
 *     node src/scripts/backfill-segment-lok-sabha.js
 *
 * WHY
 * ---
 * `assembly_segments[].lok_sabha` is written when a tenant's location_config is
 * BUILT — at onboarding, or on a map re-pick. Every tenant onboarded before the
 * field existed therefore carries it empty, and the parliamentary tier that
 * depends on it (the Lok Sabha filter, `?lok_sabha=`, `tenantGeoService.lokSabhas`)
 * correctly renders nothing at all. Without this script the only way to fill the
 * field is to re-assign a tenant's map, which also re-tags its grievances —
 * a far larger operation than adding one string per seat.
 *
 * READS THE MAP, INVENTS NOTHING. The PC for a seat comes from the same
 * `getStateIndex` the onboarding builders use, keyed on the normalized AC name.
 * A segment the map has no entry for is REPORTED AND SKIPPED, never guessed:
 * a wrong PC silently groups a seat under the wrong parliamentary constituency,
 * which is worse than an empty filter.
 *
 * TOUCHES ONLY `lok_sabha`. Every other field on a segment is left exactly as
 * it is — including the operator-entered `mandals` and `keywords`, and the
 * ~0.5MB village lists, which are read and written back unchanged.
 *
 * SAFE TO RE-RUN. A segment that already has a `lok_sabha` matching the map is
 * left alone; the summary separates "already correct" from "filled in" so a
 * second run reporting zero changes is meaningful rather than ambiguous.
 *
 * Runs against the PLATFORM database only: `location_config` lives on the
 * Tenant registry document, not in the per-tenant databases.
 */
require('dotenv').config();
const mongoose = require('mongoose');

// Guarded so a test can require this file and drive the core below against a
// fake db handle. Unguarded, `require()` alone opened a live Mongo connection.
const RUN = require.main === module;
const DRY = process.argv.includes('--dry-run');

const normAcKey = (v) => String(v || '')
  .toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9]+/g, '').trim();

const processTenant = async (Tenant, mapReference, t) => {
  const label = `${t.slug || t.id}`;
  const lc = t.location_config || {};
  const segments = Array.isArray(lc.assembly_segments) ? lc.assembly_segments : [];
  const slug = lc.state_slug || t.state_config?.state_slug || '';

  console.log(`\n-- ${label}  (${segments.length} segment(s), state_slug="${slug || '(none)'}")`);

  if (!segments.length) {
    console.log('   no assembly segments — nothing to stamp');
    return { label, ok: true, filled: 0, already: 0, unmatched: 0 };
  }
  if (!slug) {
    // Not a failure to fix by guessing: without a state there is no map to read.
    console.error('   SKIPPED - no state_slug, so there is no map to read the PC from');
    return { label, ok: false, reason: 'no state_slug' };
  }

  const index = mapReference.getStateIndex(slug);
  if (!index) {
    console.error(`   SKIPPED - no bundled map for state_slug="${slug}"`);
    return { label, ok: false, reason: `unknown state_slug "${slug}"` };
  }

  // AC key -> parent PC, from the map's own grouping.
  const pcByAc = new Map();
  for (const pc of index.pcs || []) {
    for (const ac of pc.acs || []) pcByAc.set(normAcKey(ac.ac_name), pc.pc_name);
  }

  let filled = 0;
  let already = 0;
  const unmatched = [];
  for (const seg of segments) {
    const pc = pcByAc.get(normAcKey(seg.name));
    if (!pc) { unmatched.push(seg.name); continue; }
    if (seg.lok_sabha === pc) { already++; continue; }
    seg.lok_sabha = pc;
    filled++;
  }

  console.log(`   ${DRY ? '[dry-run] would fill' : 'filled'} ${filled}, ${already} already correct`);
  if (unmatched.length) {
    // Named, not just counted: a spelling the map does not carry is a data
    // problem a human has to look at, and a count alone gives them nothing.
    console.error(`   ${unmatched.length} segment(s) not in the map, left empty:`);
    console.error(`       ${unmatched.slice(0, 15).join(', ')}${unmatched.length > 15 ? ' …' : ''}`);
  }

  if (filled && !DRY) {
    await Tenant.updateOne(
      { id: t.id },
      { $set: { 'location_config.assembly_segments': segments, updated_at: new Date() } },
    );
    // The classifier and the geo service both cache what they build from this.
    try { require('../services/grievanceService').invalidateTenantLocationCache(t.id); } catch (e) { /* non-fatal */ }
    try { require('../services/tenantGeoService').invalidateTenantGeo(t.id); } catch (e) { /* non-fatal */ }
    // And so does the leaderboard, whose rows now carry a PC they did not have
    // a moment ago. Only a 60s TTL, but it is 60s during which an operator who
    // just ran this reloads Geo Intel, sees an empty Lok Sabha dropdown and
    // concludes the backfill did nothing. Found by the e2e run, which hit
    // exactly that: a cached pre-backfill payload served after a successful fill.
    try { await require('../services/cacheService').invalidatePrefix('consint:'); } catch (e) { /* non-fatal */ }
  }

  return { label, ok: true, filled, already, unmatched: unmatched.length };
};

module.exports = { processTenant, normAcKey };

if (RUN) (async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set');
  console.log(`dry-run=${DRY}`);

  // mongoose.connect, NOT createConnection: models/Tenant.js registers on the
  // DEFAULT connection, and the tenant lookup has to go through the model so
  // its OWNED_TYPES scoping applies.
  await mongoose.connect(uri, process.env.DB_NAME ? { dbName: process.env.DB_NAME } : undefined);

  const Tenant = require('../models/Tenant');
  const mapReference = require('../services/mapReferenceService');

  // Full documents: the segments are written back whole, villages included, so
  // a projection that dropped them would blank the tagging vocabulary.
  const tenants = await Tenant.find({}).select('id slug type state_config location_config').lean();
  console.log(`found ${tenants.length} owned tenants (types: ${Tenant.OWNED_TYPES.join(', ')})`);

  const results = [];
  for (const t of tenants) {
    if (!Tenant.OWNED_TYPES.includes(t.type)) {
      console.error(`\n-- ${t.slug || t.id}  REFUSED (type="${t.type}") - not a tenant type this app owns`);
      results.push({ label: t.slug || t.id, ok: false, reason: `unowned tenant type "${t.type}"` });
      continue;
    }
    try {
      results.push(await processTenant(Tenant, mapReference, t));
    } catch (err) {
      console.error(`\n-- ${t.slug || t.id}  ERROR ${err.message}`);
      results.push({ label: t.slug || t.id, ok: false, reason: err.message });
    }
  }

  await mongoose.disconnect();

  const failed = results.filter((r) => !r.ok);
  const filled = results.reduce((n, r) => n + (r.filled || 0), 0);
  const unmatched = results.reduce((n, r) => n + (r.unmatched || 0), 0);
  console.log(`\n================  ${results.length - failed.length} ok, ${failed.length} needing attention  ================`);
  console.log(`${DRY ? 'would fill' : 'filled'} ${filled} segment(s); ${unmatched} not found in the map`);
  for (const f of failed) console.log(`  ${f.label}: ${f.reason}`);
  if (DRY) console.log('\nDry run - nothing was changed. Re-run without --dry-run to apply.');
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
