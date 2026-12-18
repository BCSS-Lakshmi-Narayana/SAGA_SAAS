/**
 * policyDefaultsSeed.test.js — a tenant with no categories gets the defaults.
 *
 * A new tenant (JSP) had no policy mappings, loaded an empty list, and every post
 * reached the model with "0 allowed categories". mappingService now seeds the
 * 14 defaults into the tenant's own database the first time it has none.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'src');
const stub = (rel, exports) => {
  const p = path.join(SRC, ...rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};

let ROWS = [];
let TENANT = 't-new';
stub(['models', 'PolicyMapping.js'], {
  countDocuments: async () => ROWS.length,
  find: async (q) => ROWS.filter((r) => q.is_active === undefined || r.is_active === q.is_active),
  updateOne: async (filter, update) => {
    if (!ROWS.some((r) => r.tenant_id === filter.tenant_id && r.category_id === filter.category_id)) {
      ROWS.push({ ...update.$setOnInsert });
    }
  },
});
stub(['config', 'tenantContext.js'], { getTenantId: () => TENANT });

const mappingService = require(path.join(SRC, 'services', 'mappingService'));

test('a tenant with no categories is seeded with all 14 defaults, each with a definition', async () => {
  ROWS = []; TENANT = 't-new';
  mappingService.byTenant.clear();
  await mappingService.loadMappings();
  assert.equal(ROWS.length, 14);
  assert.ok(ROWS.every((r) => r.tenant_id === 't-new' && r.definition && r.severity_level && r.is_active));
  assert.equal(mappingService.mappingData.category_mappings.length, 14);
  assert.ok(ROWS.some((r) => r.category_id === 'Normal'));
});

test('a tenant that already has categories is left alone', async () => {
  ROWS = [{ tenant_id: 't-old', category_id: 'Normal', definition: 'x', is_active: true },
    { tenant_id: 't-old', category_id: 'Abusive', definition: 'x', is_active: false }];
  TENANT = 't-old';
  mappingService.byTenant.clear();
  await mappingService.loadMappings();
  assert.equal(ROWS.length, 2, 'nothing added');
  assert.equal(mappingService.mappingData.category_mappings.length, 1, 'switched-off category stays off');
});

test('no tenant in scope: nothing is written', async () => {
  ROWS = []; TENANT = null;
  assert.equal(await mappingService.seedDefaultsIfEmpty(), 0);
  assert.equal(ROWS.length, 0);
});
