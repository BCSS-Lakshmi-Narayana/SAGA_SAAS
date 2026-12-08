/**
 * signalLayer — the tenant's own signals read off a post (tracker T4.5).
 *
 * Four kinds, all from TENANT DATA, never from code:
 *
 *   stance hashtags   campaign tags that carry a direction, not just a name
 *   agenda themes     the policy or event the conversation is actually about
 *   issue grouping    the recognisable grievance a theme rolls up into
 *   news watchlist    outlets whose coverage is tracked separately
 *
 * The state-relevance signal lives in utils/stateSignal, which this re-exports
 * so callers have one place to ask "what did we notice about this post".
 *
 * ── ADVISORY ONLY. THIS IS THE IMPORTANT PART. ─────────────────────────────
 * Nothing here decides a stance. A hashtag can ADD an entity mention or a
 * direction hint; it can never outrank what the sentence says. The reason is
 * concrete: tags are cheap to attach and are routinely used sarcastically or
 * in rebuttal. "They call it #DoubleEngineSarkara while the roads flood" is a
 * post against that government carrying that government's own slogan. A layer
 * that let the tag win would score that post backwards, confidently.
 *
 * So these are exposed on the context for the prompt and for review, and the
 * matrix keeps deciding from the tone of the text.
 *
 * ── WHY THE PATTERNS ARE GUARDED ───────────────────────────────────────────
 * Agenda-theme patterns come from the database and run against every ingested
 * post. An operator pasting a pattern with nested quantifiers could stall
 * ingestion for that tenant with no error anywhere. Each one is therefore
 * length-checked, compiled in a try/catch, screened for the shapes that cause
 * catastrophic backtracking, and dropped individually if it fails — a bad
 * pattern costs its own theme and nothing else.
 */

const {
  extractHashtags, extractHandles, segmentHashtags, segmentHandles, segmentMentions, MAX_HASHTAGS,
} = require('../../utils/hashtags');
const { hasStateSignal } = require('../../utils/stateSignal');

/** Compiled signal sets, keyed by the engine they belong to. */
const compiledByEngine = new WeakMap();

const MAX_PATTERN_LENGTH = 400;
const MAX_THEMES = 200;

/**
 * Shapes that cause catastrophic backtracking: a quantified group that itself
 * contains a quantifier, and nested quantifiers. Rejected rather than compiled,
 * because the cost only shows up on certain inputs — it would pass every test
 * and then stall on one real post.
 */
