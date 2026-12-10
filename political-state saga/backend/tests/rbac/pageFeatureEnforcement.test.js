/**
 * pageFeatureEnforcement.test.js — the page/feature RBAC layer, now that it enforces.
 *
 * WHY THIS EXISTS
 * ───────────────
 * Every page and feature guard in `rbacMiddleware` was an allow-all stub —
 * `(req, res, next) => next()` and `return true` — while reading like a real guard. The
 * grants configured in Access Management were enforced on the frontend only: the sidebar
 * hid the link, the API served anyone who asked directly.
 *
 * Turning them on naively breaks the product, and section E is the proof: the guards name
 * pages and features that were later deleted from `rbacConfig`, so a faithful
 * implementation would 403 even a tenant ADMIN on five routers. That is why RULE A and
 * RULE B exist, and section E is the test that would have caught it.
 *
 * READ SECTION E FIRST if you are about to "tidy up" those rules.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'src');
const stub = (rel, exports) => {
  const p = path.join(SRC, ...rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};

let RESOLVE = async () => ({ permissions: {}, is_admin: false });
stub(['services', 'rbacService.js'], { resolveUserPermissions: (u) => RESOLVE(u) });

const {
  loadUserPermissions, hasPageAccess, hasFeatureAccess,
  requireAnyPageAccess, requireFeatureAccess, requirePlatformFeatureAccess,
} = require('../../src/middleware/rbacMiddleware');
const { ALL_PAGES, PAGE_FEATURES, GRIEVANCE_FEATURE_ALIASES } = require('../../src/config/rbacConfig');

/* ── express double ───────────────────────────────────────────────────────────────── */

const mkRes = () => ({
  statusCode: null, body: null,
  status(c) { this.statusCode = c; return this; },
  json(p) { this.body = p; return this; },
});

const run = async (mw, req) => {
  const res = mkRes();
  let nexted = false;
  await mw(req, res, () => { nexted = true; });
  return { nexted, status: res.statusCode, body: res.body, req };
};

const userWith = (permissions, extra = {}) => ({
  user: { email: 'officer@x.com', role: 'officer', ...extra },
  rbac: { isSuperAdmin: false, is_admin: false, permissions },
});

/** Exactly what rbacService.buildAdminPermissions() produces. */
const adminPermissions = () => {
  const p = {};
  ALL_PAGES.forEach((pg) => {
    p[pg.path] = { enabled: true, features: (PAGE_FEATURES[pg.path] || []).map((f) => f.id) };
  });
  return p;
};

/* ════════════════════════════════════════════════════════════════════════════════════
   A · loadUserPermissions actually loads
   ════════════════════════════════════════════════════════════════════════════════════ */

test('A1 loadUserPermissions puts the real grants on req.rbac', async () => {
  RESOLVE = async () => ({ permissions: { '/alerts': { enabled: true, features: ['negative'] } }, is_admin: false });
  const req = { user: { email: 'o@x.com', role: 'officer' } };
  const r = await run(loadUserPermissions, req);

  assert.equal(r.nexted, true);
  assert.deepEqual(req.rbac.permissions['/alerts'].features, ['negative'],
    'req.rbac.permissions is not populated — every route resolver reading it sees nothing');
});

test('A2 the shape matches what the route resolvers already read', async () => {
  // alertRoutes.resolveAlertStatusFromQuery reads req.rbac?.permissions?.['/alerts']?.features
  RESOLVE = async () => ({ permissions: { '/alerts': { enabled: true, features: ['viral'] } } });
  const req = { user: { email: 'o@x.com' } };
  await run(loadUserPermissions, req);
  assert.deepEqual(req.rbac?.permissions?.['/alerts']?.features, ['viral']);
});

test('A3 a resolution failure denies with 500, never continues', async () => {
  RESOLVE = async () => { throw new Error('mongo down'); };
  const r = await run(loadUserPermissions, { user: { email: 'o@x.com' } });
  assert.equal(r.nexted, false, 'a DB failure let the request through unauthorised');
  assert.equal(r.status, 500);
});

test('A4 permissions already loaded are not re-fetched', async () => {
  let calls = 0;
  RESOLVE = async () => { calls += 1; return { permissions: {} }; };
  const req = userWith({ '/alerts': { enabled: true, features: [] } });
  await run(loadUserPermissions, req);
  assert.equal(calls, 0, 'permissions were resolved again for a request that already had them');
});

/* ════════════════════════════════════════════════════════════════════════════════════
   B · the helpers enforce
   ════════════════════════════════════════════════════════════════════════════════════ */

test('B1 hasPageAccess reflects the grant', () => {
  const req = userWith({ '/alerts': { enabled: true, features: [] }, '/events': { enabled: false, features: [] } });
  assert.equal(hasPageAccess(req, '/alerts'), true);
  assert.equal(hasPageAccess(req, '/events'), false, 'a disabled page read as access');
  assert.equal(hasPageAccess(req, '/grievances'), false, 'an absent page read as access');
});

