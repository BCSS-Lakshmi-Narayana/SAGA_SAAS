const crypto = require('crypto');
const WebArticle = require('../models/WebArticle');
const WebArticleKeyword = require('../models/WebArticleKeyword');

/**
 * Degraded read path for Web Articles.
 *
 * The Web Articles Python service is normally the only thing that reads its
 * collections, and that stays true: these functions run ONLY when that service
 * cannot be reached. Without them a Python outage empties the page, even though
 * the articles and keywords are in a database this process is already connected
 * to — which is what the operator actually notices, and what this fixes.
 *
 * The filter semantics below are a deliberate reimplementation of
 * services/tenant_articles_service.py. Keeping them in step matters: a fallback
 * that quietly returns a different set of articles would be worse than one that
 * returned none, because nobody would know to distrust it. Anything served from
 * here is flagged `degraded: true` so the UI can say so.
 *
 * Writes never fall back. Adding a keyword or starting a scrape requires the
 * validation, normalisation and locking that live in the Python service, and
 * reimplementing those is how the two copies drift apart.
 */

// Matches Python's _SEARCH_FIELDS.
const SEARCH_FIELDS = ['title', 'summary', 'content', 'source'];

/**
 * True when the upstream could not be reached at all, as opposed to answering
 * with an error. A 404 or a 422 is a real answer and must be forwarded as-is;
 * only a connection failure, a timeout or a gateway error means the service is
 * down and the stored copy is the better answer.
 */
function isUnreachable(err) {
  if (err.code === 'ECONNABORTED' || err.code === 'ECONNREFUSED' || err.code === 'ETIMEDOUT') return true;
  if (!err.response) return true;
  return [502, 503, 504].includes(err.response.status);
}

/** Python's normalize_text: NFKC, collapse internal whitespace, trim. */
function normalizeText(value) {
  if (value === null || value === undefined) return '';
  return String(value).normalize('NFKC').replace(/\s+/g, ' ').trim();
}

/**
 * Python's match_key. It uses casefold(); JavaScript has no exact equivalent,
 * and toLowerCase() differs for a few scripts (German ß most notably) while
 * being identical for Latin, Telugu and Hindi. The same approximation is
 * already made in the frontend's keyword helpers. It only affects the ids
 * generated below, and only while the Python service is down — once it is back,
 * every id comes from Python again.
 */
const matchKey = (value) => normalizeText(value).toLowerCase();

/** Python's keyword_id: first 16 hex chars of sha256("lang\0keyword"). */
function keywordId(language, keyword) {
  const raw = `${matchKey(language)}\x00${matchKey(keyword)}`;
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 16);
}

/** Python's _clean: 'all' is the UI's "no filter" sentinel, not a value. */
const clean = (value) => (value && value !== 'all' ? value : null);

