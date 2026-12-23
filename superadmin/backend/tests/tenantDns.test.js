const test = require('node:test');
const assert = require('node:assert');

process.env.JWT_SECRET = 'test-secret';
process.env.SMTP_ENC_KEY = 'test-key';
process.env.STATE_SAGA_API = 'http://saga.test';

// One fake answers both GoDaddy (axios(config)) and the saga (axios.post/put/delete).
// It replaces the module before anything loads it, so no request can leave the machine.
const zone = { records: [], calls: [], fail: null };
const saga = { calls: [], slug: null };
const httpError = (status, message) => Object.assign(new Error(message), { response: { status, data: { message } } });

const fakeAxios = async ({ method, url, params, data, headers }) => {
  assert.ok(url.startsWith('https://api.godaddy.com/v3/domains/zones/blurasaga.com/dns-records'), url);
  assert.equal(headers.Authorization, 'Bearer test-token');
  zone.calls.push(method);
  if (zone.fail && (zone.fail.on || method) === method) throw httpError(zone.fail.status, 'denied');
  if (method === 'get') return { data: { items: zone.records.filter((r) => r.name === params.name) } };
  if (method === 'post') {
    const record = { recordId: `new-${zone.records.length}`, ...data };
    zone.records.push(record);
    return { data: record, headers: {} };
  }
  const id = url.split('/').pop();
  zone.records = zone.records.filter((r) => r.recordId !== id);
  return { status: 204 };
};
fakeAxios.post = async (url, body) => {
  saga.calls.push('post');
  return { data: { tenant: { id: 't1', slug: saga.slug || body.subdomain, name: body.name }, subdomain_url: 'https://x' } };
};
fakeAxios.put = async (url, body) => { saga.calls.push('put'); return { data: { tenant: { id: 't1', slug: body.slug } } }; };
fakeAxios.delete = async () => { saga.calls.push('delete'); return { data: { message: 'deleted' } }; };
require.cache[require.resolve('axios')] = { id: 'axios', filename: 'axios', loaded: true, exports: fakeAxios };

const dns = require('../src/services/tenantDns');
const Tenant = require('../src/models/Tenant');
const controller = require('../src/controllers/superAdminController');

let mirror; // the one tenant row
Tenant.findOne = () => ({ select: () => ({ lean: async () => (mirror ? { ...mirror } : null) }) });
Tenant.findOneAndUpdate = async (_q, { $set }) => { mirror = { ...mirror, ...$set }; };
Tenant.deleteOne = async () => { mirror = null; };

const IP = '203.0.113.7';
const POLICE = { recordId: 'p1', type: 'A', name: 'cyber', data: '198.51.100.1', ttl: 600 };
const WILDCARD = { recordId: 'w1', type: 'A', name: '*', data: '198.51.100.1', ttl: 600 };

test.beforeEach(() => {
  Object.assign(process.env, { GODADDY_PAT: 'test-token', TENANT_DNS_ZONE: 'blurasaga.com', TENANT_DNS_IP: IP });
  zone.records = [WILDCARD, POLICE]; zone.calls = []; zone.fail = null;
  saga.calls = []; saga.slug = null;
  mirror = null;
});

const run = async (handler, { body = {}, params = {}, query = {} }) => {
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  const permissions = { manage_political_tenants: true, manage_state_tenants: true, manage_police_tenants: true };
  await handler({ body, params, query, superAdmin: { permissions } }, res);
  return res;
};
const create = (body) => run(controller.createTenant, { body: { type: 'state', name: 'App', send_email: false, ...body } });
const rename = (slug) => run(controller.updateTenant, { body: { slug }, params: { tenantId: 't1', type: 'state' } });
const remove = () => run(controller.deleteTenant, { params: { tenantId: 't1', type: 'state' } });
const names = () => zone.records.map((r) => r.name).sort();

