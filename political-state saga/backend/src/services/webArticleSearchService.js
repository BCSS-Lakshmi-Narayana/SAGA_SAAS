/**
 * webArticleSearchService — on-demand web search for the Mentions → Web Articles
 * "Live" view.
 *
 * Reads Google News' public RSS search endpoint. No API key, no gateway
 * credential, no RapidAPI quota: this is the same public feed the stored-article
 * ingester already uses, queried once per operator request instead of on a timer.
 *
 * NOTHING HERE IS TENANT STATE. The query comes from the request, the results go
 * straight back to the caller, and not a single row is written. That is why this
 * service takes no tenant argument and holds no module-level mutable state — it
 * is safe to call from any tenant's request without a scope being threaded in.
 *
 * Live results are deliberately NOT stored. A stored article has been through the
 * ingestion gate, the classifier and the display gate; one of these has been
 * through none of them, and writing it into the same collection would put
 * unscored rows behind filters that assume a verdict exists.
 */
const axios = require('axios');
const cheerio = require('cheerio');

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 60;
const FETCH_TIMEOUT_MS = 15000;

const normalizeWhitespace = (value = '') => value.replace(/\s+/g, ' ').trim();

/** Google News puts an <a> wrapped blurb in <description>; keep only its text. */
const stripHtml = (value = '') => {
  const $ = cheerio.load(value);
  return normalizeWhitespace($.text());
};

/**
 * How well a result answers the query that was typed.
 *
 * A title hit counts for more than a summary hit, and a summary hit for more than
 * the outlet name happening to contain the word. There is no analysis behind this
 * and it does not pretend otherwise: live results carry no sentiment, no stance
 * and no location, because nothing has scored them.
 */
const computeRelevanceScore = (article, queryWords = []) => {
  if (!queryWords.length) return 0;

  const title = String(article.title || '').toLowerCase();
  const summary = String(article.summary || '').toLowerCase();
  const source = String(article.source || '').toLowerCase();
  const combined = `${title} ${summary} ${source}`;

  let score = 0;
  queryWords.forEach((word) => {
    if (!word) return;
    if (title.includes(word)) score += 5;
    if (summary.includes(word)) score += 3;
    if (source.includes(word)) score += 1;
    if (combined.includes(word)) score += 1;
  });

  return score;
};

const searchPublicWebArticles = async ({ query, limit }) => {
  const cleanQuery = normalizeWhitespace(String(query || ''));
  if (!cleanQuery) return [];

  const resultLimit = Math.min(Math.max(Number(limit) || DEFAULT_LIMIT, 1), MAX_LIMIT);
  const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(cleanQuery)}&hl=en-IN&gl=IN&ceid=IN:en`;
  const startedAt = Date.now();

  console.log(`[WebArticles] fetching RSS | query="${cleanQuery}" | limit=${resultLimit}`);

  const response = await axios.get(rssUrl, {
    timeout: FETCH_TIMEOUT_MS,
    headers: {
      // Generic client name on purpose: this request carries no tenant, no user
      // and no client identity, and it should not start doing so via a header.
      'User-Agent': 'Mozilla/5.0 (compatible; SagaNewsBot/1.0)',
      'Accept-Language': 'en-IN,en;q=0.9,te;q=0.8',
    },
  });

  const $ = cheerio.load(response.data, { xmlMode: true });
  const queryWords = cleanQuery.toLowerCase().split(' ').filter((part) => part.length >= 2);

  const seen = new Set();
  const items = [];

  $('item').each((index, element) => {
    if (items.length >= resultLimit) return false;

    const title = normalizeWhitespace($(element).find('title').first().text() || 'Untitled Article');
    const link = normalizeWhitespace($(element).find('link').first().text() || '');
    const source = normalizeWhitespace($(element).find('source').first().text() || 'Unknown Source');
    const descriptionRaw = $(element).find('description').first().text() || '';
    const summary = stripHtml(descriptionRaw).slice(0, 500);
    const publishedRaw = $(element).find('pubDate').first().text() || '';

    if (!title || !link) return undefined;

    const dedupeKey = `${title}::${link}`.toLowerCase();
    if (seen.has(dedupeKey)) return undefined;
    seen.add(dedupeKey);

    /**
     * An unparseable pubDate becomes null, not "now". The Live view filters on a
     * date range; stamping today's date on a result whose date we could not read
     * would put it inside every range the operator picks.
     */
    const parsed = publishedRaw ? new Date(publishedRaw) : null;
    const publishedAt = parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : null;

    const article = {
      id: `live-${index + 1}`,
      title,
      source,
      url: link,
      summary: summary || 'No summary available for this result.',
      publishedAt,
      tags: queryWords.slice(0, 5),
      relevanceScore: 0,
    };

    article.relevanceScore = computeRelevanceScore(article, queryWords);
    items.push(article);
    return undefined;
  });

  // Most relevant first, then most recent. A result with no readable date sorts
  // last within its relevance band rather than jumping to the top as epoch 0.
  const sorted = items.sort((a, b) => {
    if (b.relevanceScore !== a.relevanceScore) return b.relevanceScore - a.relevanceScore;
    const bTime = b.publishedAt ? new Date(b.publishedAt).getTime() : -Infinity;
    const aTime = a.publishedAt ? new Date(a.publishedAt).getTime() : -Infinity;
    return bTime - aTime;
  });

  console.log(
    `[WebArticles] parsed | query="${cleanQuery}" | items=${sorted.length} | ${Date.now() - startedAt}ms`
  );

  return sorted;
};

module.exports = { searchPublicWebArticles, computeRelevanceScore, stripHtml };
