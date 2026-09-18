/**
 * The shared Unified API plumbing: tenant guards, role guards, upstream error
 * mapping and parameter selection.
 *
 * Run with the repo's existing runner: `npm test` (node --test).
 *
 * No stubbing is needed here — nothing in this module performs I/O. axios.create
 * builds a client object without opening a connection, so even clientFor is
 * safe to exercise directly.
 */

const test = require('node:test');
const assert = require('node:assert');

const {
  requireTenant, requireWriteAccess, requireSuperAdmin, canWrite,
  forwardError, pickParams, pickBody, clientFor, UNIFIED_API_URL,
} = require('./unifiedApiService');

function mockRes() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

const req = (over = {}) => ({ tenantId: 'tenant-a-uuid', user: { role: 'admin' }, ...over });

const WRITERS = ['admin', 'superadmin', 'super_admin'];
const NON_WRITERS = ['user', 'viewer', 'analyst', 'level-1', 'district_officer'];

// ── Tenant isolation ──────────────────────────────────────────────────────────
// Every Unified API handler must refuse before doing any work when there is no
// tenant in scope. Without this a request could reach the upstream — or worse,
// a tenant-scoped model — carrying no tenant at all.

test('requireTenant allows a request that carries a tenant', () => {
  const res = mockRes();
  assert.strictEqual(requireTenant(req(), res), true);
  assert.strictEqual(res.body, undefined, 'should not have answered the request');
});

test('requireTenant refuses with 403 when the tenant is missing', () => {
  for (const missing of [undefined, null, '']) {
    const res = mockRes();
    assert.strictEqual(requireTenant(req({ tenantId: missing }), res), false);
    assert.strictEqual(res.statusCode, 403);
    assert.match(res.body.message, /Tenant context required/);
  }
});

// ── Role guards ───────────────────────────────────────────────────────────────

test('canWrite admits only the admin roles', () => {
  for (const role of WRITERS) assert.strictEqual(canWrite({ role }), true, `${role} should write`);
  for (const role of NON_WRITERS) assert.strictEqual(canWrite({ role }), false, `${role} should not write`);
  assert.strictEqual(canWrite(null), false, 'an unauthenticated caller must not write');
  assert.strictEqual(canWrite(undefined), false);
});

test('requireWriteAccess enforces the tenant before the role', () => {
  // A missing tenant must be reported as a tenant problem, not as a role
  // problem — otherwise an admin debugging a 403 is sent down the wrong path.
  const res = mockRes();
  assert.strictEqual(requireWriteAccess(req({ tenantId: null }), res), false);
  assert.strictEqual(res.statusCode, 403);
  assert.match(res.body.message, /Tenant context required/);
});

test('requireWriteAccess denies non-admin roles', () => {
  for (const role of NON_WRITERS) {
    const res = mockRes();
    assert.strictEqual(requireWriteAccess(req({ user: { role } }), res), false, role);
    assert.strictEqual(res.statusCode, 403);
    assert.match(res.body.message, /Not authorized/);
  }
});

test('requireWriteAccess admits admin roles', () => {
  for (const role of WRITERS) {
    const res = mockRes();
    assert.strictEqual(requireWriteAccess(req({ user: { role } }), res), true, role);
    assert.strictEqual(res.body, undefined);
  }
});

test('requireSuperAdmin excludes ordinary admins', () => {
  // The Telegram account-login routes send a real SMS and accept the shared
  // account's 2FA password, so a tenant admin must not reach them.
  const res = mockRes();
  assert.strictEqual(requireSuperAdmin(req({ user: { role: 'admin' } }), res), false);
  assert.strictEqual(res.statusCode, 403);
  assert.match(res.body.message, /platform administrator only/i);

  for (const role of ['superadmin', 'super_admin']) {
    const ok = mockRes();
    assert.strictEqual(requireSuperAdmin(req({ user: { role } }), ok), true, role);
  }
});

// ── Upstream error mapping ────────────────────────────────────────────────────
// A caller has to be able to tell "the service is down" from "the service said
// no", because only one of those is worth retrying.

test('forwardError maps a timeout to 504', () => {
  const res = mockRes();
  forwardError('Test', { code: 'ECONNABORTED', message: 'timeout of 30000ms exceeded' }, res, 'fallback');
  assert.strictEqual(res.statusCode, 504);
  assert.match(res.body.message, /timed out/i);
});

