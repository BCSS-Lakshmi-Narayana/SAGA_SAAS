/**
 * tenantDbLogins.e2e.js — each tenant's database opens only with that tenant's own login.
 *
 * Runs against a real MongoDB with access control, started for this test in a temporary
 * folder on a free port and stopped at the end. Nothing else is contacted. Skipped when
 * mongod is not installed; set MONGOD_BIN to point at it.
 *
 *   node --test tests/e2e/tenantDbLogins.e2e.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { mongod, startMongod, uri, createLogins, appEnv, loadModels } = require('./mongodHarness');

test('tenant database logins', { skip: mongod ? false : 'mongod is not installed' }, async (t) => {
  const { port, stop } = await startMongod(['--auth']);
  const at = (login, db) => uri(port, login, db);
  Object.assign(process.env, appEnv(port)); // before the app's files are loaded: they read their mode once
  const mongoose = require('mongoose');
  const { MongoClient } = mongoose.mongo;
  const root = async (fn) => { const c = new MongoClient(at('root:root-pass', 'admin')); try { await c.connect(); return await fn(c); } finally { await c.close(); } };
  t.after(async () => { await Promise.all(mongoose.connections.map((c) => c.close().catch(() => {}))); await stop(); });
  await createLogins(MongoClient, port);

  loadModels();
  await require('../../src/config/db')();
  const Tenant = require('../../src/models/Tenant');
  const User = require('../../src/models/User');
  const Credential = require('../../src/models/TenantDbCredential');
  const { openTenant, latest, dbNameFor } = require('../../src/config/tenantConnections');
  const { runWithTenant } = require('../../src/config/tenantContext');
  const { provisionTenantDatabase } = require('../../src/services/tenantProvisioningService');
  const dbUsers = require('../../src/services/tenantDbUsers');
  const make = async (slug) => (await Tenant.create({ id: `id-${slug}`, slug, name: slug, type: 'state', status: 'active' })).toObject();
  const as = async (tenant, fn) => runWithTenant({ tenant, tenantId: tenant.id, connection: await openTenant(tenant) }, fn);
  const refused = (error) => error.code === 13;

  const a = await make('alpha'); const b = await make('beta');

  await t.test('creating a tenant creates its database and its own login', async () => {
    const done = await provisionTenantDatabase(a);
    await provisionTenantDatabase(b);
    assert.equal(done.dbName, 'state_tenant_alpha');
    assert.ok(done.models > 40);
    const row = await Credential.findOne({ tenant_id: a.id }).select('+password_enc').lean();
    assert.deepEqual([row.db_name, row.username], ['state_tenant_alpha', 'alpha_app']);
    assert.match(row.password_enc, /^enc:v1:/);
    const users = await root((c) => c.db('state_tenant_alpha').command({ usersInfo: 1 }));
    assert.deepEqual(users.users.map((u) => [u.user, u.roles]), [['alpha_app', [{ role: 'readWrite', db: 'state_tenant_alpha' }]]]);
  });

  await t.test('the password is 32 random bytes, different for each tenant, and not in ordinary reads', async () => {
    const pass = async (x) => new URL((await dbUsers.connectionStringFor(x, dbNameFor(x))).replace('mongodb:', 'http:')).password;
    assert.match(await pass(a), /^[0-9a-f]{64}$/);
    assert.notEqual(await pass(a), await pass(b));
    assert.equal((await Credential.findOne({ tenant_id: a.id }).lean()).password_enc, undefined);
  });

  await t.test('the app reads and writes each tenant through its own login', async () => {
    const add = (x) => as(x, () => User.create({ id: `u-${x.slug}`, email: `${x.slug}@example.com`, password: 'x', full_name: x.slug, role: 'admin', tenant_id: x.id }));
    await add(a); await add(b);
    assert.deepEqual(await as(a, async () => (await User.find().lean()).map((u) => u.email)), ['alpha@example.com']);
    assert.deepEqual(await as(b, async () => (await User.find().lean()).map((u) => u.email)), ['beta@example.com']);
  });

  await t.test('one tenant\'s login is refused by every other database', async () => {
    const client = (await openTenant(a)).getClient();
    await assert.rejects(client.db('state_tenant_beta').collection('users').findOne(), refused);
    await assert.rejects(client.db('state_tenant_beta').collection('users').insertOne({ x: 1 }), refused);
    await assert.rejects(client.db('saga-super-admin').collection('tenants').findOne(), refused);
    await assert.rejects(client.db('saga-super-admin').collection('tenant_db_credentials').findOne(), refused);
    await assert.rejects(client.db('admin').command({ listDatabases: 1, authorizedDatabases: false }), refused);
    await assert.rejects(client.db('state_tenant_alpha').command({ createUser: 'more', pwd: 'x', roles: [] }), refused);
    await assert.rejects(client.db('state_tenant_alpha').dropDatabase(), refused);
  });

  await t.test('the registry login cannot open a tenant, and no login or a wrong password gets nothing', async () => {
    await assert.rejects(mongoose.connection.getClient().db('state_tenant_alpha').collection('users').findOne(), refused);
    const nobody = new MongoClient(`mongodb://127.0.0.1:${port}/`); await nobody.connect();
    await assert.rejects(nobody.db('state_tenant_alpha').collection('users').findOne());
    await nobody.close();
    await assert.rejects(new MongoClient(at('alpha_app:wrong', 'state_tenant_alpha')).connect(), /Authentication failed/);
  });

  await t.test('changing the password: old one stops, the app carries on', async () => {
    const before = await dbUsers.connectionStringFor(a, dbNameFor(a));
    const held = await openTenant(a);
    await dbUsers.rotatePassword(a, dbNameFor(a));
    await require('../../src/config/tenantConnections').reopenTenant(a);
    await assert.rejects(new MongoClient(before).connect(), /Authentication failed/);
    assert.equal(await as(a, () => User.countDocuments()), 1);
    assert.equal(await held.models.User.countDocuments(), 1, 'work already running is not cut off');
    assert.notEqual(latest(held), held, 'and long-running work picks up the new connection');
  });

  await t.test('requests arriving together share one connection', async () => {
    const { closeTenant } = require('../../src/config/tenantConnections');
    await closeTenant(b);
    const all = await Promise.all(Array.from({ length: 20 }, () => openTenant(b)));
    assert.equal(new Set(all).size, 1);
  });

  await t.test('a new tenant is not handed the data of an earlier one, and that data is not touched', async () => {
    await root((c) => c.db('state_tenant_gamma').collection('users').insertOne({ email: 'old@example.com' }));
    const g = await make('gamma');
    await assert.rejects(provisionTenantDatabase(g), /already holds data/);
    assert.equal(await root((c) => c.db('state_tenant_gamma').collection('users').countDocuments()), 1);
    assert.equal(await Credential.countDocuments({ tenant_id: g.id }), 0);
  });

  await t.test('a failure half way leaves no database and no login', async () => {
    const schemas = require('../../src/config/tenantSchemas');
    const real = schemas.syncAllIndexes;
    schemas.syncAllIndexes = async (c) => { await real(c); return [{ model: 'X', ok: false, error: 'made to fail' }]; };
    const d = await make('delta');
    try { await assert.rejects(provisionTenantDatabase(d), /made to fail/); } finally { schemas.syncAllIndexes = real; }
    const left = await root(async (c) => [(await c.db('state_tenant_delta').listCollections().toArray()).length, (await c.db('state_tenant_delta').command({ usersInfo: 1 })).users.length]);
    assert.deepEqual(left, [0, 0]);
    await provisionTenantDatabase(d); // and it can be created again
  });

  await t.test('superadmin reads every tenant and the registry, and does not see other applications', async () => {
    const c = new MongoClient(at('saga_superadmin:superadmin-pass', 'admin')); await c.connect();
    const { databases } = await c.db().admin().listDatabases();
    assert.deepEqual(databases.map((d) => d.name).sort(), ['saga-super-admin', 'state_tenant_alpha', 'state_tenant_beta', 'state_tenant_delta']);
    assert.ok(databases.every((d) => d.sizeOnDisk > 0), 'with their sizes, which the backup screen needs');
    assert.equal(await c.db('state_tenant_alpha').collection('users').countDocuments(), 1);
    await assert.rejects(c.db('state_tenant_alpha').collection('users').deleteMany({}), refused);
    await assert.rejects(c.db('clone_app').collection('voters').findOne(), refused);
    await c.close();
  });

  await t.test('databases of other applications are out of reach, even with a wrong tenant record', async () => {
    const wrong = await make('omega');
    await Tenant.updateOne({ id: wrong.id }, { $set: { db_name: 'clone_app' } });
    const bad = { ...wrong, db_name: 'clone_app' };
    await assert.rejects(provisionTenantDatabase(bad), /not a tenant database/);
    await assert.rejects(dbUsers.ensureTenantLogin(bad, 'clone_app'), /not a tenant database/);
    await assert.rejects(dbUsers.removeTenantDatabase(bad, 'clone_app', { dropData: true }), /not a tenant database/);
    await assert.rejects(openTenant(bad), /not a tenant database/);
    assert.equal(await root((c) => c.db('clone_app').collection('voters').countDocuments()), 1);
  });

  await t.test('system databases and databases of others cannot be given to a tenant', async () => {
    await assert.rejects(dbUsers.ensureTenantLogin({ id: 'z', slug: 'z' }, 'saga-super-admin'), /not a tenant database/);
    await assert.rejects(dbUsers.ensureTenantLogin({ id: 'z', slug: 'z' }, 'state_tenant_alpha'), /linked elsewhere/);
    await assert.rejects(dbUsers.removeTenantDatabase(a, 'admin', { dropData: true }), /not a tenant database/);
    await assert.rejects(dbUsers.removeTenantDatabase(a, 'state_tenant_beta', { dropData: true }), /another tenant/);
  });

  await t.test('superadmin: details without a password, a Compass address on request, and deletion', async () => {
    process.env.SUPER_ADMIN_SERVICE_KEY = 'service-key';
    const app = require('express')();
    app.use(require('express').json());
    app.use('/api/super-admin', require('../../src/routes/superAdminRoutes'));
    const http = app.listen(0); t.after(() => http.close());
    const call = async (method, url, key = 'service-key') => {
      const r = await fetch(`http://127.0.0.1:${http.address().port}/api/super-admin/tenants/${url}`, { method, headers: { 'x-service-key': key, 'x-super-admin': 'boss@example.com' } });
      return { status: r.status, body: await r.json() };
    };
    assert.equal((await call('GET', `${a.id}/database`, 'wrong')).status, 403);
    const info = (await call('GET', `${a.id}/database`)).body.database;
    assert.deepEqual([info.db_name, info.username, info.reachable], ['state_tenant_alpha', 'alpha_app', true]);
    assert.ok(!JSON.stringify(info).includes('enc:v1'));
    const { connection_string: compass } = (await call('POST', `${a.id}/database/connection-string`)).body;
    const c = new MongoClient(compass); await c.connect();
    assert.equal(await c.db('state_tenant_alpha').collection('users').countDocuments(), 1);
    await c.close();
    assert.equal((await call('POST', `${a.id}/database/rotate-password`)).status, 200);
    await assert.rejects(new MongoClient(compass).connect(), /Authentication failed/);
    const { history } = (await call('GET', `${a.id}/database`)).body.database;
    assert.deepEqual(history.map((h) => [h.by, h.action]), [['boss@example.com', 'password changed'], ['boss@example.com', 'connection string shown']]);

    // Deleted with its data kept: the login goes, the data stays.
    assert.equal((await call('DELETE', b.id)).status, 200);
    assert.deepEqual(await root(async (r) => [(await r.db('state_tenant_beta').command({ usersInfo: 1 })).users.length, await r.db('state_tenant_beta').collection('users').countDocuments()]), [0, 1]);
    // Deleted and purged: both go.
    assert.equal((await call('DELETE', `${a.id}?purge=true`)).status, 200);
    assert.deepEqual(await root(async (r) => [(await r.db('state_tenant_alpha').command({ usersInfo: 1 })).users.length, (await r.db('state_tenant_alpha').listCollections().toArray()).length]), [0, 0]);
    assert.equal(await Credential.countDocuments({ tenant_id: { $in: [a.id, b.id] } }), 0);
    const reads = (await root((r) => r.db('admin').command({ usersInfo: 'saga_superadmin' }))).users[0].roles.map((x) => x.db).sort();
    assert.deepEqual(reads, ['saga-super-admin', 'state_tenant_beta', 'state_tenant_delta']);
    assert.equal(await root((r) => r.db('clone_app').collection('voters').countDocuments()), 1);
  });
});
