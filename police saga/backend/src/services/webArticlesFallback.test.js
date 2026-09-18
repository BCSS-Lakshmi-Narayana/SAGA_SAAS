/**
 * The Web Articles degraded read path.
 *
 * Run with the repo's existing runner: `npm test` (node --test).
 *
 * Two things are under test, and the second is the one that matters:
 *
 *   1. That a Python outage no longer blanks the page — reads fall back to the
 *      stored copy instead of erroring.
 *   2. That the fallback returns the SAME set of articles the Python service
 *      would have. A degraded path that quietly answers differently is worse
 *      than one that fails, because nobody knows to distrust it.
 *
 * axios and the two Mongoose models are stubbed through require.cache, so
 * nothing here reaches the service or a database.
 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const Module = require('node:module');

const TENANT = 'tenant-a-uuid';

// ── axios stub ────────────────────────────────────────────────────────────────
let nextError = null;
let nextResponse = { status: 200, data: {}, headers: {} };
const calls = [];

const fakeAxios = {
  create(config = {}) {
    const record = (method) => async (url, a, b) => {
      calls.push({ method, url, body: ['post', 'put', 'patch'].includes(method) ? a : undefined });
      if (nextError) throw nextError;
      return nextResponse;
    };
    return {
      defaults: { ...config },
      get: record('get'), post: record('post'), put: record('put'),
      patch: record('patch'), delete: record('delete'),
    };
  },
};

const axiosPath = require.resolve('axios');
require.cache[axiosPath] = new Module(axiosPath, null);
require.cache[axiosPath].exports = fakeAxios;
require.cache[axiosPath].loaded = true;

// ── model stubs ───────────────────────────────────────────────────────────────
// Capture the filters the fallback builds; that is where a divergence from the
// Python semantics would show up.
// Article and keyword queries are captured separately. listArticles reads the
// keyword collection first to work out the default restriction, so a single
// shared list would hand back the keyword filter whenever a test asked for "the
// query with a tenant on it" — and several assertions would then pass without
// ever inspecting the article query they were written for.
const captured = { find: [], count: [], findOne: [], keywordFind: [] };
let articles = [];
let keywordDocs = [];

const chainable = (rows) => ({
  sort() { return this; },
  skip() { return this; },
  limit() { return this; },
  async lean() { return rows; },
});

const fakeArticle = {
  find(filter) { captured.find.push(filter); return chainable(articles); },
  async countDocuments(filter) { captured.count.push(filter); return articles.length; },
  findOne(filter) { captured.findOne.push(filter); return { async lean() { return articles[0] || null; } }; },
  async aggregate() { return []; },
  async distinct() { return []; },
};

const fakeKeyword = {
  find(filter) { captured.keywordFind.push(filter); return { sort() { return this; }, async lean() { return keywordDocs; } }; },
};

/** The filter the ARTICLE query was issued with. */
const articleFilter = () => {
  assert.ok(captured.find.length, 'no article query was issued');
  return captured.find[captured.find.length - 1];
};

const stub = (file, exports) => {
  const abs = path.join(__dirname, '..', 'models', file);
  require.cache[abs] = new Module(abs, null);
  require.cache[abs].exports = exports;
  require.cache[abs].loaded = true;
};
stub('WebArticle.js', fakeArticle);
stub('WebArticleKeyword.js', fakeKeyword);

const fallbackPath = path.join(__dirname, 'webArticlesFallback.js');
delete require.cache[require.resolve(fallbackPath)];
const fallback = require(fallbackPath);

const controllerPath = path.join(__dirname, '..', 'controllers', 'webArticlesController.js');
delete require.cache[require.resolve(controllerPath)];
const controller = require(controllerPath);

// ── helpers ───────────────────────────────────────────────────────────────────
function reset() {
  captured.find.length = 0;
  captured.count.length = 0;
  captured.findOne.length = 0;
  captured.keywordFind.length = 0;
  calls.length = 0;
  nextError = null;
  nextResponse = { status: 200, data: {}, headers: {} };
  articles = [];
  keywordDocs = [];
}