test('B2 hasPageAccess with no permissions loaded fails closed', () => {
  assert.equal(hasPageAccess({ user: { email: 'o@x.com' } }, '/alerts'), false,
    'a route that forgot loadUserPermissions would be wide open');
});

test('B3 an admin and a superadmin pass everything', () => {
  const admin = { user: {}, rbac: { is_admin: true, permissions: {} } };
  const su = { user: {}, rbac: { isSuperAdmin: true, permissions: {} } };
  for (const req of [admin, su]) {
    assert.equal(hasPageAccess(req, '/anything'), true);
    assert.equal(hasFeatureAccess(req, '/alerts', 'negative'), true);
  }
});

test('B4 a REGISTERED feature is enforced', () => {
  const req = userWith({ '/alerts': { enabled: true, features: ['negative'] } });
  assert.equal(hasFeatureAccess(req, '/alerts', 'negative'), true);
  assert.equal(hasFeatureAccess(req, '/alerts', 'viral'), false, 'an ungranted feature was allowed');
});

test('B5 a feature on a page the user does not hold is refused', () => {
  const req = userWith({ '/events': { enabled: true, features: [] } });
  assert.equal(hasFeatureAccess(req, '/alerts', 'negative'), false);
});

/* ════════════════════════════════════════════════════════════════════════════════════
   C · RULE A — an unregistered page cannot be required
   ════════════════════════════════════════════════════════════════════════════════════ */

test('C1 a guard naming only unregistered pages passes authenticated callers', async () => {
  // '/announcements' is not in ALL_PAGES, so nobody — admin included — can hold it.
  // Requiring it would take the route away from everyone, which is worse than the bug.
  const guard = requireAnyPageAccess(['/announcements']);
  RESOLVE = async () => ({ permissions: {} });
  const r = await run(guard, { user: { email: 'o@x.com' } });
  assert.equal(r.nexted, true, 'a stale guard list became deny-all');
});

test('C2 ...but it still refuses an UNAUTHENTICATED caller', async () => {
  const guard = requireAnyPageAccess(['/announcements']);
  const r = await run(guard, {});
  assert.equal(r.nexted, false, 'an unregistered page list turned the route fully public');
  assert.equal(r.status, 401);
});

test('C3 a mixed list enforces only the registered pages', async () => {
  const guard = requireAnyPageAccess(['/unified-reports', '/grievances']);
  RESOLVE = async () => ({ permissions: { '/grievances': { enabled: true, features: [] } } });
  assert.equal((await run(guard, { user: { email: 'o@x.com' } })).nexted, true);

  RESOLVE = async () => ({ permissions: { '/unified-reports': { enabled: true, features: [] } } });
  const r = await run(guard, { user: { email: 'o@x.com' } });
  assert.equal(r.nexted, false, 'a grant of an unregistered page became a backdoor');
  assert.equal(r.status, 403);
});

test('C4 denial names the pages the caller actually needs', async () => {
  const guard = requireAnyPageAccess(['/unified-reports', '/grievances']);
  RESOLVE = async () => ({ permissions: {} });
  const r = await run(guard, { user: { email: 'o@x.com' } });
  assert.equal(r.body.code, 'RBAC_PAGE_DENIED');
  assert.deepEqual(r.body.required_pages, ['/unified-reports', '/grievances']);
});

/* ════════════════════════════════════════════════════════════════════════════════════
   D · RULE B — an unregistered feature cannot be required
   ════════════════════════════════════════════════════════════════════════════════════ */

test('D1 an unregistered feature falls back to page access', () => {
  // 'reports' is NOT in PAGE_FEATURES['/grievances'], so no user and no admin holds it.
  assert.ok(!(PAGE_FEATURES['/grievances'] || []).some((f) => f.id === 'reports'),
    "this test is moot now that '/grievances' has a 'reports' feature — enforce it instead");
  const req = userWith({ '/grievances': { enabled: true, features: [] } });
  assert.equal(hasFeatureAccess(req, '/grievances', 'reports'), true,
    'requiring an ungrantable feature 403s everyone, including admins');
});

test('D2 the fallback does NOT extend to a user without the page', () => {
  const req = userWith({ '/alerts': { enabled: true, features: [] } });
  assert.equal(hasFeatureAccess(req, '/grievances', 'reports'), false,
    'RULE B leaked into a page-level bypass');
});

/* ════════════════════════════════════════════════════════════════════════════════════
   E · THE REGRESSION THAT MATTERS — an admin must pass every real guard chain
   ════════════════════════════════════════════════════════════════════════════════════ */

