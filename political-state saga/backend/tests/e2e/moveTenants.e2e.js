/**
 * moveTenants.e2e.js — the move to the new server copies everything, gives each tenant its
 * own login, and leaves the old server as it was. Two private MongoDB servers, both local.
 *
 *   node --test tests/e2e/moveTenants.e2e.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { promisify } = require('util');
const execFile = promisify(require('child_process').execFile);
const { mongod, startMongod, uri, createLogins, appEnv } = require('./mongodHarness');

test('moving the existing tenants', { skip: mongod ? false : 'mongod is not installed' }, async (t) => {
  const [old, fresh] = await Promise.all([startMongod(), startMongod(['--auth'])]);
  t.after(() => Promise.all([old.stop(), fresh.stop()]));
  const { MongoClient, Long, Double, Decimal128 } = require('mongoose').mongo;
  await createLogins(MongoClient, fresh.port);
  const source = new MongoClient(`mongodb://127.0.0.1:${old.port}/`); await source.connect();
  const target = new MongoClient(uri(fresh.port, 'root:root-pass', 'admin')); await target.connect();
  t.after(() => Promise.all([source.close(), target.close()]));

  const special = { _id: 'special', big: Long.fromString('9007199254740993'), dec: Decimal128.fromString('1.50'), whole: new Double(2), at: new Date(1798000000000), text: 'ਪੰਜਾਬ తెలుగు', nested: { list: [1, 2.5, null] } };
  await source.db('saga-super-admin').collection('tenants').insertMany(['jsp', 'bjp', 'empty'].map((slug) => ({ id: `id-${slug}`, slug, name: slug, type: 'state', status: 'active', db_name: `state_tenant_${slug}` })));
  await source.db('saga-super-admin').collection('superadmins').insertOne({ email: 'boss@example.com' });
  await source.db('state_tenant_jsp').collection('grievances').insertMany(Array.from({ length: 1203 }, (_, i) => ({ id: `g${i}`, tweet_id: `t${i}`, tenant_id: 'id-jsp', complaint_code: `c${i}` })));
  await source.db('state_tenant_jsp').collection('odd_things').insertOne(special);
  await source.db('state_tenant_bjp').collection('grievances').insertOne({ id: 'b1', tweet_id: 'b1', tenant_id: 'id-bjp', complaint_code: 'b1' });

  const env = { ...process.env, ...appEnv(fresh.port), SOURCE_MONGODB_URI: `mongodb://127.0.0.1:${old.port}/`, TARGET_ADMIN_URI: uri(fresh.port, 'root:root-pass', 'admin') };
  const run = async (args = [], over = {}) => {
    try { const r = await execFile(process.execPath, [path.resolve(__dirname, '../../src/scripts/move-tenants-to-own-server.js'), ...args], { env: { ...env, ...over } }); return { code: 0, out: r.stdout + r.stderr }; } catch (e) { return { code: e.code, out: `${e.stdout}${e.stderr}` }; }
  };
  const dbs = async () => (await target.db().admin().listDatabases({ nameOnly: true })).databases.map((d) => d.name).filter((n) => /tenant/.test(n));

  await t.test('a dry run writes nothing', async () => {
    const r = await run();
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Would move 2 tenant/);
    assert.deepEqual(await dbs(), []);
  });
  await t.test('everything arrives, value types included, and each tenant has its login', async () => {
    const r = await run(['--apply']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Done\. 2 tenant\(s\) moved/);
    assert.deepEqual((await dbs()).sort(), ['state_tenant_bjp', 'state_tenant_jsp']);
    assert.equal(await target.db('state_tenant_jsp').collection('grievances').countDocuments(), 1203);
    const raw = { promoteValues: false, promoteLongs: false };
    assert.deepEqual(await target.db('state_tenant_jsp').collection('odd_things').findOne({}, raw), await source.db('state_tenant_jsp').collection('odd_things').findOne({}, raw));
    assert.equal(await target.db('saga-super-admin').collection('superadmins').countDocuments(), 1);
    for (const slug of ['jsp', 'bjp']) {
      const { users } = await target.db(`state_tenant_${slug}`).command({ usersInfo: 1 });
      assert.deepEqual(users.map((u) => [u.user, u.roles.length, u.roles[0].db]), [[`${slug}_app`, 1, `state_tenant_${slug}`]]);
    }
    assert.ok((await target.db('state_tenant_jsp').collection('grievances').indexes()).length > 1, 'indexes are built');
    assert.ok(!/root-pass|provisioner-pass|[0-9a-f]{64}/.test(r.out), 'no password is printed');
  });
  await t.test('running it again copies nothing twice, and differing data stops it', async () => {
    const again = await run(['--apply']);
    assert.equal(again.code, 0, again.out);
    assert.equal(await target.db('state_tenant_jsp').collection('grievances').countDocuments(), 1203);
    await target.db('state_tenant_bjp').collection('grievances').insertOne({ id: 'later', tweet_id: 'later', complaint_code: 'l' });
    const stop = await run(['--apply']);
    assert.equal(stop.code, 1);
    assert.match(stop.out, /already holds 2 of 1/);
  });
  await t.test('it refuses to copy a server onto itself, and the old server is unchanged', async () => {
    assert.match((await run([], { SOURCE_MONGODB_URI: env.TARGET_ADMIN_URI })).out, /same server/);
    assert.equal(await source.db('state_tenant_jsp').collection('grievances').countDocuments(), 1203);
    assert.deepEqual((await source.db('state_tenant_jsp').listCollections().toArray()).map((c) => c.name).sort(), ['grievances', 'odd_things']);
  });
});
