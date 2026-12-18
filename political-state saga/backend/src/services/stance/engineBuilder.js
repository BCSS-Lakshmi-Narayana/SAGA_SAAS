/**
 * engineBuilder.js — turns a tenant's roster ROWS into the `engine` object the stance
 * pipeline scores against.
 *
 * PURE ON PURPOSE. No DB, no network, no clock, no AsyncLocalStorage. Hand it a config
 * object and an array of entities and it returns an engine. That is what makes the whole
 * pipeline testable: a two-tenant isolation test is two calls to buildEngine with opposite
 * alignment tables, no database involved.
 *
 * tenantEngineContext.js is the thin DB-backed wrapper around this: it loads the rows,
 * calls buildEngine, and caches the result per tenant.
 *
 * WHAT AN ENGINE REPLACES
 * ───────────────────────
 * In the clone these were module-scope constants in config/politicalEntities.js and
 * config/politicalData.js, fixed at require time for the whole process:
 *   POLITICAL_ENTITIES · ALIAS_CANDIDATES · PRIMARY_TARGET_KEY · SECONDARY_TARGET_KEY
 *   ALLY_PARTY_CODES   · OUR_PARTY        · STATE_NAME         · resolveEntityKey
 * Every one of them is now a field on this object, built per tenant.
 */

const { buildAliasIndex, findAliasMatches, DEFAULT_SHORT_ALIAS_MAX_LEN } = require('./aliasIndex');

/**
 * "The government", generically — 'this government', 'state govt', 'ಸರ್ಕಾರ', 'सरकार'.
 *
 * Built per tenant so it names THAT tenant's state. The clone built this once from
 * config/deployment.js, which is why a Maharashtra post's "the government" resolved to the
 * Government of Chhattisgarh for 227 posts before someone noticed. Tenancy fixes that
 * structurally: each tenant's regex names its own state.
 *
 * Union/central references are deliberately NOT matched — "the central government" is a
 * different actor and scoring it as the client inverts verdicts.
 */
