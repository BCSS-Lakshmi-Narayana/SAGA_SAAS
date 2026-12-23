/**
 * tenantMiddleware — which tenant a request lands on.
 *
 * The lookup service is replaced with an in-memory registry, so this runs without a DB.
 * The case that matters: in dev the page is on "<slug>.localhost:3002" but the API is
 * called on bare "localhost:8002", so the page's subdomain (its Origin) must name the
 * tenant, and must win over a tenant whose domain column is "localhost".
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const lookupPath = path.join(__dirname, '../../src/services/tenantLookupService.js');
const TENANTS = [
  { id: 't-jsp', slug: 'jsp', domain: 'localhost' },
  { id: 't-lok', slug: 'lokesh', domain: 'lokesh.example.in' },
];
require.cache[lookupPath] = {
  id: lookupPath, filename: lookupPath, loaded: true,
  exports: {
    findTenantBySlug: async (slug) => TENANTS.find((t) => t.slug === slug) || null,
    findTenantByDomain: async (host) => TENANTS.find((t) => t.domain === host) || null,
  },
};
const tenantMiddleware = require('../../src/middleware/tenantMiddleware');

const run = (headers) => new Promise((resolve) => {
  const req = { headers };
  const res = { status(c) { this.c = c; return this; }, json(b) { resolve({ status: this.c, body: b }); } };
  tenantMiddleware(req, res, () => resolve({ slug: req.tenantSlug }));
});

test('a page on a tenant subdomain opens that tenant through a bare API host', async () => {
  assert.equal((await run({ host: 'localhost:8002', origin: 'http://lokesh.localhost:3002' })).slug, 'lokesh');
});

test('plain localhost keeps the domain-column tenant', async () => {
  assert.equal((await run({ host: 'localhost:8002', origin: 'http://localhost:3002' })).slug, 'jsp');
  assert.equal((await run({ host: 'localhost:8002' })).slug, 'jsp');
});

test('an unknown subdomain is refused, never another tenant', async () => {
  assert.equal((await run({ host: 'localhost:8002', origin: 'http://nosuch.localhost:3002' })).status, 403);
});

test('the request host subdomain wins over the Origin', async () => {
  assert.equal((await run({ host: 'lokesh.example.in', origin: 'http://jsp.localhost:3002' })).slug, 'lokesh');
});

test('www and bare IPs in the Origin name no tenant', async () => {
  assert.equal((await run({ host: 'localhost:8002', origin: 'http://www.example.in' })).slug, 'jsp');
  assert.equal((await run({ host: 'localhost:8002', origin: 'http://10.0.0.5:3002' })).slug, 'jsp');
});
