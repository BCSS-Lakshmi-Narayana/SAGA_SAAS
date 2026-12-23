/**
 * rosterValidator.js — the gate that must pass before a tenant's roster is allowed to
 * score anything.
 *
 * WHY A GATE AND NOT A WARNING
 * ────────────────────────────
 * Every other failure in this pipeline is loud. A bad roster is not: it produces a
 * perfectly well-formed verdict for every post, and the verdict is wrong. The three ways
 * that happens, all seen in the clone's history:
 *
 *   • an entity left unaligned      → never scores, so the leader looks un-discussed
 *   • an alias shared across camps  → the same word scores pro for one post, anti for the next
 *   • a copied alignment table      → EVERY verdict inverted, silently, forever
 *
 * None of those raise an exception, appear in a log, or fail a smoke test. So the roster is
 * gated at the point it is written instead: `Tenant.onboarding.roster_set` is set ONLY by
 * this validator, never by the wizard's "next" button.
 *
 * It is also the IMPORT VALIDATOR. All three roster-entry paths (per-state template, CSV
 * import, manual CRUD — tracker D9) run the same checks, so a template cannot install
 * something the CSV path would have rejected.
 *
 * PURE: no DB, no clock. Hand it rows and a config, get findings back.
 */

const { buildAliasIndex } = require('./aliasIndex');
const { LEADERSHIP_FLOOR } = require('../../config/rosterPriority');

const ERROR = 'error';     // blocks roster_set
const WARNING = 'warning'; // allowed through, surfaced in the UI

const finding = (severity, code, message, detail = {}) => ({ severity, code, message, ...detail });

/**
 * @param {object} args
 * @param {Array}  args.entities  PoliticalEntity rows
 * @param {object} args.config    Tenant.political_config
 * @returns {{ok:boolean, errors:Array, warnings:Array, stats:object}}
 */
