/**
 * Web Articles end-to-end, against a real MongoDB.
 *
 *     npm run test:e2e        (needs mongod on 127.0.0.1:27017)
 *
 * Drives the real route handlers against real rows. The plumbing suite can show
 * that a handler BUILDS a tenant filter; only a database can show that the filter
 * excludes anything, and that is the property worth proving here.
 *
 * TWO TENANTS THROUGHOUT, WITH DELIBERATELY IDENTICAL DATA: the same seat name,
 * the same district, the same outlets, the same headlines — with the other
 * tenant's copies titled `LEAKED …`. A single-tenant fixture cannot fail a
 * tenant-isolation assertion, and both tenants share ONE database here, separated
 * only by `tenant_id`. That is stricter than production's per-tenant databases,
 * where the connection would isolate them even if a filter were missing.
 *
 * The district handler reads the TENANT'S OWN location_config for the seat →
 * district mapping, so each tenant gets a real Tenant document rather than a stub.
 * One of the seats deliberately carries NO district, because "this seat is not
 * configured" and "no paper has written about this district" must not look alike.
 *
 * No request leaves the machine: the Live search service is scripted.
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const mongoose = require('mongoose');

const SCRATCH_DB = 'saga_webarticles_e2e_scratch';
const URI = process.env.E2E_MONGODB_URI || `mongodb://127.0.0.1:27017/${SCRATCH_DB}`;

const SRC = path.join(__dirname, '..', '..', 'src');
const R = (p) => require.resolve(path.join(SRC, p));

/* ─── the live search service, scripted: nothing reaches Google ─── */
const liveScript = { articles: [], error: null, calls: [] };
require.cache[R('services/webArticleSearchService.js')] = {
  id: 'was', filename: 'was', loaded: true, children: [], paths: [],
  exports: {
    searchPublicWebArticles: async (args) => {
      liveScript.calls.push(args);
      if (liveScript.error) throw liveScript.error;
      return liveScript.articles;
    },
  },
};

const A = 'tenant-alpha';
const B = 'tenant-beta';

const SEAT = 'GUNTUR WEST';          // the SAME seat name in both tenants
const OTHER_SEAT = 'GUNTUR EAST';    // same district, used for the deny-list test
const NO_DISTRICT_SEAT = 'ORPHAN SEAT';
const DISTRICT = 'Guntur';

const res = () => {
  const r = {
    statusCode: 200,
    body: null,
    status(c) { r.statusCode = c; return r; },
    json(b) { r.body = b; return r; },
  };
  return r;
};

