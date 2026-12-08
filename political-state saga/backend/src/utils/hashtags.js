/**
 * hashtags — read hashtags out of a post, and split the compound ones.
 *
 * Generic mechanism only. Nothing here knows any tenant, any campaign or any
 * party; the content side of hashtag handling is tenant data (see
 * Tenant.political_config.stance_hashtags and services/signals/signalLayer).
 *
 * ── WHY SEGMENTATION, AND WHY SO LITTLE OF IT ──────────────────────────────
 * The alias scan already catches many hashtags, because it is a substring
 * match: `#CongressKarnataka` already contains "congress".
 *
 * What fails is a SHORT alias glued to the end of a preceding word. Short
 * aliases require a word boundary — otherwise "inc" would match "including" —
 * and in `#KarnatakaRejectsBJP` the "bjp" is preceded by "s", so there is no
 * boundary and no match. Splitting on case transitions turns it into
 * "Karnataka Rejects BJP" and the existing rule works.
 *
 * This adds that ONE narrow capability. It deliberately does not attempt
 * general word segmentation of `#savemekedatu`: that needs a dictionary, and
 * guessing word boundaries invents entity mentions that were never there.
 */

/**
 * Hard ceiling on hashtags considered, which defeats hashtag stuffing. A post
 * carrying twenty tags would otherwise look like it is about everyone.
 */
const MAX_HASHTAGS = parseInt(process.env.MAX_HASHTAGS_CONSIDERED || '12', 10);

/**
 * Every hashtag in the post, '#' stripped, in order, capped and de-duplicated.
 *
 * CASE IS PRESERVED. Segmentation splits on case transitions, so lower-casing
 * here would destroy the only boundary `#KarnatakaRejectsBJP` has and silently
 * reduce this module to a no-op. Callers that need a lookup key lower-case at
 * the point of use; de-duplication is case-insensitive, so `#BJP` and `#bjp`
 * count once.
 */
const extractHashtags = (text) => {
  const out = [];
  const seen = new Set();
  // \p{L}\p{M}\p{N} keeps Kannada, Telugu and Devanagari tags whole — Indic
  // vowel signs are separate combining marks, and \w alone would cut a tag in
  // half and leave a fragment that matches nothing.
  const rx = /#([\p{L}\p{M}\p{N}_]{2,60})/gu;
  let m;
  while ((m = rx.exec(String(text || ''))) !== null) {
    const tag = m[1];
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= MAX_HASHTAGS) break;
  }
  return out;
};

/**
 * Split compound hashtags on case transitions and separators, returning the
 * pieces as spaced text for the alias scan to read.
 *
 * Returns '' when nothing splits, so callers can skip a second scan entirely.
 */
const splitCompound = (token) => String(token)
  // camelCase and PascalCase boundaries, both directions, so
  // "KarnatakaRejectsBJP" and "BJPKarnataka" both break correctly.
  .replace(/([a-z\d])([A-Z])/g, '$1 $2')
  .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
  /**
   * Letter→digit, which is what handles need.
   *
   * `@BJP4India` is the single most common way the live data names a national
   * party, and the earlier rules leave it as "BJP4 India" — the alias "bjp" is
   * still glued to a digit, digits are word characters, so the short-alias
   * boundary rule finds no boundary and the mention is MISSED. Measured on the
   * first real re-analysis run: post after post naming @BJP4India scored
   * `mode=irrelevant target=none relevance=0.10`, and Stage 5 then correctly
   * reported "no actors/subjects" about a post that plainly named the client's
   * own party.
   */
  .replace(/([A-Za-z])(\d)/g, '$1 $2')
  .replace(/[_\-.]+/g, ' ')
  .trim();

const segmentHashtags = (text) => {
  const pieces = [];
  for (const tag of extractHashtags(text)) {
    const split = splitCompound(tag);
    // Only worth adding when it actually changed — otherwise the plain scan has
    // already seen this exact string.
    if (split && split !== tag) pieces.push(split);
  }
  return pieces.join(' ');
};

/**
 * Every @handle in the post, '@' stripped, capped and de-duplicated.
 *
 * Same shape as extractHashtags, and capped for the same reason: a post that
 * @-mentions twenty accounts would otherwise look like it is about all of them.
 */
const extractHandles = (text) => {
  const out = [];
  const seen = new Set();
  // Platform handles are ASCII-ish, but \p{L} keeps a non-Latin handle whole
  // rather than truncating it to a fragment that matches nothing.
  const rx = /@([\p{L}\p{M}\p{N}_]{2,60})/gu;
  let m;
  while ((m = rx.exec(String(text || ''))) !== null) {
    const handle = m[1];
    const key = handle.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(handle);
    if (out.length >= MAX_HASHTAGS) break;
  }
  return out;
};

/**
 * Handles split into spaced words for the alias scan.
 *
 * ── THE FALSE-POSITIVE QUESTION, ANSWERED BY THE BOUNDARY RULE ─────────────
 * Splitting handles sounds like it should invent mentions: `@incredibleIndia`
 * becoming "incredible India" looks like it would match the short alias "inc".
 * It does not. Short ASCII aliases require a word boundary, and "incredible"
 * offers none after "inc" — the same rule that stops "inc" matching
 * "including". Verified against both tenant fixtures: `@BJP4India` and
 * `@INCIndia` resolve, `@incredibleIndia` and `@includingAll` do not.
 */
const segmentHandles = (text) => {
  const pieces = [];
  for (const handle of extractHandles(text)) {
    const split = splitCompound(handle);
    if (split && split !== handle) pieces.push(split);
  }
  return pieces.join(' ');
};

/** Both, in one string, for a single extra alias scan rather than two. */
const segmentMentions = (text) => [segmentHashtags(text), segmentHandles(text)]
  .filter(Boolean)
  .join(' ');

module.exports = {
  MAX_HASHTAGS,
  extractHashtags,
  extractHandles,
  segmentHashtags,
  segmentHandles,
  segmentMentions,
  splitCompound,
};
