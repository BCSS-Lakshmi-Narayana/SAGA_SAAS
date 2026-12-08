/**
 * stanceFilter.js — turn stance query params into a Mongo filter fragment.
 *
 * Two reasons this is a module and not inline in a controller:
 *
 * 1. A label is not a stored value. The UI filters by `supportive` / `opposing`, but the
 *    database holds `pro_client` / `pro_client_indirect` / `anti_client` / ... . The
 *    expansion from one to the other must match services/stance/labels.js exactly, or
 *    "show me supportive posts" returns a different set than the supportive COUNT on the
 *    same screen.
 *
 * 2. The legacy `pro_target` family is still in the data. A filter that omits it silently
 *    hides every row written before the rename.
 *
 * Tracker: M1.13.
 */

/**
 * Label → every stored stance value that displays as that label.
 * Mirrors STANCE_LABELS in services/stance/labels.js; keep the two in step.
 */
const LABEL_TO_STANCES = {
  supportive: [
    'pro_client', 'pro_client_indirect',
    'pro_target', 'pro_target_indirect',      // legacy
  ],
  opposing: [
    'anti_client', 'anti_client_indirect',
    'anti_target', 'anti_target_indirect',    // legacy
  ],
  neutral: ['neutral'],
  unrelated: ['unrelated'],
};

/** Every stance value the app accepts as a direct filter. */
const ALL_STANCES = Object.values(LABEL_TO_STANCES).flat();

const DIRECT_ONLY = ['pro_client', 'anti_client', 'pro_target', 'anti_target'];
const INDIRECT_ONLY = [
  'pro_client_indirect', 'anti_client_indirect',
  'pro_target_indirect', 'anti_target_indirect',
];

const STANCE_SOURCES = ['roster_matrix', 'llm_matrix_advisory', 'llm'];

/**
 * The coverage bucket: records the pipeline has NOT judged.
 *
 * Not a verdict, so it is deliberately absent from LABEL_TO_STANCES (and therefore from
 * ALL_STANCES) - folding it in would let `stance_unscored` be treated as a stored value.
 * It is still filterable, because "show me what we have not judged yet" is a real
 * question while a re-analysis is outstanding, and the UI shows a count for it.
 *
 * In Mongo, `$in: [null, '']` also matches documents where the field is absent, which is
 * what an un-analysed record actually looks like.
 */
const UNSCORED = 'unscored';
const UNSCORED_VALUES = [null, ''];

const split = (v) => (Array.isArray(v) ? v : String(v || '').split(','))
  .map((s) => String(s).trim().toLowerCase())
  .filter(Boolean);

/**
 * Expand a mixed list of labels and raw stance values into raw stance values.
 * Unrecognised tokens are dropped rather than passed through — an unknown value in an
 * `$in` silently matches nothing, which reads as "no results" instead of "bad filter".
 */
const expandStances = (raw) => {
  const out = new Set();
  for (const token of split(raw)) {
    if (token === UNSCORED) {
      UNSCORED_VALUES.forEach((v) => out.add(v));
    } else if (LABEL_TO_STANCES[token]) {
      LABEL_TO_STANCES[token].forEach((s) => out.add(s));
    } else if (ALL_STANCES.includes(token)) {
      out.add(token);
    }
  }
  return [...out];
};

/**
 * Build the stance fragment of a Grievance list query.
 *
 * Supported params:
 *   stance=supportive|opposing|neutral|unrelated|<raw stance>  (comma-separated)
 *   stance_source=roster_matrix|llm_matrix_advisory|llm        (comma-separated)
 *   indirect=true|false        only/exclude the indirect family
 *   needs_review=true|false    the confidence gate's queue
 *   reviewed=true|false        human-resolved (manual_override)
 *   min_client_relevance=0..1
 *
 * @param {object} params req.query
 * @param {string} [prefix] field prefix: 'analysis' for Grievance (default),
 *                          'political' for Content.
 * @returns {object} a filter fragment; `{}` when no stance params were supplied, so the
 *                   caller can spread it unconditionally.
 */
const buildStanceFilter = (params = {}, prefix = 'analysis') => {
  const f = {};
  const key = (name) => `${prefix}.${name}`;

  const stances = expandStances(params.stance);
  if (stances.length) f[key('stance')] = { $in: stances };

  const sources = split(params.stance_source).filter((s) => STANCE_SOURCES.includes(s));
  if (sources.length) f[key('stance_source')] = { $in: sources };

  if (params.indirect !== undefined && params.indirect !== '') {
    const wantIndirect = String(params.indirect).toLowerCase() === 'true';
    const family = wantIndirect ? INDIRECT_ONLY : DIRECT_ONLY;
    // Intersect with an explicit stance filter rather than overwriting it, so
    // ?stance=supportive&indirect=true means "supportive AND indirect".
    if (f[key('stance')]) {
      const narrowed = f[key('stance')].$in.filter((s) => family.includes(s));
      f[key('stance')] = { $in: narrowed };
    } else {
      f[key('stance')] = { $in: family };
    }
  }

  if (params.needs_review !== undefined && params.needs_review !== '') {
    const want = String(params.needs_review).toLowerCase() === 'true';
    f[key('needs_review')] = want ? true : { $ne: true };
    // An item a human already ruled on is out of the queue by definition.
    if (want) f[key('manual_override')] = { $ne: true };
  }

  if (params.reviewed !== undefined && params.reviewed !== '') {
    const want = String(params.reviewed).toLowerCase() === 'true';
    f[key('manual_override')] = want ? true : { $ne: true };
  }

  if (params.min_client_relevance !== undefined && params.min_client_relevance !== '') {
    const n = Number(params.min_client_relevance);
    if (Number.isFinite(n)) f[key('client_relevance')] = { $gte: n };
  }

  return f;
};

module.exports = {
  LABEL_TO_STANCES,
  ALL_STANCES,
  UNSCORED,
  UNSCORED_VALUES,
  STANCE_SOURCES,
  expandStances,
  buildStanceFilter,
};