const buildGenericGovernmentRx = (stateName, stateNameNative) => {
  const esc = (v) => String(v || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const state = esc(stateName);
  const native = esc(stateNameNative);

  const parts = [
    // "the state government", "our govt", "the administration"
    '^\\s*(?:(?:the|this|our|current|present|ruling|state|a)\\s+)*(?:state\\s+)?'
      + '(?:government|govt\\.?|sarkar|sarkaar|sarkara|administration)'
      + (state ? `(?:\\s+of\\s+${state})?` : '') + '\\s*$',
  ];
  // "Karnataka government", "Karnataka sarkar"
  if (state) parts.push(`^\\s*${state}\\s+(?:government|govt\\.?|sarkar|sarkara)\\s*$`);
  // Devanagari / Kannada "सरकार" / "ಸರ್ಕಾರ", optionally qualified
  parts.push('^\\s*(?:यह\\s+|इस\\s+|ये\\s+|राज्य\\s+|प्रदेश\\s+'
    + (native ? `|${native}\\s+` : '') + ')?सरकार\\s*$');
  parts.push('^\\s*(?:ಈ\\s+|ನಮ್ಮ\\s+|ರಾಜ್ಯ\\s+'
    + (native ? `|${native}\\s+` : '') + ')?ಸರ್ಕಾರ\\s*$');
  /**
   * Telugu. The clone never needed it — its client was Karnataka, so Kannada and Hindi were
   * the whole requirement. Both live state tenants are Telugu-speaking, and without this a
   * post saying "ఈ ప్రభుత్వం విఫలమైంది" resolves to nothing and scores `unrelated` instead of
   * implicating whoever governs.
   *
   * `ప్రభుత్వ` is listed as well as `ప్రభుత్వం` because Telugu inflects the noun
   * (ప్రభుత్వానికి, ప్రభుత్వంపై), and the stem is what a free-text search will have matched.
   */
  parts.push('^\\s*(?:ఈ\\s+|ఆ\\s+|మన\\s+|రాష్ట్ర\\s+'
    + (native ? `|${native}\\s+` : '') + ')?(?:ప్రభుత్వం|ప్రభుత్వ|సర్కార్|సర్కారు)\\s*$');

  return new RegExp(parts.join('|'), 'i');
};

/**
 * UNANCHORED search for a reference to "the government" inside free-running text.
 *
 * `buildGenericGovernmentRx` above is anchored (^…$) on purpose: it answers "is this ONE
 * CANDIDATE PHRASE the government?", which is what entityResolver needs. Applying it to a
 * whole post can essentially never be true — "the state government has failed completely"
 * does not match — so Stage 3 needs this separate, unanchored form to FIND the phrase and
 * hand it to the resolver.
 *
 * Deliberately narrower than the anchored version: bare 'administration' is dropped, because
 * unanchored it fires on "the administration of the exam". Indic scripts have no usable \b,
 * so those alternatives require a word START and leave the end open for case suffixes — the
 * same rule aliasIndex uses.
 */
const GOV_LATIN = 'government|govt|sarkar|sarkaar|sarkara|sarkaaru';
const GOV_INDIC = 'ప్రభుత్వ|సర్కార్|సర్కారు|सरकार|ಸರ್ಕಾರ';
const WORD_START = '(?:^|[\\s,.;:!?"\'()\\[\\]–—])';

const buildGovernmentMentionRx = (stateName, stateNameNative) => {
  const esc = (v) => String(v || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const state = esc(stateName);
  const native = esc(stateNameNative);

  const parts = [`\\b(?:${GOV_LATIN})\\b`, `${WORD_START}(?:${GOV_INDIC})`];
  if (state) parts.push(`\\b${state}\\s+(?:${GOV_LATIN})\\b`);
  if (native) parts.push(`${WORD_START}${native}\\s*(?:${GOV_INDIC})`);

  return new RegExp(parts.join('|'), 'i');
};

/** Compile the tenant's independent-alliance test once, tolerating a bad pattern. */
const compileAllyRegex = (pattern) => {
  if (!pattern) return null;
  try {
    return new RegExp(pattern, 'i');
  } catch (err) {
    // A bad regex must not take the pipeline down or, worse, be treated as "no match" for
    // every independent — the caller logs this and the validator surfaces it.
    return null;
  }
};

/**
 * Which camp a party code belongs to, from this tenant's point of view.
 *
 * Ported from the clone's `sideForParty`. The independent rule is the interesting part: an
 * independent's side follows their ALLIANCE, not their party code, because 'IND' says
 * nothing about who they support.
 */
const makeSideForParty = ({ allyCodes, oppositionCodes, independentAllyRx }) => (party, alliance) => {
  const code = String(party || '').trim().toUpperCase();
  if (!code) return null;
  if (allyCodes.has(code)) return 'ally';
  if (oppositionCodes.has(code)) return 'opposition';
  if (code === 'IND' || code === 'INDEPENDENT') {
    if (!independentAllyRx) return 'opposition';
    return independentAllyRx.test(String(alliance || '').trim()) ? 'ally' : 'opposition';
  }
  // A party the tenant never classified. NOT silently 'opposition': an unclassified party
  // is unknown, and the resolver must be able to tell the difference so the confidence gate
  // can route the post to review instead of asserting a camp nobody chose.
  return null;
};

/**
 * @param {object} args
 * @param {string} args.tenantId
 * @param {object} args.config    Tenant.political_config (+ state/location bits)
 * @param {Array}  args.entities  PoliticalEntity rows (plain objects or lean docs)
 * @returns {object} engine
 */
const buildEngine = ({ tenantId, config, entities } = {}) => {
  if (!tenantId) throw new Error('[engineBuilder] buildEngine requires a tenantId');

  // Explicit nulls do not trigger default parameters, and a null config/roster is what an
  // un-onboarded tenant or a failed load produces. An engine with an empty roster is valid
  // and safe: nothing resolves, so every post lands on neutral/unrelated rather than being
  // scored against someone else's camps.
  const cfg = config || {};
  const rows = Array.isArray(entities) ? entities : [];

  const aliasMinLength = Number(cfg.alias_min_length) || 3;
  const shortAliasMaxLen = Number(cfg.short_alias_max_length) || DEFAULT_SHORT_ALIAS_MAX_LEN;

  // Only active rows score. An inactive row stays queryable in the roster UI (a retired
  // minister, a dissolved party) without influencing verdicts.
  const active = rows.filter((e) => e && e.key && e.active !== false);

  const normalized = active.map((e) => ({
    key: String(e.key),
    canonical: String(e.canonical || e.key),
    type: e.type || 'person',
    alignment: e.alignment || null,
    priority: Number.isFinite(Number(e.priority)) ? Number(e.priority) : 10,
    scope: e.scope || 'state',
    party: e.party ? String(e.party).toLowerCase() : null,
    alliance: e.alliance || null,
    role: e.role || null,
    constituency: e.constituency || null,
    district: e.district || null,
    aliases: Array.isArray(e.aliases) ? e.aliases.filter(Boolean).map(String) : [],
    handles: Array.isArray(e.handles) ? e.handles : [],
    is_primary_target: !!e.is_primary_target,
    is_secondary_target: !!e.is_secondary_target,
    derived: !!e.derived,
  }));

  const byKey = Object.create(null);
  for (const e of normalized) byKey[e.key] = e;

  const { aliasCandidates, aliasCount, droppedAliases } = buildAliasIndex(normalized, { aliasMinLength });

  const allyCodes = new Set((cfg.ally_party_codes || []).map((c) => String(c).trim().toUpperCase()).filter(Boolean));
  const oppositionCodes = new Set((cfg.opposition_party_codes || []).map((c) => String(c).trim().toUpperCase()).filter(Boolean));
  const independentAllyRx = compileAllyRegex(cfg.independent_ally_regex);

  const primary = normalized.find((e) => e.is_primary_target) || null;
  const secondary = normalized.find((e) => e.is_secondary_target) || null;
  const targetKeys = new Set([primary && primary.key, secondary && secondary.key].filter(Boolean));

  // Handle → entity, for attributing a post to the leader who posted it. Lower-cased and
  // '@'-stripped so '@DKShivakumar', 'dkshivakumar' and 'DKShivakumar' all hit.
  const handleIndex = Object.create(null);
  for (const e of normalized) {
    // Rosters often keep handles in `aliases` ('@YSRCParty'); those name the author as well.
    const atAliases = e.aliases.filter((a) => /^@[A-Za-z0-9_]{2,}$/.test(String(a).trim()));
    for (const h of [...e.handles, ...atAliases]) {
      const raw = String((h && h.handle) || h || '').trim().toLowerCase().replace(/^@+/, '');
      if (!raw) continue;
      if (!handleIndex[raw]) handleIndex[raw] = [];
      if (!handleIndex[raw].includes(e.key)) handleIndex[raw].push(e.key);
    }
  }

  const stateName = cfg.state || cfg.state_name || '';
  const stateNameNative = cfg.state_name_native || '';
  /**
   * How posts actually spell this state: abbreviations, the demonym, the capital.
   * Tenant data, never a built-in table — see Tenant.political_config.state_aliases
   * and utils/stateSignal for why a hardcoded map cannot be cloned.
   */
  const stateAliases = (Array.isArray(cfg.state_aliases) ? cfg.state_aliases : [])
    .map((s) => String(s || '').trim())
    .filter(Boolean);

  /**
   * Key → key, tolerating a canonical name or a legacy key. Null for anything the roster
   * does not carry, so callers can tell "not on the roster" from "on it, unaligned".
   */
  const canonicalLower = Object.create(null);
  for (const e of normalized) canonicalLower[e.canonical.toLowerCase()] = e.key;

  const resolveEntityKey = (k) => {
    if (!k) return null;
    const raw = String(k).trim();
    if (byKey[raw]) return raw;
    const lower = raw.toLowerCase();
    if (byKey[lower]) return lower;
    return canonicalLower[lower] || null;
  };

  const matchOptions = { shortAliasMaxLen };

  const engine = {
    tenantId,

    entities: byKey,
    entityList: normalized,
    aliasCandidates,
    handleIndex,

    resolveEntityKey,
    matchOptions,
    /** Alias candidates in `text`, longest first. Bound to this tenant's index. */
    aliasMatches: (text) => findAliasMatches(aliasCandidates, text, matchOptions),
    /** The leader/party behind a social handle, or null. */
    entityForHandle: (handle) => {
      const raw = String(handle || '').trim().toLowerCase().replace(/^@+/, '');
      const keys = handleIndex[raw];
      return keys && keys.length ? byKey[keys[0]] : null;
    },

    primaryTargetKey: primary ? primary.key : null,
    secondaryTargetKey: secondary ? secondary.key : null,
    targetKeys,
    isTarget: (key) => targetKeys.has(resolveEntityKey(key)),

    allyPartyCodes: allyCodes,
    oppositionPartyCodes: oppositionCodes,
    independentAllyRx,
    sideForParty: makeSideForParty({ allyCodes, oppositionCodes, independentAllyRx }),

    /** Does the client hold office? Decides who an unnamed civic complaint blames. */
    clientInPower: cfg.client_in_power !== false,
    clientPartyKey: cfg.client_party_key || null,
    /** The client's own party code; coalition partners are ally entities of any other party. */
    clientPartyCode: String(cfg.client_party_code || (primary && primary.party) || '').trim().toUpperCase() || null,
    // 'Jana Sena Party' → 'janasena'; with the code, what a supporter's handle carries.
    clientHandleTokens: [cfg.client_party_code || (primary && primary.party), String(cfg.party_name || '').replace(/\bparty\b/ig, '')]
      .map((s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''))
      .filter((s) => s.length >= 3),
    /** Junior-partner rule (JSP clone): partners and unnamed civic complaints score neutral. */
    partnersNeutral: cfg.partner_stance === 'neutral',
    /** Departments the client's ministers run: [{ minister, department, tokens }]. */
    clientDepartments: (Array.isArray(cfg.client_departments) ? cfg.client_departments : [])
      .filter((d) => d && d.minister && Array.isArray(d.tokens) && d.tokens.length)
      .map((d) => ({
        minister: String(d.minister),
        department: String(d.department || ''),
        tokens: d.tokens.map((t) => String(t).toLowerCase().trim()).filter(Boolean),
      })),
    /** State reading notes injected into the Stage 4 prompt. */
    promptContext: String(cfg.prompt_context || ''),

    stateName,
    stateNameNative,
    stateAliases,

    /**
     * The tenant's signal/taxonomy data (T4.5), carried on the engine so the
     * signal layer is bound to the same tenant and the same lifetime as the
     * roster. Compiled lazily by services/signals/signalLayer, keyed on this
     * engine object — so a roster re-import brings fresh signals with it rather
     * than leaving a stale camp table attached to new entities.
     */
    signalConfig: {
      stance_hashtags: Array.isArray(cfg.stance_hashtags) ? cfg.stance_hashtags : [],
      agenda_themes: Array.isArray(cfg.agenda_themes) ? cfg.agenda_themes : [],
      news_watchlist: Array.isArray(cfg.news_watchlist) ? cfg.news_watchlist : [],
    },

    /** Impact-score weights and buckets (T4.4); null fields fall back to defaults. */
    impactConfig: cfg.impact_config || {},

    genericGovernmentRx: buildGenericGovernmentRx(stateName, stateNameNative),
    governmentMentionRx: buildGovernmentMentionRx(stateName, stateNameNative),

    /**
     * The government phrase referred to in `text`, or null. Returned normalised (leading
     * separator stripped) so the result is something the ANCHORED genericGovernmentRx will
     * accept — Stage 3 finds it here and the resolver re-tests it there.
     */
    findGovernmentMention: (text) => {
      const m = buildGovernmentMentionRx(stateName, stateNameNative).exec(String(text || ''));
      if (!m) return null;
      const hit = String(m[0]).replace(/^[\s,.;:!?"'()\[\]–—]+/, '').trim();
      return hit || null;
    },

    actorOverrides: Object.fromEntries(
      Object.entries(cfg.actor_overrides || {})
        .map(([k, v]) => [String(k).toLowerCase().trim(), String(v).toLowerCase().trim()])
        .filter(([, v]) => ['ally', 'opposition', 'neutral'].includes(v)),
    ),

    // null/'' must stay null (use the default floor): Number(null) is 0, a floor no
    // score is below, so needs_review could never fire (P12).
    reviewConfidenceFloor: cfg.review_confidence_floor !== null && cfg.review_confidence_floor !== ''
      && Number.isFinite(Number(cfg.review_confidence_floor))
      ? Number(cfg.review_confidence_floor)
      : null,

    rosterAsOf: cfg.roster_as_of || null,

    stats: {
      entities: normalized.length,
      aliases: aliasCount,
      droppedAliases: droppedAliases.length,
      allies: normalized.filter((e) => e.alignment === 'ally').length,
      opposition: normalized.filter((e) => e.alignment === 'opposition').length,
      neutral: normalized.filter((e) => e.alignment === 'neutral').length,
      derived: normalized.filter((e) => e.derived).length,
    },
    droppedAliases,
  };

  return engine;
};

module.exports = { buildEngine, buildGenericGovernmentRx, makeSideForParty, compileAllyRegex };
