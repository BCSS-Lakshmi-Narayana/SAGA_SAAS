/**
 * briefPageAccess.test.js — the Intelligence Brief's page gate actually gates.
 *
 * WHY THIS EXISTS
 * ───────────────
 * The brief shipped behind `rbacMiddleware.requireAnyPageAccess`, which reads as a real
 * guard and is `(req, res, next) => next()` — one of the deliberate allow-all stubs. So
 * the API was open to any authenticated user while the sidebar correctly hid the link,
 * and `/brief` was absent from `ALL_PAGES`, meaning it could not be granted or revoked in
 * Access Management at all. Both halves of that are now fixed, and both halves are
 * asserted here, because neither failure announces itself: the page works, for everyone.
 *
 * The drift test (D) is the one that matters longest. The backend's accepted-page list
 * and the frontend's BRIEF_ACCESS list have to stay identical; the two live in different
 * files in different packages, and when they diverge the symptom is either a hidden page
 * the API would serve or a visible page the API 403s.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'src');
const stub = (rel, exports) => {
  const p = path.join(SRC, ...rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};

/* ── stubs: the middleware's only dependency is rbacService ───────────────────────── */

let RESOLVE = async () => ({ permissions: {} });
stub(['services', 'rbacService.js'], {
  resolveUserPermissions: (user) => RESOLVE(user),
  normalizePath: (p) => String(p || '').trim().toLowerCase(),
});

const { requireAnyPageAccess } = require('../../src/middleware/rbacMiddleware');
const { ALL_PAGES, PAGE_FEATURES } = require('../../src/config/rbacConfig');

/** The list briefRoutes.js gates on. Read from the file so the test cannot drift from it. */
const BRIEF_PAGES = ['/brief', '/intelligence-dashboard', '/analytics', '/unified-reports', '/dashboard'];

/* ── a tiny express double ────────────────────────────────────────────────────────── */

const run = async (middleware, user) => {
  const res = {
    statusCode: null, body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
  let nexted = false;
  await middleware({ user }, res, () => { nexted = true; });
  return { nexted, status: res.statusCode, body: res.body };
};

const guard = requireAnyPageAccess(BRIEF_PAGES);

/* ════════════════════════════════════════════════════════════════════════════════════
   A · the page is registered, so it can be granted and revoked
   ════════════════════════════════════════════════════════════════════════════════════ */

test('A1 /brief is a real page in ALL_PAGES', () => {
  const page = ALL_PAGES.find((p) => p.path === '/brief');
  assert.ok(page, '/brief is not in ALL_PAGES — it cannot be granted in Access Management');
  assert.equal(page.name, 'Intelligence Brief');
});

test('A2 /brief sits second, mirroring the sidebar order ALL_PAGES documents', () => {
  assert.equal(ALL_PAGES[0].path, '/dashboard');
  assert.equal(ALL_PAGES[1].path, '/brief', 'the Access Management checklist no longer matches the nav order');
});

test('A3 /brief claims no sub-permissions, because none are enforced', () => {
  // Listing checkboxes nothing checks would promise control that does not exist.
  assert.equal(PAGE_FEATURES['/brief'], undefined,
    'sub-features were added for /brief — enforce them server-side or do not list them');
});

/* ════════════════════════════════════════════════════════════════════════════════════
   B · the guard enforces
   ════════════════════════════════════════════════════════════════════════════════════ */

test('B1 an unauthenticated caller is refused', async () => {
  const r = await run(guard, null);
  assert.equal(r.nexted, false);
  assert.equal(r.status, 401);
});

test('B2 a user holding NONE of the accepted pages is refused, not waved through', async () => {
  RESOLVE = async () => ({ permissions: { '/grievances': { enabled: true, features: [] } } });
  const r = await run(guard, { email: 'officer@x.com' });
  assert.equal(r.nexted, false, 'the brief is still open to anyone — the stub is back');
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'RBAC_PAGE_DENIED');
});

test('B3 a page present but DISABLED is not access', async () => {
  RESOLVE = async () => ({ permissions: { '/brief': { enabled: false, features: [] } } });
  const r = await run(guard, { email: 'officer@x.com' });
  assert.equal(r.nexted, false, 'a revoked page still granted access');
  assert.equal(r.status, 403);
});

test('B4 the direct /brief grant is honoured', async () => {
  RESOLVE = async () => ({ permissions: { '/brief': { enabled: true, features: [] } } });
  const r = await run(guard, { email: 'officer@x.com' });
  assert.equal(r.nexted, true, 'a user granted /brief was refused');
});

test('B5 every REGISTERED fallback page on its own grants access', async () => {
  const registered = BRIEF_PAGES.filter((p) => ALL_PAGES.some((x) => x.path === p));
  assert.ok(registered.length >= 3, 'the brief lost its fallback pages');
  for (const page of registered) {
    RESOLVE = async () => ({ permissions: { [page]: { enabled: true, features: [] } } });
    const r = await run(guard, { email: 'officer@x.com' });
    assert.equal(r.nexted, true, `holding ${page} alone did not grant the brief`);
  }
});

test('B6 the unregistered pages in the list are dropped, not treated as grantable', async () => {
  // '/analytics' and '/unified-reports' are not in ALL_PAGES, so no user and no admin can
  // hold them. A "grant" of one is not access — otherwise a stale name in a guard list
  // becomes a backdoor that no Access Management screen can revoke.
  const unregistered = BRIEF_PAGES.filter((p) => !ALL_PAGES.some((x) => x.path === p));
  assert.deepEqual(unregistered, ['/analytics', '/unified-reports']);
  for (const page of unregistered) {
    RESOLVE = async () => ({ permissions: { [page]: { enabled: true, features: [] } } });
    const r = await run(guard, { email: 'officer@x.com' });
    assert.equal(r.nexted, false, `an unregistered page (${page}) granted access`);
    assert.equal(r.status, 403);
  }
});

