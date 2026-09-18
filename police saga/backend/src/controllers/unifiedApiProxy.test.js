/**
 * Proxy behaviour for the four Unified API controllers.
 *
 * Run with the repo's existing runner: `npm test` (node --test).
 *
 * axios is stubbed through require.cache before the controllers load, so
 * nothing here reaches the Unified API or a database. What is under test is the
 * part only this backend can get wrong: which upstream route a call lands on,
 * which tenant it is attributed to, who is allowed to make it, and whether a
 * slow route is given long enough to answer.
 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const Module = require('node:module');

// ── axios stub ────────────────────────────────────────────────────────────────
const calls = [];
let nextResponse = { status: 200, data: {}, headers: {} };
let nextError = null;

// Keyed by baseURL so a test can reach the client a given controller built, and
// assert on defaults the controller set on it (Reddit's params serializer).
const clients = new Map();

const fakeAxios = {
  create(config = {}) {
    const record = (method) => async (url, a, b) => {
      const isBodyMethod = ['post', 'put', 'patch'].includes(method);
      const requestConfig = isBodyMethod ? b : a;
      calls.push({
        baseURL: config.baseURL,
        method,
        url,
        body: isBodyMethod ? a : undefined,
        headers: requestConfig?.headers,
        params: requestConfig?.params,
        timeout: requestConfig?.timeout,
        responseType: requestConfig?.responseType,
      });
      if (nextError) throw nextError;
      return nextResponse;
    };

    const client = {
      defaults: { ...config },
      get: record('get'),
      post: record('post'),
      put: record('put'),
      patch: record('patch'),
      delete: record('delete'),
    };
    clients.set(config.baseURL, client);
    return client;
  },
};

const axiosPath = require.resolve('axios');
require.cache[axiosPath] = new Module(axiosPath, null);
require.cache[axiosPath].exports = fakeAxios;
require.cache[axiosPath].loaded = true;

// Load the service and controllers fresh so they build clients from the stub.
const servicePath = path.join(__dirname, '..', 'services', 'unifiedApiService.js');
delete require.cache[require.resolve(servicePath)];

const load = (name) => {
  const p = path.join(__dirname, name);
  delete require.cache[require.resolve(p)];
  return require(p);
};

const bluweb = load('bluwebController.js');
const osint = load('osintIntelController.js');
const reddit = load('redditController.js');
const telegram = load('telegramController.js');

const { SLOW_TIMEOUT_MS, UNIFIED_API_URL } = require(servicePath);

// ── helpers ───────────────────────────────────────────────────────────────────
function mockRes() {
  return {
    statusCode: 200,
    body: undefined,
    sent: undefined,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
    send(payload) { this.sent = payload; return this; },
    type(value) { this.contentType = value; return this; },
    set(key, value) { this.headers[key] = value; return this; },
  };
}

function mockReq({ role = 'admin', tenantId = 'tenant-a-uuid', body = {}, params = {}, query = {}, headers = {} } = {}) {
  return {
    user: role === null ? null : { role, email: 'tester@local' },
    tenantId,
    body,
    params,
    query,
    path: '',
    get: (name) => headers[name],
  };
}

function reset() {
  calls.length = 0;
  nextResponse = { status: 200, data: {}, headers: {} };
  nextError = null;
}

/** Runs a handler and resolves once it has answered. */
const run = (handler, req) => new Promise((resolve) => {
  const res = mockRes();
  const finish = (r) => { resolve(res); return r; };
  const wrapped = {
    ...res,
    status(code) { res.status(code); return this; },
    json(p) { res.json(p); return finish(res); },
    send(p) { res.send(p); return finish(res); },
    type(v) { res.type(v); return this; },
    set(k, v) { res.set(k, v); return this; },
  };
  handler(req, wrapped);
});

const last = () => calls[calls.length - 1];

// ── Tenant isolation ──────────────────────────────────────────────────────────
// The tenant a request is attributed to comes from the authenticated session and
// nowhere else. A client that supplies its own tenant header must not be able to
// read another tenant's data with it.

test('the tenant header is taken from the session, not from the client', async () => {
  reset();
  // A caller trying to impersonate another tenant by sending the header itself.
  const req = mockReq({ tenantId: 'tenant-a-uuid', headers: { 'X-Tenant-Id': 'tenant-b-uuid' } });
  await run(bluweb.listCrawls, req);

  assert.strictEqual(last().headers['X-Tenant-Id'], 'tenant-a-uuid',
    'must forward the session tenant, never a client-supplied one');
});

