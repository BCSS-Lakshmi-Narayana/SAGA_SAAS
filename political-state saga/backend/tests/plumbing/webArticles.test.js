/**
 * Web Articles — the Live search reader, its route contract, and the two filters
 * added to the stored feed.
 *
 * Two sections carry more weight than the rest:
 *
 *   · SECTION A3/A4 — A RESULT WITH NO READABLE DATE. The Karnataka clone stamps
 *     `new Date().toUTCString()` on any item whose pubDate it cannot parse. The
 *     Live view then filters on a date range, so such a result falls inside EVERY
 *     range the operator picks and sorts to the top as the newest thing found.
 *     These tests pin the opposite: unreadable stays null, and null sorts last.
 *
 *   · SECTION C — INCLUSIVE END DATE. `new Date('2026-12-16')` is midnight UTC, so
 *     a naive `$lte` excludes everything published on the very day the operator
 *     asked for. The off-by-one is invisible in a passing build and obvious to the
 *     person who filed the complaint that morning.
 *
 * Tenant scoping and the seat guard are proven in tests/e2e/webArticles.e2e.js
 * against a real MongoDB with two tenants holding identical rows. A stub can only
 * show that a handler BUILDS a filter; it cannot show the filter excludes anything.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

/* ───────────────────────── module stubbing ─────────────────────────────────── */

/** Replace a module in the require cache before the subject loads it. */
const stub = (relPath, exports) => {
  const resolved = require.resolve(relPath);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports, children: [], paths: [] };
  return resolved;
};

/** Load a module fresh, ignoring any cached copy of it. */
const requireFresh = (relPath) => {
  const resolved = require.resolve(relPath);
  const stashed = require.cache[resolved];
  delete require.cache[resolved];
  try {
    return require(relPath);
  } finally {
    if (stashed) require.cache[resolved] = stashed;
    else delete require.cache[resolved];
  }
};

/** Minimal RSS document in the shape Google News returns. */
const rss = (items) => `<?xml version="1.0"?><rss version="2.0"><channel>${
  items.map((i) => `<item>
    <title>${i.title}</title>
    <link>${i.link}</link>
    <source url="x">${i.source || 'Some Paper'}</source>
    <description>${i.description || ''}</description>
    ${i.pubDate === undefined ? '<pubDate>Mon, 15 Dec 2026 10:00:00 GMT</pubDate>'
      : i.pubDate === null ? '' : `<pubDate>${i.pubDate}</pubDate>`}
  </item>`).join('')
}</channel></rss>`;

/** The search service with axios scripted to return `xml`. Records the URL asked for. */
const loadService = (xml, { fail = null } = {}) => {
  const requests = [];
  stub('axios', {
    get: async (url, opts) => {
      requests.push({ url, opts });
      if (fail) throw fail;
      return { data: xml };
    },
  });
  const svc = requireFresh('../../src/services/webArticleSearchService');
  return { svc, requests };
};

/** A res double that records status and body. */
const resDouble = () => {
  const out = { statusCode: 200, body: null };
  const res = {
    status(code) { out.statusCode = code; return res; },
    json(payload) { out.body = payload; return res; },
  };
  return { res, out };
};

/* ═══════════════════════ A. the live reader ════════════════════════════════ */

