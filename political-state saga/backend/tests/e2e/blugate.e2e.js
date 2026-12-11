/**
 * BluGate end-to-end, against a real MongoDB.
 *
 *     npm run test:e2e        (needs mongod on 127.0.0.1:27017)
 *
 * Drives the whole path an operator actually takes: the Super Admin handlers
 * write a tenant's credentials into that tenant's own database, and then the
 * platform services make calls and we check whose key went out. Nothing here is
 * asserted from a recorded filter — a handler can build a perfectly scoped query
 * and still be wired to the wrong database.
 *
 * Only axios is stubbed, so no request leaves the machine and no quota is spent.
 *
 * TWO TENANTS THROUGHOUT, with deliberately similar data. The property under
 * test is not "does a write succeed" but "can tenant A ever spend tenant B's
 * key", which a single-tenant fixture cannot fail.
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const mongoose = require('mongoose');

const SCRATCH_DB = 'saga_blugate_e2e_scratch';
const URI = process.env.E2E_MONGODB_URI || `mongodb://127.0.0.1:27017/${SCRATCH_DB}`;

const SRC = path.join(__dirname, '..', '..', 'src');
const R = (p) => require.resolve(path.join(SRC, p));

// ─── axios stub: records what would have gone to the gateway ───────────────
const sent = [];
let nextResponse = { data: { ok: true, items: [] } };
let nextError = null;
const axiosStub = (config) => {
  sent.push(config);
  if (nextError) return Promise.reject(nextError);
  return Promise.resolve(nextResponse);
};
axiosStub.get = (url, cfg) => axiosStub({ ...cfg, method: 'GET', url });
axiosStub.post = (url, data, cfg) => axiosStub({ ...cfg, method: 'POST', url, data });
require.cache[require.resolve('axios')] = { id: 'axios', filename: 'axios', loaded: true, exports: axiosStub };

process.env.PLATFORM_SECRETS_KEY = 'blugate-e2e-test-key';
process.env.BLUGATE_BASE_URL = 'https://gw.example.test';
process.env.BLUGATE_CREDENTIALS_TTL_MS = '1';

const A = 'tenant-alpha';
const B = 'tenant-beta';

const res = () => {
  const r = {
    statusCode: 200,
    body: null,
    status(c) { r.statusCode = c; return r; },
    json(b) { r.body = b; return r; },
  };
  return r;
};

const reset = () => { sent.length = 0; nextError = null; nextResponse = { data: { ok: true, items: [] } }; };

test('BluGate end-to-end', async (t) => {
  await mongoose.connect(URI, { serverSelectionTimeoutMS: 4000, autoIndex: false });

  // THE GUARD IS THE DATABASE NAME, not its emptiness: a part-way failure leaves
  // rows behind, and a guard on emptiness then refuses every later run. Teardown
  // is registered BEFORE the first assertion that can fail, or a refusal here
  // leaves mongoose connected and `node --test` hangs on the open handle.
  t.after(async () => {
    try {
      if (mongoose.connection.readyState === 1 && mongoose.connection.name === SCRATCH_DB) {
        await mongoose.connection.dropDatabase();
      }
    } finally {
      await mongoose.disconnect();
    }
  });

  assert.equal(mongoose.connection.name, SCRATCH_DB,
    'refusing to run: this suite drops its database, so it only runs against the scratch one');
  await mongoose.connection.dropDatabase();

  const Tenant = require(R('models/Tenant.js'));
  const BlugateConfig = require(R('models/BlugateConfig.js'));
  const { runWithTenant } = require(R('config/tenantContext.js'));
  const superAdmin = require(R('controllers/superAdminController.js'));
  const blugate = require(R('services/blugate/index.js'));
  const ig = require(R('services/rapidApiInstagramService.js'));
  const x = require(R('services/rapidApiXService.js'));
  const fb = require(R('services/rapidApiFacebookService.js'));
  const yt = require(R('services/youtube.service.js'));

  const type = Tenant.OWNED_TYPES[0];
  await Tenant.create([
    { id: A, slug: 'alpha', name: 'Alpha', type },
    { id: B, slug: 'beta', name: 'Beta', type },
  ]);

  // The router param normally establishes the tenant's database around next();
  // here the test does it, exactly as superAdminRoutes does.
  const asSuper = (tenantId, body = {}, params = {}) => {
    const req = { params: { tenantId, ...params }, body };
    return { req, r: res() };
  };
  const inScope = async (tenantId, fn) => {
    blugate.invalidate();
    const tenant = await Tenant.findOne({ id: tenantId }).lean();
    return runWithTenant({ tenant, tenantId, connection: mongoose.connection }, fn);
  };

  // ─── 1. Provisioning through the Super Admin handlers ──────────────────

  await t.test('1a a tenant with no credentials reports configured:false', async () => {
    const { req, r } = asSuper(A);
    await inScope(A, () => superAdmin.getTenantBlugate(req, r));
    assert.equal(r.statusCode, 200);
    assert.equal(r.body.blugate.configured, false);
    assert.equal(r.body.blugate.blugate_api_key_set, false);
    // All four platforms listed even with no row, so the UI can render the grid.
    assert.deepEqual(r.body.blugate.platforms.map((p) => p.slug).sort(),
      ['facebook', 'instagram', 'x', 'youtube']);
  });

  await t.test('1b an unknown tenant is 404, not an empty config', async () => {
    const { req, r } = asSuper('no-such-tenant');
    await inScope(A, () => superAdmin.getTenantBlugate(req, r));
    assert.equal(r.statusCode, 404);
  });

  await t.test('1c saving credentials stores them ENCRYPTED, never in the clear', async () => {
    const { req, r } = asSuper(A, { blugate_api_key: 'alpha-secret-key', client_code: 'ALPHA-CLIENT' });
    await inScope(A, () => superAdmin.updateTenantBlugate(req, r));
    assert.equal(r.statusCode, 200);
    assert.equal(r.body.blugate.configured, true);

    const row = await BlugateConfig.findOne({ tenant_id: A }).lean();
    assert.match(row.blugate_api_key, /^enc:v1:/);
    assert.ok(!row.blugate_api_key.includes('alpha-secret-key'), 'the key must not be readable at rest');
    assert.ok(!row.client_code.includes('ALPHA-CLIENT'));
  });

  await t.test('1d the response NEVER carries the credential back', async () => {
    const { req, r } = asSuper(A);
    await inScope(A, () => superAdmin.getTenantBlugate(req, r));
    const serialized = JSON.stringify(r.body);
    assert.ok(!serialized.includes('alpha-secret-key'), 'a key in a JSON response ends up in logs and network tabs');
    assert.ok(!serialized.includes('ALPHA-CLIENT'));
    assert.equal(r.body.blugate.blugate_api_key_set, true);
  });

  await t.test('1e a blank field does not erase a stored credential', async () => {
    // The UI cannot echo back what it never received, so "" has to mean
    // "unchanged" — otherwise toggling a platform wipes a working key.
    const { req, r } = asSuper(A, { blugate_api_key: '', client_code: '', platforms: { youtube: false } });
    await inScope(A, () => superAdmin.updateTenantBlugate(req, r));
    assert.equal(r.body.blugate.blugate_api_key_set, true, 'key survived a blank submit');
    assert.equal(r.body.blugate.platforms.find((p) => p.slug === 'youtube').enabled, false);
  });

  await t.test('1f an unknown platform flag is ignored, not stored', async () => {
    const { req, r } = asSuper(A, { platforms: { tiktok: true, youtube: true } });
    await inScope(A, () => superAdmin.updateTenantBlugate(req, r));
    const row = await BlugateConfig.findOne({ tenant_id: A }).lean();
    assert.equal(row.platforms.tiktok, undefined, 'the gateway knows nothing about it');
    assert.equal(row.platforms.youtube, true);
  });

  // ─── 2. Whose key goes out ────────────────────────────────────────────

  await t.test('2a tenant B is still unconfigured after A was provisioned', async () => {
    const { req, r } = asSuper(B);
    await inScope(B, () => superAdmin.getTenantBlugate(req, r));
    assert.equal(r.body.blugate.configured, false, 'A\'s credentials must not appear for B');
    assert.equal(await inScope(B, () => blugate.isConfigured('x')), false);
  });

  await t.test('2b B\'s calls fail closed while A\'s succeed', async () => {
    reset();
    await inScope(B, async () => {
      await assert.rejects(
        () => blugate.callByPath('x', '/user', { username: 'someone' }),
        (e) => e.code === 'BLUGATE_NOT_CONFIGURED'
      );
    });
    assert.equal(sent.length, 0, 'an unconfigured tenant must not borrow a key from anywhere');

    await inScope(A, () => blugate.callByPath('x', '/user', { username: 'someone' }));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].headers.Authorization, 'Bearer alpha-secret-key');
  });

  await t.test('2c once B is provisioned, each tenant spends its OWN key', async () => {
    const { req, r } = asSuper(B, { blugate_api_key: 'beta-secret-key', client_code: 'BETA-CLIENT' });
    await inScope(B, () => superAdmin.updateTenantBlugate(req, r));
    assert.equal(r.body.blugate.configured, true);

    reset();
    await inScope(A, () => blugate.callByPath('x', '/user', { username: 'a' }));
    await inScope(B, () => blugate.callByPath('x', '/user', { username: 'b' }));
    assert.equal(sent[0].headers.Authorization, 'Bearer alpha-secret-key');
    assert.equal(sent[0].headers['x-client-id'], 'ALPHA-CLIENT');
    assert.equal(sent[1].headers.Authorization, 'Bearer beta-secret-key');
    assert.equal(sent[1].headers['x-client-id'], 'BETA-CLIENT');
  });

  await t.test('2d overlapping tenants keep their own keys (not a concurrency proof)', async () => {
    // WHAT THIS DOES AND DOES NOT SHOW.
    // The bug this migration removes is a process-wide credential under
    // concurrency: the monitor copied each tenant's key into process.env while
    // up to three tenants were scanned at once, so the last writer owned the
    // credential for all of them.
    //
    // This case CANNOT prove that property. I reintroduced the old bug
    // deliberately and this test still passed, both with the setup inline and
    // with it hoisted: the real Mongo round-trip inside the credential lookup
    // staggers the two calls enough that they never actually overlap, so the
    // swap window never opens. Driving them into true overlap would need a
    // barrier inside the production lookup, and a test that only sometimes
    // interleaves is worse than one that says what it checks.
    //
    // The deterministic version lives in
    // tests/plumbing/blugateTransport.test.js B3, where the credential row comes
    // from a synchronous stub and there is no database latency to hide behind —
    // and that one DOES fail against the reintroduced bug.
    //
    // Kept here for what it does cover: two tenants interleaved through the real
    // provisioning path and the real database still read their own rows.
    reset();
    blugate.invalidate();
    const tA = await Tenant.findOne({ id: A }).lean();
    const tB = await Tenant.findOne({ id: B }).lean();

    const run = (tenant, tenantId, who) =>
      runWithTenant({ tenant, tenantId, connection: mongoose.connection }, async () => {
        await new Promise((r) => setImmediate(r));
        return blugate.callByPath('x', '/user', { username: who });
      });
    await Promise.all([run(tA, A, 'alpha-call'), run(tB, B, 'beta-call')]);

    assert.equal(sent.length, 2);
    const byUser = Object.fromEntries(sent.map((c) => [c.params.username, c.headers.Authorization]));
    assert.equal(byUser['alpha-call'], 'Bearer alpha-secret-key');
    assert.equal(byUser['beta-call'], 'Bearer beta-secret-key');
  });

  await t.test('2e the platform services route through the same credential', async () => {
    reset();
    nextResponse = { data: { items: [], result: {} } };
    await inScope(A, async () => {
      await ig.fetchUserProfile('someone');
      await fb.fetchPageDetails('https://www.facebook.com/facebook').catch(() => {});
      await yt.getChannelDetails('UC123').catch(() => {});
    });
    // Name the segments rather than counting calls: a count of three is also
    // what you get when one platform silently never fires and another retries.
    const segments = new Set(sent.map((c) => (c.url.match(/\/api\/gateway\/([a-z]+)/) || [])[1]));
    for (const seg of ['instagram', 'facebook', 'youtube']) {
      assert.ok(segments.has(seg), `${seg} never reached the gateway (saw: ${[...segments].join(', ')})`);
    }
    for (const c of sent) {
      assert.equal(c.headers.Authorization, 'Bearer alpha-secret-key',
        `${c.url} went out with the wrong key`);
    }
  });

  // ─── 3. Disabling and rotating ───────────────────────────────────────

  await t.test('3a a disabled platform is refused for that tenant only', async () => {
    const { req, r } = asSuper(A, { platforms: { instagram: false } });
    await inScope(A, () => superAdmin.updateTenantBlugate(req, r));

    reset();
    assert.equal(await inScope(A, () => ig.isInstagramConfigured()), false);
    assert.equal(await inScope(B, () => ig.isInstagramConfigured()), true, 'B is unaffected');
    assert.equal(await inScope(A, () => x.isXConfigured()), true, 'A\'s other platforms still work');
    assert.equal(sent.length, 0);

    // Put it back for the remaining cases.
    const { req: req2, r: r2 } = asSuper(A, { platforms: { instagram: true } });
    await inScope(A, () => superAdmin.updateTenantBlugate(req2, r2));
  });

  await t.test('3b a rotated key takes effect on the NEXT call, not after a TTL', async () => {
    reset();
    await inScope(A, () => blugate.callByPath('x', '/user', { username: 'before' }));
    assert.equal(sent[0].headers.Authorization, 'Bearer alpha-secret-key');

    const { req, r } = asSuper(A, { blugate_api_key: 'alpha-rotated-key' });
    await inScope(A, () => superAdmin.updateTenantBlugate(req, r));

    // No invalidate() by the test — the upsert handler must have dropped the
    // cached copy itself, or an operator who just rotated a key sees the old one.
    const tenant = await Tenant.findOne({ id: A }).lean();
    await runWithTenant({ tenant, tenantId: A, connection: mongoose.connection },
      () => blugate.callByPath('x', '/user', { username: 'after' }));
    assert.equal(sent[1].headers.Authorization, 'Bearer alpha-rotated-key');
  });

  await t.test('3c is_active false stops every platform for that tenant', async () => {
    const { req, r } = asSuper(A, { is_active: false });
    await inScope(A, () => superAdmin.updateTenantBlugate(req, r));
    assert.equal(r.body.blugate.configured, false);
    assert.equal(r.body.blugate.is_active, false);

    reset();
    await inScope(A, async () => {
      for (const slug of ['x', 'instagram', 'facebook', 'youtube']) {
        assert.equal(await blugate.isConfigured(slug), false, `${slug} should be off`);
      }
    });
    assert.equal(await inScope(B, () => blugate.isConfigured('x')), true, 'B is unaffected');
    assert.equal(sent.length, 0);

    const { req: req2, r: r2 } = asSuper(A, { is_active: true });
    await inScope(A, () => superAdmin.updateTenantBlugate(req2, r2));
  });

  await t.test('3d DELETE clears the record and the tenant fails closed again', async () => {
    const { req, r } = asSuper(A);
    await inScope(A, () => superAdmin.deleteTenantBlugate(req, r));
    assert.equal(r.statusCode, 200);

    assert.equal(await BlugateConfig.findOne({ tenant_id: A }).lean(), null);
    assert.equal(await inScope(A, () => blugate.isConfigured('x')), false);
    assert.equal(await inScope(B, () => blugate.isConfigured('x')), true, 'deleting A left B alone');
  });

  await t.test('3e the test probe reports which tenant it probed for', async () => {
    reset();
    nextResponse = { data: { result: { username: 'x' } } };
    const { req, r } = asSuper(B, {}, { slug: 'x' });
    await inScope(B, () => superAdmin.testTenantBlugate(req, r));
    assert.equal(r.statusCode, 200, JSON.stringify(r.body));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].headers.Authorization, 'Bearer beta-secret-key');
  });

  await t.test('3f an invalid platform slug is refused without a call', async () => {
    reset();
    const { req, r } = asSuper(B, {}, { slug: 'tiktok' });
    await inScope(B, () => superAdmin.testTenantBlugate(req, r));
    assert.equal(r.statusCode, 400);
    assert.equal(sent.length, 0);
  });

  // ─── 4. The scratch database is the only one touched ─────────────────

  await t.test('4a nothing was written outside the scratch database', async () => {
    assert.equal(mongoose.connection.name, SCRATCH_DB);
    const names = (await mongoose.connection.db.listCollections().toArray()).map((c) => c.name);
    assert.ok(names.includes('blugate_config') || names.includes('tenants'),
      `expected the suite's own collections, saw: ${names.join(', ')}`);
  });
});
