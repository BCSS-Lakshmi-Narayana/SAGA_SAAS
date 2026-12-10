/**
 * lexiconMatch — does a civic-issue token occur in this text?
 *
 * Ported from the Karnataka clone (tracker F: "generic lexicon matcher").
 *
 * Latin-script tokens must start and end on a word boundary, allowing a plain
 * inflection (s, es, ed, ing), so "road" matches "roads" but not "abroad", "pension"
 * not "suspension", "hospital" not "hospitality". Indic tokens stay substring matches,
 * because case suffixes attach directly to the word (పాణ్యాచీ, ರಸ್ತೆಯಲ್ಲಿ, रस्त्यावर);
 * tokens there must be specific enough on their own.
 *
 * NOT a replacement for services/stance/aliasIndex.js, and the two must not be
 * conflated:
 *
 *   · aliasIndex matches POLITICAL ENTITY NAMES from the tenant's own roster. It
 *     boundary-checks only short ASCII aliases (so 'inc' does not match 'incident'),
 *     applies per-alias blockers, and never inflects — a person's name does not take
 *     an -ing.
 *   · this matches ISSUE VOCABULARY — "road", "water", "pension" — where the inflected
 *     form is the same issue and a boundary is needed on every token, not just short
 *     ones.
 *
 * Use aliasIndex for who is named; use this for what the post is about.
 */

// Compiled regexes are reused across calls. The key space is the lexicon's own token
// list — bounded by configuration, not by user input — so this cannot grow unbounded.
const cache = new Map();

const latinRegex = (token) => {
  let rx = cache.get(token);
  if (!rx) {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    rx = new RegExp(`(?<![a-z0-9])${escaped}(?:s|es|ed|ing)?(?![a-z0-9])`);
    cache.set(token, rx);
  }
  return rx;
};

/**
 * Does `token` occur in `lowerText`?
 *
 * `lowerText` is expected to be lower-cased already — the caller usually lower-cases
 * a post body once and then tests many tokens against it, so doing it here would be
 * the same work repeated per token.
 */
const tokenOccurs = (lowerText, token) => {
  const t = String(token || '').toLowerCase();
  if (!t) return false;
  if (typeof lowerText !== 'string' || !lowerText) return false;
  if (/[a-z]/.test(t)) return latinRegex(t).test(lowerText);
  return lowerText.includes(t);
};

/** Which of `tokens` occur in `text`. Lower-cases the text once for the whole set. */
const tokensIn = (text, tokens) => {
  const lower = String(text || '').toLowerCase();
  if (!lower || !Array.isArray(tokens)) return [];
  return tokens.filter((t) => tokenOccurs(lower, t));
};

module.exports = { tokenOccurs, tokensIn };