test('A. live search reads Google News RSS', async (t) => {
  await t.test('A1 parses title, link, source and summary off each item', async () => {
    const { svc, requests } = loadService(rss([
      { title: 'Road works begin', link: 'https://p.example/1', source: 'Eenadu',
        description: '&lt;a href="x"&gt;Road works begin&lt;/a&gt;&amp;nbsp;blurb text' },
    ]));

    const out = await svc.searchPublicWebArticles({ query: 'road works' });

    assert.equal(out.length, 1);
    assert.equal(out[0].title, 'Road works begin');
    assert.equal(out[0].url, 'https://p.example/1');
    assert.equal(out[0].source, 'Eenadu');
    assert.match(out[0].summary, /blurb text/, 'description HTML is stripped to text');
    assert.doesNotMatch(out[0].summary, /</, 'no markup survives into the summary');
    assert.equal(requests.length, 1);
    assert.match(requests[0].url, /news\.google\.com\/rss\/search\?q=road%20works/);
  });

  await t.test('A2 the same story twice collapses to one row', async () => {
    const { svc } = loadService(rss([
      { title: 'Same story', link: 'https://p.example/1' },
      { title: 'Same story', link: 'https://p.example/1' },
      { title: 'Same story', link: 'https://p.example/2' },
    ]));

    const out = await svc.searchPublicWebArticles({ query: 'same story' });
    assert.equal(out.length, 2, 'dedupe is on title+link together, not title alone');
  });

  await t.test('A3 an unreadable pubDate stays null and is NOT stamped with now', async () => {
    /*
     * The failure this pins: stamping `new Date()` makes an undated result land
     * inside every date range the operator sets, and read as the freshest hit.
     */
    const { svc } = loadService(rss([
      { title: 'No date', link: 'https://p.example/1', pubDate: 'not a date at all' },
      { title: 'Absent date', link: 'https://p.example/2', pubDate: null },
    ]));

    const out = await svc.searchPublicWebArticles({ query: 'date' });
    assert.equal(out.length, 2);
    for (const row of out) {
      assert.equal(row.publishedAt, null, `${row.title} must report no date rather than today`);
    }
  });

  await t.test('A4 relevance orders first, recency breaks ties, undated sorts last', async () => {
    const { svc } = loadService(rss([
      { title: 'Nothing to do with it', link: 'https://p.example/a', pubDate: 'Tue, 16 Dec 2026 10:00:00 GMT' },
      { title: 'Metro expansion approved', link: 'https://p.example/b', pubDate: 'Sun, 14 Dec 2026 10:00:00 GMT' },
      { title: 'Metro expansion debated', link: 'https://p.example/c', pubDate: 'Mon, 15 Dec 2026 10:00:00 GMT' },
      { title: 'Metro expansion undated', link: 'https://p.example/d', pubDate: 'garbage' },
    ]));

    const out = await svc.searchPublicWebArticles({ query: 'metro expansion' });

    assert.equal(out[0].title, 'Metro expansion debated', 'same relevance → newer first');
    assert.equal(out[1].title, 'Metro expansion approved');
    assert.equal(out[2].title, 'Metro expansion undated', 'undated sorts last within its band');
    assert.equal(out[3].title, 'Nothing to do with it', 'an irrelevant hit sorts below relevant ones');
  });

  await t.test('A5 limit is clamped, not trusted', async () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ title: `Story ${i}`, link: `https://p.example/${i}` }));
    const { svc } = loadService(rss(many));

    const huge = await svc.searchPublicWebArticles({ query: 'story', limit: 5000 });
    assert.equal(huge.length, 60, 'MAX_LIMIT caps what a caller can ask for');

    const zero = await svc.searchPublicWebArticles({ query: 'story', limit: 0 });
    assert.equal(zero.length, 25, 'a falsy limit falls back to the default, not to zero rows');
  });

  await t.test('A6 an empty query returns nothing and makes no outbound request', async () => {
    const { svc, requests } = loadService(rss([{ title: 'x', link: 'https://p.example/1' }]));

    assert.deepEqual(await svc.searchPublicWebArticles({ query: '   ' }), []);
    assert.deepEqual(await svc.searchPublicWebArticles({}), []);
    assert.equal(requests.length, 0, 'no query means no call to Google');
  });

  await t.test('A7 the request carries no tenant, user or client identity', async () => {
    const { svc, requests } = loadService(rss([{ title: 'x', link: 'https://p.example/1' }]));
    await svc.searchPublicWebArticles({ query: 'anything' });

    const headers = requests[0].opts.headers || {};
    const serialized = JSON.stringify({ url: requests[0].url, headers });
    for (const leak of ['tenant', 'Tenant', 'Authorization', 'blura', 'saga_', '@']) {
      assert.ok(!serialized.includes(leak), `outbound request must not carry "${leak}"`);
    }
    assert.ok(headers['User-Agent'], 'a generic UA is still sent');
  });
});

/* ═══════════════════════ B. the route contract ═════════════════════════════ */