test('every service attributes its calls to the session tenant', async () => {
  const cases = [
    [bluweb.listCrawls, mockReq()],
    [osint.listInvestigations, mockReq()],
    [reddit.getStatus, mockReq()],
    [telegram.listSources, mockReq()],
  ];
  for (const [handler, req] of cases) {
    reset();
    await run(handler, req);
    assert.strictEqual(last().headers['X-Tenant-Id'], 'tenant-a-uuid');
  }
});

test('a request without a tenant is refused before any upstream call', async () => {
  const handlers = [bluweb.listCrawls, osint.listInvestigations, reddit.getStatus, telegram.listSources];
  for (const handler of handlers) {
    reset();
    const res = await run(handler, mockReq({ tenantId: null }));
    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(calls.length, 0, 'must not reach the upstream without a tenant');
  }
});

// ── Routing ───────────────────────────────────────────────────────────────────

test('each controller targets its own upstream namespace', async () => {
  const expected = [
    [bluweb.listCrawls, 'scrape'],
    [osint.listInvestigations, 'osint'],
    [reddit.getStatus, 'reddit'],
    [telegram.listSources, 'telegram'],
  ];
  for (const [handler, ns] of expected) {
    reset();
    await run(handler, mockReq());
    assert.strictEqual(last().baseURL, `${UNIFIED_API_URL}/${ns}`);
  }
});

test('path parameters are forwarded URL-encoded', async () => {
  reset();
  // A document id containing a slash would otherwise change the route shape.
  await run(bluweb.getDocument, mockReq({ params: { documentId: 'a/b c' } }));
  assert.strictEqual(last().url, '/api/v1/documents/a%2Fb%20c');
});

test('declared query parameters are forwarded and undeclared ones are dropped', async () => {
  reset();
  await run(bluweb.listDocuments, mockReq({
    query: { domain: 'example.com', page_type: 'article', not_a_real_param: 'x' },
  }));
  assert.deepStrictEqual(last().params, { domain: 'example.com', page_type: 'article' });
});

test('a required query parameter is rejected locally rather than upstream', async () => {
  reset();
  const res = await run(telegram.searchGlobal, mockReq({ query: {} }));
  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(calls.length, 0, 'should not spend a quota-metered call on an invalid request');
});

test('a 204 upstream is answered as 204 with no body', async () => {
  reset();
  const res = await run(bluweb.deleteSource, mockReq({ params: { sourceId: 's1' } }));
  assert.strictEqual(res.statusCode, 204);
  assert.strictEqual(res.body, undefined);
});

// ── Role enforcement ──────────────────────────────────────────────────────────

test('write routes refuse a non-admin before calling upstream', async () => {
  const writes = [
    [bluweb.createCrawl, mockReq({ role: 'viewer', body: { url: 'https://example.com' } })],
    [bluweb.deleteSource, mockReq({ role: 'viewer', params: { sourceId: 's1' } })],
    [telegram.createSource, mockReq({ role: 'viewer', body: { identifier: 'x' } })],
    [osint.cancelInvestigation, mockReq({ role: 'viewer', params: { investigationId: 'i1' } })],
  ];
  for (const [handler, req] of writes) {
    reset();
    const res = await run(handler, req);
    assert.strictEqual(res.statusCode, 403, 'a viewer must not perform writes');
    assert.strictEqual(calls.length, 0);
  }
});

test('read routes remain open to non-admin roles', async () => {
  reset();
  const res = await run(bluweb.listCrawls, mockReq({ role: 'viewer' }));
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(calls.length, 1);
});

test('the Telegram account-login routes are closed to ordinary admins', async () => {
  for (const [handler, body] of [
    [telegram.authSendCode, { phone: '+10000000000' }],
    [telegram.authVerifyCode, { phone: '+10000000000', code: '12345' }],
    [telegram.authVerifyPassword, { password: 'secret' }],
  ]) {
    reset();
    const res = await run(handler, mockReq({ role: 'admin', body }));
    assert.strictEqual(res.statusCode, 403, 'tenant admins must not drive the shared account login');
    assert.strictEqual(calls.length, 0, 'must not trigger a real SMS');
  }
});

test('the 2FA password is never echoed back to the caller', async () => {
  reset();
  nextError = { response: { status: 400, data: { detail: 'bad password' } }, message: 'x' };
  const res = await run(telegram.authVerifyPassword, mockReq({ role: 'superadmin', body: { password: 'hunter2' } }));
  assert.ok(!JSON.stringify(res.body).includes('hunter2'), 'the password must not appear in the response');
});