const handlerFor = (router, method, routePath) => {
  const layer = router.stack.find((l) => l.route
    && l.route.path === routePath
    && l.route.methods[method.toLowerCase()]);
  assert.ok(layer, `no ${method} ${routePath} route is mounted`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
};

/** An admin of `tenantId` — unscoped within their own tenant, never outside it. */
const adminReq = (tenantId, extra = {}) => ({
  user: { id: 'u-admin', email: 'admin@test', role: 'admin' },
  baseRole: 'admin',
  tenantId,
  tenant: { id: tenantId },
  query: {}, params: {}, body: {},
  ...extra,
});

/** A seat-scoped user who holds only `seats`. */
const scopedReq = (tenantId, seats, extra = {}) => ({
  user: {
    id: 'u-mla', email: 'mla@test', role: 'mla',
    allow_all_constituencies: false,
    allowed_constituencies: seats,
  },
  baseRole: 'mla',
  tenantId,
  tenant: { id: tenantId },
  query: {}, params: {}, body: {},
  ...extra,
});

const call = async (handler, req) => {
  const r = res();
  await handler(req, r);
  return r;
};

test('Web Articles end-to-end', async (t) => {
  await mongoose.connect(URI, { serverSelectionTimeoutMS: 4000, autoIndex: false });

  // Registered before the first assertion that can fail, so a refusal below does
  // not leave mongoose connected and hang `node --test` on the open handle.
  t.after(async () => {
    try {
      if (mongoose.connection.readyState === 1 && mongoose.connection.name === SCRATCH_DB) {
        await mongoose.connection.dropDatabase();
      }
    } finally {
      await mongoose.disconnect();
    }
  });

  assert.equal(mongoose.connection.name, SCRATCH_DB,
    'refusing to run: this suite drops its database, so it only runs against the scratch one');
  await mongoose.connection.dropDatabase();

  const { runWithTenant } = require(R('config/tenantContext.js'));
  const NewsArticle = require(R('models/NewsArticle.js'));
  const PoliticalEntity = require(R('models/PoliticalEntity.js'));
  const Tenant = require(R('models/Tenant.js'));
  const newsRouter = require(R('routes/newsRoutes.js'));
  const webRouter = require(R('routes/webArticleRoutes.js'));

  const asTenant = (id, fn) => runWithTenant({ tenant: { id }, tenantId: id, connection: mongoose.connection }, fn);

  const districtNews = handlerFor(newsRouter, 'get', '/constituency/:constituency');
  const getArticles  = handlerFor(newsRouter, 'get', '/');
  const getFacets    = handlerFor(newsRouter, 'get', '/facets');
  const liveSearch   = handlerFor(webRouter, 'get', '/search');

  /* ═══════════ fixtures ═══════════ */

  // Both tenants get the same geography, including one seat with no district.
  for (const id of [A, B]) {
    await Tenant.create({
      id,
      name: `Tenant ${id}`,
      slug: id,
      type: 'state',
      location_config: {
        state_name: 'Andhra Pradesh',
        districts: [DISTRICT],
        assembly_segments: [
          { name: SEAT, district: DISTRICT, lok_sabha: 'Guntur' },
          { name: OTHER_SEAT, district: DISTRICT, lok_sabha: 'Guntur' },
          { name: NO_DISTRICT_SEAT },
        ],
      },
    });
  }

  const article = (tenantId, over = {}) => ({
    tenant_id: tenantId,
    title: 'Water supply restored in the west',
    source_name: 'Eenadu',
    source_domain: 'eenadu.net',
    source_url: `https://eenadu.net/${Math.random().toString(36).slice(2)}`,
    published_date: new Date('2026-12-10T06:00:00Z'),
    /*
     * 'en', not 'te', because NewsArticle.language's enum is ['en','pa','hi',
     * 'unknown'] — it has Punjabi from an earlier clone and no Telugu. Nothing in
     * src/ CREATES a NewsArticle (only rssAnalysisService updates one), so live
     * Telugu rows are inserted by the ingester outside mongoose and never meet
     * this validator. Test 6d inserts one that way on purpose.
     */
    language: 'en',
    detected_location: { tenant_id: tenantId, district: DISTRICT, constituency: SEAT, location_found: true },
    analysis: {
      sentiment: 'positive',
      client_sentiment: 'positive',
      stance: 'pro_client',
      analyzed_at: new Date('2026-12-10T07:00:00Z'),
    },
    analysis_status: 'complete',
    ...over,
  });

  await asTenant(A, async () => {
    await NewsArticle.create([
      article(A),
      article(A, { source_name: 'Sakshi', analysis: { sentiment: 'negative', client_sentiment: 'negative', stance: 'anti_client', analyzed_at: new Date('2026-12-11T07:00:00Z') } }),
      // Never scored: must read as unscored, not as neutral.
      article(A, { source_name: 'Andhra Jyothy', analysis: {}, analysis_status: 'pending' }),
      // Same district, a DIFFERENT seat — the deny-list case.
      article(A, { title: 'East side drainage works', source_name: 'Eenadu', detected_location: { tenant_id: A, district: DISTRICT, constituency: OTHER_SEAT, location_found: true } }),
      // Outside the district entirely.
      article(A, { title: 'Krishna district roads', detected_location: { tenant_id: A, district: 'Krishna', constituency: 'MACHILIPATNAM', location_found: true } }),
      // Older, for the date-range test.
      article(A, { title: 'Last month piece', published_date: new Date('2026-11-05T06:00:00Z') }),
    ]);
    await PoliticalEntity.create({
      tenant_id: A,
      key: 'west-leader',
      canonical: 'Ravi Kumar',
      aliases: ['Ravi Kumar', 'రవి కుమార్'],
      constituency: SEAT,
      alignment: 'ally',
    });
  });

  // Tenant B: identical shape, titles marked so a leak is unmistakable.
  await asTenant(B, async () => {
    await NewsArticle.create([
      article(B, { title: 'LEAKED water supply restored in the west' }),
      article(B, { title: 'LEAKED east side drainage works', detected_location: { tenant_id: B, district: DISTRICT, constituency: OTHER_SEAT, location_found: true } }),
    ]);
  });

  /* ═══════════ 1. the routers are protected ═══════════ */

  await t.test('1. auth is mounted on both routes, not assumed', () => {
    // Every handler below is invoked directly, so nothing else in this file would
    // fail if `protect` were removed from the route definitions.
    for (const [name, router, routePath] of [
      ['news', newsRouter, '/constituency/:constituency'],
      ['web-articles', webRouter, '/search'],
    ]) {
      const layer = router.stack.find((l) => l.route && l.route.path === routePath);
      const names = layer.route.stack.map((h) => h.handle.name).join(',');
      assert.ok(/protect/.test(names), `${name} ${routePath} must carry protect, got: ${names}`);
    }
  });

  /* ═══════════ 2. tenant isolation ═══════════ */

  await t.test('2. district coverage never crosses tenants', async () => {
    const a = await asTenant(A, () => call(districtNews, adminReq(A, { params: { constituency: SEAT } })));
    assert.equal(a.statusCode, 200);

    const titles = JSON.stringify(a.body.articles.map((x) => x.title));
    assert.ok(!titles.includes('LEAKED'), `tenant A read tenant B's rows: ${titles}`);

    /*
     * Compared against a direct count rather than a hardcoded number: a literal
     * here would have to be edited every time a fixture row is added, and the
     * edit that keeps it green is the one that stops it checking anything.
     */
    const ownInDistrict = await asTenant(A, () => NewsArticle.countDocuments({
      tenant_id: A, 'detected_location.district': DISTRICT,
    }));
    const outletTotal = a.body.outlets.reduce((s, o) => s + o.count, 0);
    assert.equal(outletTotal, ownInDistrict,
      `outlets counted ${outletTotal} but this tenant holds ${ownInDistrict} in-district rows`);
    assert.ok(ownInDistrict > 0, 'the fixture must actually have in-district rows to prove anything');
  });

  await t.test('2b. the other tenant sees only its own, from the same database', async () => {
    const b = await asTenant(B, () => call(districtNews, adminReq(B, { params: { constituency: SEAT } })));
    assert.equal(b.statusCode, 200);
    assert.equal(b.body.articles.length, 2);
    for (const row of b.body.articles) {
      assert.match(row.title, /^LEAKED/, 'tenant B must see exactly its own rows');
    }
  });

  /* ═══════════ 3. the seat guard fails closed ═══════════ */

  await t.test('3. a seat outside the user\'s assignment is refused, not silently widened', async () => {
    const r = await asTenant(A, () => call(
      districtNews,
      scopedReq(A, [OTHER_SEAT], { params: { constituency: SEAT } }),
    ));
    assert.equal(r.statusCode, 403, 'holding GUNTUR EAST must not open GUNTUR WEST');
  });

  await t.test('3b. an admin of the tenant is unscoped within it', async () => {
    const r = await asTenant(A, () => call(districtNews, adminReq(A, { params: { constituency: SEAT } })));
    assert.equal(r.statusCode, 200);
  });

  await t.test('3c. inside an allowed district, a denied seat\'s articles stay out', async () => {
    /*
     * GUNTUR WEST and GUNTUR EAST share a district. A user holding only WEST may
     * open the district view — and must still not read EAST's coverage through it.
     * The clone shows the whole district to anyone allowed one seat in it.
     */
    const r = await asTenant(A, () => call(
      districtNews,
      scopedReq(A, [SEAT], { params: { constituency: SEAT } }),
    ));
    assert.equal(r.statusCode, 200);
    const titles = r.body.articles.map((x) => x.title);
    assert.ok(
      !titles.includes('East side drainage works'),
      `a WEST-only user read EAST's article: ${JSON.stringify(titles)}`,
    );
  });

  /* ═══════════ 4. district resolution ═══════════ */

  await t.test('4. the district comes from this tenant\'s own location_config', async () => {
    const r = await asTenant(A, () => call(districtNews, adminReq(A, { params: { constituency: SEAT } })));
    assert.equal(r.body.district, DISTRICT);
    assert.equal(r.body.district_resolved, true);
  });

  await t.test('4b. a seat with no district says so instead of reporting no coverage', async () => {
    const r = await asTenant(A, () => call(
      districtNews,
      adminReq(A, { params: { constituency: NO_DISTRICT_SEAT } }),
    ));
    assert.equal(r.statusCode, 200);
    assert.equal(r.body.district, null);
    assert.equal(r.body.district_resolved, false,
      'an unconfigured seat must be distinguishable from a district nobody wrote about');
    assert.deepEqual(r.body.articles, []);
    assert.deepEqual(r.body.outlets, []);
  });

  await t.test('4c. an unknown seat is refused rather than answered with everything', async () => {
    const r = await asTenant(A, () => call(districtNews, adminReq(A, { params: { constituency: '   ' } })));
    assert.equal(r.statusCode, 400);
  });

  /* ═══════════ 5. the outlet breakdown ═══════════ */

  await t.test('5. outlet counts are client-relative and report what is unscored', async () => {
    const r = await asTenant(A, () => call(districtNews, adminReq(A, { params: { constituency: SEAT } })));
    const byName = Object.fromEntries(r.body.outlets.map((o) => [o.source_name, o]));

    assert.ok(byName.Sakshi, 'Sakshi is in the district');
    assert.equal(byName.Sakshi.client.negative, 1, 'a negative-for-us row counts against us');
    assert.equal(byName.Sakshi.client.positive, 0);

    const jyothy = byName['Andhra Jyothy'];
    assert.equal(jyothy.count, 1);
    assert.equal(jyothy.client.positive, 0, 'an unscored row is never counted as good news');
    assert.equal(jyothy.client.negative, 0);
    assert.equal(jyothy.coverage.from_client_sentiment, 0,
      'coverage must report that this outlet carries no client verdict at all');
  });

  await t.test('5b. selecting an outlet narrows the articles but not the outlet list', async () => {
    const all = await asTenant(A, () => call(districtNews, adminReq(A, { params: { constituency: SEAT } })));
    const one = await asTenant(A, () => call(districtNews, adminReq(A, {
      params: { constituency: SEAT }, query: { source: 'Sakshi' },
    })));

    assert.equal(one.body.activeSource, 'Sakshi');
    assert.equal(one.body.articles.length, 1, 'the list is the proof behind the row');
    assert.equal(
      one.body.outlets.length, all.body.outlets.length,
      'the summary must keep listing every paper after one is clicked',
    );
  });

  /* ═══════════ 6. the stored-feed filters ═══════════ */

  await t.test('6. the end date includes articles published on the day it names', async () => {
    const onTheDay = await asTenant(A, () => call(getArticles, adminReq(A, {
      query: { startDate: '2026-12-10', endDate: '2026-12-10' },
    })));
    assert.ok(
      onTheDay.body.pagination.total >= 1,
      'a single-day range must return that day, not nothing',
    );

    const beforeIt = await asTenant(A, () => call(getArticles, adminReq(A, {
      query: { startDate: '2026-12-01', endDate: '2026-12-09' },
    })));
    const titles = beforeIt.body.articles.map((x) => x.title);
    assert.ok(!titles.includes('Last month piece'), 'November rows stay outside a December range');
  });

  await t.test('6b. leader_seat narrows to that seat\'s leader or the seat itself', async () => {
    const r = await asTenant(A, () => call(getArticles, adminReq(A, { query: { leader_seat: SEAT } })));
    assert.equal(r.statusCode, 200);
    const titles = r.body.articles.map((x) => x.title);
    assert.ok(!titles.includes('Krishna district roads'), 'another district\'s article is not about this seat');
    assert.ok(titles.length > 0, 'the seat\'s own articles still come back');
  });

  await t.test('6c. a seat with nobody on the roster narrows rather than widening', async () => {
    const r = await asTenant(A, () => call(getArticles, adminReq(A, { query: { leader_seat: NO_DISTRICT_SEAT } })));
    assert.equal(r.statusCode, 200);
    assert.equal(
      r.body.pagination.total, 0,
      'no roster entry and no seat-tagged rows must return nothing, never everything',
    );
  });

  await t.test('6d. a Telugu row written the way the ingester writes them is still filterable', async () => {
    /*
     * Inserted through the raw driver, bypassing mongoose, because that is how
     * these rows actually arrive — and because the schema's enum would reject
     * `te`. A fixture that could only hold 'en' would prove the language filter
     * works on data this tenant does not have.
     */
    await mongoose.connection.collection('newsarticles').insertOne({
      tenant_id: A,
      title: 'నీటి సరఫరా పునరుద్ధరణ',
      source_name: 'Eenadu',
      source_domain: 'eenadu.net',
      source_url: 'https://eenadu.net/telugu-row',
      published_date: new Date('2026-12-10T06:00:00Z'),
      language: 'te',
      detected_location: { tenant_id: A, district: DISTRICT, constituency: SEAT, location_found: true },
      analysis: { sentiment: 'positive', client_sentiment: 'positive', stance: 'pro_client', analyzed_at: new Date('2026-12-10T07:00:00Z') },
      analysis_status: 'complete',
    });

    const r = await asTenant(A, () => call(getArticles, adminReq(A, { query: { language: 'te' } })));
    assert.equal(r.statusCode, 200);
    assert.equal(r.body.pagination.total, 1, 'the Telugu filter must reach Telugu rows');

    const d = await asTenant(A, () => call(districtNews, adminReq(A, {
      params: { constituency: SEAT }, query: { language: 'te' },
    })));
    assert.equal(d.body.outlets.reduce((n, o) => n + o.count, 0), 1,
      'the district panel\'s language filter must reach them too');
  });

  /* ═══════════ 7. facets ═══════════ */

  await t.test('7. facets expose seats separately from the merged location list', async () => {
    const r = await asTenant(A, () => call(getFacets, adminReq(A)));
    assert.ok(Array.isArray(r.body.constituencies), 'the district panel needs seats on their own');
    assert.ok(r.body.constituencies.includes(SEAT));
    assert.ok(!r.body.constituencies.includes(DISTRICT),
      'a district name in the seat list would resolve to no district at all');
    assert.ok(r.body.locations.includes(DISTRICT), '`locations` keeps merging both, unchanged');
  });

  await t.test('7b. a scoped user is not offered a seat they cannot open', async () => {
    const r = await asTenant(A, () => call(getFacets, scopedReq(A, [SEAT])));
    assert.ok(!r.body.constituencies.includes(OTHER_SEAT),
      'offering a denied seat would read as a broken filter rather than a limit');
  });

  /* ═══════════ 8. live search touches no tenant data ═══════════ */

  await t.test('8. live search returns results without reading or writing the tenant', async () => {
    liveScript.articles = [{ id: 'live-1', title: 'Fresh from the web', url: 'https://x/1', source: 'Some Paper', publishedAt: null }];
    liveScript.error = null;

    const before = await asTenant(A, () => NewsArticle.countDocuments({ tenant_id: A }));
    const r = await asTenant(A, () => call(liveSearch, adminReq(A, { query: { q: 'water supply' } })));
    const after = await asTenant(A, () => NewsArticle.countDocuments({ tenant_id: A }));

    assert.equal(r.statusCode, 200);
    assert.equal(r.body.articles.length, 1);
    assert.equal(after, before, 'a live search must not store anything');
  });

  await t.test('8b. an upstream failure is reported as a gateway error', async () => {
    liveScript.error = new Error('getaddrinfo ENOTFOUND news.google.com');
    const r = await asTenant(A, () => call(liveSearch, adminReq(A, { query: { q: 'water supply' } })));
    liveScript.error = null;

    assert.equal(r.statusCode, 502);
    assert.ok(!/ENOTFOUND/.test(JSON.stringify(r.body)), 'upstream detail stays in the log');
  });
});
