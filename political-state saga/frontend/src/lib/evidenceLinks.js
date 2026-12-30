/**
 * evidenceLinks — the address of the list behind a figure.
 *
 * Every link to Mentions, Alerts or News is built here, from the filters those pages read. A filter a
 * page does not know would be dropped in silence and the reader would see the whole list, so an unknown
 * name throws while developing and tests/evidenceLinks.test.js checks both sides.
 */

/** What Mentions reads from its address. `posted_by` is who wrote the post; `handle` is who was tagged in it. */
export const MENTION_FILTERS = [
  'search', 'location', 'seat', 'district', 'city', 'platform', 'sentiment', 'stance', 'needs_review', 'handle', 'posted_by', 'author',
  'about', 'topic', 'grievance_type', 'analysis_category', 'civic_issue', 'from', 'to', 'candidate_id', 'id', 'brief', 'leader', 'account', 'voice',
];
/** What Alerts reads. `risk` is high, medium, low or viral. */
export const ALERT_FILTERS = ['search', 'platform', 'risk', 'category', 'status', 'stance', 'alert', 'brief', 'leader', 'account'];

const build = (path, known, filters) => {
  const params = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (!known.includes(key)) throw new Error(`${path} does not read "${key}"`);
    if (value !== null && value !== undefined && value !== '' && value !== 'all') params.set(key, String(value));
  });
  const query = params.toString();
  return query ? `${path}?${query}` : path;
};

export const mentionsLink = (filters = {}) => build('/grievances', MENTION_FILTERS, filters);
export const alertsLink = (filters = {}) => build('/alerts', ALERT_FILTERS, filters);

/** The News tab of Mentions. */
export const newsLink = (filters = {}) => mentionsLink({ ...filters, platform: 'rss' });

/** How far back a constituency's own page counts. */
export const SEAT_DAYS = 365;
/** The posts of one constituency, over the same days as the figure: a year, unless the panel counts fewer. */
export const seatLink = (seat, filters = {}, days = SEAT_DAYS) => mentionsLink({
  seat,
  from: new Date(Date.now() + 5.5 * 3600000 - days * 86400000).toISOString().slice(0, 10),
  ...filters,
});

/** An account's page on its own platform, or null when that cannot be worked out. */
export const profileUrl = (platform, handle) => {
  const h = String(handle || '').trim();
  if (!h) return null;
  if (/^https?:\/\//i.test(h)) return h;
  const name = encodeURIComponent(h.replace(/^@/, ''));
  switch (String(platform || 'x').toLowerCase()) {
    case 'x': case 'twitter': return `https://x.com/${name}`;
    case 'instagram': return `https://www.instagram.com/${name}/`;
    case 'facebook': return `https://www.facebook.com/${name}`;
    case 'youtube': return /^UC[\w-]{22}$/.test(h) ? `https://www.youtube.com/channel/${h}` : `https://www.youtube.com/@${name}`;
    default: return null;
  }
};

/** The brief a list was opened from, read from the list's own address. */
export const briefOf = (params) => {
  const days = Number.parseInt(params.get('brief'), 10);
  if (!(days > 0)) return null;
  return {
    brief: days,
    leader: params.get('leader') || undefined,
    account: params.get('account') || undefined,
    voice: params.get('voice') || undefined,
  };
};

/** The same in words, for the line above the list. */
export const briefLabel = (b) => [
  `Intelligence Brief, last ${b.brief} days`,
  b.leader && `about ${b.leader}`,
  b.voice === 'public' && 'public posts',
].filter(Boolean).join(', ');
