/**
 * aliasIndex.js — the per-tenant alias matcher.
 *
 * PORTED FROM: clone config/politicalEntities.js (buildAliasIndex / findAliasMatches /
 * aliasOccursIn / isShortAsciiAlias / ALIAS_BLOCKED_CONTEXTS / CASE_SENSITIVE_ALIASES).
 *
 * WHAT CHANGED IN THE PORT
 * ────────────────────────
 * In the clone this was module scope: one roster, one index, built at require time from
 * config files. That is exactly what makes the clone single-client. Here it is a pure
 * builder — you hand it a tenant's entity list and get back an index bound to nothing.
 * `tenantEngineContext` owns one index per tenant; this file owns no state at all.
 *
 * Everything else is deliberately unchanged, because each rule below was written after a
 * real mislabelling:
 *   • short ASCII aliases need a word boundary, or 'inc' matches 'incident' and 'bjp'
 *     matches 'bjpsupporter';
 *   • Indic aliases must START a word, or 'ಡಿಕೆ' (DK) matches inside ಬೇಡಿಕೆ ('demand') —
 *     the END is left open because Kannada and Hindi attach case suffixes to names;
 *   • blocked contexts are blanked before the lookup, so 'Apple Inc.' does not name the
 *     Congress while 'INC won' in the same post still does;
 *   • case-sensitive aliases ('AAP' the party vs Hindi 'aap' = 'you') are tested against
 *     the ORIGINAL-case text.
 */

/** Longest alias that still needs an explicit word boundary to count as a match. */
const DEFAULT_SHORT_ALIAS_MAX_LEN = 4;

/**
 * Phrases in which an alias is NOT the party or politician. Blanked out before the alias
 * is looked for, so the same alias can still match elsewhere in the same text.
 *
 * Tenant-extensible: a tenant whose roster carries an alias that collides with an
 * everyday word in its own language adds the pattern through
 * `political_config.alias_blocked_contexts` rather than editing this file.
 */
const DEFAULT_BLOCKED_CONTEXTS = {
  // 'Apple Inc.', 'Acme, Inc', 'Foo Inc Ltd' — the company suffix, not the party.
  inc: /\binc\.|, ?inc\b|\binc\.? ?(ltd|limited|corp|corporation)\b/g,
  // Hindi/Hinglish 'aap' = 'you'.
  aap: /\baap (ka|ki|ke|kaise|kaisa|log|logon|bhi|se|ko|hi|sab|sabhi|kya|jaise|jaisa|apne|par|toh|to|bolo|batao|dekho|suno|sahi)\b/g,
};

/** Aliases that only mean the party in capitals. Checked against the original-case text. */
const DEFAULT_CASE_SENSITIVE = {
  aap: /(^|[^A-Za-z0-9_])AAP([^A-Za-z0-9_]|$)/,
};

// Zero-width (non-)joiners change Indic spelling without changing the word: 'వైఎస్\u200cఆర్' = 'వైఎస్ఆర్'.
const ZW_RX = /[\u200b-\u200d\u2060\ufeff]/g;
const normalizeAlias = (s) => String(s || '').replace(ZW_RX, '').toLowerCase().trim();

const isShortAsciiAlias = (alias, maxLen) => alias.length <= maxLen && /^[a-z0-9]+$/.test(alias);

/** True when the alias contains anything outside the Latin-1 printable range. */
const isNonLatinAlias = (alias) => /[^\u0020-\u024F]/.test(alias);

/**
 * Build `{ [normalizedAlias]: [entityKey, ...] }` from a tenant's entity list.
 *
 * An alias claimed by several entities (a shared surname — four Baghels span both camps in
 * the clone's roster) keeps ALL claimants, ordered highest-priority first. The resolver
 * then takes the first and marks the match ambiguous so the confidence gate can route it
 * to review, rather than this layer silently picking a winner.
 *
 * @param {Array<object>} entities  roster rows: { key, canonical, aliases[], priority }
 * @param {object}        [opts]
 * @param {number}        [opts.aliasMinLength=2]  aliases shorter than this are dropped
 * @returns {{ aliasCandidates: object, aliasCount: number, droppedAliases: Array }}
 */