// ── Timeouts ──────────────────────────────────────────────────────────────────
// Routes that perform live third-party work must be given the long timeout, or
// this backend reports a failure for a request that was about to succeed.

test('live third-party routes use the slow timeout', async () => {
  const slow = [
    [bluweb.runPreflight, mockReq({ body: { url: 'https://example.com' } })],
    [bluweb.instantSearch, mockReq({ body: { url: 'https://example.com' } })],
    [osint.lookupEmail, mockReq({ body: { email: 'a@b.c' } })],
    [telegram.searchGlobal, mockReq({ query: { q: 'x' } })],
    [telegram.createSource, mockReq({ body: { identifier: 'x' } })],
  ];
  for (const [handler, req] of slow) {
    reset();
    await run(handler, req);
    assert.strictEqual(last().timeout, SLOW_TIMEOUT_MS, `${handler.name || 'handler'} should use the slow timeout`);
  }
});

test('the Reddit RSS proxy routes use the long timeout', async () => {
  // The upstream queues RSS requests behind a global pacing gate for up to ~55s.
  reset();
  await run(reddit.rssMonitor, mockReq({ body: { query: 'police' } }));
  assert.strictEqual(last().timeout, SLOW_TIMEOUT_MS);

  reset();
  await run(reddit.rssSearch, mockReq({ query: { q: 'police' } }));
  assert.strictEqual(last().timeout, SLOW_TIMEOUT_MS);
});

test('ordinary database reads do not raise the timeout', async () => {
  reset();
  await run(telegram.listMessages, mockReq({ query: { limit: 10 } }));
  assert.strictEqual(last().timeout, undefined, 'should inherit the client default, not opt into the slow one');
});

// ── Reddit list parameters ────────────────────────────────────────────────────

test('repeated list parameters serialize the way FastAPI reads them', () => {
  // FastAPI reads keywords=a&keywords=b. Axios's default bracket form
  // (keywords[]=a) is rejected upstream as an unknown parameter.
  const client = clients.get(`${UNIFIED_API_URL}/reddit`);
  const serialize = client.defaults.paramsSerializer;
  assert.strictEqual(typeof serialize, 'function', 'the Reddit client must install a serializer');

  const out = serialize({ q: 'police', keywords: ['protest', 'rally'], empty: '', missing: undefined });
  assert.strictEqual(out, 'q=police&keywords=protest&keywords=rally');
  assert.ok(!out.includes('[]'), 'must not use the bracket form');
  assert.ok(!out.includes('undefined'), 'must not serialize absent values');
});

test('a single list value is still sent as a repeated key', async () => {
  reset();
  await run(reddit.rssSearch, mockReq({ query: { keywords: 'protest' } }));
  assert.deepStrictEqual(last().params.keywords, ['protest'],
    'one keyword must still arrive as a list, not a bare string');
});

// ── Binary passthrough ────────────────────────────────────────────────────────

test('Telegram media is streamed through with the upstream content type', async () => {
  reset();
  nextResponse = {
    status: 200,
    data: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    headers: { 'content-type': 'image/png' },
  };

  const res = await run(telegram.getChannelPhoto, mockReq({ params: { channelId: '123' } }));
  assert.strictEqual(last().responseType, 'arraybuffer', 'must not let axios parse binary as JSON');
  assert.strictEqual(res.contentType, 'image/png');
  assert.ok(Buffer.isBuffer(res.sent), 'the body must be sent as bytes');
});

// ── Error propagation ─────────────────────────────────────────────────────────

test('an upstream rejection reaches the caller with its own status and reason', async () => {
  reset();
  nextError = { response: { status: 429, data: { detail: 'Rate limit exceeded' } }, message: 'x' };
  const res = await run(reddit.rssSearch, mockReq({ query: { q: 'police' } }));
  assert.strictEqual(res.statusCode, 429);
  assert.strictEqual(res.body.message, 'Rate limit exceeded');
});

test('an unreachable upstream is reported as 503, not as a generic failure', async () => {
  reset();
  nextError = { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' };
  const res = await run(bluweb.listCrawls, mockReq());
  assert.strictEqual(res.statusCode, 503);
});

test('a health check answers 503 rather than throwing when the service is down', async () => {
  reset();
  nextError = { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' };
  const res = await run(reddit.getHealth, mockReq());
  assert.strictEqual(res.statusCode, 503);
  assert.strictEqual(res.body.status, 'error');
});