test('B. the search route answers predictably', async (t) => {
  const loadController = (behaviour) => {
    stub('../../src/services/webArticleSearchService', behaviour);
    return requireFresh('../../src/controllers/webArticleController');
  };

  await t.test('B1 a one-character query is refused before anything is fetched', async () => {
    let called = false;
    const ctl = loadController({ searchPublicWebArticles: async () => { called = true; return []; } });

    for (const q of ['', ' ', 'a']) {
      const { res, out } = resDouble();
      await ctl.searchWebArticles({ query: { q } }, res);
      assert.equal(out.statusCode, 400, `"${q}" must be refused`);
    }
    assert.equal(called, false, 'a refused query spends no outbound request');
  });

  await t.test('B2 an upstream failure is 502 and its message does not reach the browser', async () => {
    const ctl = loadController({
      searchPublicWebArticles: async () => { throw new Error('connect ECONNREFUSED 10.0.0.5:443'); },
    });

    const { res, out } = resDouble();
    await ctl.searchWebArticles({ query: { q: 'anything' } }, res);

    assert.equal(out.statusCode, 502, 'the gateway failed, this server did not');
    assert.ok(!/ECONNREFUSED|10\.0\.0\.5/.test(JSON.stringify(out.body)), 'no upstream detail is echoed out');
  });

  await t.test('B3 a successful search returns the query it ran and its count', async () => {
    const rows = [{ id: 'live-1', title: 'A', url: 'https://x/1' }];
    const ctl = loadController({ searchPublicWebArticles: async () => rows });

    const { res, out } = resDouble();
    await ctl.searchWebArticles({ query: { q: '  spaced out  ' } }, res);

    assert.equal(out.statusCode, 200);
    assert.equal(out.body.query, 'spaced out', 'the trimmed query is echoed, so the UI can label the results');
    assert.equal(out.body.total, 1);
    assert.deepEqual(out.body.articles, rows);
  });
});

/* ═══════════════════════ C. inclusive date bounds ══════════════════════════ */

test('C. the date range covers both end days', async (t) => {
  // The handler is exercised end-to-end in the e2e suite; here the bound parser
  // itself is driven directly through the exported handler's own module, so a
  // change to the parsing cannot pass by changing a comment.
  const buildFilter = async (query) => {
    const captured = {};
    stub('../../src/models/NewsArticle', {
      find: () => ({ sort: () => ({ skip: () => ({ limit: () => ({ lean: async () => [] }) }) }) }),
      countDocuments: async (f) => { captured.filter = f; return 0; },
      aggregate: async () => [],
      distinct: async () => [],
    });
    stub('../../src/utils/tenantFilter', { withTenant: (req, f = {}) => ({ tenant_id: 't1', ...f }) });
    stub('../../src/services/userScopeService', {
      constituencyScopeFor: async () => ({ unrestricted: true, names: [], keys: new Set(), deniedNames: [], districts: [] }),
      constituencyMatch: async () => ({}),
    });
    const ctl = requireFresh('../../src/controllers/newsController');
    const { res } = resDouble();
    await ctl.getArticles({ query, user: {}, tenantId: 't1' }, res);
    return captured.filter || {};
  };

  await t.test('C1 a YYYY-MM-DD end date includes everything published that day', async () => {
    const filter = await buildFilter({ startDate: '2026-12-01', endDate: '2026-12-16' });
    const range = filter.published_date;
    assert.ok(range, 'a date range was asked for and must reach the query');

    // Days are Indian days, whatever clock the server runs on.
    const lastMomentOfTheDay = new Date('2026-12-16T23:59:59.000+05:30');
    assert.ok(
      range.$lte >= lastMomentOfTheDay,
      `the end bound (${range.$lte && range.$lte.toISOString()}) must not cut the day it names short`,
    );
    assert.equal(range.$gte.toISOString(), '2026-11-30T18:30:00.000Z', 'the start bound opens that day in India');
  });

  await t.test('C2 an unparseable date is dropped, never passed through as Invalid Date', async () => {
    const filter = await buildFilter({ startDate: 'tomorrow-ish', endDate: '' });
    assert.equal(filter.published_date, undefined, 'no usable bound means no date clause at all');
  });

  await t.test('C3 one bound alone is honoured without inventing the other', async () => {
    const filter = await buildFilter({ startDate: '2026-12-10' });
    assert.ok(filter.published_date.$gte, 'the given bound applies');
    assert.equal(filter.published_date.$lte, undefined, 'the missing bound stays missing, not "now"');
  });
});
