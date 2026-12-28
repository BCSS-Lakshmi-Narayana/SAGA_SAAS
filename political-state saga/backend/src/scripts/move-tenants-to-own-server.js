#!/usr/bin/env node
/**
 * Copy the control plane and every tenant from the old MongoDB to the new one, and give
 * each tenant its own database login there (services/tenantDbUsers.js).
 *
 *   node src/scripts/move-tenants-to-own-server.js                    what would be copied
 *   node src/scripts/move-tenants-to-own-server.js --apply            copy, create logins, verify
 *   node src/scripts/move-tenants-to-own-server.js --apply --only jsp,bjp
 *   ... --replace      copy again over collections that already hold data on the new server
 *
 * Needs, besides the app's own new settings (MONGODB_URI, DB_NAME, TENANT_DB_ADMIN_URI,
 * TENANT_DB_MODE=per-tenant, and the SAME PLATFORM_SECRETS_KEY as before):
 *   SOURCE_MONGODB_URI   the old server
 *   TARGET_ADMIN_URI     an admin login on the new server, for the copy only
 *
 * The old server is only read. Stop both backends first, or what they write during the
 * copy stays behind. Safe to run again: a collection that is already complete is skipped.
 */
require('dotenv').config({ path: require('path').resolve(__dirname, '../../.env') });
const mongoose = require('mongoose');

const { MongoClient } = mongoose.mongo;
const APPLY = process.argv.includes('--apply');
const REPLACE = process.argv.includes('--replace');
const only = process.argv.includes('--only') ? String(process.argv[process.argv.indexOf('--only') + 1] || '').split(',').filter(Boolean) : null;
const REGISTRY = String(process.env.DB_NAME || 'saga-super-admin').trim();
const BATCH = 500;

const need = (name) => {
  const value = String(process.env[name] || '').trim();
  if (!value) throw new Error(`${name} is not set`);
  return value;
};
const hostOf = (uri) => uri.replace(/^[^/]*\/\/(?:[^@/]*@)?/, '').split(/[/?]/)[0];

const collectionsOf = async (db) => (await db.listCollections({}, { nameOnly: false }).toArray())
  .filter((c) => c.type === 'collection' && !c.name.startsWith('system.')).map((c) => c.name).sort();

const copyDatabase = async (source, target, name, skip = []) => {
  const from = source.db(name); const to = target.db(name);
  const totals = { collections: 0, documents: 0, copied: 0 };
  for (const coll of await collectionsOf(from)) {
    if (skip.includes(coll)) continue;
    const expected = await from.collection(coll).countDocuments({});
    totals.collections += 1; totals.documents += expected;
    if (!APPLY) continue;
    let present = await to.collection(coll).countDocuments({});
    if (present === expected) continue;
    if (present && !REPLACE) throw new Error(`${name}.${coll} already holds ${present} of ${expected} documents on the new server. Run again with --replace to copy it afresh.`);
    if (present) await to.collection(coll).deleteMany({});
    let batch = [];
    // Numbers keep their exact stored type: as plain JS values 2.0 would come back as 2.
    const cursor = from.collection(coll).find({}, { promoteValues: false, promoteLongs: false }).batchSize(BATCH);
    for await (const doc of cursor) {
      batch.push(doc);
      if (batch.length === BATCH) { await to.collection(coll).insertMany(batch, { ordered: false }); batch = []; }
    }
    if (batch.length) await to.collection(coll).insertMany(batch, { ordered: false });
    present = await to.collection(coll).countDocuments({});
    if (present !== expected) throw new Error(`${name}.${coll}: ${present} documents arrived, ${expected} expected (is a backend still running?)`);
    totals.copied += present;
  }
  return totals;
};

const main = async () => {
  const sourceUri = need('SOURCE_MONGODB_URI'); const targetUri = need('TARGET_ADMIN_URI');
  need('PLATFORM_SECRETS_KEY');
  if (hostOf(sourceUri) === hostOf(targetUri)) throw new Error('SOURCE_MONGODB_URI and TARGET_ADMIN_URI are the same server');
  if (APPLY && hostOf(need('MONGODB_URI')) !== hostOf(targetUri)) throw new Error('MONGODB_URI must already point at the new server');
  console.log(`${APPLY ? 'COPY' : 'DRY RUN (nothing is written)'}: ${hostOf(sourceUri)} -> ${hostOf(targetUri)}`);

  const source = new MongoClient(sourceUri); const target = new MongoClient(targetUri);
  await source.connect(); await target.connect();
  try {
    const { dbNameFor, openTenant, hasOwnLogins } = require('../config/tenantConnections');
    if (APPLY && !hasOwnLogins()) throw new Error('set TENANT_DB_MODE=per-tenant and TENANT_DB_ADMIN_URI first');
    const show = (label, t) => console.log(`${label}: ${t.collections} collections, ${t.documents} documents${APPLY ? `, ${t.copied} copied now` : ''}`);

    // Logins belong to a server, so they are made anew on the new one.
    show(`control plane ${REGISTRY}`, await copyDatabase(source, target, REGISTRY, ['tenant_db_credentials']));

    const all = await source.db(REGISTRY).collection('tenants').find({}, { projection: { id: 1, slug: 1, db_name: 1, type: 1 } }).toArray();
    const existing = new Set((await source.db().admin().listDatabases({ nameOnly: true })).databases.map((d) => d.name));
    const tenants = all.filter((t) => existing.has(dbNameFor(t)) && (!only || only.includes(t.slug)));
    for (const t of all.filter((x) => !tenants.includes(x))) console.log(`skipped ${t.slug} (${t.type}): ${existing.has(dbNameFor(t)) ? 'not in --only' : 'has no database'}`);

    if (APPLY) await require('../config/db')();
    for (const tenant of tenants) {
      const dbName = dbNameFor(tenant);
      const totals = await copyDatabase(source, target, dbName);
      show(`tenant ${tenant.slug} -> ${dbName}`, totals);
      if (!APPLY) continue;
      await require('../services/tenantDbUsers').ensureTenantLogin(tenant, dbName);
      await require('../services/tenantProvisioningService').provisionTenantDatabase({ ...tenant, db_provisioned_at: null }, { force: true });
      // Read it back the way the app will: as the tenant.
      const db = (await openTenant(tenant)).db;
      let documents = 0;
      for (const coll of await collectionsOf(source.db(dbName))) documents += await db.collection(coll).countDocuments({});
      if (documents !== totals.documents) throw new Error(`${tenant.slug}: its own login reads ${documents} documents, ${totals.documents} expected`);
      console.log(`  own login works, ${documents} documents read back`);
    }
    console.log(APPLY ? `Done. ${tenants.length} tenant(s) moved. The old server was not changed.` : `Would move ${tenants.length} tenant(s). Run with --apply to copy.`);
  } finally {
    await source.close(); await target.close();
  }
};

// The models register their schemas when loaded; provisioning needs all of them.
const loadModels = () => {
  const fs = require('fs'); const path = require('path');
  const dir = path.resolve(__dirname, '../models');
  for (const f of fs.readdirSync(dir)) if (f.endsWith('.js')) require(path.join(dir, f));
};

if (require.main === module) {
  loadModels();
  main().then(() => process.exit(0)).catch((error) => {
    console.error(`STOPPED: ${error.message.replace(/\/\/[^@/]*@/g, '//[login]@')}`);
    process.exit(1);
  });
}
module.exports = { copyDatabase };
