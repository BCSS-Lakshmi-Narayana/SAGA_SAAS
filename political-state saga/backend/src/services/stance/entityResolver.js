/**
 * entityResolver.js — canonicalizes the Stage 3 extractor's raw actor/target strings
 * against THIS TENANT's political roster, returning an alignment per candidate.
 *
 * Resolution order (first hit wins):
 *   1. Stage 2's `mentioned_entities` — already matched against the ORIGINAL text, so this
 *      is the highest-confidence path.
 *   2. A full-roster alias lookup on the candidate's raw text. This is the one that matters
 *      most in practice: Stage 1 pre-translates the regional language to English, so the
 *      LLM hands back an ENGLISH actor name while Stage 2 only saw the original Kannada /
 *      Telugu / Hindi. A leader with no curated native-script alias is invisible to (1) but
 *      resolvable here.
 *   3. Per-tenant operator overrides (`engine.actorOverrides`) — names the roster does not
 *      carry: a district functionary, a recurring commentator.
 *   4. A bare reference to "the government".
 *
 * There is deliberately NO "short name" heuristic fallback. Accepting any <=6-character
 * string as its own canonical entity (as an earlier design did) manufactures an unaligned
 * pseudo-entity for words like "govt" or "cm", which then occupies the actor slot and
 * blocks the real entity behind it.
 *
 * PORTED FROM: clone src/services/entityResolver.js
 *
 * WHAT CHANGED IN THE PORT
 * ────────────────────────
 * 1. The roster, the alias index and the state name arrive on `engine` instead of being
 *    module-scope requires of politicalEntities / politicalData / deployment.
 * 2. The operator override CSV (read from disk at require time with `fs.readFileSync`) is
 *    gone. A file on disk cannot be per-tenant, and it was the last filesystem read in the
 *    stance path. Overrides now live on the tenant's own config.
 * 3. **The `ctx.vertical === 'mh'` block is NOT PORTED** — deliberately. That was the
 *    clone's row-level `vertical` isolation, which fails OPEN (see tracker §9 / study §12:
 *    the do-not-port list). Its job here is done properly by tenancy: a Maharashtra tenant
 *    has its own database, its own roster and its own `state_name`, so "the government" in
 *    its posts resolves to ITS state government with no special case at all. Re-adding any
 *    `vertical` branch would reintroduce a cross-tenant leak.
 */

const { findAliasMatches } = require('./aliasIndex');

const nameWords = (s) => ` ${String(s || '')
  .toLowerCase()
  .replace(/^@+/, '')
  .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
  .trim()} `;

/**
 * A bare surname or first name ('Shivakumar', 'Sai') can be ambiguous across the roster —
 * the clone's roster has four Baghels spanning both camps — so on its own it resolves to no
 * one, and the stance engine then falls back to whichever OTHER actor it can place, pinning
 * the tone on the wrong person. When exactly one person the post names outright (by handle
 * or full name, i.e. ctx.mentioned_entities) carries all of the candidate's words in their
 * name or aliases, that is who is meant.
 */
const fromMentioned = (engine, rawText, mentioned) => {
  const words = nameWords(rawText).trim().split(' ').filter((w) => w.length >= 3);
  if (!words.length) return null;
  const hits = new Map();
  for (const e of mentioned) {
    const ent = engine.entities[e.key];
    if (!ent) continue;
    const names = [ent.canonical, ...(ent.aliases || [])].map(nameWords);
    if (words.every((w) => names.some((n) => n.includes(` ${w} `)))) hits.set(e.key, ent);
  }
  if (hits.size !== 1) return null;
  const [key, ent] = [...hits][0];
  return { key, canonical: ent.canonical, affiliation: ent.alignment || null, confidence: 0.8 };
};

/**
 * Match a candidate's raw text against the FULL roster.
 *
 * `findAliasMatches` returns matches longest-alias-first, so 'd. k. shivakumar' beats a
 * bare 'shivakumar'. An alias claimed by several entities (a shared surname) resolves to
 * the highest-priority claimant but carries reduced confidence, so the confidence gate can
 * route it to review.
 */