test('forwardError maps an unreachable upstream to 503', () => {
  const res = mockRes();
  forwardError('Test', { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' }, res, 'fallback');
  assert.strictEqual(res.statusCode, 503);
  assert.match(res.body.message, /not reachable/i);
});

test('forwardError passes the upstream detail and status through unchanged', () => {
  // FastAPI's `detail` is the only thing that says WHY a request was rejected;
  // replacing it with a generic message is what makes a 422 undebuggable.
  const res = mockRes();
  forwardError('Test', {
    response: { status: 422, data: { detail: 'q is required' } },
    message: 'Request failed with status code 422',
  }, res, 'fallback');
  assert.strictEqual(res.statusCode, 422);
  assert.strictEqual(res.body.message, 'q is required');
});

test('forwardError serializes a non-string detail rather than dropping it', () => {
  const res = mockRes();
  const detail = [{ loc: ['body', 'url'], msg: 'field required' }];
  forwardError('Test', { response: { status: 422, data: { detail } }, message: 'x' }, res, 'fallback');
  assert.strictEqual(res.statusCode, 422);
  assert.strictEqual(res.body.message, JSON.stringify(detail));
});

test('forwardError reads the Telegram module error shape too', () => {
  const res = mockRes();
  forwardError('Test', {
    response: { status: 404, data: { error: { code: 'not_found', message: 'Message not found' } } },
    message: 'x',
  }, res, 'fallback');
  assert.strictEqual(res.statusCode, 404);
  assert.strictEqual(res.body.message, 'Message not found');
});

test('forwardError falls back to the supplied message when there is no detail', () => {
  const res = mockRes();
  forwardError('Test', { response: { status: 500, data: {} }, message: 'boom' }, res, 'Failed to fetch');
  assert.strictEqual(res.statusCode, 500);
  assert.strictEqual(res.body.message, 'Failed to fetch');
});

// ── Parameter selection ───────────────────────────────────────────────────────
// Forwarding an undefined value would serialize as the literal string
// "undefined" and be rejected upstream as an unknown value.

test('pickParams keeps only the named, non-empty values', () => {
  const out = pickParams(
    { q: 'police', limit: 25, cursor: '', missing: undefined, blank: null, extra: 'ignored' },
    ['q', 'limit', 'cursor', 'missing', 'blank'],
  );
  assert.deepStrictEqual(out, { q: 'police', limit: 25 });
  assert.ok(!('extra' in out), 'must not forward parameters the endpoint does not declare');
});

test('pickParams keeps a literal false and a zero', () => {
  // include_raw=false and offset=0 are meaningful values, not absent ones.
  const out = pickParams({ include_raw: false, offset: 0 }, ['include_raw', 'offset']);
  assert.deepStrictEqual(out, { include_raw: false, offset: 0 });
});

test('pickBody keeps explicit nulls but drops undefined', () => {
  // A body field set to null is how a caller clears a value; undefined means
  // "not supplied" and must not appear in the request at all.
  const out = pickBody({ name: 'x', cursor: null, absent: undefined }, ['name', 'cursor', 'absent']);
  assert.deepStrictEqual(out, { name: 'x', cursor: null });
});

test('pickParams and pickBody tolerate a missing source object', () => {
  assert.deepStrictEqual(pickParams(undefined, ['a']), {});
  assert.deepStrictEqual(pickBody(null, ['a']), {});
});

// ── Client construction ───────────────────────────────────────────────────────

test('clientFor returns one shared client per namespace', () => {
  assert.strictEqual(clientFor('scrape'), clientFor('scrape'), 'same namespace must reuse one client');
  assert.notStrictEqual(clientFor('scrape'), clientFor('osint'), 'namespaces must not share a client');
});

test('each namespace client targets its own path prefix', () => {
  for (const ns of ['scrape', 'osint', 'reddit', 'telegram']) {
    assert.strictEqual(clientFor(ns).defaults.baseURL, `${UNIFIED_API_URL}/${ns}`);
  }
});

test('the API key header is omitted entirely when no key is configured', () => {
  // Sending X-API-Key: "" is not the same as not sending it; an upstream that
  // starts enforcing keys would reject the empty one in a confusing way.
  const headers = clientFor('scrape').defaults.headers;
  if (!process.env.UNIFIED_API_KEY) {
    assert.ok(!('X-API-Key' in headers), 'empty key must not be sent as a header');
  }
});
