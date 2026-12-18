/**
 * stateSignal — is this post about THIS TENANT's state at all?
 *
 * True when the text names the state, somewhere inside it (a configured
 * assembly segment, village or district), or any entity on the tenant's own
 * roster that is not a national figure.
 *
 * Used in two places:
 *   • ingestion — a post fetched by a GENERIC keyword ("fertilizer shortage",
 *     "electricity bill") must be about this state to be worth keeping, or the
 *     feed fills with results from every state and country;
 *   • stance — a post with no state context is `unrelated`, never supportive or
 *     opposing. A protest in another state is not about this client.
 *
 * ── WHY NATIONAL FIGURES DO NOT COUNT ──────────────────────────────────────
 * Naming the Prime Minister is not evidence that a post is about one state.
 * Every roster carries national leaders so that posts about them can be scored,
 * but treating them as a state signal would wave through the entire national
 * news cycle. Hence the `scope !== 'national'` test rather than "is on the
 * roster".
 *
 * ── WHY THERE IS NO SPELLING TABLE IN HERE ─────────────────────────────────
 * The single-client original hardcoded a map of state name variants
 * (`{ Karnataka: ['karnatak', 'bengaluru', …] }`). That is client data wearing
 * code's clothing: a new tenant either inherits another state's spellings or
 * gets none, and nothing says which. Here the variants come from the tenant's
 * own `political_config.state_aliases`, and an empty list is a valid state —
 * the roster and the configured geography carry the signal instead.
 *
 * Nothing in this module reads global config. Everything is derived from the
 * engine and location config handed in, so two tenants in one process cannot
 * reach each other's matchers.
 */

/** Compiled matchers, keyed by the engine object they were built from. */
const compiledByEngine = new WeakMap();

/**
 * Devanagari and several other scripts spell the same word with or without a
 * nukta (छत्तीसगढ़ / छत्तीसगढ). Compare with it decomposed away so both forms
 * match, rather than only the spelling the operator happened to type.
 */
const stripNukta = (s) => String(s || '').normalize('NFD').replace(/़/g, '');

/**
 * Let any run of separators inside a term match any other. Split on separators
 * first, so punctuation in a name ("Palakonda (ST)") never reaches the pattern;
 * escaping it and then replacing it left a stray backslash that broke the regex.
 */
const looseTerm = (s) => String(s || '')
  .toLowerCase()
  .split(/[^\p{L}\p{N}]+/u)
  .filter(Boolean)
  .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('[^\\p{L}\\p{N}]+');

/**
 * Build a word-ish alternation. Anchored on non-alphanumerics at both ends so
 * 'cg' does not match inside 'cgst' and 'goa' does not match 'goal'.
 */
const buildWordRx = (terms) => {
  const parts = [...new Set(
    (terms || []).map((t) => looseTerm(t)).filter((t) => t.length > 0),
  )];
  if (!parts.length) return null;
  return new RegExp(`(^|[^\\p{L}\\p{N}])#?(${parts.join('|')})([^\\p{L}\\p{N}]|$)`, 'iu');
};

const normLoc = (s) => String(s || '').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Precompile everything derived from one tenant's engine + location config.
 *
 * @param {object} engine          from services/stance/tenantEngineContext
 * @param {object} [locationConfig] from grievanceService.buildTenantLocationConfig
 */
