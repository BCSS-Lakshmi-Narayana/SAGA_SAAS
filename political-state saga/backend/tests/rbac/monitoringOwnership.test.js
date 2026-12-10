/**
 * monitoringOwnership.test.js — per-constituency keyword and source ownership (T5.4).
 *
 * TWO FAILURE DIRECTIONS, AND BOTH ARE SILENT
 * ───────────────────────────────────────────
 *   TOO TIGHT — every keyword and source in both live tenants was written before
 *   these fields existed, so all of them have `owner_user_id: null`. If null read
 *   as "private", shipping this would blank the keyword and profile lists for
 *   every scoped user. Section A pins that an unowned row is SHARED.
 *
 *   TOO LOOSE — if the ownership filter is skipped, or the sources cache serves
 *   one user's narrowed list to the next caller, the feature does nothing while
 *   appearing to work. Sections B and D pin those.
 *
 * Section E pins the thing most worth protecting: this narrows the MANAGEMENT
 * lists only. Collection must keep reading every keyword the tenant has, because
 * a keyword that stops being collected because of who was last looking at a
 * screen is an invisible, permanent data loss.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'src');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');
const stub = (rel, exports) => {
  const p = path.join(SRC, ...rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};

/* ── stubs: userScopeService pulls in models and roleService at require time ── */
stub(['models', 'Source.js'], { find: () => ({ lean: async () => [] }) });
stub(['models', 'Keyword.js'], { find: () => ({ lean: async () => [] }) });
stub(['models', 'Grievance.js'], {});
stub(['models', 'Alert.js'], {});

let ADMIN_ROLES = new Set(['admin']);
stub(['services', 'roleService.js'], {
  ADMIN: 'admin',
  OFFICER: 'level-1',
  isAdminRole: async (_t, slug) => ADMIN_ROLES.has(slug),
  resolveBaseRole: async (_t, slug) => (ADMIN_ROLES.has(slug) ? 'admin' : 'level-1'),
});

const scope = require('../../src/services/userScopeService');

const adminReq = () => ({ tenantId: 't1', baseRole: 'admin', user: { id: 'a1', email: 'a@x.com', role: 'admin' } });
const officerReq = (over = {}) => ({
  tenantId: 't1',
  baseRole: 'level-1',
  user: { id: 'u1', email: 'u1@x.com', role: 'level-1', ...over },
});

/** Does `filter` admit `doc`? Enough of Mongo's semantics for these shapes. */
const admits = (filter, doc) => {
  if (!filter || Object.keys(filter).length === 0) return true;
  const clauses = filter.$or;
  if (!clauses) throw new Error('unexpected filter shape');
  return clauses.some((c) => {
    if ('is_party_wide' in c) return doc.is_party_wide === c.is_party_wide;
    if ('owner_user_id' in c) {
      const want = c.owner_user_id;
      if (want === null) return doc.owner_user_id === null || doc.owner_user_id === undefined;
      if (want && want.$exists === false) return !('owner_user_id' in doc);
      if (want && want.$in) return want.$in.includes(doc.owner_user_id);
    }
    return false;
  });
};

/* ════════════════════════════════════════════════════════════════════════════════════
   A · an unowned row is SHARED. The whole corpus depends on this.
   ══════════════════════════════════════════════════════════════════════════════════ */

test('A. the pre-ownership corpus stays visible', async (t) => {
  await t.test('A1 a scoped user still sees an unowned keyword', async () => {
    const f = await scope.monitoringOwnershipFilter(officerReq());
    assert.ok(admits(f, { owner_user_id: null, is_party_wide: false }),
      'every keyword in both live tenants looks exactly like this today');
  });

  await t.test('A2 and one with the field entirely absent', async () => {
    const f = await scope.monitoringOwnershipFilter(officerReq());
    assert.ok(admits(f, { is_party_wide: false }),
      'a doc written before the field existed has no key at all');
  });

  await t.test('A3 a party-wide row is visible', async () => {
    const f = await scope.monitoringOwnershipFilter(officerReq());
    assert.ok(admits(f, { owner_user_id: 'someone-else', is_party_wide: true }));
  });

  await t.test('A4 their own row is visible, by id or by email', async () => {
    const f = await scope.monitoringOwnershipFilter(officerReq());
    assert.ok(admits(f, { owner_user_id: 'u1', is_party_wide: false }));
    assert.ok(admits(f, { owner_user_id: 'u1@x.com', is_party_wide: false }));
  });

  await t.test("A5 ANOTHER user's private row is NOT visible", async () => {
    const f = await scope.monitoringOwnershipFilter(officerReq());
    assert.ok(!admits(f, { owner_user_id: 'u2', is_party_wide: false }),
      'this is the only thing the filter actually hides');
  });

  await t.test('A6 a user with no identity sees the shared set, not an empty screen', async () => {
    const f = await scope.monitoringOwnershipFilter({ tenantId: 't1', baseRole: 'level-1', user: {} });
    assert.ok(admits(f, { owner_user_id: null }));
    assert.ok(!admits(f, { owner_user_id: 'u2' }));
  });
});

