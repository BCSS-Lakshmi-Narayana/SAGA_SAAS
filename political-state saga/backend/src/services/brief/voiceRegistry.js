/**
 * voiceRegistry.js — who is speaking, so the brief does not count our own publicity
 * as public opinion.
 *
 * ═══ THE RULE THIS FILE EXISTS FOR ══════════════════════════════════════════════════
 *   OWN PUBLISHING IS NOT SENTIMENT.
 *
 *   The client's own accounts — the party handle, the leader's handle, every MLA, and
 *   (when the client governs) the information department and district accounts — post
 *   overwhelmingly in the client's favour. The clone measured ~90%. Counting those as
 *   sentiment means the brief flatters the client with their own press releases, and the
 *   figure moves when the comms team posts more, not when opinion changes.
 *
 *   So every row is classified by VOICE, and headline sentiment counts ORGANIC only.
 * ════════════════════════════════════════════════════════════════════════════════════
 *
 * PORTED FROM: clone controllers/cmDashboardController.js `buildVoiceSets` / `classifyVoice`.
 *
 * WHAT CHANGED IN THE PORT — the whole point of it
 * ────────────────────────────────────────────────
 * The clone built its voice sets at module scope:
 *
 *     const SOURCES_LIST    = [...require('../data/sources_list.json'), ...voice_registry]
 *     const HANDLE_REGISTRY = require('../data/state_leader_handles.json');
 *     const { OUR_PARTY, CABINET_MINISTERS, ... } = require('../config/politicalData');
 *     const VOICE = buildVoiceSets();     // ← ONCE, per process
 *
 * That is the same defect `tenantEngineContext` was written to remove from the stance
 * engine: one client's handles serving every tenant for the life of the process. It also
 * carried a hardcoded fallback party (`OUR_PARTY?.id || 'bjp'`).
 *
 * Here the voice sets are DERIVED FROM THE TENANT'S OWN ROSTER, which the engine has
 * already loaded and cached per tenant. There is no new collection, no JSON on disk, and
 * nothing to keep in step with the roster — because it IS the roster:
 *
 *     ours                alignment 'ally'
 *     opposition          alignment 'opposition'
 *     news / institution  alignment 'neutral', or type 'institution'
 *     organic             anything the roster does not carry  ← what sentiment counts
 *
 * PRINCIPAL IS THE PARTY LEADER, NOT A CHIEF MINISTER (user decision 2026-12-08)
 * ──────────────────────────────────────────────────────────────────────────────
 * The clone frames this as the CM's screen and leans on a CMO and a government
 * information department existing as the client's own channels. Both live state tenants
 * are OUT OF POWER and have neither. Government channels are simply ally entities of
 * type 'institution', so an out-of-power tenant has none and the bucket is empty rather
 * than wrong — no branch, no special case.
 *
 * Consequence worth knowing: `ours` is a far smaller set for an out-of-power client (a
 * leader, a party handle, some MLAs) than for a governing one (an entire state
 * communications apparatus). The organic share is therefore larger and noisier. That is
 * correct, but it means the two tenant types do not produce comparable dashboards and
 * one must not be read against the other.
 */

const { getEngine, getEngineFor } = require('../stance/tenantEngineContext');

/** The four voices. `organic` is the public — the only one headline sentiment counts. */
const VOICES = ['ours', 'opposition', 'news', 'organic'];

/**
 * Handle normalisation. Matches the engine's own (`entityForHandle`) so a handle that
 * resolves there resolves here: lower-cased, '@' stripped, whitespace trimmed.
 */
const normHandle = (v) => String(v || '').trim().toLowerCase().replace(/^@+/, '');

/**
 * Display-name normalisation — strips everything but letters and digits.
 *
 * Deliberately more aggressive than handle normalisation, and used ONLY against display
 * names: "Siddaramaiah Official ✓", "siddaramaiah_official" and "Siddaramaiah official"
 * must all reach the same key. Applying this to handles instead would collapse
 * '@inc_karnataka' and '@inckarnataka' onto one key, which is fine, but would also make a
 * handle collide with a display name that merely resembles it.
 */
const normName = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9ऀ-ൿ]/g, '');

/**
 * The voice an entity's alignment implies.
 *
 * `institution` outranks alignment ON PURPOSE. The police, the election officer and the
 * state information department are informational: they are never public opinion, and
 * treating a government institution as the client's own voice (which the clone's
 * `government` registry did) silently moved official notices into the "ours" bucket where
 * they stopped being counted at all. An ALLY institution is still ours for the purpose of
 * excluding it from sentiment, but a NEUTRAL one is press.
 */
