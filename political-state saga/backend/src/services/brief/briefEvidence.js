/**
 * briefEvidence — the rows behind the Intelligence Brief's figures, for the pages its links open.
 *
 * A figure must equal the list its link opens. The brief narrows by period, by leader and by who is
 * speaking, and no filter on Mentions, Alerts or News can say all of that, so those lists ask the brief
 * itself which rows it counted. A link carries `brief=<days>` and, when they were chosen on the page,
 * `leader` and `account`. `voice=public` keeps only the public posts, which most figures count.
 */
const mongoose = require('mongoose');
const cacheService = require('../cacheService');

// Long enough that scrolling a list stays on one set of rows, short enough to follow new posts.
const TTL_SECONDS = 60;

const asId = (v) => (/^[0-9a-f]{24}$/i.test(v) ? new mongoose.Types.ObjectId(v) : v);

/** The days a link asks for, or null when it did not come from the brief. */
const briefDays = (query = {}) => {
  const n = parseInt(query.brief, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
};

const evidenceIds = async (req) => {
  const days = briefDays(req.query);
  const leader = String(req.query.leader || '').trim();
  const handle = String(req.query.account || '').trim();
  const key = `brief:evidence:v1:tenant=${req.tenantId}:${JSON.stringify([days, leader, handle])}`;
  const cached = await cacheService.get(key);
  if (cached) return cached;

  // Loaded here because the controller also serves the routes that load this file.
  const { buildBrief } = require('../../controllers/briefController');
  const rows = await buildBrief(Object.create(req, { query: { value: { days: String(days), leader, handle } } }), { rowsOnly: true });
  const id = (r) => String(r._id);
  const ids = {
    mentions: rows.mentions.map(id),
    publicMentions: rows.mentions.filter((m) => m._voice === 'organic').map(id),
    articles: rows.articles.map(id),
    alerts: rows.alerts.map(id),
  };
  await cacheService.set(key, ids, TTL_SECONDS);
  return ids;
};

/**
 * Narrows a list query to the brief's rows. Added with $and, so it can only make a list smaller and
 * never replaces the reader's own access limits.
 * @param {'mentions'|'articles'|'alerts'} kind
 */
const applyBriefEvidence = async (req, query, kind) => {
  if (!briefDays(req.query)) return query;
  const ids = await evidenceIds(req);
  const list = kind === 'mentions' && req.query.voice === 'public' ? ids.publicMentions : ids[kind];
  query.$and = [...(query.$and || []), { _id: { $in: list.map(asId) } }];
  return query;
};

module.exports = { applyBriefEvidence, briefDays };
