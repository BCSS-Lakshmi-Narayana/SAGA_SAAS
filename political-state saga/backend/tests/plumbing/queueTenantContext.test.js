// A queued job must run in the tenant scope of whoever queued it, not of the job that
// happened to free the slot.
const test = require('node:test');
const assert = require('node:assert');
const { runWithTenant, getTenantId } = require('../../src/config/tenantContext');
const ollamaQueue = require('../../src/services/pipeline/ollamaQueue');
const pool = require('../../src/services/pipeline/tenantWorkerPool');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('ollamaQueue: every job sees its own tenant even when it waited for a slot', async () => {
  const tenants = Array.from({ length: ollamaQueue.MAX * 4 }, (_, i) => `t${i}`);
  const seen = await Promise.all(tenants.map((t) => runWithTenant({ tenantId: t }, () => (
    ollamaQueue.run(async () => { await sleep(5); return getTenantId(); }, { key: t, priority: 'bulk' })
  ))));
  assert.deepStrictEqual(seen, tenants);
});

test('tenantWorkerPool: every job sees its own tenant even when it waited for a slot', async () => {
  const tenants = Array.from({ length: 12 }, (_, i) => `p${i}`);
  const out = await Promise.all(tenants.map((t) => runWithTenant({ tenantId: t }, () => (
    pool.submit(`k-${t}`, async () => { await sleep(5); return getTenantId(); })
  ))));
  assert.deepStrictEqual(out.map((o) => o.result), tenants);
});