test('creating a tenant adds its record; deleting it removes only that record', async () => {
  const made = await create({ subdomain: 'jana' });
  assert.equal(made.body.dns.ok, true);
  assert.deepEqual(zone.records.find((r) => r.name === 'jana'), { recordId: 'new-2', type: 'A', name: 'jana', data: IP, ttl: 600 });
  assert.equal(mirror.dns_record_id, 'new-2');

  const gone = await remove();
  assert.equal(gone.body.dns.ok, true);
  assert.deepEqual(zone.records, [WILDCARD, POLICE]);
});

test('a name another application uses is refused before the tenant is created', async () => {
  const res = await create({ subdomain: 'Cyber' });
  assert.equal(res.code, 409);
  assert.match(res.body.message, /already used/);
  assert.deepEqual(saga.calls, []);
  assert.deepEqual(zone.records, [WILDCARD, POLICE]);
});

test('reserved names are refused even with DNS automation off', async () => {
  delete process.env.GODADDY_PAT;
  const res = await create({ subdomain: 'superadmin' });
  assert.equal(res.code, 409);
  assert.deepEqual(saga.calls, []);
});

test('with DNS automation off a tenant is created and GoDaddy is never called', async () => {
  delete process.env.TENANT_DNS_IP;
  const res = await create({ subdomain: 'jana' });
  assert.equal(res.code, 200);
  assert.equal(res.body.dns, null);
  assert.deepEqual(zone.calls, []);
});

test('the record uses the slug the saga settled on, not the one typed', async () => {
  saga.slug = 'jana-1';
  await create({ subdomain: 'jana' });
  assert.ok(names().includes('jana-1'));
  assert.ok(!names().includes('jana'));
});

test('a GoDaddy failure does not fail the tenant, and says what to do', async () => {
  zone.fail = { status: 403 };
  const res = await create({ subdomain: 'jana' });
  assert.equal(res.code, 200);
  assert.equal(res.body.dns.ok, false);
  assert.match(res.body.dns.message, /not allowed to change DNS.*203\.0\.113\.7/);
  assert.ok(!JSON.stringify(res.body).includes('test-token'));
});

test('a failed add is not repeated', async () => {
  zone.fail = { status: 500, on: 'post' };
  await create({ subdomain: 'jana' });
  assert.equal(zone.calls.filter((c) => c === 'post').length, 1);
});

test('a record set up by hand is used, and stays when the tenant is deleted', async () => {
  const byHand = { recordId: 'h1', type: 'A', name: 'jsp', data: IP, ttl: 3600 };
  zone.records.push(byHand);
  const res = await create({ subdomain: 'jsp' });
  assert.equal(res.body.dns.ok, true);
  assert.ok(!zone.calls.includes('post'));
  await remove();
  assert.ok(zone.records.includes(byHand));
});

test('a record repointed in GoDaddy since is not deleted', async () => {
  await create({ subdomain: 'jana' });
  zone.records.find((r) => r.name === 'jana').data = '198.51.100.9';
  await remove();
  assert.ok(names().includes('jana'));
});

test('changing the subdomain moves the record', async () => {
  await create({ subdomain: 'jana' });
  const res = await rename('janasena');
  assert.equal(res.body.dns.ok, true);
  assert.deepEqual(names(), ['*', 'cyber', 'janasena']);
  await remove();
  assert.deepEqual(names(), ['*', 'cyber']);
});

test('changing the subdomain to a taken name changes nothing', async () => {
  await create({ subdomain: 'jana' });
  saga.calls = [];
  const res = await rename('cyber');
  assert.equal(res.code, 409);
  assert.deepEqual(saga.calls, []);
  assert.deepEqual(names(), ['*', 'cyber', 'jana']);
});

test('police tenants never touch DNS', async () => {
  const res = await create({ type: 'police', subdomain: 'jana' });
  assert.equal(res.code, 200);
  assert.deepEqual(zone.calls, []);
});

test('slugFor follows the saga rule', () => {
  assert.equal(dns.slugFor({ subdomain: ' Jana Sena! ' }), 'jana-sena');
  assert.equal(dns.slugFor({ name: 'AP Watch' }), 'ap-watch');
});