/**
 * The exact guard chains from routes/, evaluated against admin permissions.
 * Before RULE A and RULE B, five of these 403'd a tenant admin.
 */
const CHAINS = {
  'criticismRoutes page': (req) => hasPageAccess(req, '/unified-reports') || hasPageAccess(req, '/grievances'),
  'criticismRoutes feature': (req) => hasPageAccess(req, '/unified-reports')
    || (hasPageAccess(req, '/grievances') && hasFeatureAccess(req, '/grievances', 'reports')),
  'queryRoutes feature': (req) => hasPageAccess(req, '/unified-reports')
    || (hasPageAccess(req, '/grievances') && hasFeatureAccess(req, '/grievances', 'reports')),
  'suggestionRoutes feature': (req) => hasPageAccess(req, '/unified-reports')
    || (hasPageAccess(req, '/grievances') && hasFeatureAccess(req, '/grievances', 'reports')),
  'grievanceWorkflow feature': (req) => hasPageAccess(req, '/unified-reports')
    || (hasPageAccess(req, '/grievances') && hasFeatureAccess(req, '/grievances', 'reports')),
  'reportRoutes': (req) => hasPageAccess(req, '/reports') || hasPageAccess(req, '/unified-reports')
    || (hasPageAccess(req, '/alerts') && hasFeatureAccess(req, '/alerts', 'reports')),
  'instagramStoryRoutes': (req) => hasPageAccess(req, '/alerts') || hasPageAccess(req, '/instagram-monitor')
    || (hasPageAccess(req, '/monitors') && hasFeatureAccess(req, '/monitors', 'instagram')),
};

test('E1 a tenant ADMIN passes every guard chain in routes/', () => {
  const req = { user: { email: 'admin@x.com', role: 'admin' }, rbac: { is_admin: true, permissions: adminPermissions() } };
  for (const [name, chain] of Object.entries(CHAINS)) {
    assert.equal(chain(req), true, `an ADMIN would be 403d by ${name}`);
  }
});

test('E2 a non-admin with the real page grants passes the report chains too', () => {
  // The realistic case: an officer granted Mentions and Alerts in Access Management, with
  // the feature checkboxes that actually exist on those pages.
  const req = userWith({
    '/grievances': { enabled: true, features: ['sentiment_leaders', 'add_tweet'] },
    '/alerts': { enabled: true, features: ['negative', 'viral'] },
  });
  for (const name of ['criticismRoutes page', 'criticismRoutes feature', 'queryRoutes feature',
    'suggestionRoutes feature', 'grievanceWorkflow feature', 'reportRoutes', 'instagramStoryRoutes']) {
    assert.equal(CHAINS[name](req), true, `a granted officer would be 403d by ${name}`);
  }
});

test('E3 a user granted NOTHING relevant is still refused — the rules are not a bypass', () => {
  const req = userWith({ '/dashboard': { enabled: true, features: [] } });
  for (const name of ['criticismRoutes feature', 'queryRoutes feature', 'reportRoutes', 'instagramStoryRoutes']) {
    assert.equal(CHAINS[name](req), false, `${name} let through a user with no relevant grant`);
  }
});

/* ════════════════════════════════════════════════════════════════════════════════════
   F · requireFeatureAccess honours its real signature
   ════════════════════════════════════════════════════════════════════════════════════ */

test('F1 the resolver picks the feature off the request', async () => {
  const guard = requireFeatureAccess('/alerts', (req) => req.query.status);
  RESOLVE = async () => ({ permissions: { '/alerts': { enabled: true, features: ['negative'] } } });

  assert.equal((await run(guard, { user: {}, query: { status: 'negative' } })).nexted, true);
  const denied = await run(guard, { user: {}, query: { status: 'viral' } });
  assert.equal(denied.nexted, false, 'an ungranted alert category was served');
  assert.equal(denied.body.code, 'RBAC_FEATURE_DENIED');
});

test('F2 aliases map a request value onto the registered feature id', async () => {
  // Aliased ONTO A REGISTERED FEATURE on purpose. An earlier version of this test used the
  // live GRIEVANCE_FEATURE_ALIASES (escalated -> pending), and 'pending' is not in
  // PAGE_FEATURES['/grievances'] — so RULE B waved it through and the test passed whether
  // or not aliasing worked at all. 'negative' IS a registered feature of '/alerts', so the
  // denial below is real and the alias is what flips it.
  const aliases = { bad: 'negative' };
  const guard = requireFeatureAccess('/alerts', (req) => req.query.tab, { aliases });
  RESOLVE = async () => ({ permissions: { '/alerts': { enabled: true, features: ['negative'] } } });

  const aliased = await run(guard, { user: {}, query: { tab: 'bad' } });
  assert.equal(aliased.nexted, true, 'the alias was not applied, so a granted tab was refused');

  // Same guard, a value with no alias and no grant: must still be refused.
  const plain = await run(guard, { user: {}, query: { tab: 'viral' } });
  assert.equal(plain.nexted, false, 'aliasing turned the feature check off');
});

