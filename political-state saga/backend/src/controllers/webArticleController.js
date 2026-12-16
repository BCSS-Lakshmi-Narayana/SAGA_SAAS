/**
 * webArticleController — the Live view's one endpoint.
 *
 * Stateless and tenant-agnostic by design: see webArticleSearchService for why
 * there is no tenant filter here. `protect` still guards the route, so only a
 * signed-in user of some tenant can spend the outbound request.
 */
const { searchPublicWebArticles } = require('../services/webArticleSearchService');

const MIN_QUERY_LENGTH = 2;

const searchWebArticles = async (req, res) => {
  const startedAt = Date.now();
  const q = String(req.query.q || '').trim();

  if (q.length < MIN_QUERY_LENGTH) {
    return res.status(400).json({ message: `Query must be at least ${MIN_QUERY_LENGTH} characters.` });
  }

  try {
    const articles = await searchPublicWebArticles({ query: q, limit: req.query.limit });
    return res.status(200).json({ query: q, total: articles.length, articles });
  } catch (error) {
    /**
     * 502, not 500: the failure is Google News being unreachable or slow, not this
     * server breaking. The frontend tells the operator to retry rather than showing
     * "something went wrong", and the upstream message stays in the log instead of
     * going to the browser.
     */
    console.error(`[WebArticles] search failed | query="${q}" | ${Date.now() - startedAt}ms |`, error.message);
    return res.status(502).json({ message: 'Could not reach the news search service. Try again in a moment.' });
  }
};

module.exports = { searchWebArticles };
