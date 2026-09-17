/**
 * RBAC and proxy behaviour for the Web Articles keyword endpoints.
 *
 * Run with the repo's existing runner: `npm test` (node --test).
 *
 * axios is stubbed through require.cache before the controller is loaded, so
 * nothing here reaches the FastAPI service or a database. What is under test
 * is the part that only Node can get wrong: who is allowed to write, and what
 * is forwarded on their behalf.
 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const Module = require('node:module');

// ── axios stub ────────────────────────────────────────────────────────────────
const calls = [];
let nextResponse = { data: {} };
let nextError = null;

const fakeAxios = {
  create() {
    const record = (method) => async (url, a, b) => {
      // post(url, body, config) vs get/delete(url, config)
      const config = method === 'post' ? b : a;
      const body = method === 'post' ? a : undefined;
      calls.push({ method, url, body, headers: config?.headers, params: config?.params });
      if (nextError) throw nextError;
      return nextResponse;
    };
    return { get: record('get'), post: record('post'), delete: record('delete') };
  },
};

const axiosPath = require.resolve('axios');
require.cache[axiosPath] = new Module(axiosPath, null);
require.cache[axiosPath].exports = fakeAxios;
require.cache[axiosPath].loaded = true;

const controllerPath = path.join(__dirname, 'webArticlesController.js');
delete require.cache[require.resolve(controllerPath)];
const controller = require(controllerPath);

// ── helpers ───────────────────────────────────────────────────────────────────
function mockRes() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

function mockReq({ role = 'admin', tenantId = 'tenant-a-uuid', body = {}, params = {}, query = {} } = {}) {
  return { user: role === null ? null : { role }, tenantId, body, params, query };
}

function reset() {
  calls.length = 0;
  nextResponse = { data: {} };
  nextError = null;
}

const WRITERS = ['admin', 'superadmin', 'super_admin'];
const NON_WRITERS = ['user', 'viewer', 'analyst', 'district_officer', 'operator'];

// ── canManageKeywords ─────────────────────────────────────────────────────────

test('admin roles may manage keywords', () => {
  for (const role of WRITERS) {
    assert.strictEqual(controller.canManageKeywords({ role }), true, `${role} should be allowed`);
  }
});

test('non-admin roles may not manage keywords', () => {
  for (const role of NON_WRITERS) {
    assert.strictEqual(controller.canManageKeywords({ role }), false, `${role} should be denied`);
  }
});

test('an absent user may not manage keywords', () => {
  assert.strictEqual(controller.canManageKeywords(null), false);
  assert.strictEqual(controller.canManageKeywords(undefined), false);
});

// ── RBAC is enforced on every write ───────────────────────────────────────────

const WRITE_HANDLERS = [
  ['addKeyword', { body: { language: 'English', keyword: 'BRICS' } }],
  ['removeKeyword', { params: { id: 'abc123' } }],
  ['addKeywordLanguage', { body: { language: 'English' } }],
  ['removeKeywordLanguage', { params: { language: 'English' } }],
];

for (const [name, extra] of WRITE_HANDLERS) {
  test(`${name} rejects a non-admin with 403`, async () => {
    reset();
    const res = mockRes();
    await controller[name](mockReq({ role: 'user', ...extra }), res);

    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(res.body.message, 'Not authorized to manage keywords');
    assert.strictEqual(calls.length, 0, 'must not reach the Python service at all');
  });

  test(`${name} rejects a request with no tenant context`, async () => {
    reset();
    const res = mockRes();
    await controller[name](mockReq({ role: 'admin', tenantId: null, ...extra }), res);

    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(res.body.message, 'Tenant context required');
    assert.strictEqual(calls.length, 0);
  });

  test(`${name} allows an admin through`, async () => {
    reset();
    await controller[name](mockReq({ role: 'admin', ...extra }), mockRes());
    assert.strictEqual(calls.length, 1, 'should have proxied to the Python service');
  });
}

// ── Reads ─────────────────────────────────────────────────────────────────────

test('getKeywords is readable by a non-admin', async () => {
  reset();
  nextResponse = { data: { languages: [], total_keywords: 0 } };
  const res = mockRes();

  await controller.getKeywords(mockReq({ role: 'user' }), res);

  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(res.body.can_manage, false, 'the UI flag must reflect the real role');
});

test('getKeywords reports can_manage true for an admin', async () => {
  reset();
  nextResponse = { data: { languages: [], total_keywords: 0 } };
  const res = mockRes();

  await controller.getKeywords(mockReq({ role: 'admin' }), res);

  assert.strictEqual(res.body.can_manage, true);
});

test('getKeywords requires a tenant', async () => {
  reset();
  const res = mockRes();
  await controller.getKeywords(mockReq({ tenantId: null }), res);
  assert.strictEqual(res.statusCode, 403);
  assert.strictEqual(calls.length, 0);
});

// ── Tenant header ─────────────────────────────────────────────────────────────

test('the tenant header comes from the session, never from the request body', async () => {
  reset();
  const req = mockReq({
    role: 'admin',
    tenantId: 'session-tenant',
    // A hostile client trying to name another tenant, or a database.
    body: { language: 'English', keyword: 'BRICS', tenant_id: 'other-tenant', db_name: 'evil_db' },
  });

  await controller.addKeyword(req, mockRes());

  assert.strictEqual(calls[0].headers['X-Tenant-Id'], 'session-tenant');
  assert.deepStrictEqual(calls[0].body, { language: 'English', keyword: 'BRICS' },
    'only language and keyword are forwarded');
});

test('every keyword call carries the session tenant header', async () => {
  for (const [name, extra] of WRITE_HANDLERS) {
    reset();
    await controller[name](mockReq({ role: 'admin', tenantId: 'tenant-xyz', ...extra }), mockRes());
    assert.strictEqual(calls[0].headers['X-Tenant-Id'], 'tenant-xyz', `${name} must send the tenant`);
  }
});

// ── Error passthrough ─────────────────────────────────────────────────────────

test('a duplicate keyword is surfaced as 409 with the service message', async () => {
  reset();
  nextError = { response: { status: 409, data: { detail: "Keyword 'BRICS' already exists for English" } }, message: 'Request failed' };
  const res = mockRes();

  await controller.addKeyword(mockReq({ body: { language: 'English', keyword: 'BRICS' } }), res);

  assert.strictEqual(res.statusCode, 409);
  assert.match(res.body.message, /already exists/);
});

test('a validation failure is surfaced as 400 with the service message', async () => {
  reset();
  nextError = { response: { status: 400, data: { detail: 'Keyword is required' } }, message: 'Request failed' };
  const res = mockRes();

  await controller.addKeyword(mockReq({ body: { language: 'English', keyword: '  ' } }), res);

  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(res.body.message, 'Keyword is required');
});

test('an unreachable service becomes a 502, not a leaked stack', async () => {
  reset();
  nextError = { message: 'connect ECONNREFUSED 127.0.0.1:8110' };
  const res = mockRes();

  await controller.addKeyword(mockReq({ body: { language: 'English', keyword: 'BRICS' } }), res);

  assert.strictEqual(res.statusCode, 502);
  assert.strictEqual(res.body.message, 'Failed to add keyword');
});

// ── Articles feed keeps working, and forwards the keyword filter ─────────────

test('getArticles forwards the keyword filter to the service', async () => {
  reset();
  nextResponse = { data: { articles: [], pagination: {} } };

  await controller.getArticles(
    mockReq({ role: 'user', query: { keyword: 'BRICS', country: 'India' } }), mockRes(),
  );

  assert.strictEqual(calls[0].params.keyword, 'BRICS');
  assert.strictEqual(calls[0].params.country, 'India');
});

test('getArticles without a keyword is unchanged', async () => {
  reset();
  nextResponse = { data: { articles: [], pagination: {} } };

  await controller.getArticles(mockReq({ role: 'user', query: {} }), mockRes());

  assert.strictEqual(calls[0].params.keyword, undefined);
  assert.strictEqual(calls[0].params.page, 1);
  assert.strictEqual(calls[0].params.limit, 20);
});

// ── Unicode ───────────────────────────────────────────────────────────────────

test('a Unicode keyword is forwarded intact', async () => {
  reset();
  await controller.addKeyword(
    mockReq({ role: 'admin', body: { language: 'Telugu', keyword: 'తెలంగాణ' } }), mockRes(),
  );
  assert.strictEqual(calls[0].body.keyword, 'తెలంగాణ');
  assert.strictEqual(calls[0].body.language, 'Telugu');
});

test('a Unicode language name is URL-encoded in the delete path', async () => {
  reset();
  await controller.removeKeywordLanguage(
    mockReq({ role: 'admin', params: { language: 'తెలుగు' } }), mockRes(),
  );
  assert.strictEqual(calls[0].url, `/keywords/languages/${encodeURIComponent('తెలుగు')}`);
});
