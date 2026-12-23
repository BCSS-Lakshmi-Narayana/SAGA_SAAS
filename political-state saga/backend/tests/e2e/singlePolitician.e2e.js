/**
 * Single-politician (type 'political') tenant, end to end against a real MongoDB.
 *
 * Onboards a tenant through the real completeOnboarding handler and checks that
 * it comes out ready to run: its own state map, languages from its state,
 * keywords for social monitoring and news, a roster naming the leader as
 * principal with explicit camps, a stance engine and client profile that read
 * them, and branding served on the public endpoint without the private config.
 *
 * Synthetic people and parties (Asha Kestrel, Alpha Party "APX", "BPX"); the
 * state is real because the map library is.
 */
process.env.TENANT_DB_MODE = 'shared';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

const SCRATCH_DB = 'saga_sp_e2e_scratch';
const URI = process.env.E2E_MONGODB_URI || `mongodb://127.0.0.1:27017/${SCRATCH_DB}`;

const Tenant = require('../../src/models/Tenant');
const Keyword = require('../../src/models/Keyword');
const RssKeyword = require('../../src/models/RssKeyword');
const PoliticalEntity = require('../../src/models/PoliticalEntity');
const superCtrl = require('../../src/controllers/superAdminController');
const tenantCtrl = require('../../src/controllers/tenantController');
const { runWithTenant } = require('../../src/config/tenantContext');
const { forTenant } = require('../../src/config/tenantConnections');
const { getEngineFor, invalidate } = require('../../src/services/stance/tenantEngineContext');
const { buildClientContext } = require('../../src/services/clientProfile');
const { resolveTenantLanguages } = require('../../src/services/tenantLanguageService');

const call = (fn, req) => new Promise((resolve, reject) => {
  const res = {
    statusCode: 200,
    status(c) { this.statusCode = c; return this; },
    json(body) { resolve({ status: this.statusCode, body }); return this; },
  };
  Promise.resolve(fn(req, res)).catch(reject);
});

let CONNECTED = false;