const req = (over = {}) => ({
  tenantId: TENANT, user: { role: 'admin' }, query: {}, params: {}, body: {}, ...over,
});

const run = (handler, r) => new Promise((resolve) => {
  const res = { statusCode: 200, body: undefined };
  const api = {
    status(c) { res.statusCode = c; return this; },
    json(p) { res.body = p; resolve(res); return this; },
  };
  handler(r, api);
});

const UNREACHABLE = { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 127.0.0.1:8110' };

// ── Failure classification ────────────────────────────────────────────────────
// Only an unreachable service may fall back. An error response is a real answer
// and must be forwarded, or a 404 would silently become a different article.

test('connection failures count as unreachable', () => {
  for (const err of [
    { code: 'ECONNREFUSED' }, { code: 'ECONNABORTED' }, { code: 'ETIMEDOUT' }, { message: 'no response' },
  ]) {
    assert.strictEqual(fallback.isUnreachable(err), true, JSON.stringify(err));
  }
});

test('gateway errors count as unreachable', () => {
  for (const status of [502, 503, 504]) {
    assert.strictEqual(fallback.isUnreachable({ response: { status } }), true, String(status));
  }
});

test('a real error response is not treated as unreachable', () => {
  for (const status of [400, 401, 403, 404, 409, 422, 500]) {
    assert.strictEqual(fallback.isUnreachable({ response: { status } }), false, String(status));
  }
});

// ── Parity with the Python implementation ─────────────────────────────────────

test('keyword ids match the ids the Python service generates', () => {
  // Verified against services/keywords_service.py::keyword_id — the UI uses
  // these to delete a keyword, so a divergence would target the wrong one.
  assert.strictEqual(fallback.keywordId('English', 'Brics'), 'b15fdf1e381da5ed');
});

test('keyword ids are stable across case and surrounding whitespace', () => {
  const base = fallback.keywordId('English', 'Brics');
  assert.strictEqual(fallback.keywordId('english', 'brics'), base);
  assert.strictEqual(fallback.keywordId('  English  ', ' Brics '), base);
});

test('the language separator prevents id collisions', () => {
  // ('en', 'glish-x') must not produce the same id as ('english', 'x').
  assert.notStrictEqual(fallback.keywordId('en', 'glish-x'), fallback.keywordId('english', 'x'));
});

test('normalizeText collapses whitespace without touching the script', () => {
  assert.strictEqual(fallback.normalizeText('  two   words '), 'two words');
  assert.strictEqual(fallback.normalizeText('పోలీసు'), 'పోలీసు', 'must not mangle non-Latin text');
  assert.strictEqual(fallback.normalizeText(null), '');
});

// ── Tenant isolation ──────────────────────────────────────────────────────────

test('every fallback read is scoped to the tenant', async () => {
  reset();
  await fallback.listArticles(TENANT, {});
  await fallback.getArticle(TENANT, 'a1');
  await fallback.listKeywords(TENANT);

  const all = [...captured.find, ...captured.count, ...captured.findOne, ...captured.keywordFind];
  assert.ok(all.length >= 4, 'expected the reads to have issued queries');
  for (const filter of all) {
    assert.strictEqual(filter.tenant_id, TENANT, `unscoped query: ${JSON.stringify(filter)}`);
  }
});

// ── Filter semantics ──────────────────────────────────────────────────────────

test('with no search, the tenant configured keywords restrict the feed', async () => {
  reset();
  keywordDocs = [{ language: 'English', enabled: true, keywords: ['Brics', 'protest'] }];

  const result = await fallback.listArticles(TENANT, {});
  assert.strictEqual(result.keyword_filtered, true, 'the caller must be told the feed was narrowed');

  const filter = articleFilter();
  assert.ok(filter.$or, 'a keyword restriction should have been applied');
  // One flat $or across every field for every term, as Python builds it.
  assert.strictEqual(filter.$or.length, 2 * 4, 'two terms across four searchable fields');
});

test('an explicit search lifts the keyword restriction entirely', async () => {
  // This is the point of a search box: being unable to find an article because
  // nobody configured the right keyword would make it useless.
  reset();
  keywordDocs = [{ language: 'English', enabled: true, keywords: ['Brics'] }];

  const result = await fallback.listArticles(TENANT, { search: 'police' });
  assert.strictEqual(result.keyword_filtered, false);

  const filter = articleFilter();
  assert.ok(!filter.$and, 'a lone search must not be ANDed with anything');
  assert.strictEqual(filter.$or.length, 4, 'one term across four fields');
});

test('a picked keyword and a search are ANDed, because the user chose both', async () => {
  reset();
  const result = await fallback.listArticles(TENANT, { search: 'police', keyword: 'Brics' });

  const filter = articleFilter();
  assert.ok(Array.isArray(filter.$and), 'two conditions cannot both sit at the top level');
  assert.strictEqual(filter.$and.length, 2);
  assert.strictEqual(result.keyword_filtered, false);
});

test('disabled keyword sections do not restrict the feed', async () => {
  reset();
  keywordDocs = [{ language: 'English', enabled: false, keywords: ['Brics'] }];

  const result = await fallback.listArticles(TENANT, {});
  assert.strictEqual(result.keyword_filtered, false);
});

test('an empty keyword configuration leaves the feed unrestricted', async () => {
  // Otherwise the feed would be blank before any keyword has been configured.
  reset();
  keywordDocs = [];

  const result = await fallback.listArticles(TENANT, {});
  assert.strictEqual(result.keyword_filtered, false);
  const filter = articleFilter();
  assert.ok(!filter.$or && !filter.$and);
});

test('the "all" sentinel is treated as no filter, not as a value', async () => {
  reset();
  await fallback.listArticles(TENANT, { country: 'all', language: 'all', source: 'all' });

  const filter = articleFilter();
  assert.ok(!('country' in filter) && !('language' in filter) && !('source_id' in filter));
});

test('scalar filters map onto their stored field names', async () => {
  reset();
  await fallback.listArticles(TENANT, { country: 'IN', language: 'te', state: 'AP', district: 'Guntur', source: 'src-1' });

  const filter = articleFilter();
  assert.strictEqual(filter.country, 'IN');
  assert.strictEqual(filter.state, 'AP');
  assert.strictEqual(filter.district, 'Guntur');
  assert.strictEqual(filter.source_id, 'src-1', 'the `source` parameter filters on source_id');
});

test('a search term is matched literally, not as a pattern', async () => {
  // A keyword containing '.' or '(' must match those characters.
  reset();
  await fallback.listArticles(TENANT, { search: 'a.b(c)' });

  const filter = articleFilter();
  const pattern = filter.$or[0][Object.keys(filter.$or[0])[0]];
  assert.ok(pattern instanceof RegExp);
  assert.ok(pattern.test('xxa.b(c)xx'), 'should match the literal text');
  assert.ok(!pattern.test('aXbc'), 'the dot must not act as a wildcard');
  assert.strictEqual(pattern.flags, 'i', 'matching is case-insensitive');
});

test('paging is clamped the same way the Python service clamps it', async () => {
  reset();
  const result = await fallback.listArticles(TENANT, { page: 0, limit: 5000 });
  assert.strictEqual(result.pagination.page, 1, 'page must not go below 1');
  assert.strictEqual(result.pagination.limit, 50, 'limit is capped at 50');
});

// ── Keyword shaping ───────────────────────────────────────────────────────────

test('keyword sections are returned in the shape the UI already expects', async () => {
  reset();
  keywordDocs = [{ language: 'English', language_key: 'english', enabled: true, keywords: ['Brics', 'protest'] }];

  const out = await fallback.listKeywords(TENANT);
  assert.strictEqual(out.total_keywords, 2);
  assert.strictEqual(out.languages[0].count, 2);
  assert.strictEqual(out.languages[0].keywords[0].id, fallback.keywordId('English', 'Brics'));
  assert.strictEqual(out.languages[0].keywords[0].value, 'Brics');
});

test('disabled sections are still listed, so they can be re-enabled', async () => {
  reset();
  keywordDocs = [{ language: 'Telugu', enabled: false, keywords: ['x'] }];

  const out = await fallback.listKeywords(TENANT);
  assert.strictEqual(out.languages.length, 1);
  assert.strictEqual(out.languages[0].enabled, false);
});

// ── Controller behaviour when the service is down ─────────────────────────────

test('the feed answers from the stored copy instead of failing', async () => {
  reset();
  nextError = UNREACHABLE;
  articles = [{ article_id: 'a1', title: 'Stored article' }];

  const res = await run(controller.getArticles, req({ query: { limit: 5 } }));
  assert.strictEqual(res.statusCode, 200, 'the page must not go blank');
  assert.strictEqual(res.body.degraded, true, 'the UI has to be able to say the data is not live');
  assert.strictEqual(res.body.articles.length, 1);
  assert.strictEqual(res.body.can_scrape, false, 'scraping is genuinely unavailable');
});

test('keywords stay visible but become read-only', async () => {
  reset();
  nextError = UNREACHABLE;
  keywordDocs = [{ language: 'English', enabled: true, keywords: ['Brics'] }];

  const res = await run(controller.getKeywords, req());
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.body.degraded, true);
  assert.strictEqual(res.body.total_keywords, 1);
  assert.strictEqual(res.body.can_manage, false, 'editing needs the service that validates the input');
});