const compile = (engine, locationConfig) => {
  const stateTerms = [];
  if (engine?.stateName) stateTerms.push(engine.stateName);
  if (Array.isArray(engine?.stateAliases)) stateTerms.push(...engine.stateAliases);
  if (locationConfig?.stateName) stateTerms.push(locationConfig.stateName);

  const nativeStem = stripNukta(engine?.stateNameNative || '');

  // Assembly segments, their aliases, villages and districts — whatever the
  // operator actually configured for this tenant. A place inside the state is
  // as good a state signal as the state's own name, and in practice a better
  // one: posts name the town, not the state.
  const placeTerms = [];
  const placeKeys = new Set();
  const addPlace = (name) => {
    const n = String(name || '').trim();
    if (!n) return;
    placeTerms.push(n);
    const k = normLoc(n);
    if (k) placeKeys.add(k);
  };

  for (const name of (locationConfig?.acNames || [])) addPlace(name);
  for (const entry of (locationConfig?.acList || [])) addPlace(entry?.district);
  if (locationConfig?.acByKey instanceof Map) {
    for (const [, v] of locationConfig.acByKey) { addPlace(v?.ac); addPlace(v?.district); }
  }
  if (locationConfig?.villageIndex instanceof Map) {
    for (const [, v] of locationConfig.villageIndex) addPlace(v?.village);
  }

  // Roster keys that count as in-state context.
  const inStateKeys = new Set();
  for (const e of (engine?.entityList || [])) {
    if (e && e.key && e.scope !== 'national') inStateKeys.add(e.key);
  }

  return {
    stateRx: buildWordRx(stateTerms),
    nativeStem,
    placeRx: buildWordRx(placeTerms),
    placeKeys,
    inStateKeys,
    hasAnySignalSource: Boolean(
      stateTerms.length || nativeStem || placeTerms.length || inStateKeys.size,
    ),
  };
};

const matchersFor = (engine, locationConfig) => {
  // Keyed on the engine object, so a rebuilt engine (roster re-import, TTL
  // expiry) brings fresh matchers with it and a stale alias list cannot outlive
  // the roster it came from.
  if (!engine) return compile(null, locationConfig);
  const hit = compiledByEngine.get(engine);
  if (hit && hit.locationConfig === locationConfig) return hit.matchers;
  const matchers = compile(engine, locationConfig);
  compiledByEngine.set(engine, { locationConfig, matchers });
  return matchers;
};

/**
 * @param {string} text        post text (plus anything else worth scanning)
 * @param {object} opts
 * @param {object} opts.engine            the TENANT's stance engine
 * @param {object} [opts.locationConfig]  the tenant's compiled location config
 * @param {Array}  [opts.entities]        roster entities already found in the text
 * @returns {boolean}
 */
const hasStateSignal = (text, opts = {}) => {
  const { engine, locationConfig, entities } = opts;
  const t = String(text || '');
  const found = Array.isArray(entities) ? entities : [];

  if (!t.trim() && !found.length) return false;

  const m = matchersFor(engine, locationConfig);

  // A tenant with no state name, no aliases, no configured geography and an
  // empty roster has nothing to test against. Returning false would silently
  // drop every generic-keyword post for that tenant; returning true would
  // accept the world. Say so instead of guessing — `hasAnySignalSource` lets
  // the caller tell "no signal" from "nothing to look for".
  if (!m.hasAnySignalSource) return false;

  // Callers hand entities in two shapes: the resolver's `{ key }` records and
  // the alias index's `{ entityKeys: [...] }` matches (one alias can point at
  // several entities). Accept both rather than make every call site remember
  // which it has — reading the wrong field would silently find nothing.
  const namesInStateEntity = found.some((e) => {
    if (!e) return false;
    if (e.key && m.inStateKeys.has(e.key)) return true;
    return Array.isArray(e.entityKeys) && e.entityKeys.some((k) => m.inStateKeys.has(k));
  });
  if (namesInStateEntity) return true;
  if (m.stateRx && m.stateRx.test(t)) return true;
  if (m.nativeStem && stripNukta(t).includes(m.nativeStem)) return true;
  if (m.placeRx && m.placeRx.test(t)) return true;
  return false;
};

/** Does this tenant have anything to test a state signal against? */
const hasStateSignalSources = (engine, locationConfig) =>
  matchersFor(engine, locationConfig).hasAnySignalSource;

module.exports = { hasStateSignal, hasStateSignalSources, compile };
