/**
 * Security guards added for deployment readiness: SSRF URL checks and the
 * in-memory auth rate limiter. No network: only literal-IP and scheme rules.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { assertPublicUrl, isPrivateAddress } = require('../../src/utils/safeFetch');
const { rateLimit } = require('../../src/middleware/rateLimit');

test('S1. private, loopback, metadata and non-http URLs are refused', () => {
  for (const u of [
    'http://127.0.0.1:8002/', 'http://[::1]/', 'http://10.0.0.5/', 'http://192.168.1.10/',
    'http://169.254.169.254/latest/meta-data', 'http://localhost:3000/', 'file:///etc/passwd',
    'ftp://example.com/x', 'not a url'
  ]) {
    assert.throws(() => assertPublicUrl(u), /not allowed|Invalid URL|Only http/, u);
  }
});

test('S2. public http(s) URLs pass', () => {
  assert.equal(assertPublicUrl('https://example.com/a?b=1').hostname, 'example.com');
  assert.equal(assertPublicUrl('http://8.8.8.8/').hostname, '8.8.8.8');
});

test('S3. address classifier covers IPv4-mapped IPv6 and unique-local', () => {
  assert.equal(isPrivateAddress('::ffff:192.168.0.1'), true);
  assert.equal(isPrivateAddress('fd12::1'), true);
  assert.equal(isPrivateAddress('100.64.1.1'), true);
  assert.equal(isPrivateAddress('1.1.1.1'), false);
});

const fakeRes = () => {
  const res = { statusCode: 200, headers: {}, body: null };
  res.set = (k, v) => { res.headers[k] = v; return res; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
};

test('S4. rate limiter blocks after max hits per key and isolates keys', () => {
  const limit = rateLimit({ windowMs: 60000, max: 3, keyFn: (r) => r.body.email });
  const run = (email) => {
    let passed = false;
    const res = fakeRes();
    limit({ ip: '1.2.3.4', body: { email } }, res, () => { passed = true; });
    return { passed, res };
  };
  for (let i = 0; i < 3; i++) assert.equal(run('a@x').passed, true);
  const blocked = run('a@x');
  assert.equal(blocked.passed, false);
  assert.equal(blocked.res.statusCode, 429);
  assert.ok(Number(blocked.res.headers['Retry-After']) > 0);
  assert.equal(run('b@x').passed, true, 'another account is not affected');
});