/** Case-insensitive literal match, escaped — Python's re.escape + IGNORECASE. */
function searchClause(term) {
  const escaped = String(term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(escaped, 'i');
  return { $or: SEARCH_FIELDS.map((field) => ({ [field]: pattern })) };
}

/** Flat $or across every field for every term — Python's _any_keyword_filter. */
function anyKeywordClause(terms) {
  const clauses = [];
  terms.forEach((term) => {
    const escaped = String(term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(escaped, 'i');
    SEARCH_FIELDS.forEach((field) => clauses.push({ [field]: pattern }));
  });
  return { $or: clauses };
}

/**
 * The tenant's configured keywords, used as the feed's default restriction.
 * Disabled sections are excluded, matching filterable_keywords().
 */
async function filterableKeywords(tenantId) {
  const docs = await WebArticleKeyword.find({ tenant_id: tenantId }).lean();
  const out = [];
  docs.forEach((doc) => {
    if (doc.enabled === false) return;
    (doc.keywords || []).forEach((value) => out.push(value));
  });
  return out;
}

/**
 * Articles for one tenant, replicating list_articles().
 *
 * The precedence is the part worth getting right: an explicit search or a
 * picked keyword replaces the tenant's configured keyword restriction entirely,
 * so searching can reach articles no configured keyword matches. Only when
 * neither is given do the configured keywords restrict the feed.
 */
async function listArticles(tenantId, query = {}) {
  const filter = { tenant_id: tenantId };

  const search = clean(query.search);
  const keyword = clean(query.keyword);

  const textConditions = [];
  if (search) textConditions.push(searchClause(search));
  if (keyword) textConditions.push(searchClause(keyword));

  let keywordFiltered = false;
  if (!search && !keyword) {
    const configured = (await filterableKeywords(tenantId))
      .map((t) => String(t).trim())
      .filter(Boolean);
    if (configured.length) {
      textConditions.push(anyKeywordClause(configured));
      keywordFiltered = true;
    }
  }

  // Each condition is its own $or over the same fields, so two cannot both sit
  // at the top level — the second would overwrite the first.
  if (textConditions.length === 1) Object.assign(filter, textConditions[0]);
  else if (textConditions.length > 1) filter.$and = textConditions;

  const country = clean(query.country);
  if (country) filter.country = country;
  const language = clean(query.language);
  if (language) filter.language = language;
  const state = clean(query.state);
  if (state) filter.state = state;
  const district = clean(query.district);
  if (district) filter.district = district;
  const source = clean(query.source);
  if (source) filter.source_id = source;

  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(query.limit) || 20));
  const skip = (page - 1) * limit;

  const [articles, total] = await Promise.all([
    WebArticle.find(filter).sort({ published_at: -1 }).skip(skip).limit(limit).lean(),
    WebArticle.countDocuments(filter),
  ]);

  return {
    articles,
    pagination: { page, pages: total ? Math.ceil(total / limit) : 1, total, limit },
    keyword_filtered: keywordFiltered,
  };
}

/** One article, replicating get_article(). */
function getArticle(tenantId, articleId) {
  return WebArticle.findOne({ tenant_id: tenantId, article_id: articleId }).lean();
}

/**
 * Keyword configuration, replicating list_keywords()/_as_language_out().
 * Disabled sections are included: the admin screen must show one to act on it.
 */
async function listKeywords(tenantId) {
  const docs = await WebArticleKeyword.find({ tenant_id: tenantId }).sort({ language: 1 }).lean();

  const languages = docs.map((doc) => {
    const language = doc.language || '';
    const keywords = doc.keywords || [];
    return {
      language,
      language_key: doc.language_key || matchKey(language),
      enabled: doc.enabled !== false,
      count: keywords.length,
      keywords: keywords.map((value) => ({ id: keywordId(language, value), value })),
      created_at: doc.created_at,
      updated_at: doc.updated_at,
    };
  });

  return {
    languages,
    total_keywords: languages.reduce((sum, lang) => sum + lang.count, 0),
  };
}

/**
 * Filter options, derived from stored articles.
 *
 * Narrower than the Python version on purpose: that one lists every source in
 * the registry (News_URLs.json) so the dropdown is populated before anything
 * has been scraped. The registry is a file inside the Python service and is not
 * reachable from here, so the degraded list can only offer sources this tenant
 * actually has articles from. Enough to keep the filters working; the caller
 * marks the response degraded so the difference is not mistaken for data loss.
 */
async function listSources(tenantId) {
  const rows = await WebArticle.aggregate([
    { $match: { tenant_id: tenantId } },
    { $group: {
      _id: '$source_id',
      source: { $last: '$source' },
      country: { $last: '$country' },
      language: { $last: '$language' },
      state: { $last: '$state' },
      count: { $sum: 1 },
    } },
    { $sort: { count: -1 } },
    { $project: { _id: 0, source_id: '$_id', source: 1, country: 1, language: 1, state: 1, count: 1 } },
  ]);

  const distinct = (field) => Array.from(
    new Set(rows.map((r) => r[field]).filter(Boolean)),
  ).sort();

  const districts = await WebArticle.distinct('district', {
    tenant_id: tenantId, district: { $nin: [null, ''] },
  });

  return {
    sources: rows,
    countries: distinct('country'),
    languages: distinct('language'),
    states: distinct('state'),
    districts: districts.sort(),
  };
}

/** Stored totals, for the health endpoint's degraded answer. */
function countArticles(tenantId) {
  return WebArticle.countDocuments({ tenant_id: tenantId });
}

module.exports = {
  isUnreachable,
  listArticles,
  getArticle,
  listKeywords,
  listSources,
  countArticles,
  keywordId,
  matchKey,
  normalizeText,
};
