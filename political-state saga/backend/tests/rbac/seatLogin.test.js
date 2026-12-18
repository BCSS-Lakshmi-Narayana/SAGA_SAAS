/**
 * seatLogin.test.js — a provisioned MLA/MP login works end to end and sees only its seat.
 *
 * Use cases covered:
 *   A. Every tenant gets a Constituency role with the seat modules, and no admin or
 *      monitoring-edit rights. Seat provisioning defaults to it.
 *   B. The Overview opens for a Dashboard holder: its totals are not locked behind
 *      the Alerts / Mentions / Reports pages, and one refused block does not blank it.
 *   C. Alerts are narrowed to the seat, under $and so a category or keyword search
 *      cannot replace the scope.
 *   D. Every endpoint a seat login reaches on its pages is scoped, and its cache key
 *      carries the scope so one user's rows are never served to another.
 *   E. The state-wide Intelligence Brief is refused to a seat login.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'src');
const FRONT = path.join(__dirname, '..', '..', '..', 'frontend', 'src');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');
const readFront = (rel) => fs.readFileSync(path.join(FRONT, rel), 'utf8');
const stub = (rel, exports) => {
  const p = path.join(SRC, ...rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};

const lean = (rows) => ({ lean: async () => rows });
stub(['models', 'Role.js'], { find: () => ({ sort: () => lean([]) }), findOne: () => lean(null) });
stub(['models', 'Source.js'], { find: () => lean([]) });
stub(['models', 'Keyword.js'], { find: () => lean([]) });

const { normalizeConstituencyKey } = require(path.join(SRC, 'services', 'mlaReferenceService'));
const seat = (name, district) => ({ name, district, key: normalizeConstituencyKey(name) });
stub(['services', 'tenantGeoService.js'], {
  resolveTenantGeo: async () => ({
    constituencies: [seat('Pithapuram', 'Kakinada'), seat('Kakinada City', 'Kakinada'), seat('Pulivendula', 'Kadapa')],
    districts: [],
  }),
});

const roleService = require(path.join(SRC, 'services', 'roleService'));
const { alertScopeFilter } = require(path.join(SRC, 'services', 'userScopeService'));

const seatUser = {
  id: 'u1', role: 'constituency', tenant_id: 't1',
  allow_all_constituencies: false, allowed_constituencies: ['Pithapuram'],
};
const reqFor = (user, baseRole = 'level-1') => ({ user, tenantId: 't1', baseRole });

test('A. the Constituency role', async (t) => {
  const role = roleService.SYSTEM_ROLES.find((r) => r.slug === roleService.CONSTITUENCY);

  await t.test('every tenant gets it as a system role, based on Officer', () => {
    assert.ok(role, 'Constituency role missing from SYSTEM_ROLES');
    assert.equal(role.is_system, true);
    assert.equal(role.base_role, roleService.OFFICER);
  });

  await t.test('grants exactly the seat modules', () => {
    assert.deepEqual(Object.keys(role.permissions).sort(), [
      '/alerts', '/constituency-map', '/dashboard', '/events', '/grievances', '/intelligence-dashboard',
    ]);
  });

  await t.test('grants no admin, monitoring or state-wide modules', () => {
    for (const page of ['/settings', '/access-management', '/history-log', '/brief', '/candidates', '/global-search']) {
      assert.equal(role.permissions[page], undefined, `${page} must not be granted`);
    }
  });

  await t.test('lists features explicitly, so no edit rights are filled in', () => {
    for (const [page, perm] of Object.entries(role.permissions)) {
      if (['/dashboard', '/constituency-map'].includes(page)) continue;
      assert.ok(perm.features.length > 0, `${page} has an empty feature list, which grants every feature`);
    }
    assert.ok(!role.permissions['/grievances'].features.includes('add_account'));
    assert.ok(!role.permissions['/grievances'].features.includes('keywords'));
    assert.ok(!role.permissions['/alerts'].features.includes('add_resource'));
    assert.ok(!role.permissions['/intelligence-dashboard'].features.includes('profiles_reports'));
    assert.ok(!role.permissions['/intelligence-dashboard'].features.includes('anti_campaign_reports'));
  });

  await t.test('seat provisioning defaults to it, backend and form', () => {
    assert.match(read('controllers/rbacController.js'), /resolveAssignableRole\(req\.tenantId, role \|\| roleService\.CONSTITUENCY\)/);
    assert.match(readFront('pages/SeatLoginProvisioning.js'), /r\.slug === 'constituency'/);
  });
});

test('B. the Overview opens for a Dashboard holder', async (t) => {
  const before = (file, route) => {
    const src = read(file);
    const at = src.indexOf(route);
    const guard = src.indexOf('router.use(protect');
    assert.ok(at > -1, `${route} not found in ${file}`);
    return { src, at, guard };
  };

  await t.test('alert totals: /dashboard accepted, registered ahead of the Alerts guard', () => {
    const { src, at, guard } = before('routes/alertRoutes.js', "router.get('/dashboard-stats', protect, requireAnyPageAccess(['/alerts', '/dashboard'])");
    assert.ok(at < guard);
    assert.equal(src.match(/'\/dashboard-stats'/g).length, 1, 'a second unguarded registration would be dead or confusing');
  });

  await t.test('mention totals: all four Overview endpoints accept /dashboard', () => {
    const src = read('routes/grievanceRoutes.js');
    const guard = src.indexOf("router.use(protect, requireAnyPageAccess(['/grievances']))");
    for (const r of ['dashboard-stats', 'sentiment-analytics', 'category-analytics', 'location-summary']) {
      const at = src.indexOf(`router.get('/${r}', ...dashboardOrMentions`);
      assert.ok(at > -1 && at < guard, `${r} must be registered before the Mentions guard`);
    }
    assert.match(src, /dashboardOrMentions = \[protect, requireAnyPageAccess\(\['\/grievances', '\/dashboard'\]\)\]/);
  });

  await t.test('report totals: /dashboard accepted ahead of the Reports guard', () => {
    const src = read('routes/reportRoutes.js');
    assert.ok(src.indexOf("router.get('/stats'") < src.indexOf('router.use(protect, loadUserPermissions, requireReportsAccess)'));
    assert.match(src, /hasPageAccess\(req, '\/dashboard'\) \? next\(\) : requireReportsAccess/);
  });

  await t.test('one refused block does not blank the page', () => {
    const src = readFront('contexts/DashboardContext.js');
    assert.match(src, /const settle = \(req\) => req\.catch/);
    assert.equal((src.match(/settle\(api\.get\(/g) || []).length, 6, 'all six Overview calls must be settled');
    assert.match(src, /r\.error\.response\?\.status !== 403/);
  });
});

test('C. alerts are narrowed to the seat', async (t) => {
  await t.test('a seat login gets a constituency clause under $and', async () => {
    const f = await alertScopeFilter(reqFor(seatUser));
    assert.ok(Array.isArray(f.$and), 'scope must be under $and');
    const seatClause = f.$and.find((c) => c['detected_location.constituency']);
    assert.ok(seatClause, 'no constituency clause');
    const denied = seatClause['detected_location.constituency'].$nin;
    assert.ok(denied.includes('Pulivendula') && denied.includes('Kakinada City'));
    assert.ok(!denied.includes('Pithapuram'), 'the user’s own seat must not be denied');
  });

  await t.test('an admin is not narrowed', async () => {
    assert.deepEqual(await alertScopeFilter(reqFor({ ...seatUser, role: 'admin' }, 'admin')), {});
  });

  await t.test('an unrestricted officer is not narrowed', async () => {
    assert.deepEqual(await alertScopeFilter(reqFor({ id: 'u2', role: 'level-1', tenant_id: 't1' })), {});
  });

  await t.test('a later $or from a category or keyword search cannot replace it', async () => {
    const query = { tenant_id: 't1' };
    Object.assign(query, await alertScopeFilter(reqFor({ ...seatUser, id: 'u3' })));
    query.$or = [{ source_category: 'news' }]; // what getAlerts does for a category filter
    assert.ok(query.$and.some((c) => c['detected_location.constituency']));
  });
});

test('D. every endpoint on the seat pages is scoped, with the scope in its cache key', async (t) => {
  const cases = [
    ['controllers/alertController.js', /unread_count:v2:\$\{req\.tenantId\}:scope=\$\{scopeCacheKey\(req\)\}/, /Alert\.countDocuments\(unread\)/],
    ['controllers/alertController.js', /alert_summary:v2:\$\{req\.tenantId\}:scope=/, /\$match: withTenant\(req, scope\)/],
    ['controllers/alertController.js', /alerts:topic-counts:v1:tenant=\$\{req\.tenantId\}:scope=/, /matchQuery = \{ \.\.\.withTenant\(req\), \.\.\.\(await alertScopeFilter\(req\)\) \}/],
    ['controllers/alertController.js', /getCacheKey\('alerts:stats:v2', \{ \.\.\.\(req\.query \|\| \{\}\), scope: scopeCacheKey\(req\) \}/, /alertScopeFilter/],
    ['services/reportService.js', /gated:alert:ids:v1:tenant=\$\{req\.tenantId\}:scope=/, /await alertScopeFilter\(req\)/],
    ['services/reportService.js', /reports:stats:v1:tenant=\$\{req\.tenantId\}:scope=/, /gatedAlertIdsFor\(req\)/],
    ['routes/reportRoutes.js', /reports:list:v1:tenant=\$\{req\.tenantId\}:scope=/, /scopeCacheKey/],
    ['controllers/intelligenceDashboardController.js', /intel:alerts:v1:tenant=\$\{req\.tenantId\}:scope=/, /const aScope = await alertScopeFilter\(req\)/],
    ['controllers/intelligenceDashboardController.js', /intel:grievances:v1:tenant=\$\{req\.tenantId\}:scope=/, /const gScope = await grievanceScopeFilter\(req\)/],
    ['controllers/apDashboardController.js', /ap:recent:v3/, /Grievance\.find\(withTenant\(req, \{ is_active: true, \.\.\.\(await grievanceScopeFilter\(req\)\) \}\)\)/],
    ['controllers/grievanceController.js', /const getGrievance = /, /Grievance\.findOne\(withTenant\(req, \{ id, \.\.\.\(await grievanceScopeFilter\(req\)\) \}\)\)/],
    ['controllers/intelligenceReportController.js', /alertsPdf/, /baseMatch: withTenant\(req, await alertScopeFilter\(req\)\)/],
    ['controllers/intelligenceReportController.js', /grievancesPdf/, /baseMatch: withTenant\(req, await grievanceScopeFilter\(req\)\)/],
  ];
  for (const [file, key, query] of cases) {
    await t.test(`${file}: ${key.source.slice(0, 40)}`, () => {
      const src = read(file);
      assert.match(src, key);
      assert.match(src, query);
    });
  }

  await t.test('no Alert/Report query on the alerts report tab is left tenant-wide', () => {
    const src = read('controllers/intelligenceDashboardController.js');
    const body = src.slice(src.indexOf('const getAlertsIntelligence'), src.indexOf('const getGrievancesIntelligence'));
    const lines = body.split('\n');
    let model = null;
    for (const line of lines) {
      const m = line.match(/\b(Alert|Report|Source|Keyword)\.(aggregate|countDocuments|find)\(/);
      if (m) model = m[1];
      if ((model === 'Alert' || model === 'Report') && /\.\.\.tenantFilter\b/.test(line)) {
        assert.match(line, /\.\.\.(aScope|reportLink)/, `unscoped ${model} query: ${line.trim()}`);
      }
    }
  });

  await t.test('PDF exports need a page that can see the data', () => {
    const src = read('routes/intelligenceReportRoutes.js');
    assert.match(src, /'\/alerts\/pdf', requireAnyPageAccess\(\['\/intelligence-dashboard', '\/alerts'\]\)/);
    assert.match(src, /'\/grievances\/pdf', requireAnyPageAccess\(\['\/intelligence-dashboard', '\/grievances'\]\)/);
  });
});

test('E. the state-wide brief is refused to a seat login', async (t) => {
  await t.test('API refuses with a reason', () => {
    const src = read('routes/briefRoutes.js');
    assert.match(src, /SEAT_SCOPE_UNSUPPORTED/);
    assert.match(src, /constituencyScopeFor\(req\)\)\.unrestricted\) return next\(\)/);
  });
  await t.test('menu does not offer it', () => {
    assert.match(readFront('components/Layout.js'), /user\?\.allow_all_constituencies === false \? \[\] : \[\{ name: 'Intelligence Brief'/);
  });
});