/* ════════════════════════════════════════════════════════════════════════════════════
   B · an admin is not filtered at all
   ══════════════════════════════════════════════════════════════════════════════════ */

test('B. admins see everything', async (t) => {
  await t.test('B1 the filter is empty for an admin', async () => {
    assert.deepEqual(await scope.monitoringOwnershipFilter(adminReq()), {});
  });

  await t.test("B2 a tenant's OWN admin-based role is also unfiltered", async () => {
    // Asked of roleService rather than compared to the literal 'admin': a tenant
    // may name its admin role anything, and a literal check would silently
    // narrow a real administrator's screens.
    ADMIN_ROLES = new Set(['admin', 'state-head']);
    const req = { tenantId: 't1', user: { id: 'x', role: 'state-head' } };
    assert.deepEqual(await scope.monitoringOwnershipFilter(req), {});
    ADMIN_ROLES = new Set(['admin']);
  });

  await t.test('B3 a super admin is unfiltered', async () => {
    const req = { tenantId: 't1', user: { id: 'sa', role: 'superadmin' } };
    assert.deepEqual(await scope.monitoringOwnershipFilter(req), {});
  });
});

/* ════════════════════════════════════════════════════════════════════════════════════
   C · who may change what
   ══════════════════════════════════════════════════════════════════════════════════ */

test('C. canEditMonitoringInput', async (t) => {
  await t.test('C1 an admin may change anything', async () => {
    assert.equal(await scope.canEditMonitoringInput(adminReq(), { owner_user_id: 'u1' }), true);
    assert.equal(await scope.canEditMonitoringInput(adminReq(), { is_party_wide: true }), true);
  });

  await t.test('C2 a scoped user may change their own', async () => {
    assert.equal(await scope.canEditMonitoringInput(officerReq(), { owner_user_id: 'u1' }), true);
    assert.equal(await scope.canEditMonitoringInput(officerReq(), { owner_user_id: 'u1@x.com' }), true);
  });

  await t.test('C3 a scoped user may NOT change a shared or party-wide row', async () => {
    // Deleting either would remove a monitoring input from every other user of
    // the tenant — not one constituency account's call.
    assert.equal(await scope.canEditMonitoringInput(officerReq(), { owner_user_id: null }), false);
    assert.equal(await scope.canEditMonitoringInput(officerReq(), { is_party_wide: true }), false);
    assert.equal(await scope.canEditMonitoringInput(officerReq(), {}), false);
  });

  await t.test("C4 nor another user's row", async () => {
    assert.equal(await scope.canEditMonitoringInput(officerReq(), { owner_user_id: 'u2' }), false);
  });
});

/* ════════════════════════════════════════════════════════════════════════════════════
   D · creation, and the cache that would otherwise undo all of it
   ══════════════════════════════════════════════════════════════════════════════════ */

test('D. ownership on create, and the cache key', async (t) => {
  await t.test("D1 a scoped user's row becomes theirs", async () => {
    assert.deepEqual(await scope.monitoringOwnershipOnCreate(officerReq(), {}),
      { owner_user_id: 'u1', is_party_wide: false });
  });

  await t.test('D2 a scoped user cannot publish party-wide', async () => {
    const out = await scope.monitoringOwnershipOnCreate(officerReq(), { is_party_wide: true });
    assert.equal(out.is_party_wide, false, 'the body must not be able to reach every other user');
  });

  await t.test("D3 an admin's row is shared, not privately theirs", async () => {
    // An administrator configuring the tenant configures it for everyone. Stamping
    // their id would make the tenant's own keyword set invisible to its users.
    assert.deepEqual(await scope.monitoringOwnershipOnCreate(adminReq(), {}),
      { owner_user_id: null, is_party_wide: false });
  });

  await t.test('D4 an admin may publish party-wide explicitly', async () => {
    const out = await scope.monitoringOwnershipOnCreate(adminReq(), { is_party_wide: true });
    assert.equal(out.is_party_wide, true);
  });

  await t.test('D5 a body cannot smuggle an owner in', async () => {
    const out = await scope.monitoringOwnershipOnCreate(officerReq(), { owner_user_id: 'someone-else' });
    assert.equal(out.owner_user_id, 'u1');
  });

  await t.test('D6 the cache key separates every scoped user AND the admins', async () => {
    const a = await scope.monitoringOwnershipCacheKey(adminReq());
    const u1 = await scope.monitoringOwnershipCacheKey(officerReq());
    const u2 = await scope.monitoringOwnershipCacheKey(officerReq({ id: 'u2', email: 'u2@x.com' }));
    assert.equal(a, 'all');
    assert.notEqual(u1, a);
    assert.notEqual(u1, u2);
  });

  await t.test('D7 the sources cache key actually CONTAINS it', () => {
    // Without this, the first scoped user to load the list would populate the
    // cache with their narrowed copy and every later caller — administrators
    // included — would be served it. The feature would read as working.
    const src = read('controllers/sourceController.js');
    const line = src.split('\n').find((l) => l.includes('SOURCES_CACHE_PREFIX}:tenant='));
    assert.ok(line, 'the cache key line still exists');
    assert.match(line, /\$\{ownerKey\}/, 'the ownership discriminator must be in the key');
    assert.match(src, /monitoringOwnershipCacheKey\(req\)/);
  });
});

