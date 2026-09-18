/**
 * Read helpers for the stored Unified API content.
 *
 * These run against THIS backend's per-tenant collections, not the external
 * services. Each service builds its own filter — the shapes have nothing in
 * common — and shares only the paging and the keyword-search mechanics below.
 */

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;

/** Clamp paging so a caller cannot ask for an unbounded scan. */
function paging(query = {}) {
  const limit = Math.min(Math.max(Number(query.limit) || DEFAULT_LIMIT, 1), MAX_LIMIT);
  const page = Math.max(Number(query.page) || 1, 1);
  const offset = query.offset !== undefined
    ? Math.max(Number(query.offset) || 0, 0)
    : (page - 1) * limit;
  return { limit, offset, page };
}

/** Inclusive date-range clause, skipping either bound when unparseable. */
function dateRange(from, to) {
  const clause = {};
  if (from) {
    const d = new Date(from);
    if (!Number.isNaN(d.getTime())) clause.$gte = d;
  }
  if (to) {
    const d = new Date(to);
    if (!Number.isNaN(d.getTime())) clause.$lte = d;
  }
  return Object.keys(clause).length ? clause : undefined;
}

/**
 * Case-insensitive substring match, with the input escaped.
 *
 * Deliberately a regex rather than the collections' text indexes: an analyst
 * searching a Telegram channel expects "bomb" to match "bombay" and expects a
 * partial name to match, which $text — being word- and stem-based — will not
 * do. The text indexes remain for relevance-ranked full-document search.
 */
function contains(value) {
  if (!value) return undefined;
  const escaped = String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(escaped, 'i');
}

/**
 * Run a filter and return one page plus the total.
 *
 * countDocuments runs alongside the page rather than after it; both hit the
 * same index and the count is what the UI needs to show "43 of 1,208".
 */
async function findPage(Model, filter, { limit, offset }, { sort = { fetched_at: -1 }, projection = null } = {}) {
  const [items, total] = await Promise.all([
    Model.find(filter, projection).sort(sort).skip(offset).limit(limit).lean(),
    Model.countDocuments(filter),
  ]);

  return {
    items,
    pagination: {
      total,
      limit,
      offset,
      returned: items.length,
      has_more: offset + items.length < total,
    },
  };
}

module.exports = { paging, dateRange, contains, findPage, MAX_LIMIT, DEFAULT_LIMIT };