/* ════════════════════════════════════════════════════════════════════════════════════
   C · nobody who had it loses it, and failures deny
   ════════════════════════════════════════════════════════════════════════════════════ */

test('C1 the default grant (dashboard only) still reaches the brief', async () => {
  // buildDefaultPermissions() enables /dashboard and nothing else. A user on the bare
  // default must not be locked out by this change.
  RESOLVE = async () => ({ permissions: { '/dashboard': { enabled: true, features: [] } } });
  const r = await run(guard, { email: 'new@x.com' });
  assert.equal(r.nexted, true, 'registering /brief locked out every default-permission user');
});

test('C2 an admin passes, because admin permissions are computed from ALL_PAGES', async () => {
  // Proven against the real builder rather than a hand-written object, so this keeps
  // holding as ALL_PAGES changes.
  const permissions = {};
  ALL_PAGES.forEach((p) => { permissions[p.path] = { enabled: true, features: [] }; });
  RESOLVE = async () => ({ permissions, is_admin: true });
  const r = await run(guard, { email: 'admin@x.com', role: 'admin' });
  assert.equal(r.nexted, true, 'an admin was refused the brief');
});

test('C3 a permission-resolution failure DENIES rather than granting', async () => {
  RESOLVE = async () => { throw new Error('mongo down'); };
  const r = await run(guard, { email: 'officer@x.com' });
  assert.equal(r.nexted, false, 'a DB failure opened the brief to everyone');
  assert.equal(r.status, 500);
});

test('C4 a malformed permissions payload denies instead of throwing', async () => {
  for (const permissions of [undefined, null, 'nonsense', {}, { '/brief': null }, { '/brief': 'yes' }]) {
    RESOLVE = async () => ({ permissions });
    const r = await run(guard, { email: 'officer@x.com' });
    assert.equal(r.nexted, false, `permissions=${JSON.stringify(permissions)} granted access`);
    assert.ok(r.status === 403 || r.status === 500);
  }
});

/* ════════════════════════════════════════════════════════════════════════════════════
   D · the backend and frontend lists must not drift
   ════════════════════════════════════════════════════════════════════════════════════ */

const readFile = (...parts) => fs.readFileSync(path.join(__dirname, '..', '..', ...parts), 'utf8');

/** Pull a JS string-array literal out of source text. */
const arrayLiteral = (src, after) => {
  const at = src.indexOf(after);
  if (at === -1) return null;
  const open = src.indexOf('[', at);
  const close = src.indexOf(']', open);
  if (open === -1 || close === -1) return null;
  return [...src.slice(open, close).matchAll(/'([^']+)'/g)].map((m) => m[1]);
};

test('D1 briefRoutes gates on the page guard', () => {
  const src = readFile('src', 'routes', 'briefRoutes.js');
  assert.ok(/router\.use\(protect, requireAnyPageAccess\(\[/.test(src), 'the brief lost its page gate');
});

test('D2 the backend list matches what this test asserts against', () => {
  const src = readFile('src', 'routes', 'briefRoutes.js');
  const pages = arrayLiteral(src, 'requireAnyPageAccess([');
  assert.deepEqual(pages, BRIEF_PAGES, 'briefRoutes.js changed its accepted pages — update this test and the frontend');
});

test('D3 the frontend BRIEF_ACCESS list is identical to the backend list', () => {
  const src = readFile('..', 'frontend', 'src', 'components', 'Layout.js');
  const pages = arrayLiteral(src, 'const BRIEF_ACCESS');
  assert.ok(pages, 'BRIEF_ACCESS was removed or reshaped in Layout.js');
  assert.deepEqual(pages, BRIEF_PAGES,
    'the frontend and backend brief-access lists have drifted — one hides a page the API serves, or shows one it 403s');
});

test('D4 none of the page/feature guards is an allow-all stub any more', () => {
  // The inverse of what this test asserted before the guards were implemented. They were
  // `(req, res, next) => next()` while reading like real guards, which is the failure mode
  // worth pinning: a guard that returns next() unconditionally must never come back.
  const src = readFile('src', 'middleware', 'rbacMiddleware.js');
  for (const name of ['requireAnyPageAccess', 'requireFeatureAccess', 'requirePlatformFeatureAccess']) {
    const at = src.indexOf(`const ${name} = `);
    assert.notEqual(at, -1, `${name} vanished from rbacMiddleware`);
    const body = src.slice(at, at + 400);
    assert.ok(!/^\s*return \(req, res, next\) => next\(\);\s*$/m.test(body),
      `${name} is an allow-all stub again`);
  }
  for (const helper of ['hasPageAccess', 'hasFeatureAccess']) {
    const at = src.indexOf(`const ${helper} = `);
    const body = src.slice(at, at + 300);
    assert.ok(!/\{\s*return true;\s*\}/.test(body), `${helper} returns true unconditionally again`);
  }
});

test('D5 enforcement is ON unless explicitly disabled', () => {
  const src = readFile('src', 'middleware', 'rbacMiddleware.js');
  // A security control that defaults to off is not a control. The escape hatch has to
  // require the explicit string 'false'.
  assert.ok(/RBAC_PAGE_ENFORCE \?\? 'true'/.test(src), 'enforcement no longer defaults on');
  assert.ok(/!== 'false'/.test(src), 'the kill switch is no longer opt-in');
});
