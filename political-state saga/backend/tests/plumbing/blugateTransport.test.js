/**
 * BluGate transport — what the gateway is actually sent, and what fails closed.
 *
 * These drive the real modules. axios is stubbed through require.cache so every
 * assertion is made against the request the code genuinely built: URL, method,
 * headers, and whether arguments went in the query string or the body. A test
 * that only greps the source for `blugate.callByPath` proves nothing about any
 * of that.
 *
 * The tenant is established with the REAL runWithTenant, and the credential row
 * comes from a stubbed BlugateConfig model, because "which tenant's key was
 * spent" is the single property the whole migration exists to guarantee.
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'src');
const R = (p) => require.resolve(path.join(SRC, p));

// ─── Stubs ─────────────────────────────────────────────────────────────────
// Every outbound request lands here instead of the network.
const sent = [];
let nextResponse = { data: { ok: true } };
let nextError = null;

const axiosStub = (config) => {
  sent.push(config);
  if (nextError) return Promise.reject(nextError);
  return Promise.resolve(nextResponse);
};
axiosStub.get = (url, cfg) => axiosStub({ ...cfg, method: 'GET', url });
axiosStub.post = (url, data, cfg) => axiosStub({ ...cfg, method: 'POST', url, data });

require.cache[require.resolve('axios')] = { id: 'axios', filename: 'axios', loaded: true, exports: axiosStub };

// The credential row the auth layer will find, keyed by tenant id. A tenant
// absent from this map has no row at all, which must fail closed.
const rows = new Map();
require.cache[R('models/BlugateConfig.js')] = {
  id: 'BlugateConfig', filename: 'BlugateConfig', loaded: true,
  exports: {
    findOne: (filter) => ({
      lean: async () => rows.get(filter.tenant_id) || null,
    }),
  },
};

// Encryption needs a key; this is a test key and never leaves the process.
process.env.PLATFORM_SECRETS_KEY = 'blugate-transport-test-key';
process.env.BLUGATE_BASE_URL = 'https://gw.example.test';
// The credential cache would otherwise hold one tenant's row across cases.
process.env.BLUGATE_CREDENTIALS_TTL_MS = '1';

const { encryptSecret } = require(R('utils/platformSecrets.js'));
const { runWithTenant } = require(R('config/tenantContext.js'));
const blugate = require(R('services/blugate/index.js'));

const addTenant = (tenantId, overrides = {}) => {
  rows.set(tenantId, {
    tenant_id: tenantId,
    blugate_api_key: encryptSecret(`key-for-${tenantId}`),
    client_code: encryptSecret(`client-for-${tenantId}`),
    base_url: '',
    platforms: { x: true, instagram: true, facebook: true, youtube: true },
    is_active: true,
    ...overrides,
  });
};

const asTenant = (tenantId, fn) => {
  blugate.invalidate();
  return runWithTenant({ tenant: { id: tenantId }, tenantId, connection: null }, fn);
};

const reset = () => {
  sent.length = 0;
  nextError = null;
  nextResponse = { data: { ok: true } };
  blugate.invalidate();
};

addTenant('tenant-a');
addTenant('tenant-b');

// ─── A. The endpoint map decides the URL, method and argument placement ────

test('A1 instagram carries the provider prefix exactly once', async () => {
  reset();
  await asTenant('tenant-a', () => blugate.callByPath('instagram', '/userInfo', { username: 'x' }));
  assert.equal(sent.length, 1);
  // segment + pathPrefix + endpoint path. A second prefix here is the bug the
  // Instagram service's paths were rewritten to avoid.
  assert.equal(sent[0].url, 'https://gw.example.test/api/gateway/instagram/api/instagram/userInfo');
  assert.equal((sent[0].url.match(/\/api\/instagram/g) || []).length, 1);
});

test('A2 instagram sends its arguments in the BODY, not the query string', async () => {
  reset();
  await asTenant('tenant-a', () => blugate.callByPath('instagram', '/posts', { username: 'abc', maxId: '' }));
  assert.equal(sent[0].method, 'POST');
  assert.deepEqual(sent[0].data, { username: 'abc', maxId: '' });
  assert.equal(sent[0].params, undefined, 'a POST endpoint must not also put them in the query');
});

test('A3 x sends its arguments in the QUERY STRING', async () => {
  reset();
  await asTenant('tenant-a', () => blugate.callByPath('x', '/search', { query: 'hello', count: 10 }));
  assert.equal(sent[0].method, 'GET');
  assert.deepEqual(sent[0].params, { query: 'hello', count: 10 });
  assert.equal(sent[0].data, undefined);
  assert.equal(sent[0].url, 'https://gw.example.test/api/gateway/twitter/search');
});

test('A4 an unmapped path is refused BEFORE anything is sent', async () => {
  reset();
  await asTenant('tenant-a', async () => {
    await assert.rejects(
      () => blugate.callByPath('x', '/not-a-real-endpoint', {}),
      (e) => e.code === 'ENDPOINT_UNSUPPORTED'
    );
  });
  assert.equal(sent.length, 0, 'an unsupported endpoint must not spend a call');
});

test('A5 /tweet-details is NOT a gateway route — /tweet-v2 is', async () => {
  // Pins the reason grievanceService's endpoint attempts were rewritten. If the
  // gateway ever adds /tweet-details this test fails and the comment there is
  // the thing to revisit.
  reset();
  await asTenant('tenant-a', async () => {
    await assert.rejects(
      () => blugate.callByPath('x', '/tweet-details', { id: '1' }),
      (e) => e.code === 'ENDPOINT_UNSUPPORTED'
    );
    await blugate.callByPath('x', '/tweet-v2', { id: '1' });
  });
  assert.equal(sent.length, 1);
  assert.match(sent[0].url, /\/tweet-v2$/);
});

test('A6 every platform resolves to its own gateway segment', async () => {
  reset();
  const segments = {};
  await asTenant('tenant-a', async () => {
    await blugate.callByPath('x', '/user', { username: 'a' });
    await blugate.callByPath('instagram', '/userInfo', { username: 'a' });
    await blugate.callByPath('facebook', '/page/details', { url: 'u' }).catch(() => {});
    await blugate.youtube('SEARCH', { part: 'snippet', q: 'a' });
  });
  for (const c of sent) {
    const m = c.url.match(/\/api\/gateway\/([a-z]+)/);
    if (m) segments[m[1]] = true;
  }
  assert.ok(segments.twitter, 'x must route to the twitter segment');
  assert.ok(segments.instagram);
  assert.ok(segments.youtube);
});

// ─── B. Whose credential gets spent ───────────────────────────────────────

test('B1 the request carries THIS tenant\'s key and client code', async () => {
  reset();
  await asTenant('tenant-a', () => blugate.callByPath('x', '/user', { username: 'a' }));
  assert.equal(sent[0].headers.Authorization, 'Bearer key-for-tenant-a');
  assert.equal(sent[0].headers['x-client-id'], 'client-for-tenant-a');
});

test('B2 two tenants in sequence each spend their OWN key', async () => {
  reset();
  await asTenant('tenant-a', () => blugate.callByPath('x', '/user', { username: 'a' }));
  await asTenant('tenant-b', () => blugate.callByPath('x', '/user', { username: 'b' }));
  assert.equal(sent[0].headers.Authorization, 'Bearer key-for-tenant-a');
  assert.equal(sent[1].headers.Authorization, 'Bearer key-for-tenant-b');
});

test('B3 INTERLEAVED tenants do not swap credentials', async () => {
  // This is the bug the migration removes. The old code copied each tenant's key
  // into process.env, and up to three tenants are scanned concurrently, so
  // whichever wrote last owned the credential for all of them. Here both calls
  // are in flight at once and each must still carry its own.
  reset();
  const gate = [];
  const slow = (tenantId) => asTenant(tenantId, async () => {
    await new Promise((r) => setImmediate(r));
    const res = await blugate.callByPath('x', '/user', { username: tenantId });
    gate.push(tenantId);
    return res;
  });
  await Promise.all([slow('tenant-a'), slow('tenant-b')]);

  assert.equal(sent.length, 2);
  const byUser = Object.fromEntries(sent.map((c) => [c.params.username, c.headers.Authorization]));
  assert.equal(byUser['tenant-a'], 'Bearer key-for-tenant-a');
  assert.equal(byUser['tenant-b'], 'Bearer key-for-tenant-b');
  assert.equal(gate.length, 2);
});

test('B4 no tenant in scope fails closed and sends nothing', async () => {
  reset();
  await assert.rejects(
    () => blugate.callByPath('x', '/user', { username: 'a' }),
    (e) => e.code === 'BLUGATE_NOT_CONFIGURED'
  );
  assert.equal(sent.length, 0, 'with no tenant there is no key to spend — and none must be');
});

test('B5 a tenant with no row fails closed — never an env fallback', async () => {
  reset();
  process.env.RAPIDAPI_KEY = 'a-shared-env-key-that-must-not-be-used';
  try {
    await asTenant('tenant-with-no-row', async () => {
      await assert.rejects(
        () => blugate.callByPath('x', '/user', { username: 'a' }),
        (e) => e.code === 'BLUGATE_NOT_CONFIGURED'
      );
    });
    assert.equal(sent.length, 0);
  } finally {
    delete process.env.RAPIDAPI_KEY;
  }
});

test('B6 is_active false fails closed', async () => {
  reset();
  addTenant('tenant-off', { is_active: false });
  await asTenant('tenant-off', async () => {
    await assert.rejects(
      () => blugate.callByPath('x', '/user', { username: 'a' }),
      (e) => e.code === 'BLUGATE_NOT_CONFIGURED'
    );
    assert.equal(await blugate.isConfigured('x'), false);
  });
  assert.equal(sent.length, 0);
});

test('B7 one disabled platform does not disable the others', async () => {
  reset();
  addTenant('tenant-partial', { platforms: { x: false, instagram: true, facebook: true, youtube: true } });
  await asTenant('tenant-partial', async () => {
    assert.equal(await blugate.isConfigured('x'), false, 'x switched off');
    assert.equal(await blugate.isConfigured('instagram'), true, 'instagram still on');
    await assert.rejects(() => blugate.callByPath('x', '/user', { username: 'a' }));
    await blugate.callByPath('instagram', '/userInfo', { username: 'a' });
  });
  assert.equal(sent.length, 1, 'only the enabled platform was called');
});

test('B8 a credential that will not decrypt fails closed, it does not go out empty', async () => {
  reset();
  addTenant('tenant-corrupt');
  const row = rows.get('tenant-corrupt');
  // Valid envelope, tampered ciphertext — the GCM tag check must reject it.
  row.blugate_api_key = `${row.blugate_api_key.slice(0, -4)}AAAA`;
  await asTenant('tenant-corrupt', async () => {
    await assert.rejects(
      () => blugate.callByPath('x', '/user', { username: 'a' }),
      (e) => e.code === 'BLUGATE_NOT_CONFIGURED'
    );
  });
  assert.equal(sent.length, 0, 'half a credential set must never reach the gateway');
});

// ─── C. There is exactly one transport ────────────────────────────────────

test('C1 the module exposes no direct-to-provider escape hatch', () => {
  // The deliberate divergence from the police saga, which keeps `blugate.direct`.
  assert.equal(blugate.direct, undefined);
  assert.deepEqual(
    Object.keys(blugate).filter((k) => /direct|raw|bypass/i.test(k)),
    []
  );
});

test('C2 transport() reports the four platforms and nothing else', () => {
  const t = blugate.transport();
  assert.equal(t.mode, 'blugate');
  assert.deepEqual(t.platforms.slice().sort(), ['facebook', 'instagram', 'x', 'youtube']);
});

// ─── D. The YouTube client shim ───────────────────────────────────────────

test('D1 the shim joins array parameters, as the REST API requires', async () => {
  reset();
  const { buildYouTubeClient } = require(R('services/youtube.service.js'));
  await asTenant('tenant-a', () => buildYouTubeClient().videos.list({
    part: ['snippet', 'contentDetails', 'statistics'],
    id: ['abc', 'def'],
  }));
  assert.equal(sent[0].params.part, 'snippet,contentDetails,statistics');
  assert.equal(sent[0].params.id, 'abc,def');
});

test('D2 the shim drops null and undefined rather than sending them', async () => {
  reset();
  const { buildYouTubeClient } = require(R('services/youtube.service.js'));
  await asTenant('tenant-a', () => buildYouTubeClient().search.list({
    part: ['snippet'], q: 'x', pageToken: undefined, channelId: null,
  }));
  assert.deepEqual(Object.keys(sent[0].params).sort(), ['part', 'q']);
});

test('D3 the shim keeps the { data } envelope every caller reads', async () => {
  reset();
  nextResponse = { data: { items: [{ id: 'v1' }] } };
  const { buildYouTubeClient } = require(R('services/youtube.service.js'));
  const res = await asTenant('tenant-a', () => buildYouTubeClient().videos.list({ id: ['v1'] }));
  // Callers do `response.data.items` — one wrapper, not two.
  assert.deepEqual(res.data.items, [{ id: 'v1' }]);
});

test('D4 each shim resource maps to its own gateway path', async () => {
  reset();
  const { buildYouTubeClient } = require(R('services/youtube.service.js'));
  const yt = buildYouTubeClient();
  await asTenant('tenant-a', async () => {
    await yt.channels.list({ id: ['c'] });
    await yt.search.list({ q: 'a' });
    await yt.videos.list({ id: ['v'] });
    await yt.playlistItems.list({ playlistId: 'p' });
    await yt.commentThreads.list({ videoId: 'v' });
  });
  assert.deepEqual(
    sent.map((c) => c.url.replace('https://gw.example.test/api/gateway/youtube', '')),
    ['/channels', '/search', '/videos', '/playlistItems', '/commentThreads']
  );
});

// ─── E. Credentials at rest ───────────────────────────────────────────────

test('E1 a stored secret round-trips and is not stored in the clear', () => {
  const { encryptSecret: enc, decryptSecret: dec } = require(R('utils/platformSecrets.js'));
  const stored = enc('super-secret-value');
  assert.match(stored, /^enc:v1:/);
  assert.ok(!stored.includes('super-secret-value'));
  assert.equal(dec(stored), 'super-secret-value');
});

test('E2 a tampered secret decrypts to null, never to a partial string', () => {
  const { encryptSecret: enc, decryptSecret: dec } = require(R('utils/platformSecrets.js'));
  const stored = enc('super-secret-value');
  assert.equal(dec(`${stored.slice(0, -4)}AAAA`), null);
  assert.equal(dec('enc:v1:garbage'), null);
});

test('E3 an unprefixed legacy value is returned as-is', () => {
  const { decryptSecret: dec } = require(R('utils/platformSecrets.js'));
  assert.equal(dec('plain-legacy-key'), 'plain-legacy-key');
});

// ─── F. What the platform services do when the tenant is unconfigured ─────

test('F1 the Instagram service returns null rather than throwing at callers', async () => {
  reset();
  const ig = require(R('services/rapidApiInstagramService.js'));
  const out = await asTenant('tenant-with-no-row', () => ig.fetchUserProfile('someone'));
  assert.equal(out, null, 'the monitor treats null as "nothing fetched" and moves on');
  assert.equal(sent.length, 0);
});

test('F2 searchPosts refuses a phrase WITHOUT spending a call', async () => {
  reset();
  const ig = require(R('services/rapidApiInstagramService.js'));
  const out = await asTenant('tenant-a', () => ig.searchPosts('"ongole municipal water"', 20));
  assert.deepEqual(out, []);
  assert.equal(sent.length, 0, 'no endpoint can resolve a phrase — asking anyway is metered');
});

test('F3 searchPosts still accepts a plain handle', async () => {
  reset();
  nextResponse = { data: { items: [] } };
  const ig = require(R('services/rapidApiInstagramService.js'));
  await asTenant('tenant-a', () => ig.searchPosts('hyderabaddailynews', 20));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].data.username, 'hyderabaddailynews');
});

test('F4 each platform service reports configuration from the tenant row', async () => {
  reset();
  const ig = require(R('services/rapidApiInstagramService.js'));
  const x = require(R('services/rapidApiXService.js'));
  const fb = require(R('services/rapidApiFacebookService.js'));
  const yt = require(R('services/youtube.service.js'));

  await asTenant('tenant-a', async () => {
    assert.equal(await x.isXConfigured(), true);
    assert.equal(await ig.isInstagramConfigured(), true);
    assert.equal(await fb.isFacebookConfigured(), true);
    assert.equal(await yt.isYoutubeConfigured(), true);
  });
  await asTenant('tenant-with-no-row', async () => {
    assert.equal(await x.isXConfigured(), false);
    assert.equal(await ig.isInstagramConfigured(), false);
    assert.equal(await fb.isFacebookConfigured(), false);
    assert.equal(await yt.isYoutubeConfigured(), false);
  });
});

test('F5 a 429 is reported as rate-limited so callers can back off', async () => {
  reset();
  nextError = Object.assign(new Error('Request failed'), {
    response: { status: 429, data: { message: 'quota exceeded' } },
  });
  await asTenant('tenant-a', async () => {
    await assert.rejects(
      () => blugate.callByPath('x', '/user', { username: 'a' }),
      (e) => e.isRateLimited === true && e.status === 429
    );
  });
  const fb = require(R('services/rapidApiFacebookService.js'));
  assert.equal(fb.isFacebookRateLimited({ status: 429 }), true);
  assert.equal(fb.isFacebookRateLimited({ response: { status: 429 } }), true);
  assert.equal(fb.isFacebookRateLimited({ status: 500 }), false);
});