const DANGEROUS_PATTERN = /(\([^)]*[+*][^)]*\)\s*[+*])|([+*]\s*[+*])|(\{\d+,\}\s*[+*{])/;

const compileTheme = (theme) => {
  const key = String(theme?.key || '').trim();
  const label = String(theme?.label || '').trim();
  const pattern = String(theme?.pattern || '');

  if (!key || !label || !pattern) return null;
  if (pattern.length > MAX_PATTERN_LENGTH) {
    console.warn(`[signalLayer] theme "${key}" dropped: pattern longer than ${MAX_PATTERN_LENGTH} characters`);
    return null;
  }
  if (DANGEROUS_PATTERN.test(pattern)) {
    console.warn(`[signalLayer] theme "${key}" dropped: pattern has nested quantifiers and could stall ingestion`);
    return null;
  }

  // Only the flags that make sense here. 'g' is excluded on purpose: a global
  // regex carries lastIndex between calls, so a shared compiled instance would
  // start matching from wherever the previous post left off and miss hits.
  const flags = String(theme?.flags || 'i').replace(/[^imsu]/g, '') || 'i';

  let rx;
  try {
    rx = new RegExp(pattern, flags);
  } catch (e) {
    console.warn(`[signalLayer] theme "${key}" dropped: ${e.message}`);
    return null;
  }

  return {
    key,
    label,
    rx,
    issue: String(theme?.issue || '') || null,
    owner: String(theme?.owner || '') || null,
  };
};

const compile = (engine) => {
  const cfg = engine?.signalConfig || {};

  const stanceHashtags = Object.create(null);
  for (const row of (cfg.stance_hashtags || [])) {
    const tag = String(row?.tag || '').trim().toLowerCase().replace(/^#+/, '');
    const target = String(row?.target || '').trim();
    const direction = String(row?.direction || '').trim().toLowerCase();
    if (!tag || !target) continue;
    if (direction !== 'attack' && direction !== 'support') continue;
    stanceHashtags[tag] = { target, direction, note: String(row?.note || '') };
  }

  const themes = [];
  for (const raw of (cfg.agenda_themes || []).slice(0, MAX_THEMES)) {
    const t = compileTheme(raw);
    if (t) themes.push(t);
  }

  const watchlist = new Set(
    (cfg.news_watchlist || [])
      .map((s) => String(s || '').trim().toLowerCase())
      .filter(Boolean),
  );

  return {
    stanceHashtags,
    themes,
    watchlist,
    counts: {
      stance_hashtags: Object.keys(stanceHashtags).length,
      agenda_themes: themes.length,
      news_watchlist: watchlist.size,
    },
  };
};

const signalsFor = (engine) => {
  if (!engine) return compile(null);
  const hit = compiledByEngine.get(engine);
  if (hit) return hit;
  const built = compile(engine);
  compiledByEngine.set(engine, built);
  return built;
};

/**
 * Curated stance hashtags present in the text, for this tenant.
 *
 * `effect` translates the tag into what it means FOR THE CLIENT, using the
 * tenant's own camp table — the one thing a shared list could never get right.
 * An attack on an opposition party helps the client; the same attack on an ally
 * hurts them.
 *
 * @returns {Array<{tag, target, direction, effect}>}
 */
const findStanceHashtags = (text, engine) => {
  const { stanceHashtags } = signalsFor(engine);
  if (!Object.keys(stanceHashtags).length) return [];

  const out = [];
  for (const tag of extractHashtags(text)) {
    const hit = stanceHashtags[tag.toLowerCase()];
    if (!hit) continue;

    let effect = 'unknown';
    try {
      const key = engine?.resolveEntityKey ? engine.resolveEntityKey(hit.target) : null;
      const entity = key && engine?.entities ? engine.entities[key] : null;
      const side = entity
        ? entity.alignment
        : (engine?.sideForParty ? engine.sideForParty(hit.target) : null);

      if (side === 'ally') effect = hit.direction === 'attack' ? 'anti_client' : 'pro_client';
      else if (side === 'opposition') effect = hit.direction === 'attack' ? 'pro_client' : 'anti_client';
      else if (side === 'neutral') effect = 'neutral';
    } catch (_) {
      // An unresolvable target is a configuration problem, not a reason to drop
      // the mention: the tag is still reported, with effect left unknown.
    }

    out.push({ tag, target: hit.target, direction: hit.direction, effect });
  }
  return out;
};

/**
 * Agenda themes the text matches, for this tenant. A post may match several.
 *
 * @returns {Array<{key, label, issue, owner}>}
 */
const findAgendaThemes = (text, engine) => {
  const { themes } = signalsFor(engine);
  if (!themes.length) return [];
  const t = String(text || '');
  if (!t.trim()) return [];

  const out = [];
  for (const theme of themes) {
    let hit = false;
    try {
      hit = theme.rx.test(t);
    } catch (_) {
      hit = false;
    }
    if (hit) out.push({ key: theme.key, label: theme.label, issue: theme.issue, owner: theme.owner });
  }
  return out;
};

/**
 * The recognisable grievances these themes roll up into, de-duplicated.
 *
 * The classifier files one pay demand under Education, Welfare and Employment
 * at once, so a report grouped by topic shows the same grievance three times
 * and none of them looks significant. Grouping by issue first puts it back
 * together.
 */
const groupIntoIssues = (themeHits) => {
  const byIssue = new Map();
  for (const hit of (themeHits || [])) {
    if (!hit?.issue) continue;
    if (!byIssue.has(hit.issue)) {
      byIssue.set(hit.issue, { issue: hit.issue, owner: hit.owner || null, themes: [] });
    }
    byIssue.get(hit.issue).themes.push(hit.key);
  }
  return [...byIssue.values()];
};

/** Is this source on the tenant's watchlist? Matches a domain or a name. */
const isWatchedSource = (source, engine) => {
  const { watchlist } = signalsFor(engine);
  if (!watchlist.size) return false;
  const s = String(source || '').trim().toLowerCase();
  if (!s) return false;
  if (watchlist.has(s)) return true;
  // A stored 'thehindu.com' should match 'www.thehindu.com' and a full URL.
  for (const entry of watchlist) {
    if (entry.length >= 4 && s.includes(entry)) return true;
  }
  return false;
};

/**
 * Everything this layer notices about one post, in one call.
 *
 * Every field is advisory. `segmented_hashtags` is the one piece meant to be
 * fed back into another stage: the alias scan re-runs over it so an entity
 * glued inside a compound tag is seen.
 */
const readSignals = (text, opts = {}) => {
  const { engine, locationConfig, entities, source } = opts;
  const t = String(text || '');

  const hashtags = extractHashtags(t);
  const themes = findAgendaThemes(t, engine);

  return {
    hashtags,
    segmented_hashtags: segmentHashtags(t),
    stance_hashtags: findStanceHashtags(t, engine),
    agenda_themes: themes,
    issues: groupIntoIssues(themes),
    state_relevant: hasStateSignal(t, { engine, locationConfig, entities }),
    watched_source: source ? isWatchedSource(source, engine) : false,
    advisory: true,
  };
};

/** What this tenant has configured. Used by the tenancy verifier. */
const signalStats = (engine) => signalsFor(engine).counts;

module.exports = {
  readSignals,
  findStanceHashtags,
  findAgendaThemes,
  groupIntoIssues,
  isWatchedSource,
  signalStats,
  // Re-exported so callers have one import for "what did we notice".
  extractHashtags,
  extractHandles,
  segmentHashtags,
  segmentHandles,
  segmentMentions,
  hasStateSignal,
  MAX_HASHTAGS,
  MAX_PATTERN_LENGTH,
  MAX_THEMES,
};