const matchRosterEntity = (engine, rawText) => {
  if (!rawText || !engine) return null;
  const matches = findAliasMatches(engine.aliasCandidates, rawText, engine.matchOptions);
  if (!matches.length) return null;

  const best = matches[0];
  const entityKey = best.entityKeys[0];
  const ent = engine.entities[entityKey];
  if (!ent) return null;

  return {
    key: entityKey,
    canonical: ent.canonical,
    affiliation: ent.alignment || null,
    confidence: best.ambiguous ? 0.65 : 0.85,
  };
};

/**
 * @param {object} engine per-tenant roster snapshot (tenantEngineContext.getEngine)
 * @param {Array<{text:string, span?:*}>} candidates raw extractor output
 * @param {object} ctx politicalContextService snapshot
 * @returns {Array<{text, span, key, canonical, affiliation, confidence}>}
 */
const resolve = (engine, candidates = [], ctx = {}) => {
  if (!engine) {
    throw new Error('[entityResolver] resolve() called without a tenant engine. '
      + 'Get one from services/stance/tenantEngineContext.getEngine() inside a tenant context.');
  }

  const resolved = [];
  const overrides = engine.actorOverrides || {};

  for (const candidate of candidates || []) {
    const rawText = String((candidate && candidate.text) || '').trim();
    if (!rawText) continue;

    const key = rawText.toLowerCase();
    let entityKey = null;
    let canonical = null;
    let affiliation = null;
    let confidence = 0.5;

    // 1. Stage 2 pre-scan — matched against the original text.
    const mentioned = Array.isArray(ctx.mentioned_entities) ? ctx.mentioned_entities : [];
    const hit = mentioned.find((e) => String(e.canonical || '').toLowerCase() === key
      || String(e.key || '').toLowerCase() === key);
    if (hit) {
      entityKey = hit.key || null;
      canonical = hit.canonical;
      affiliation = hit.alignment || null;
      confidence = 0.9;
    }

    // 2. Full-roster alias lookup on the (usually translated) raw text. A bare name that is
    //    ambiguous there, or unknown, is settled by the people the post names outright.
    if (!canonical) {
      let rosterHit = matchRosterEntity(engine, rawText);
      if (!rosterHit || rosterHit.confidence < 0.85) {
        rosterHit = fromMentioned(engine, rawText, mentioned) || rosterHit;
      }
      if (rosterHit) {
        entityKey = rosterHit.key;
        canonical = rosterHit.canonical;
        affiliation = rosterHit.affiliation;
        confidence = rosterHit.confidence;
      }
    }

    // 3. Per-tenant operator override.
    if (!canonical && overrides[key]) {
      canonical = rawText;
      affiliation = overrides[key];
      confidence = 0.8;
    }

    // 4. A bare reference to "the government" ('this government', 'state govt', 'ಸರ್ಕಾರ',
    //    'सरकार') means THIS TENANT'S state government. Without this, "X exposed the
    //    government" leaves the target unresolved and the stance falls back to X —
    //    inverting it. Named governments ('Congress government', 'DKS sarkara') already
    //    resolved above through their aliases; central/union references are deliberately
    //    not matched.
    //
    //    Alignment is NOT hardcoded to 'ally': it follows `engine.clientInPower`. For an
    //    opposition-party tenant, "the state government" is the OTHER camp. The clone could
    //    hardcode 'ally' because its client always held office.
    if (!canonical && engine.genericGovernmentRx && engine.genericGovernmentRx.test(rawText)) {
      entityKey = engine.entities.state_government ? 'state_government' : (engine.clientPartyKey || null);
      canonical = engine.stateName ? `Government of ${engine.stateName}` : 'State Government';
      affiliation = engine.clientInPower === false ? 'opposition' : 'ally';
      confidence = 0.7;
    }

    // Unresolved candidates are still returned — with a null affiliation and low confidence
    // — so the stance engine can see that something was extracted but could not be placed,
    // and the confidence gate can react.
    resolved.push({
      text: candidate.text,
      span: candidate.span,
      key: entityKey ? engine.resolveEntityKey(entityKey) : null,
      canonical,
      affiliation,
      confidence: canonical ? confidence : 0.25,
    });
  }

  return resolved;
};

/** Resolve a single string (the Stage 3 `sentiment_target`) to one entity or null. */
const resolveOne = (engine, text, ctx = {}) => {
  const [first] = resolve(engine, [{ text }], ctx);
  return first && first.canonical ? first : null;
};

module.exports = { resolve, resolveOne, matchRosterEntity, nameWords };