const validateRoster = ({ entities = [], config = {} } = {}) => {
  const findings = [];
  const active = (entities || []).filter((e) => e && e.active !== false);
  const aliasMinLength = Number(config.alias_min_length) || 3;

  /* ── 1. the roster exists at all ─────────────────────────────────────────────────── */
  if (!active.length) {
    findings.push(finding(ERROR, 'roster_empty',
      'The roster has no active entities. Nothing can be scored: every post would resolve to '
      + '"no political actor" and be labelled neutral.'));
  }

  /* ── 2. exactly one primary target ───────────────────────────────────────────────── */
  const primaries = active.filter((e) => e.is_primary_target);
  if (primaries.length === 0) {
    findings.push(finding(ERROR, 'no_primary_target',
      'No primary target is set. The primary target is who "is this for or against us?" is '
      + 'measured against — usually the Chief Minister or the party chief. Without it, '
      + 'relevance scoring and the leader dashboards have no subject.'));
  } else if (primaries.length > 1) {
    findings.push(finding(ERROR, 'multiple_primary_targets',
      `${primaries.length} entities are marked primary target; exactly one is allowed.`,
      { keys: primaries.map((e) => e.key) }));
  }
  const secondaries = active.filter((e) => e.is_secondary_target);
  if (secondaries.length > 1) {
    findings.push(finding(WARNING, 'multiple_secondary_targets',
      `${secondaries.length} entities are marked secondary target. Only the first is used.`,
      { keys: secondaries.map((e) => e.key) }));
  }

  /* ── 3. every entity has a camp ──────────────────────────────────────────────────── */
  const VALID_ALIGNMENTS = ['ally', 'opposition', 'neutral'];
  const unaligned = active.filter((e) => !VALID_ALIGNMENTS.includes(e.alignment));
  if (unaligned.length) {
    findings.push(finding(ERROR, 'unaligned_entities',
      `${unaligned.length} entities have no valid alignment. An unaligned entity never scores, `
      + 'so posts about that leader are silently dropped from every stance rollup.',
      { keys: unaligned.slice(0, 20).map((e) => e.key), total: unaligned.length }));
  }

  /* ── 4. no key claimed twice ─────────────────────────────────────────────────────── */
  const seenKeys = new Map();
  const dupKeys = [];
  for (const e of active) {
    if (seenKeys.has(e.key)) dupKeys.push(e.key);
    else seenKeys.set(e.key, e);
  }
  if (dupKeys.length) {
    findings.push(finding(ERROR, 'duplicate_keys',
      'The same entity key appears more than once. Verdicts reference the key, so duplicates '
      + 'split one leader\'s history across two rows.',
      { keys: [...new Set(dupKeys)] }));
  }

  /* ── 5. no alias shared across OPPOSITE camps ────────────────────────────────────
   * The single most damaging roster error. If 'sarkar' is an alias of both an ally and an
   * opposition entity, the matcher picks by priority — so the same word scores pro-client in
   * one post and anti-client in the next, and the difference is invisible in the output.
   *
   * An alias shared by two entities of the SAME camp is fine (a party and its chief), so
   * that is only a warning.
   */
  const aliasOwners = new Map(); // alias -> Set(alignment)
  const aliasKeys = new Map();   // alias -> [key]
  for (const e of active) {
    if (!VALID_ALIGNMENTS.includes(e.alignment)) continue;
    for (const raw of [e.canonical, ...(e.aliases || [])]) {
      const alias = String(raw || '').toLowerCase().trim();
      if (!alias) continue;
      if (!aliasOwners.has(alias)) { aliasOwners.set(alias, new Set()); aliasKeys.set(alias, []); }
      aliasOwners.get(alias).add(e.alignment);
      aliasKeys.get(alias).push(e.key);
    }
  }
  const crossCamp = [];
  const sameCamp = [];
  for (const [alias, camps] of aliasOwners) {
    const keys = [...new Set(aliasKeys.get(alias))];
    if (keys.length < 2) continue;
    if (camps.has('ally') && camps.has('opposition')) crossCamp.push({ alias, keys, camps: [...camps] });
    else sameCamp.push({ alias, keys });
  }
  if (crossCamp.length) {
    findings.push(finding(ERROR, 'alias_spans_camps',
      `${crossCamp.length} alias(es) are claimed by entities on OPPOSITE sides. The matcher `
      + 'resolves them by priority, so the same word will score pro-client on one post and '
      + 'anti-client on the next, with nothing in the output to show why.',
      { conflicts: crossCamp.slice(0, 20) }));
  }
  if (sameCamp.length) {
    findings.push(finding(WARNING, 'alias_shared_same_camp',
      `${sameCamp.length} alias(es) are shared within one camp (e.g. a party and its chief). `
      + 'The higher-priority entity wins and the match is flagged ambiguous, which lowers '
      + 'confidence and may route posts to review.',
      { conflicts: sameCamp.slice(0, 20) }));
  }

  /* ── 6. the camps do not overlap ─────────────────────────────────────────────────── */
  const allyCodes = new Set((config.ally_party_codes || []).map((c) => String(c).trim().toUpperCase()).filter(Boolean));
  const oppCodes = new Set((config.opposition_party_codes || []).map((c) => String(c).trim().toUpperCase()).filter(Boolean));
  const both = [...allyCodes].filter((c) => oppCodes.has(c));
  if (both.length) {
    findings.push(finding(ERROR, 'party_in_both_camps',
      'A party code is listed as both ally and opposition.', { codes: both }));
  }
  if (!allyCodes.size) {
    findings.push(finding(ERROR, 'no_ally_party_codes',
      'No ally party codes are set. ⚠ These must be re-derived for this tenant — BJP is the '
      + 'ally in one state and the opposition in the next. Never copy them from another tenant.'));
  }
  if (!oppCodes.size) {
    findings.push(finding(WARNING, 'no_opposition_party_codes',
      'No opposition party codes are set. Opposition entities will still score from their '
      + 'own `alignment`, but an unrostered opposition party will not be placed at all.'));
  }

  /* ── 7. party codes agree with row alignment ─────────────────────────────────────── */
  const contradictions = [];
  for (const e of active) {
    const code = String(e.party || '').trim().toUpperCase();
    if (!code || code === 'IND' || code === 'INDEPENDENT') continue;
    if (allyCodes.has(code) && e.alignment === 'opposition') contradictions.push({ key: e.key, party: code, alignment: e.alignment });
    if (oppCodes.has(code) && e.alignment === 'ally') contradictions.push({ key: e.key, party: code, alignment: e.alignment });
  }
  if (contradictions.length) {
    findings.push(finding(ERROR, 'alignment_contradicts_party',
      'Some entities are aligned against their own party\'s camp. One of the two is wrong, and '
      + 'whichever it is, those leaders score on the wrong side.',
      { conflicts: contradictions.slice(0, 20) }));
  }

  /* ── 8. aliases are usable ───────────────────────────────────────────────────────── */
  const { droppedAliases } = buildAliasIndex(active, { aliasMinLength });
  if (droppedAliases.length) {
    findings.push(finding(WARNING, 'aliases_too_short',
      `${droppedAliases.length} alias(es) are shorter than ${aliasMinLength} characters and were `
      + 'dropped from the index — a 1–2 character alias matches almost everything.',
      { dropped: droppedAliases.slice(0, 20) }));
  }

  /**
   * CURATED leaders need aliases; DERIVED back-bench MLAs are held to a lower bar
   * (tracker D10) because an election-results import legitimately produces a name and
   * nothing else. They are still reported, because a derived MLA with no aliases beyond
   * their printed name is effectively unmonitored.
   */
  const curatedNoAlias = active.filter((e) => !e.derived && e.type === 'person' && !(e.aliases || []).length);
  if (curatedNoAlias.length) {
    findings.push(finding(WARNING, 'curated_without_aliases',
      `${curatedNoAlias.length} curated leader(s) have no aliases. Only their exact canonical `
      + 'name will match, so nicknames, initials and native script are invisible.',
      { keys: curatedNoAlias.slice(0, 20).map((e) => e.key), total: curatedNoAlias.length }));
  }
  const derivedNoAlias = active.filter((e) => e.derived && !(e.aliases || []).length).length;
  if (derivedNoAlias) {
    findings.push(finding(WARNING, 'derived_without_aliases',
      `${derivedNoAlias} derived entities have no aliases beyond their canonical name. Expected `
      + 'for an election-results import, but those leaders are effectively unmonitored.'));
  }

  /* ── 9. native-script coverage on the targets ───────────────────────────────────── */
  const hasNativeScript = (e) => [e.canonical, ...(e.aliases || [])]
    .some((a) => /[^\u0000-\u024F]/.test(String(a || '')));
  for (const target of [...primaries, ...secondaries]) {
    if (!hasNativeScript(target)) {
      findings.push(finding(WARNING, 'target_without_native_alias',
        `"${target.canonical}" is a primary/secondary target with no native-script alias. Posts `
        + 'are written in the regional language, so the Stage 2 pre-scan will miss most '
        + 'mentions of them and the pipeline will lean entirely on the translation.',
        { key: target.key }));
    }
  }

  /**
   * A target's lone first name or surname ("Lokesh" for "Nara Lokesh") is not a name for
   * THEM: it matches every other person who shares it, and inside any @handle that
   * contains it. Each such post scores as about the client at full relevance. The full
   * name, the official @handle and the native-script name are the unambiguous forms.
   */
  for (const target of [...primaries, ...secondaries]) {
    const words = String(target.canonical || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length < 2) continue;
    const partial = (target.aliases || []).filter((a) => {
      const s = String(a || '').trim().toLowerCase();
      return /^[a-z]+$/.test(s) && words.includes(s);
    });
    if (partial.length) {
      findings.push(finding(WARNING, 'target_alias_is_part_name',
        `"${target.canonical}" has a one-word alias taken from their own name (${partial.join(', ')}). `
        + 'It also matches other people with that name and @handles containing it, and each such '
        + 'post is scored as about the client. Prefer the full name, the official @handle and the '
        + 'native-script name.',
        { key: target.key, aliases: partial }));
    }
  }

  /* ── 10. handles carry evidence ──────────────────────────────────────────────────
   * The clone's roster header is the rule: "Empty is better than guessed — a wrong handle
   * silently mis-attributes every post from it."
   */
  const unevidenced = [];
  for (const e of active) {
    for (const h of (e.handles || [])) {
      const handle = (h && h.handle) || '';
      if (!handle) continue;
      if (h.status === 'verified' && !String(h.evidence || '').trim()) {
        unevidenced.push({ key: e.key, handle });
      }
    }
  }
  if (unevidenced.length) {
    findings.push(finding(WARNING, 'verified_handle_without_evidence',
      `${unevidenced.length} handle(s) are marked verified with no evidence recorded. A wrong `
      + 'handle mis-attributes every post from that account.',
      { handles: unevidenced.slice(0, 20) }));
  }

  // The same handle on two entities means every post from it is attributed to both.
  const handleOwners = new Map();
  for (const e of active) {
    for (const h of (e.handles || [])) {
      const raw = String((h && h.handle) || '').trim().toLowerCase().replace(/^@+/, '');
      if (!raw) continue;
      if (!handleOwners.has(raw)) handleOwners.set(raw, []);
      handleOwners.get(raw).push(e.key);
    }
  }
  const dupHandles = [...handleOwners.entries()].filter(([, keys]) => new Set(keys).size > 1);
  if (dupHandles.length) {
    findings.push(finding(ERROR, 'handle_claimed_twice',
      'The same social handle is claimed by more than one entity. Every post from it would be '
      + 'attributed to whichever row is found first.',
      { handles: dupHandles.slice(0, 20).map(([handle, keys]) => ({ handle, keys: [...new Set(keys)] })) }));
  }

  /* ── 11. is there any leadership at all? ─────────────────────────────────────────── */
  const leadership = active.filter((e) => Number(e.priority) >= LEADERSHIP_FLOOR);
  if (active.length && !leadership.length) {
    findings.push(finding(WARNING, 'no_leadership_tier',
      `No entity has priority >= ${LEADERSHIP_FLOOR} (the CM / party chief / opposition leader `
      + 'tier). When a post names several people, priority decides which one the verdict is '
      + 'scored on — a flat roster makes that choice arbitrary.'));
  }

  /* ── 12. the independent-alliance pattern compiles ───────────────────────────────── */
  if (config.independent_ally_regex) {
    try {
      new RegExp(config.independent_ally_regex, 'i');
    } catch (err) {
      findings.push(finding(ERROR, 'bad_independent_regex',
        `independent_ally_regex does not compile (${err.message}). Every independent would be `
        + 'treated as opposition.'));
    }
  }

  const errors = findings.filter((f) => f.severity === ERROR);
  const warnings = findings.filter((f) => f.severity === WARNING);

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    stats: {
      entities: active.length,
      allies: active.filter((e) => e.alignment === 'ally').length,
      opposition: active.filter((e) => e.alignment === 'opposition').length,
      neutral: active.filter((e) => e.alignment === 'neutral').length,
      derived: active.filter((e) => e.derived).length,
      aliases: buildAliasIndex(active, { aliasMinLength }).aliasCount,
      primaryTarget: primaries.length === 1 ? primaries[0].key : null,
    },
  };
};

module.exports = { validateRoster, ERROR, WARNING };
