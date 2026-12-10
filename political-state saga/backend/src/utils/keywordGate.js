/**
 * keywordGate — should this fetched post be kept at all?
 *
 * Search APIs do not return only posts containing the literal search term. They
 * return posts that RESEMBLE the query: loose matching, stemming, semantic
 * expansion, sometimes a different script entirely. Two things follow, and they
 * pull in opposite directions:
 *
 *   1. A post that genuinely IS about the subject may not contain the phrase
 *      that fetched it. A substring test alone throws those away.
 *   2. A post fetched by a generic keyword ("water shortage", "electricity
 *      bill") may be about another state or another country entirely. Keeping
 *      those fills the feed with content nobody here can act on.
 *
 * So the gate widens on subject and narrows on place:
 *
 *   KEEP if the phrase matches, OR a significant token of it matches, OR the
 *   text independently names someone on this tenant's roster —
 *   AND the post is about this tenant's state (unless the keyword itself
 *   already pins it there).
 *
 * ── TENANT RULE ────────────────────────────────────────────────────────────
 * Every input is passed in. There is no module-level roster, no ambient state
 * name, no shared cache: the engine and location config come from the caller,
 * which got them for ONE tenant. A gate that read global config would apply one
 * tenant's geography to another tenant's ingestion — accepting out-of-state
 * content for the second tenant while rejecting its real content.
 *
 * ── FAIL-OPEN, DELIBERATELY ────────────────────────────────────────────────
 * With no engine and no location config there is nothing to test against. The
 * gate then KEEPS the post. Dropping it would mean a tenant mid-onboarding
 * silently ingests nothing at all, which looks identical to "the monitors are
 * broken". Collecting a little noise is recoverable; collecting nothing for a
 * week is not. This is the one place in the stance work that fails open, and it
 * is bounded: it only ever lets content IN, it never assigns a verdict.
 */

const { hasStateSignal, hasStateSignalSources } = require('./stateSignal');
const { tokenOccurs } = require('./lexiconMatch');

/**
 * Tokens shorter than this match too much to be evidence of anything.
 */
const KEYWORD_TOKEN_MIN_LEN = 3;

/**
 * Split a phrase into "significant" tokens.
 *
 * `\p{M}` (combining marks) MUST stay attached to `\p{L}` (letters): Indic
 * scripts encode vowel signs as separate combining marks, so splitting on
 * `\P{L}` alone would shatter every multi-syllable Indic word into single base
 * characters, drop them all below the length floor, and silently disable this
 * check for every non-Latin keyword — the keywords that need it most.
 */