test('single-politician tenant: onboarding → engine → public config', async (t) => {
  try {
    await mongoose.connect(URI, { serverSelectionTimeoutMS: 4000, autoIndex: false });
    CONNECTED = true;
  } catch (e) {
    t.diagnostic(`SKIPPED — no MongoDB at ${URI} (${e.message})`);
    return;
  }
  assert.equal(mongoose.connection.name, SCRATCH_DB,
    `REFUSING TO RUN against "${mongoose.connection.name}" — this suite only ever touches "${SCRATCH_DB}".`);
  await mongoose.connection.dropDatabase();
  t.after(async () => {
    if (!CONNECTED) return;
    if (mongoose.connection.name === SCRATCH_DB) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    CONNECTED = false;
  });

  const payload = {
    type: 'political',
    name: 'Kestrel Watch',
    app_name: 'Kestrel Watch',
    client_name: 'Kestrel Watch',
    client_email: 'admin@kestrel.example',
    password: 'not-a-real-password-1',
    subdomain: 'kestrel',
    political_config: {
      politician_name: 'Asha Kestrel',
      politician_aliases: ['Kestrel'],
      party_name: 'Alpha Party',
      party_aliases: ['APX'],
      opposition_parties: ['BPX'],
      client_in_power: false,
      constituency: '',
      state: 'Andhra Pradesh',
      state_slug: 'andhra-pradesh',
    },
    location_selection: { state_slug: 'andhra-pradesh', state: 'Andhra Pradesh' },
    state_slug: 'andhra-pradesh',
  };

  const onboard = await call(superCtrl.completeOnboarding, { body: payload });
  assert.equal(onboard.status, 200, `onboarding failed: ${JSON.stringify(onboard.body).slice(0, 300)}`);
  assert.equal(onboard.body.admin_credentials.password, undefined,
    'an admin-set password must not travel back in the response');

  const tenant = await Tenant.findOne({ slug: 'kestrel' }).lean();
  assert.ok(tenant, 'tenant saved');

  await t.test('SP1 tenant config: type, camps, office, languages', () => {
    assert.equal(tenant.type, 'political');
    const pc = tenant.political_config;
    assert.equal(pc.politician_name, 'Asha Kestrel');
    assert.equal(pc.client_in_power, false, 'an opposition leader is not left at the schema default (in power)');
    assert.deepEqual(pc.ally_party_codes, ['ALPHA PARTY', 'APX']);
    assert.deepEqual(pc.opposition_party_codes, ['BPX']);
    assert.deepEqual(pc.monitoring_languages, ['en', 'te'], 'English + the state language when none were picked');
    assert.equal(tenant.onboarding.wizard_data.password, undefined, 'no password at rest');
  });

  await t.test('SP2 a politician with no seat picked still gets the whole state map', () => {
    const lc = tenant.location_config || {};
    assert.equal(lc.state_slug, 'andhra-pradesh');
    assert.ok((lc.assembly_segments || []).length > 100, `statewide ACs, got ${(lc.assembly_segments || []).length}`);
    assert.equal(tenant.onboarding.location_set, true);
  });

  const ctx = { tenant, tenantId: tenant.id, connection: forTenant(tenant) };

  await t.test('SP3 keywords seeded for social monitoring and for news', async () => {
    const kws = await runWithTenant(ctx, () => Keyword.find({ tenant_id: tenant.id }).lean());
    assert.deepEqual(kws.map((k) => k.keyword).sort(), ['APX', 'Alpha Party', 'Asha Kestrel', 'Kestrel'].sort());
    assert.ok(kws.every((k) => k.is_party_wide && k.category === 'other'), 'valid category, shared by every user');
    const rss = await runWithTenant(ctx, () => RssKeyword.find({ tenant_id: tenant.id }).lean());
    assert.deepEqual(rss.map((k) => k.keyword).sort(), ['alpha party', 'apx', 'asha kestrel', 'kestrel']);
  });

  await t.test('SP4 roster: leader is the principal, camps explicit', async () => {
    const ents = await runWithTenant(ctx, () => PoliticalEntity.find({ tenant_id: tenant.id }).lean());
    const byName = Object.fromEntries(ents.map((e) => [e.canonical, e]));
    assert.equal(byName['Asha Kestrel'].type, 'person');
    assert.equal(byName['Asha Kestrel'].alignment, 'ally');
    assert.equal(byName['Asha Kestrel'].is_primary_target, true);
    assert.ok((byName['Asha Kestrel'].aliases || []).includes('Kestrel'));
    assert.equal(byName['Alpha Party'].alignment, 'ally');
    assert.equal(byName.BPX.alignment, 'opposition');
    assert.equal(ents.filter((e) => e.is_primary_target).length, 1, 'exactly one principal');
  });

  await t.test('SP5 the stance engine and client profile read the new tenant', async () => {
    invalidate(tenant.id);
    const engine = await runWithTenant(ctx, () => getEngineFor(tenant.id));
    assert.ok(engine.primaryTargetKey, 'engine has a principal');
    assert.equal(engine.clientInPower, false, 'engine.clientInPower');
    const profile = buildClientContext(tenant, engine);
    assert.equal(profile.client_in_power, false, 'the prompts are told the client is in opposition');
    assert.ok(JSON.stringify(profile.opposition).includes('BPX'), `opposition named, got ${JSON.stringify(profile.opposition)}`);
    assert.equal(profile.politician_name, 'Asha Kestrel');
  });

  await t.test('SP6 languages resolve from political_config', async () => {
    const langs = await runWithTenant(ctx, () => resolveTenantLanguages(tenant.id));
    const codes = (Array.isArray(langs) ? langs : (langs && langs.codes) || []).map(String);
    assert.ok(codes.includes('te') || JSON.stringify(langs).includes('te'), `te monitored, got ${JSON.stringify(langs)}`);
  });

  await t.test('SP7 public config: branding + identity, nothing private', async () => {
    const r = await call(tenantCtrl.getTenantConfig, { tenantId: tenant.id });
    assert.equal(r.status, 200);
    assert.equal(r.body.branding.app_name, 'Kestrel Watch');
    assert.equal(r.body.political_config.politician_name, 'Asha Kestrel');
    assert.equal(r.body.location_config, undefined, 'no location vocabulary before login');
    assert.equal(r.body.feature_flags, undefined);
    assert.equal(r.body.political_config.ai_context, undefined);
  });

  await t.test('SP8 onboarding the same tenant again is refused, not duplicated', async () => {
    const again = await call(superCtrl.completeOnboarding, { body: payload });
    assert.notEqual(again.status, 200);
    assert.equal(await Tenant.countDocuments({ slug: /^kestrel/ }), 1);
  });
});