const voiceForEntity = (entity) => {
  if (!entity) return null;
  if (entity.alignment === 'ally') return 'ours';
  if (entity.alignment === 'opposition') return 'opposition';
  if (entity.alignment === 'neutral') return 'news';
  /**
   * No recognised alignment — NOT PLACED, and this must not become a catch-all.
   *
   * `alignment` is required by the model, so this is a malformed or partially-written
   * roster row. Falling through to `news` would look harmless, but `ours`, `opposition`
   * and `news` are ALL excluded from headline sentiment, so a bad row would silently
   * shrink the public. Returning null leaves the author `organic` — counted, which is the
   * honest answer when we do not know whose side they are on.
   */
  return null;
};

/**
 * Build the lookup tables for one engine.
 *
 * Keyed by BOTH handle and display name, because a platform row carries whichever it has:
 * an X mention has a handle, a YouTube comment often has only an author title, and a
 * Facebook page has a URL whose last segment is the only stable key.
 *
 * Cheap enough to do per request (a roster is hundreds of rows, not thousands), but it is
 * memoised on the engine object below so a brief that classifies 3,000 mentions builds it
 * once. Keying the memo on the engine — not on the tenant id — means a roster re-import
 * produces a new engine and therefore new tables, rather than leaving a stale handle map
 * attached to a fresh roster.
 */
const buildTables = (engine) => {
  const byHandle = new Map();
  const byName = new Map();
  const counts = { ours: 0, opposition: 0, news: 0 };

  for (const entity of engine.entityList || []) {
    const voice = voiceForEntity(entity);
    if (!voice) continue;

    let handleCount = 0;
    // An alias written "@name" IS an account: rosters carry them both ways.
    const accounts = [...(entity.handles || []), ...(entity.aliases || []).filter((a) => /^@\S+$/.test(String(a || '').trim()))];
    for (const h of accounts) {
      const key = normHandle((h && h.handle) || h);
      if (!key) continue;
      // First writer wins: the roster is ordered by priority, so a leader's own handle
      // beats a party handle that happens to repeat it.
      if (!byHandle.has(key)) byHandle.set(key, { voice, key: entity.key, canonical: entity.canonical });
      handleCount += 1;
    }
    if (handleCount) counts[voice] += 1;

    const nameKey = normName(entity.canonical);
    if (nameKey && !byName.has(nameKey)) {
      byName.set(nameKey, { voice, key: entity.key, canonical: entity.canonical });
    }
    // Aliases too: a display name is free text and is far likelier to carry an alias
    // ("Siddu", "DKS") than the canonical spelling.
    for (const alias of entity.aliases || []) {
      const aliasKey = normName(alias);
      // Aliases are weaker evidence than a canonical name, so they never overwrite one.
      if (aliasKey && aliasKey.length >= 4 && !byName.has(aliasKey)) {
        byName.set(aliasKey, { voice, key: entity.key, canonical: entity.canonical });
      }
    }
  }

  return { byHandle, byName, counts };
};

/**
 * True when the platform gave no account name of its own. Facebook rows repeat the page's title in
 * the handle field and YouTube rows carry a channel id, so for them the title is all there is.
 */
const hasNoHandle = (handle, displayName) => {
  const h = normHandle(handle);
  return !h || /^uc[\w-]{22}$/.test(h) || (/\s/.test(h) && normName(h) === normName(displayName));
};

/** engine → tables. A WeakMap so a replaced engine's tables are collectable. */
const memo = new WeakMap();

const tablesFor = (engine) => {
  let t = memo.get(engine);
  if (!t) {
    t = buildTables(engine);
    memo.set(engine, t);
  }
  return t;
};

/**
 * Suffixes that mark an official account. Anchored at the END so it matches
 * 'bengaluru_dpr' but not 'dprreview'.
 *
 * Kept narrow on purpose: every entry here is a word that appears at the end of an
 * official handle and essentially nowhere else. 'nic' is India's National Informatics
 * Centre, which hosts government accounts.
 */
const GOVERNMENT_HANDLE_RX = /(?:^|[^a-z])(?:dist|district|collector|dc|dpr|dipr|cmo|pmo|govt|government|nic|zp)$/;

