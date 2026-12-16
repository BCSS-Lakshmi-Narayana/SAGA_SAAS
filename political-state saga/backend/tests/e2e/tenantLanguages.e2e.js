/**
 * Per-client monitoring languages end-to-end, against a real MongoDB.
 *
 *     npm run test:e2e        (needs mongod on 127.0.0.1:27017)
 *
 * TWO TENANTS WITH DIFFERENT LANGUAGES, which is the whole point: Punjab monitors
 * Punjabi and English, Andhra monitors Telugu and English. A single-tenant fixture
 * cannot fail the assertion that matters — that one client's list never reaches
 * the other, and that a keyword legal in one is refused in the other.
 *
 * The plumbing suite stubs the Tenant model, so it can show the resolver READS the
 * right path; only real documents can show it reads the right tenant's.
 *
 * Both tenants share ONE database here, separated only by `tenant_id`. Production
 * uses per-tenant databases, where the connection would isolate them even if a
 * filter were missing, so this is the stricter arrangement.
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const mongoose = require('mongoose');

const SCRATCH_DB = 'saga_tenantlanguages_e2e_scratch';
const URI = process.env.E2E_MONGODB_URI || `mongodb://127.0.0.1:27017/${SCRATCH_DB}`;

const SRC = path.join(__dirname, '..', '..', 'src');
const R = (p) => require.resolve(path.join(SRC, p));

const PUNJAB = 'tenant-punjab';
const ANDHRA = 'tenant-andhra';

const res = () => {
  const r = {
    statusCode: 200,
    body: null,
    status(c) { r.statusCode = c; return r; },
    json(b) { r.body = b; return r; },
  };
  return r;
};

const handlerFor = (router, method, routePath) => {
  const layer = router.stack.find((l) => l.route
    && l.route.path === routePath
    && l.route.methods[method.toLowerCase()]);
  assert.ok(layer, `no ${method} ${routePath} route is mounted`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
};

const adminReq = (tenantId, extra = {}) => ({
  user: { id: 'u-admin', email: 'admin@test', role: 'admin' },
  baseRole: 'admin',
  tenantId,
  tenant: { id: tenantId },
  query: {}, params: {}, body: {},
  ...extra,
});

const call = async (handler, req) => {
  const r = res();
  await handler(req, r);
  return r;
};

test('monitoring languages end-to-end', async (t) => {
  await mongoose.connect(URI, { serverSelectionTimeoutMS: 4000, autoIndex: false });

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

  const { runWithTenant } = require(R('config/tenantContext.js'));
  const Tenant = require(R('models/Tenant.js'));
  const Keyword = require(R('models/Keyword.js'));
  const Event = require(R('models/Event.js'));
  const langService = require(R('services/tenantLanguageService.js'));
  const langRouter = require(R('routes/languageRoutes.js'));
  const keywordRouter = require(R('routes/keywordRoutes.js'));
  const eventRouter = require(R('routes/eventRoutes.js'));

  const asTenant = (id, fn) => runWithTenant(
    { tenant: { id }, tenantId: id, connection: mongoose.connection }, fn,
  );

  const listLanguages = handlerFor(langRouter, 'get', '/');
  const createKeyword = handlerFor(keywordRouter, 'post', '/');
  const createEvent = handlerFor(eventRouter, 'post', '/');

  /* ───────────────────────────── fixtures ──────────────────────────────── */

  await Tenant.create([
    {
      id: PUNJAB, name: 'Punjab Party', slug: 'punjab', type: 'state', status: 'active',
      state_config: { party_name: 'Punjab Party', state: 'Punjab', state_slug: 'punjab', monitoring_languages: ['pa', 'en'] },
    },
    {
      id: ANDHRA, name: 'Andhra Party', slug: 'andhra', type: 'state', status: 'active',
      state_config: { party_name: 'Andhra Party', state: 'Andhra Pradesh', state_slug: 'andhra-pradesh', monitoring_languages: ['te', 'en'] },
    },
  ]);
  langService.invalidateTenantLanguages();

  /* ───────────────────────── 1. the resolver ───────────────────────────── */

  await t.test('1 each client resolves to its OWN list', async () => {
    const punjab = await langService.resolveTenantLanguages(PUNJAB);
    const andhra = await langService.resolveTenantLanguages(ANDHRA);
    assert.deepStrictEqual(punjab.codes, ['pa', 'en']);
    assert.deepStrictEqual(andhra.codes, ['te', 'en']);
    assert.ok(!punjab.codes.includes('te'), "Andhra's language must not reach Punjab");
    assert.ok(!andhra.codes.includes('pa'), "Punjab's language must not reach Andhra");
    assert.strictEqual(punjab.configured, true);
  });

  await t.test('2 a tenant that does not exist falls back, and says it is not configured', async () => {
    const got = await langService.resolveTenantLanguages('tenant-nobody');
    assert.deepStrictEqual(got.codes, ['en']);
    assert.strictEqual(got.configured, false, 'the fallback must never present itself as the client\'s own list');
  });

  /* ─────────────────────── 3. the read endpoint ────────────────────────── */

  await t.test('3 GET /api/languages serves each client its own list', async () => {
    const punjab = await asTenant(PUNJAB, () => call(listLanguages, adminReq(PUNJAB)));
    assert.strictEqual(punjab.statusCode, 200);
    assert.deepStrictEqual(punjab.body.codes, ['pa', 'en']);
    assert.strictEqual(punjab.body.languages[0].label, 'Punjabi');

    const andhra = await asTenant(ANDHRA, () => call(listLanguages, adminReq(ANDHRA)));
    assert.deepStrictEqual(andhra.body.codes, ['te', 'en']);
    assert.ok(!JSON.stringify(andhra.body).includes('Punjabi'));
  });

  /* ─────────────────── 4. keywords, both directions ────────────────────── */

  await t.test('4a a Punjabi keyword is accepted in Punjab', async () => {
    const r = await asTenant(PUNJAB, () => call(createKeyword, adminReq(PUNJAB, {
      body: { keyword: 'ਵੋਟ', category: 'other', language: 'pa' },
    })));
    assert.strictEqual(r.statusCode, 201, JSON.stringify(r.body));
    const stored = await asTenant(PUNJAB, () => Keyword.findOne({ tenant_id: PUNJAB, keyword: 'ਵੋਟ' }).lean());
    assert.strictEqual(stored.language, 'pa');
  });

  await t.test('4b the SAME keyword language is refused in Andhra', async () => {
    const r = await asTenant(ANDHRA, () => call(createKeyword, adminReq(ANDHRA, {
      body: { keyword: 'ਵੋਟ', category: 'other', language: 'pa' },
    })));
    assert.strictEqual(r.statusCode, 400);
    assert.match(r.body.message, /Super Admin/);
    const leaked = await asTenant(ANDHRA, () => Keyword.countDocuments({ tenant_id: ANDHRA, language: 'pa' }));
    assert.strictEqual(leaked, 0, 'a refused write must not land');
  });

  await t.test('4c a Telugu keyword is accepted in Andhra and refused in Punjab', async () => {
    const ok = await asTenant(ANDHRA, () => call(createKeyword, adminReq(ANDHRA, {
      body: { keyword: 'ఓటు', category: 'other', language: 'te' },
    })));
    assert.strictEqual(ok.statusCode, 201, JSON.stringify(ok.body));

    const no = await asTenant(PUNJAB, () => call(createKeyword, adminReq(PUNJAB, {
      body: { keyword: 'ఓటు', category: 'other', language: 'te' },
    })));
    assert.strictEqual(no.statusCode, 400);
  });

  await t.test('4d the model no longer enforces a list of its own', async () => {
    // The enum used to reject anything outside fourteen codes, which is why the
    // check moved to the controller. If the enum comes back, a client configured
    // for a language it does not cover silently loses every write.
    const direct = await asTenant(PUNJAB, () => Keyword.create({
      tenant_id: PUNJAB, keyword: 'ਸਭਾ', category: 'other', language: 'pa',
    }));
    assert.strictEqual(direct.language, 'pa');
  });

  /* ──────────────────────── 5. event keywords ──────────────────────────── */

  await t.test('5a Punjab can post keywords_pa', async () => {
    const r = await asTenant(PUNJAB, () => call(createEvent, adminReq(PUNJAB, {
      body: { name: 'Punjab rally', keywords_pa: 'ਰੈਲੀ, ਵੋਟ' },
    })));
    assert.strictEqual(r.statusCode, 201, JSON.stringify(r.body));
    const stored = await asTenant(PUNJAB, () => Event.findOne({ tenant_id: PUNJAB, name: 'Punjab rally' }).lean());
    assert.deepStrictEqual(
      stored.keywords.map((k) => [k.keyword, k.language]),
      [['ਰੈਲੀ', 'pa'], ['ਵੋਟ', 'pa']],
    );
  });

  await t.test('5b the same payload is refused in Andhra, and nothing is written', async () => {
    const r = await asTenant(ANDHRA, () => call(createEvent, adminReq(ANDHRA, {
      body: { name: 'Andhra rally', keywords_pa: 'ਰੈਲੀ' },
    })));
    assert.strictEqual(r.statusCode, 400);
    assert.match(r.body.message, /pa/);
    const count = await asTenant(ANDHRA, () => Event.countDocuments({ tenant_id: ANDHRA, name: 'Andhra rally' }));
    assert.strictEqual(count, 0, 'a reported bucket must not be a partial save');
  });

  await t.test('5c an event stored in one client is invisible to the other', async () => {
    const mine = await asTenant(PUNJAB, () => Event.countDocuments({ tenant_id: PUNJAB, name: 'Punjab rally' }));
    const theirs = await asTenant(ANDHRA, () => Event.countDocuments({ tenant_id: ANDHRA, name: 'Punjab rally' }));
    assert.strictEqual(mine, 1);
    assert.strictEqual(theirs, 0);
  });

  /* ─────────────── 6. a config change takes effect at once ─────────────── */

  await t.test('6 adding a language to a client makes its keywords writable', async () => {
    const before = await asTenant(ANDHRA, () => call(createKeyword, adminReq(ANDHRA, {
      body: { keyword: 'सभा', category: 'other', language: 'hi' },
    })));
    assert.strictEqual(before.statusCode, 400, 'Hindi is not configured for Andhra yet');

    await Tenant.updateOne({ id: ANDHRA }, { $set: { 'state_config.monitoring_languages': ['te', 'en', 'hi'] } });
    // Exactly what superAdminController.updateTenant now calls. Without it the old
    // list stays live until the TTL happens to expire.
    langService.invalidateTenantLanguages(ANDHRA);

    const after = await asTenant(ANDHRA, () => call(createKeyword, adminReq(ANDHRA, {
      body: { keyword: 'सभा', category: 'other', language: 'hi' },
    })));
    assert.strictEqual(after.statusCode, 201, JSON.stringify(after.body));

    // And the change did not reach the other client.
    const punjab = await langService.resolveTenantLanguages(PUNJAB);
    assert.deepStrictEqual(punjab.codes, ['pa', 'en']);
  });
});