/* ════════════════════════════════════════════════════════════════════════════════════
   E · COLLECTION IS UNAFFECTED. The most important section in this file.
   ══════════════════════════════════════════════════════════════════════════════════ */

test('E. ownership narrows the management list, never what is collected', async (t) => {
  await t.test('E1 the ingestion reads are scoped by TENANT ONLY', () => {
    const svc = read('services/grievanceService.js');
    // Both keyword reads that drive collection. If an ownership filter ever
    // reached one of these, keywords would stop being monitored according to who
    // last opened a screen — silent, permanent data loss.
    assert.match(svc, /Keyword\.find\(\{ is_active: true, tenant_id: tenantId \}\)/);
    assert.match(svc, /const keywordQuery = \{ is_active: true \};/);
    assert.ok(!/monitoringOwnershipFilter/.test(svc),
      'grievanceService must not import or apply the ownership filter');
  });

  await t.test('E2 monitorService does not apply it either', () => {
    const svc = read('services/monitorService.js');
    assert.ok(!/monitoringOwnershipFilter|canEditMonitoringInput/.test(svc));
  });

  await t.test('E3 the keyword controller says so, in the code', () => {
    const ctrl = read('controllers/keywordController.js');
    assert.match(ctrl, /monitoringOwnershipFilter\(req\)/);
    assert.match(ctrl, /MANAGEMENT list only/i,
      'the distinction is load-bearing enough to be written down where it is applied');
  });
});

/* ════════════════════════════════════════════════════════════════════════════════════
   F · wiring and schema
   ══════════════════════════════════════════════════════════════════════════════════ */

test('F. the fields exist and the controllers use them', async (t) => {
  await t.test('F1 Source carries the same three fields as Keyword', () => {
    const src = read('models/Source.js');
    for (const field of ['owner_user_id', 'is_party_wide', 'constituency']) {
      assert.match(src, new RegExp(`${field}:`), `Source is missing ${field}`);
    }
    const kw = read('models/Keyword.js');
    for (const field of ['owner_user_id', 'is_party_wide', 'constituency']) {
      assert.match(kw, new RegExp(`${field}:`), `Keyword is missing ${field}`);
    }
  });

  await t.test('F2 both controllers IMPORT the helpers they call', () => {
    // An unimported call passes `node --check`, loads fine, and throws a
    // ReferenceError the first time a user opens the screen.
    for (const f of ['controllers/keywordController.js', 'controllers/sourceController.js']) {
      assert.match(read(f), /require\('\.\.\/services\/userScopeService'\)/, `${f} missing the import`);
    }
  });

  await t.test('F3 every write path is guarded', () => {
    const kw = read('controllers/keywordController.js');
    assert.match(kw, /canEditMonitoringInput\(req, keyword\)/);
    const src = read('controllers/sourceController.js');
    const guards = (src.match(/canEditMonitoringInput\(req, source\)/g) || []).length;
    assert.equal(guards, 2, 'update AND delete must both be guarded');
  });

  await t.test('F4 ownership is applied AFTER the body is spread', () => {
    // Order matters: spreading the body last would let a request set its own
    // owner_user_id and is_party_wide, which is the whole point of the guard.
    const kw = read('controllers/keywordController.js');
    const payload = kw.slice(kw.indexOf('const payload = {'), kw.indexOf('if (typeof payload.keyword'));
    assert.ok(
      payload.indexOf('req.body') < payload.indexOf('monitoringOwnershipOnCreate'),
      'monitoringOwnershipOnCreate must come after the body spread',
    );
  });

  await t.test('F5 the YouTube channel sync no longer reads keywords unscoped', () => {
    const routes = read('routes/youtube.routes.js');
    assert.ok(!/Keyword\.find\(\{ is_active: true \}\)/.test(routes),
      'an unscoped read hands this tenant every other tenant\'s keywords in shared-DB mode');
    assert.match(routes, /Keyword\.find\(withTenant\(req, \{ is_active: true \}\)\)/);
    assert.match(routes, /require\('\.\.\/utils\/tenantFilter'\)/);
  });
});