/**
 * Classify one author.
 *
 * @param {object} engine        the tenant's engine (getEngine())
 * @param {string} handle        author handle, '@' optional
 * @param {string} [displayName] author display name / channel title
 * @returns {{voice: string, entity: string|null, matched: string|null}}
 *          `voice` is one of VOICES. `entity` is the roster key when the author IS a
 *          rostered figure, so a caller can attribute a post to the leader who posted it
 *          without a second lookup. `matched` says which signal hit, for diagnostics.
 */
const classify = (engine, handle, displayName) => {
  if (!engine) {
    // Classifying without a roster would put every author in one bucket for every tenant,
    // which is the failure this file exists to prevent. Fatal, not a default.
    throw new Error('[voiceRegistry] classify() called without a tenant engine. '
      + 'Get one from services/stance/tenantEngineContext.getEngine().');
  }

  const { byHandle, byName } = tablesFor(engine);

  const h = normHandle(handle);
  if (h) {
    const hit = byHandle.get(h);
    if (hit) return { voice: hit.voice, entity: hit.key, matched: 'handle' };
  }

  /**
   * Display name, but ONLY when the row carries no handle at all.
   *
   * IMPERSONATION. Anyone can set their display name to a leader's. If a display-name
   * match could override a handle that simply is not on the roster, then setting your name
   * to "Siddaramaiah" would classify your post as the client's OWN publicity — which
   * REMOVES it from the public sentiment count. A critic could quietly shrink the opposing
   * bucket, and an ordinary fan account would do it by accident.
   *
   * A handle is an identity the platform assigns; a display name is free text. So when a
   * handle is present it is authoritative, and a name match is reached only for platforms
   * that give no handle (YouTube comments, Facebook posts, a channel title).
   *
   * The failure this chooses is the safe one: a rostered figure whose handle we never
   * recorded reads as `organic` and is COUNTED as public. Over-matching would exclude a
   * real member of the public instead, and that is the direction that corrupts the figure.
   */
  if (hasNoHandle(handle, displayName)) {
    const n = normName(displayName);
    if (n) {
      const hit = byName.get(n);
      if (hit) return { voice: hit.voice, entity: hit.key, matched: 'display_name' };
    }
  }

  /**
   * LAST RESORT, and deliberately last: a handle whose NAME looks like a government
   * account ("…dpr", "…collector", "bengaluru_govt").
   *
   * The clone ran this as a primary rule, which is how an unrelated account called
   * "cricketgovt" became the client's own voice. Here it fires only when the roster did
   * not place the author, and only when the client actually HOLDS OFFICE — an out-of-power
   * client has no government accounts, so for them a "…govt" handle is somebody else's
   * administration and belongs with the press, not with us.
   */
  if (h && GOVERNMENT_HANDLE_RX.test(h)) {
    return {
      voice: engine.clientInPower ? 'ours' : 'news',
      entity: null,
      matched: 'government_handle_pattern',
    };
  }

  return { voice: 'organic', entity: null, matched: null };
};

/**
 * Convenience wrapper: classify against the tenant currently in scope.
 * Async because it loads the engine; prefer `classify` inside a loop.
 */
const classifyInContext = async (handle, displayName) => {
  const engine = await getEngine();
  return classify(engine, handle, displayName);
};

/**
 * A reusable classifier bound to one engine.
 *
 * This is what a controller should use: load the engine once, get a plain synchronous
 * function, classify thousands of rows with no further awaits.
 */
const classifierFor = (engine) => (handle, displayName) => classify(engine, handle, displayName);

/**
 * What the registry knows, for the brief's coverage panel.
 *
 * The brief reports its own blind spots rather than presenting a confident figure built on
 * an empty roster — a tenant whose roster has no handles at all cannot separate its own
 * publicity from public opinion, and the brief must SAY so instead of showing a sentiment
 * figure that silently includes the comms team.
 */
const registryStats = (engine) => {
  const { byHandle, byName, counts } = tablesFor(engine);
  return {
    handles: byHandle.size,
    names: byName.size,
    entities_with_handles: counts,
    client_in_power: !!engine.clientInPower,
    /**
     * Below this, voice separation is not meaningful and the brief says so. Five is not
     * a tuned number — it is "the leader, the party, and a few more": fewer than that and
     * the client's own accounts are certainly not all covered.
     */
    usable: byHandle.size >= 5,
  };
};

module.exports = {
  VOICES,
  classify,
  classifyInContext,
  classifierFor,
  registryStats,
  voiceForEntity,
  normHandle,
  normName,
  GOVERNMENT_HANDLE_RX,
  // for tests
  buildTables,
  getEngineFor,
};
