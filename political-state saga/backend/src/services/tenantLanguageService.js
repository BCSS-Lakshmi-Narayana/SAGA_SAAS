/**
 * tenantLanguageService — which languages THIS client works in.
 *
 * ── WHY THIS EXISTS ──────────────────────────────────────────────────────────
 * Super Admin already writes a per-tenant language list when a tenant is created
 * (`superAdminController` → `state_config.monitoring_languages`, defaulting to
 * `['en']`). Nothing read it back. Four other places each kept their own fixed
 * list instead, and they disagreed:
 *
 *   NewsArticle.language   ['en','pa','hi','unknown']     Punjabi, but no Telugu
 *   Keyword.language       14 Indian codes + 'all'        the same for every client
 *   Event.language         ['en','hi','te','all']         a third list
 *   RssNewsCard            en/te/pa/hi, FALLING BACK TO EN   a Tamil article read "EN"
 *
 * An enum in a schema cannot be right for every client of a multi-tenant app: the
 * set of languages is a property of the CLIENT, not of the code. Those enums are
 * removed and this service is the one place that answers the question.
 *
 * ── THE AUTHORITY IS SUPER ADMIN ─────────────────────────────────────────────
 * The tenant's own admin cannot add or remove languages; they are provisioned,
 * like `location_config`. `RssLanguage` rows are reconciled FROM this list rather
 * than being an independent second source of truth.
 *
 * ── A LABEL IS PRESENTATION, NOT CONFIGURATION ───────────────────────────────
 * Super Admin stores codes only. `DISPLAY_NAMES` turns a code into something
 * readable and is NOT a list of permitted languages — an unknown code is shown as
 * itself, uppercased, never remapped to English. Mislabelling a Tamil article "EN"
 * is worse than showing "TA" with no friendly name, because the first is wrong and
 * the second is merely terse.
 */
const Tenant = require('../models/Tenant');

const TTL_MS = Number(process.env.TENANT_LANGUAGES_TTL_MS) || 5 * 60 * 1000;

/**
 * Readable names for codes a client may be configured with. Presentation only:
 * adding a code here grants nothing, and omitting one forbids nothing.
 */
const DISPLAY_NAMES = {
  en: 'English',
  hi: 'Hindi',
  te: 'Telugu',
  ta: 'Tamil',
  kn: 'Kannada',
  ml: 'Malayalam',
  mr: 'Marathi',
  bn: 'Bengali',
  gu: 'Gujarati',
  pa: 'Punjabi',
  or: 'Odia',
  as: 'Assamese',
  ur: 'Urdu',
  ne: 'Nepali',
  sd: 'Sindhi',
  ks: 'Kashmiri',
  kok: 'Konkani',
  mni: 'Manipuri',
  sat: 'Santali',
  doi: 'Dogri',
  mai: 'Maithili',
  brx: 'Bodo',
  hne: 'Chhattisgarhi',
  bho: 'Bhojpuri',
  sa: 'Sanskrit',
};

/**
 * The code a record carries when nothing could identify its language.
 *
 * Kept distinct from every configured language: "we could not tell" and "this is
 * English" are different facts, and the first must never be filed as the second.
 */
const UNKNOWN_CODE = 'unknown';
const UNKNOWN_LABEL = 'Unknown';

/** 'all' is a keyword/event wildcard, not a language a document can be written in. */
const WILDCARD_CODE = 'all';

const cache = new Map();

const normalizeCode = (raw) => String(raw || '').trim().toLowerCase();

const labelFor = (code) => {
  const c = normalizeCode(code);
  if (!c) return '';
  if (c === UNKNOWN_CODE) return UNKNOWN_LABEL;
  if (c === WILDCARD_CODE) return 'All languages';
  // Uppercased code, not 'English'. See the note on labels above.
  return DISPLAY_NAMES[c] || c.toUpperCase();
};

/** Shape returned when a tenant cannot be resolved at all. */
const EMPTY = Object.freeze({
  codes: Object.freeze(['en']),
  languages: Object.freeze([Object.freeze({ code: 'en', label: 'English' })]),
  configured: false,
  source: 'fallback',
});

const build = (tenant) => {
  /*
   * state_config first: a state tenant is provisioned through it, and a tenant
   * converted from political to state carries both. Whichever holds codes wins;
   * if both do, state_config is the newer of the two.
   */
  const fromState = tenant?.state_config?.monitoring_languages;
  const fromPolitical = tenant?.political_config?.monitoring_languages;
  const raw = (Array.isArray(fromState) && fromState.length) ? fromState
    : (Array.isArray(fromPolitical) && fromPolitical.length) ? fromPolitical
      : [];

  const codes = [...new Set(raw.map(normalizeCode).filter(Boolean))]
    .filter((c) => c !== WILDCARD_CODE);

  /*
   * A tenant with nothing configured falls back to English and SAYS SO through
   * `configured: false`. Silently returning an empty list would blank every
   * language filter in the app and read as "this client has no languages", which
   * is a provisioning gap rather than a fact about their coverage.
   */
  if (codes.length === 0) return { ...EMPTY, codes: ['en'], languages: [{ code: 'en', label: 'English' }] };

  return {
    codes,
    languages: codes.map((code) => ({ code, label: labelFor(code) })),
    configured: true,
    source: (Array.isArray(fromState) && fromState.length) ? 'state_config' : 'political_config',
  };
};

