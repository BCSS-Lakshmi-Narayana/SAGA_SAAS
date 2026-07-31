/**
 * Search and date-range filtering for the campaign list.
 *
 * Plain JS (no JSX) so the rules stay importable and testable outside the browser.
 */

// When a campaign runs. Bidding dates are optional, so the start falls back to the
// day it was created and the end to whichever closing date it does carry.
export const startOf = (c) => c?.biddingStart || c?.createdAt || null;
export const endOf = (c) => c?.deadline || c?.biddingEnd || null;

/**
 * Does this campaign's run overlap the picked window? Overlap rather than
 * "started within" — an admin filtering to next week wants the campaigns that
 * will be running then, not only the ones that happen to begin then. A campaign
 * with no end date is treated as still open, and one with no start as always
 * having been there.
 */
export const inDateRange = (c, fromStr, toStr) => {
  if (!fromStr && !toStr) return true;
  const start = startOf(c) ? new Date(startOf(c)) : null;
  const end = endOf(c) ? new Date(endOf(c)) : null;
  const from = fromStr ? new Date(`${fromStr}T00:00:00`) : null;
  const to = toStr ? new Date(`${toStr}T23:59:59.999`) : null;
  if (from && end && end < from) return false;   // finished before the window opened
  if (to && start && start > to) return false;   // starts after the window closed
  return true;
};

// Name search covers the campaign title and the client it runs for.
export const matchesSearch = (c, query) => {
  const q = (query || '').trim().toLowerCase();
  if (!q) return true;
  return (c?.title || '').toLowerCase().includes(q)
    || (c?.tenantName || '').toLowerCase().includes(q);
};

export const filterCampaigns = (campaigns, { search = '', dateFrom = '', dateTo = '' } = {}) =>
  (campaigns || []).filter((c) => matchesSearch(c, search) && inDateRange(c, dateFrom, dateTo));