test('health reports degraded rather than 503, and still counts the stored articles', async () => {
  reset();
  nextError = UNREACHABLE;
  articles = [{ article_id: 'a1' }];

  const res = await run(controller.getHealth, req());
  assert.strictEqual(res.statusCode, 200, 'the page is usable; only scraping is not');
  assert.strictEqual(res.body.status, 'degraded');
  assert.strictEqual(res.body.can_scrape, false);
});

test('a real 404 from the service is forwarded rather than answered from storage', async () => {
  // Falling back here would turn "this article does not exist" into a
  // different article, or into a stale copy of a deleted one.
  reset();
  nextError = { response: { status: 404, data: {} }, message: 'Not Found' };

  const res = await run(controller.getArticleById, req({ params: { id: 'gone' } }));
  assert.strictEqual(res.statusCode, 404);
  assert.strictEqual(captured.findOne.length, 0, 'must not consult the stored copy');
});

test('a real 5xx from the service is not mistaken for an outage', async () => {
  reset();
  nextError = { response: { status: 500, data: {} }, message: 'Internal Server Error' };

  const res = await run(controller.getArticles, req());
  assert.strictEqual(res.statusCode, 500);
  assert.strictEqual(res.body.degraded, undefined, 'a service fault is not a degraded read');
});

test('writes never fall back to the stored copy', async () => {
  // Starting a scrape or editing a keyword needs the validation and locking
  // that live in the Python service; faking success would be a lie.
  reset();
  nextError = UNREACHABLE;

  const scrape = await run(controller.triggerScrape, req());
  assert.ok(scrape.statusCode >= 400, 'a scrape must fail loudly when the service is down');

  reset();
  nextError = UNREACHABLE;
  const add = await run(controller.addKeyword, req({ body: { language: 'English', keyword: 'x' } }));
  assert.ok(add.statusCode >= 400, 'adding a keyword must fail loudly');
});

test('the normal path is untouched while the service is up', async () => {
  reset();
  nextResponse = {
    status: 200,
    data: { articles: [{ article_id: 'live' }], pagination: { total: 1 }, keyword_filtered: true },
    headers: {},
  };

  const res = await run(controller.getArticles, req());
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.body.degraded, false);
  assert.strictEqual(res.body.articles[0].article_id, 'live');
  assert.strictEqual(captured.find.length, 0, 'the database must not be touched when the service answers');
});