const buildAliasIndex = (entities, opts = {}) => {
  // An explicit `null` does NOT trigger a default parameter, and a null roster is exactly
  // what a failed/empty load hands over. Coerce rather than throw: an empty index means
  // "nothing resolves", which the stance engine already handles as `neutral`/`unrelated`.
  const rows = Array.isArray(entities) ? entities : [];
  const aliasMinLength = Number((opts || {}).aliasMinLength) || 2;
  const byAlias = new Map();
  const droppedAliases = [];

  for (const entity of rows) {
    if (!entity || !entity.key) continue;
    // The canonical name is itself an alias — a post naming the leader in full must match
    // even when nobody curated that exact string into `aliases`.
    const candidates = [entity.canonical, ...(entity.aliases || [])];
    for (const raw of candidates) {
      const alias = normalizeAlias(raw);
      if (!alias) continue;
      if (alias.length < aliasMinLength) {
        droppedAliases.push({ entityKey: entity.key, alias, reason: `shorter than ${aliasMinLength}` });
        continue;
      }
      if (!byAlias.has(alias)) byAlias.set(alias, []);
      const list = byAlias.get(alias);
      if (!list.includes(entity.key)) list.push(entity.key);
    }
  }

  // Priority decides which claimant of a shared alias is tried first.
  const priorityOf = (key) => {
    const e = rows.find((x) => x && x.key === key);
    return e && Number.isFinite(Number(e.priority)) ? Number(e.priority) : 0;
  };

  const aliasCandidates = {};
  for (const [alias, keys] of byAlias) {
    aliasCandidates[alias] = keys.slice().sort((a, b) => priorityOf(b) - priorityOf(a));
  }

  return { aliasCandidates, aliasCount: Object.keys(aliasCandidates).length, droppedAliases };
};

/**
 * Does `alias` genuinely occur in `haystackLower`?
 *
 * `haystackLower.includes(alias)` alone is wrong in three ways, each handled here.
 */
const aliasOccursIn = (haystackLower, alias, rawText = null, opts = {}) => {
  if (!haystackLower.includes(alias)) return false;

  const caseSensitive = opts.caseSensitiveAliases || DEFAULT_CASE_SENSITIVE;
  if (caseSensitive[alias] && rawText != null) return caseSensitive[alias].test(rawText);

  const blocked = opts.blockedContexts || DEFAULT_BLOCKED_CONTEXTS;
  let haystack = haystackLower;
  const blocker = blocked[alias];
  if (blocker) {
    // Fresh lastIndex: a shared global regex is stateful across calls.
    haystack = haystack.replace(new RegExp(blocker.source, blocker.flags), ' ');
    if (!haystack.includes(alias)) return false;
  }

  if (isNonLatinAlias(alias)) {
    // Indic aliases must start a word; the end stays open for case suffixes.
    const LETTER = /[\p{L}\p{M}\p{N}]/u;
    for (let i = haystack.indexOf(alias); i >= 0; i = haystack.indexOf(alias, i + 1)) {
      if (i === 0 || !LETTER.test(haystack[i - 1])) return true;
    }
    return false;
  }

  const maxLen = Number(opts.shortAliasMaxLen) || DEFAULT_SHORT_ALIAS_MAX_LEN;
  if (!isShortAsciiAlias(alias, maxLen)) return true;
  return new RegExp(`(?:^|[^a-z0-9_])${alias}(?:[^a-z0-9_]|$)`, 'i').test(haystack);
};

/**
 * Every roster alias occurring in `text`, longest first.
 *
 * Longest-first is load-bearing: it is what makes 'd. k. shivakumar' beat a bare
 * 'shivakumar', and 'vishnu deo sai' beat a bare 'sai'.
 *
 * This is a CANDIDATE GENERATOR. It does not decide the actor or the stance.
 *
 * @returns {Array<{alias, entityKeys, ambiguous, length}>}
 */
const findAliasMatches = (aliasCandidates, text, opts = {}) => {
  const raw = String(text || '').replace(ZW_RX, '');
  const source = raw.toLowerCase();
  if (!source || !aliasCandidates) return [];

  const matches = [];
  for (const [alias, entityKeys] of Object.entries(aliasCandidates)) {
    if (!aliasOccursIn(source, alias, raw, opts)) continue;
    matches.push({
      alias,
      entityKeys: [...entityKeys],
      ambiguous: entityKeys.length > 1,
      length: alias.length,
    });
  }

  matches.sort((a, b) => b.length - a.length);

  // A shorter alias seen ONLY inside a longer matched alias of another entity is part of
  // that name, not a mention: 'Congress' inside 'YSR Congress Party' is not the INC.
  const occurrences = (alias) => {
    const at = [];
    for (let i = source.indexOf(alias); i >= 0; i = source.indexOf(alias, i + 1)) at.push(i);
    return at;
  };
  const covered = [];
  const kept = [];
  for (const m of matches) {
    const at = occurrences(m.alias);
    const inside = at.length > 0 && at.every((i) => covered.some((c) => i >= c.start
      && i + m.alias.length <= c.end && !m.entityKeys.some((k) => c.keys.includes(k))));
    if (inside) continue;
    kept.push(m);
    for (const i of at) covered.push({ start: i, end: i + m.alias.length, keys: m.entityKeys });
  }
  return kept;
};

module.exports = {
  buildAliasIndex,
  findAliasMatches,
  aliasOccursIn,
  isShortAsciiAlias,
  isNonLatinAlias,
  normalizeAlias,
  DEFAULT_SHORT_ALIAS_MAX_LEN,
  DEFAULT_BLOCKED_CONTEXTS,
  DEFAULT_CASE_SENSITIVE,
};
