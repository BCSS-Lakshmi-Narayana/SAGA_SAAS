/**
 * tenantEngineContext — the socket. These are the tests that prove the port is not a
 * cosmetic rename: no tenant in scope must be FATAL, and two tenants must never share a
 * cache entry.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { runWithTenant } = require('../../src/config/tenantContext');
const ctx = require('../../src/services/stance/tenantEngineContext');
const { KARNATAKA_INC, KARNATAKA_BJP } = require('./fixtures/rosters');

/** Count loads so caching can be asserted rather than assumed. */
let loads = [];
const FIXTURES = { [KARNATAKA_INC.tenantId]: KARNATAKA_INC, [KARNATAKA_BJP.tenantId]: KARNATAKA_BJP };

ctx.__setLoader(async (tenantId) => {
  loads.push(tenantId);
  const fx = FIXTURES[tenantId];
  if (!fx) throw new Error(`no fixture for ${tenantId}`);
  return { config: fx.config, entities: fx.entities };
});

const reset = () => { loads = []; ctx.invalidate(); };

test('getEngine() THROWS with no tenant in scope', async () => {
  reset();
  // A fallback here would score one tenant's posts against another's camps and look normal.
  await assert.rejects(() => ctx.getEngine(), /outside a tenant context/);
  await assert.rejects(() => ctx.getEngine(), /runWithTenant/, 'the message must say how to fix it');
  assert.equal(loads.length, 0, 'it must not even attempt a load');
});

test('getEngine() resolves the tenant from AsyncLocalStorage', async () => {
  reset();
  const e = await runWithTenant({ tenantId: KARNATAKA_INC.tenantId }, () => ctx.getEngine());
  assert.equal(e.tenantId, KARNATAKA_INC.tenantId);
  assert.equal(e.primaryTargetKey, 'dk-shivakumar');
});

test('two tenants get two different engines', async () => {
  reset();
  const a = await runWithTenant({ tenantId: KARNATAKA_INC.tenantId }, () => ctx.getEngine());
  const b = await runWithTenant({ tenantId: KARNATAKA_BJP.tenantId }, () => ctx.getEngine());
  assert.notEqual(a, b);
  assert.equal(a.entities['dk-shivakumar'].alignment, 'ally');
  assert.equal(b.entities['dk-shivakumar'].alignment, 'opposition');
  assert.deepEqual(loads.sort(), [KARNATAKA_BJP.tenantId, KARNATAKA_INC.tenantId].sort());
});

test('the roster is read ONCE per tenant, not once per post', async () => {
  reset();
  await runWithTenant({ tenantId: KARNATAKA_INC.tenantId }, async () => {
    for (let i = 0; i < 50; i += 1) await ctx.getEngine();
  });
  assert.equal(loads.length, 1, 'a 50-post tick must issue one roster query');
});

test('concurrent cold callers share ONE in-flight load', async () => {
  reset();
  const engines = await runWithTenant({ tenantId: KARNATAKA_INC.tenantId },
    () => Promise.all(Array.from({ length: 20 }, () => ctx.getEngine())));
  assert.equal(loads.length, 1, 'a fan-out must not stampede the database');
  assert.equal(new Set(engines).size, 1, 'and every caller gets the same engine');
});

test('invalidate() forces a reload — Super Admin must call it after every roster write', async () => {
  reset();
  const before = await runWithTenant({ tenantId: KARNATAKA_INC.tenantId }, () => ctx.getEngine());
  assert.equal(ctx.invalidate(KARNATAKA_INC.tenantId), 1);
  const after = await runWithTenant({ tenantId: KARNATAKA_INC.tenantId }, () => ctx.getEngine());
  assert.notEqual(before, after, 'the stale engine must be gone');
  assert.equal(loads.length, 2);
});

test('invalidate() only drops the tenant named', async () => {
  reset();
  await runWithTenant({ tenantId: KARNATAKA_INC.tenantId }, () => ctx.getEngine());
  await runWithTenant({ tenantId: KARNATAKA_BJP.tenantId }, () => ctx.getEngine());
  ctx.invalidate(KARNATAKA_INC.tenantId);
  assert.equal(ctx.stats().size, 1);
  assert.equal(ctx.stats().tenants[0].tenantId, KARNATAKA_BJP.tenantId);
});

test('invalidate() with no argument clears everything and reports how many', async () => {
  reset();
  await runWithTenant({ tenantId: KARNATAKA_INC.tenantId }, () => ctx.getEngine());
  await runWithTenant({ tenantId: KARNATAKA_BJP.tenantId }, () => ctx.getEngine());
  assert.equal(ctx.invalidate(), 2);
  assert.equal(ctx.stats().size, 0);
});

test('a FAILED load is not cached — one bad read must not poison a whole TTL', async () => {
  reset();
  await assert.rejects(() => runWithTenant({ tenantId: 'no-such-tenant' }, () => ctx.getEngine()), /no fixture/);
  assert.equal(ctx.stats().size, 0, 'nothing may be left behind');
  // And a later good read still works.
  const e = await runWithTenant({ tenantId: KARNATAKA_INC.tenantId }, () => ctx.getEngine());
  assert.ok(e);
});

test('getEngineFor requires an explicit id', async () => {
  await assert.rejects(() => ctx.getEngineFor(null), /requires a tenantId/);
});

test('stats() reports what is cached, for operators', async () => {
  reset();
  await runWithTenant({ tenantId: KARNATAKA_INC.tenantId }, () => ctx.getEngine());
  const s = ctx.stats();
  assert.equal(s.size, 1);
  assert.equal(typeof s.ttlMs, 'number');
  assert.ok(s.tenants[0].entities > 0);
  assert.ok(s.tenants[0].aliases > 0);
  assert.equal(s.tenants[0].loading, false);
});

test('a nested tenant context does not leak into the outer one', async () => {
  reset();
  await runWithTenant({ tenantId: KARNATAKA_INC.tenantId }, async () => {
    const outer = await ctx.getEngine();
    const inner = await runWithTenant({ tenantId: KARNATAKA_BJP.tenantId }, () => ctx.getEngine());
    assert.equal(inner.tenantId, KARNATAKA_BJP.tenantId);
    // After the nested block, the outer tenant must still be the one in scope.
    const again = await ctx.getEngine();
    assert.equal(again.tenantId, KARNATAKA_INC.tenantId);
    assert.equal(again, outer);
  });
});