/**
 * This tenant's languages, cached for TTL_MS.
 *
 * Projected down to the two config paths: a Tenant document carries the whole
 * location_config, including the village vocabulary blobs, and this is called on
 * ordinary list requests.
 */
const resolveTenantLanguages = async (tenantId) => {
  if (!tenantId) return EMPTY;
  const hit = cache.get(tenantId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;

  const tenant = await Tenant.findOne(
    { id: tenantId },
    { 'state_config.monitoring_languages': 1, 'political_config.monitoring_languages': 1 },
  ).lean();

  const value = tenant ? build(tenant) : EMPTY;
  cache.set(tenantId, { value, at: Date.now() });
  return value;
};

/** Drop a tenant's cached list — call after Super Admin changes it. */
const invalidateTenantLanguages = (tenantId) => {
  if (tenantId) cache.delete(tenantId);
  else cache.clear();
};

/**
 * Is `code` a language this tenant works in?
 *
 * `unknown` is accepted because the pipeline writes it when detection fails, and
 * rejecting it would mean the only way to store such a record is to mislabel it.
 * `all` is accepted only where the caller opts in — it is a filter wildcard, and
 * a document whose language is "all" is a document nobody classified.
 */
const isLanguageAllowed = async (tenantId, code, { allowWildcard = false } = {}) => {
  const c = normalizeCode(code);
  if (!c) return false;
  if (c === UNKNOWN_CODE) return true;
  if (c === WILDCARD_CODE) return allowWildcard;
  const { codes } = await resolveTenantLanguages(tenantId);
  return codes.includes(c);
};

/**
 * Coerce a detected code into something storable for this tenant.
 *
 * A code the client is not configured for becomes `unknown`, NOT the first
 * configured language: filing a Tamil article under English would put it behind
 * the English filter and hide it from anyone looking for Tamil coverage.
 */
const normalizeForStorage = async (tenantId, code) => (
  (await isLanguageAllowed(tenantId, code)) ? normalizeCode(code) : UNKNOWN_CODE
);

/**
 * Which script a piece of text is written in, as the languages that use it.
 *
 * Scripts, not languages: Devanagari carries Hindi, Marathi, Nepali, Konkani and
 * several more, and no range can tell them apart. The resolution comes from the
 * CLIENT -- the first language they monitor that uses this script. A Punjab
 * client's Gurmukhi text is Punjabi; a client monitoring neither gets `unknown`.
 *
 * Returns '' when the text is in no listed script (Latin, digits, punctuation),
 * which is a different answer from "a script we could not place".
 */
const SCRIPTS = [
  { re: /[\u0A00-\u0A7F]/, codes: ['pa'] },                                                   // Gurmukhi
  { re: /[\u0C00-\u0C7F]/, codes: ['te'] },                                                   // Telugu
  { re: /[\u0B80-\u0BFF]/, codes: ['ta'] },                                                   // Tamil
  { re: /[\u0C80-\u0CFF]/, codes: ['kn'] },                                                   // Kannada
  { re: /[\u0D00-\u0D7F]/, codes: ['ml'] },                                                   // Malayalam
  { re: /[\u0A80-\u0AFF]/, codes: ['gu'] },                                                   // Gujarati
  { re: /[\u0B00-\u0B7F]/, codes: ['or'] },                                                   // Odia
  { re: /[\u0980-\u09FF]/, codes: ['bn', 'as', 'mni'] },                                      // Bengali-Assamese
  { re: /[\u1C50-\u1C7F]/, codes: ['sat'] },                                                  // Ol Chiki
  { re: /[\u0600-\u06FF\u0750-\u077F]/, codes: ['ur', 'ks', 'sd'] },                        // Perso-Arabic
  // Devanagari last: it is the broadest, and several of the above share diacritics with it.
  { re: /[\u0900-\u097F]/, codes: ['hi', 'mr', 'ne', 'kok', 'mai', 'bho', 'hne', 'doi', 'brx', 'sa'] },
];

const detectScriptLanguage = (text, allowedCodes = []) => {
  const t = String(text || '');
  const allowed = allowedCodes.map(normalizeCode);
  for (const { re, codes } of SCRIPTS) {
    if (!re.test(t)) continue;
    const match = codes.find((c) => allowed.includes(c));
    // The script is identified either way. What is unknown is which of its
    // languages this client meant, and naming one they do not monitor would be
    // inventing coverage they never asked for.
    return match || UNKNOWN_CODE;
  }
  return '';
};

module.exports = {
  resolveTenantLanguages,
  detectScriptLanguage,
  invalidateTenantLanguages,
  isLanguageAllowed,
  normalizeForStorage,
  labelFor,
  normalizeCode,
  DISPLAY_NAMES,
  UNKNOWN_CODE,
  UNKNOWN_LABEL,
  WILDCARD_CODE,
  TTL_MS,
};