test('F2b the live escalated->pending alias points at a feature nobody can hold', () => {
  // Recorded, not asserted as correct: 'pending' is not in PAGE_FEATURES['/grievances'],
  // so this alias resolves to something ungrantable and RULE B accepts page access instead.
  // Either register 'pending' as a grievance feature or drop the alias.
  assert.equal(GRIEVANCE_FEATURE_ALIASES.escalated, 'pending');
  const registered = (PAGE_FEATURES['/grievances'] || []).map((f) => f.id);
  assert.ok(!registered.includes('pending'),
    "'pending' is now registered — make the escalated->pending alias enforce properly");
});

test('F3 allowWhenMissing decides what an unnamed feature means', async () => {
  RESOLVE = async () => ({ permissions: { '/alerts': { enabled: true, features: ['negative'] } } });

  const lenient = requireFeatureAccess('/alerts', () => null, { allowWhenMissing: true });
  assert.equal((await run(lenient, { user: {} })).nexted, true);

  const strict = requireFeatureAccess('/alerts', () => null);
  const r = await run(strict, { user: {} });
  assert.equal(r.nexted, false, 'a request naming no category was served under a strict guard');
  assert.equal(r.status, 403);
});

test('F4 the page is checked before the feature', async () => {
  const guard = requireFeatureAccess('/alerts', () => 'negative');
  RESOLVE = async () => ({ permissions: { '/events': { enabled: true, features: [] } } });
  const r = await run(guard, { user: {} });
  assert.equal(r.nexted, false);
  assert.equal(r.body.code, 'RBAC_PAGE_DENIED', 'a missing page was reported as a missing feature');
});

test('F5 a guard on an unregistered page cannot be enforced, and says so by passing', async () => {
  const guard = requireFeatureAccess('/monitors', () => 'instagram');
  RESOLVE = async () => ({ permissions: {} });
  assert.equal((await run(guard, { user: {} })).nexted, true);
});

/* ════════════════════════════════════════════════════════════════════════════════════
   G · requirePlatformFeatureAccess
   ════════════════════════════════════════════════════════════════════════════════════ */

test('G1 the platform is treated as a feature of the page', async () => {
  // Enforceable only once the page is registered; '/alerts' stands in for that here.
  const guard = requirePlatformFeatureAccess('/alerts', (req) => req.query.platform);
  RESOLVE = async () => ({ permissions: { '/alerts': { enabled: true, features: ['negative'] } } });

  assert.equal((await run(guard, { user: {}, query: { platform: 'negative' } })).nexted, true);
  const r = await run(guard, { user: {}, query: { platform: 'viral' } });
  assert.equal(r.nexted, false, 'an ungranted platform was served');
});

test('G2 no platform named = the unfiltered view, governed by page access', async () => {
  const guard = requirePlatformFeatureAccess('/alerts', (req) => req.query.platform);
  RESOLVE = async () => ({ permissions: { '/alerts': { enabled: true, features: [] } } });
  assert.equal((await run(guard, { user: {}, query: {} })).nexted, true);
});

test('G3 every live call site targets /monitors, which is unenforceable today', async () => {
  // Documented rather than silently true: registering '/monitors' turns these on with no
  // further code change, which is the point of keeping the implementation faithful.
  assert.ok(!ALL_PAGES.some((p) => p.path === '/monitors'));
  const guard = requirePlatformFeatureAccess('/monitors', () => 'x');
  RESOLVE = async () => ({ permissions: {} });
  assert.equal((await run(guard, { user: {} })).nexted, true);
});

/* ════════════════════════════════════════════════════════════════════════════════════
   H · the kill switch
   ════════════════════════════════════════════════════════════════════════════════════ */

test('H1 RBAC_PAGE_ENFORCE=false restores allow-all, and nothing else does', async () => {
  const p = path.join(SRC, 'middleware', 'rbacMiddleware.js');

  for (const [value, enforced] of [['false', false], ['FALSE', false], ['true', true], [undefined, true], ['0', true], ['no', true]]) {
    delete require.cache[p];
    if (value === undefined) delete process.env.RBAC_PAGE_ENFORCE;
    else process.env.RBAC_PAGE_ENFORCE = value;

    const fresh = require('../../src/middleware/rbacMiddleware');
    const req = userWith({});
    assert.equal(fresh.hasPageAccess(req, '/alerts'), !enforced,
      `RBAC_PAGE_ENFORCE=${String(value)} should ${enforced ? 'enforce' : 'allow all'}`);
  }

  delete process.env.RBAC_PAGE_ENFORCE;
  delete require.cache[p];
});
