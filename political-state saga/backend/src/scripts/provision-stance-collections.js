#!/usr/bin/env node
/**
 * Add the stance pipeline's new collections and indexes to EXISTING tenant databases.
 *
 *     node src/scripts/provision-stance-collections.js --dry-run     <- ALWAYS first
 *     node src/scripts/provision-stance-collections.js
 *     node src/scripts/provision-stance-collections.js --tenant <slug-or-id>
 *
 * WHY THIS IS NEEDED
 * ──────────────────
 * `tenantSchemas.syncAllIndexes` runs only when a tenant is CREATED
 * (services/tenantProvisioningService). Tenants that already existed before this port will
 * therefore have no `politicalentities` collection and none of the new indexes, so
 * `getEngine()` builds an EMPTY engine for them — which is safe (everything resolves to
 * neutral) but silently analyses nothing.
 *
 * This script runs the same provisioning path again for tenants that already exist. It is
 * idempotent: creating a collection or index that is already there is a no-op.
 *
 * WHAT IT ADDS
 *   • collection `politicalentities` + its 6 indexes
 *   • the new Keyword indexes (kind / constituency / is_party_wide)
 *   • the new Grievance indexes (review_queue, manual_override)
 *   • any other index the current schemas declare and the database does not have yet
 *
 * ⚠ ATLAS COLLECTION LIMIT. Shared tiers (M0/M2/M5) cap a CLUSTER at 500 collections, and
 * this port takes a tenant from ~55 to ~56. If the cluster is near the limit this script
 * will report a capacity error rather than a per-tenant failure — tenantSchemas detects
 * that case and stops immediately, because every remaining model would fail identically.
 * Raising the tier, removing unused tenants, or TENANT_DB_MODE=shared are the options.
 *
 * ⚠ DOES NOT SEED ANY ROSTER DATA. It creates the empty collection. Populating it is
 * onboarding step 4 (per-state template / CSV import / manual CRUD), and until a roster
 * passes rosterValidator the tenant's `onboarding.roster_set` must stay false.
 */
require('dotenv').config();
const mongoose = require('mongoose');

const DRY = process.argv.includes('--dry-run');
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : null;
};
const ONLY = arg('--tenant');

(async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set');

  const mode = String(process.env.TENANT_DB_MODE || 'shared').toLowerCase();
  console.log(`mode=${mode}  dry-run=${DRY}`);

  await mongoose.connect(uri, process.env.DB_NAME ? { dbName: process.env.DB_NAME } : undefined);

  // Requiring the models registers every schema with tenantSchemas, which is what
  // provisioning iterates. Must happen after connect().
  const fs = require('fs');
  const path = require('path');
  const modelsDir = path.join(__dirname, '..', 'models');
  for (const f of fs.readdirSync(modelsDir)) {
    if (f.endsWith('.js')) require(path.join(modelsDir, f));
  }

  const Tenant = require('../models/Tenant');
  const tenantSchemas = require('../config/tenantSchemas');
  const { openTenant, dbNameFor, isPerTenant } = require('../config/tenantConnections');

  console.log(`registered schemas: ${tenantSchemas.size()}`);
  if (!tenantSchemas.names().includes('PoliticalEntity')) {
    throw new Error('PoliticalEntity is not registered — models/PoliticalEntity.js was not loaded');
  }

  if (!isPerTenant()) {
    console.log('\nTENANT_DB_MODE is not per-tenant: every tenant shares one database, and the '
      + 'app creates collections there on first write. Nothing to provision.');
    await mongoose.disconnect();
    process.exit(0);
  }

  const filter = ONLY ? { $or: [{ slug: ONLY }, { id: ONLY }] } : {};
  const tenants = await Tenant.find(filter).select('id slug name type db_name status').lean();
  console.log(`tenants: ${tenants.length}${ONLY ? ` (filtered to "${ONLY}")` : ''}`);

  const summary = [];

  for (const t of tenants) {
    const label = `${dbNameFor(t)}  [${t.slug || t.id}]`;
    try {
      const connection = await openTenant(t);
      const existing = (await connection.db.listCollections().toArray()).map((c) => c.name);
      const hasRoster = existing.includes('politicalentities');

      if (DRY) {
        console.log(`\n-- ${label}`);
        console.log(`   ${existing.length} collections present`);
        console.log(`   politicalentities: ${hasRoster ? 'already there' : 'WOULD BE CREATED'}`);
        console.log('   [dry-run] would run syncAllIndexes across '
          + `${tenantSchemas.size()} schemas (idempotent)`);
        summary.push({ label, ok: true, dryRun: true });
        continue;
      }

      const results = await tenantSchemas.syncAllIndexes(connection);
      const failed = results.filter((r) => !r.ok);

      console.log(`\n-- ${label}`);
      console.log(`   ${results.length - failed.length}/${results.length} models synced`
        + `${hasRoster ? '' : '  (politicalentities created)'}`);
      for (const f of failed) console.log(`   FAIL ${f.model}: ${f.error}`);

      if (results.capacityError) {
        console.error('\nSTOPPING: the cluster is out of collections.');
        console.error(`   ${results.capacityError}`);
        console.error('   Raise the Atlas tier, remove unused tenants, or switch to '
          + 'TENANT_DB_MODE=shared. Tenants not yet processed were left untouched.');
        summary.push({ label, ok: false, reason: 'cluster collection limit' });
        break;
      }

      summary.push({ label, ok: failed.length === 0, reason: failed.length ? `${failed.length} model(s) failed` : null });
    } catch (err) {
      console.error(`\n-- ${label}  ERROR ${err.message}`);
      summary.push({ label, ok: false, reason: err.message });
    }
  }

  await mongoose.disconnect();

  const failed = summary.filter((s) => !s.ok);
  console.log(`\n================  ${summary.length - failed.length} ok, ${failed.length} failed  ================`);
  for (const f of failed) console.log(`  ${f.label}: ${f.reason}`);
  if (DRY) {
    console.log('\nDry run - nothing was changed. Re-run without --dry-run to apply.');
  } else if (!failed.length) {
    console.log('\nNext: populate each tenant\'s roster (onboarding step 4), then');
    console.log('      node src/scripts/verify-stance-tenancy.js');
  }
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