const significantTokens = (phrase) => String(phrase || '')
  .toLowerCase()
  .normalize('NFKC')
  .replace(/^[@#]+/, '')
  .split(/[^\p{L}\p{M}\p{N}]+/u)
  .filter((t) => t.length >= KEYWORD_TOKEN_MIN_LEN);

/**
 * Does the post TEXT contain the whole phrase, on word boundaries?
 *
 * A bare substring test over prose matches inside longer words: the keyword
 * "modi" matches "modification", "inc" matches "incident", "road" matches
 * "abroad". Every one of those is a kept post about nothing. tokenOccurs puts
 * the boundary back for Latin phrases and allows a plain inflection, and leaves
 * Indic phrases as substring matches (case suffixes attach directly to the
 * word, so a boundary there would reject the normal written form).
 */
const phraseMatches = (text, keywordPhrase) => {
  const kw = String(keywordPhrase || '').toLowerCase().normalize('NFKC').trim();
  if (!kw) return false;
  return tokenOccurs(String(text || '').toLowerCase().normalize('NFKC'), kw);
};

/**
 * Does the author HANDLE contain the phrase? Substring, deliberately.
 *
 * Handles concatenate words with no separator — @NaraLokesh, @ysjaganmohan,
 * @BJP4Telangana. A word boundary would reject every one of them, which is the
 * opposite of what this test is for, so the handle keeps the loose match.
 */
const handleMatches = (handle, keywordPhrase) => {
  const kw = String(keywordPhrase || '').toLowerCase().normalize('NFKC').trim();
  if (!kw) return false;
  return String(handle || '').toLowerCase().normalize('NFKC').includes(kw);
};

/**
 * True if the post text or the author handle contains at least one significant
 * token of the keyword phrase that fetched it. Looser than a full-phrase match:
 * a search API can legitimately return a post about the subject of a multi-word
 * keyword without the exact adjacent phrase.
 */
const keywordTokenMatches = (text, handle, keywordPhrase) => {
  const tokens = significantTokens(keywordPhrase);
  if (!tokens.length) return false;
  const body = String(text || '').toLowerCase().normalize('NFKC');
  const handleText = String(handle || '').toLowerCase().normalize('NFKC');
  // Boundaries in the prose, substring in the handle — see the two helpers above.
  return tokens.some((t) => tokenOccurs(body, t) || (!!handleText && handleText.includes(t)));
};

/**
 * True if the tenant's own roster recognises anyone in the text.
 *
 * This RESCUES a genuinely relevant post that a search API surfaced through
 * loose or cross-script matching: the search term may not appear at all, yet
 * the person or party is still identifiable against this tenant's roster.
 */
const hasRecognizedPoliticalEntity = (text, engine) => {
  try {
    if (!engine || typeof engine.aliasMatches !== 'function') return false;
    return (engine.aliasMatches(String(text || '')) || []).length > 0;
  } catch (_) {
    return false;
  }
};

/**
 * Ingestion relevance gate for one (post, keyword) pair.
 *
 * @param {object} args
 * @param {string} args.text              post text
 * @param {string} [args.handle]          author handle
 * @param {string} args.keywordPhrase     the keyword that fetched it
 * @param {object} [args.engine]          the TENANT's stance engine
 * @param {object} [args.locationConfig]  the tenant's compiled location config
 * @returns {{keep: boolean, reason: string}}
 */
const evaluateKeywordGate = ({ text, handle = '', keywordPhrase, engine, locationConfig } = {}) => {
  const matchedPhrase = phraseMatches(text, keywordPhrase) || handleMatches(handle, keywordPhrase);
  const matchedToken = !matchedPhrase && keywordTokenMatches(text, handle, keywordPhrase);
  const matchedEntity = !matchedPhrase && !matchedToken
    && hasRecognizedPoliticalEntity(text, engine);

  if (!matchedPhrase && !matchedToken && !matchedEntity) {
    return { keep: false, reason: 'no_subject_match' };
  }

  const subjectReason = matchedPhrase ? 'phrase' : (matchedToken ? 'token' : 'roster_entity');

  // Nothing configured to test place against — keep it (see FAIL-OPEN above).
  if (!hasStateSignalSources(engine, locationConfig)) {
    return { keep: true, reason: `${subjectReason}:no_geography_configured` };
  }

  // A keyword that itself names the state, a place in it or a local leader has
  // already bound the search to this state. Only a GENERIC keyword needs the
  // post itself to prove it.
  const keywordPinsState = hasStateSignal(keywordPhrase, {
    engine,
    locationConfig,
    entities: engine && typeof engine.aliasMatches === 'function'
      ? engine.aliasMatches(String(keywordPhrase || ''))
      : [],
  });
  if (keywordPinsState) return { keep: true, reason: `${subjectReason}:keyword_pins_state` };

  // A post matched by a rostered entity is about this tenant's politics by
  // definition — the roster IS the state signal. Re-testing place would drop
  // a post that names the client's own MLA but not their town.
  if (matchedEntity) return { keep: true, reason: 'roster_entity:in_state' };

  const postIsLocal = hasStateSignal(`${text || ''} ${handle || ''}`, {
    engine,
    locationConfig,
    entities: engine && typeof engine.aliasMatches === 'function'
      ? engine.aliasMatches(String(text || ''))
      : [],
  });

  return postIsLocal
    ? { keep: true, reason: `${subjectReason}:post_is_local` }
    : { keep: false, reason: `${subjectReason}:out_of_state` };
};

/** Boolean form, for call sites that only branch on keep/drop. */
const passesKeywordGate = (args) => evaluateKeywordGate(args).keep;

module.exports = {
  KEYWORD_TOKEN_MIN_LEN,
  significantTokens,
  phraseMatches,
  handleMatches,
  keywordTokenMatches,
  hasRecognizedPoliticalEntity,
  evaluateKeywordGate,
  passesKeywordGate,
};
