/**
 * stanceEngine.js — Stage 4 of the target-aware sentiment pipeline.
 *
 * Given the resolved actors, the resolved sentiment TARGET, the tone aimed at that target,
 * and the Stage 2 context, this computes the client-relative stance DETERMINISTICALLY.
 * No LLM call, no network, no DB, no clock — the same inputs always produce the same verdict.
 *
 * ═══ THE ONE RULE ═════════════════════════════════════════════════════════════════════
 *   generic_sentiment = the literal tone of the text
 *   client_sentiment  = is this good or bad FOR THIS TENANT'S CLIENT
 *
 *   These are different values. "BJP looted the state" is generically NEGATIVE and
 *   client-POSITIVE *for a Congress tenant* — and the reverse for a BJP tenant. NEVER
 *   convert one directly into the other: resolve the target and its camp first. Every
 *   historical bug in this subsystem has been a variant of that rule being broken.
 * ══════════════════════════════════════════════════════════════════════════════════════
 *
 * PORTED FROM: clone src/services/stanceEngine.js
 *
 * WHAT CHANGED IN THE PORT — the whole point of it
 * ────────────────────────────────────────────────
 * The clone opened with:
 *     const { POLITICAL_ENTITIES, resolveEntityKey } = require('../config/politicalEntities');
 * a module-scope import of ONE client's roster. That single line is what made the clone
 * un-tenantable: every call anywhere in the process scored against Karnataka's Congress.
 *
 * Here the roster arrives as the first argument, `engine`, built per tenant by
 * tenantEngineContext. The DECISION MATRIX ITSELF IS UNCHANGED — it only ever reasoned in
 * `ally` / `opposition`, never in party names, so it was already client-agnostic. Only the
 * roster was client-specific, and a roster is data.
 *
 * Vocabulary is MT's (tracker D1): pro_client / anti_client / *_indirect, beneficiary
 * 'client' | 'opposition' | 'none'. The clone's pro_target / 'ours' are renamed 1:1.
 *
 * NOT PORTED: nothing. Every rule and every comment below survives, because each one
 * records a real mislabelling that a future reader would otherwise "simplify" away.
 */

/** Party code of a resolved actor/target ('inc', 'bjp', …) from this tenant's roster. */
const partyOf = (engine, resolvedActor) => {
  if (!engine || !resolvedActor) return null;
  const key = engine.resolveEntityKey(resolvedActor.key || resolvedActor.canonical);
  const ent = key ? engine.entities[key] : null;
  return ent && ent.party ? String(ent.party).toLowerCase() : null;
};

/**
 * Alignment for a resolved actor. Prefers the affiliation the resolver already attached;
 * falls back to a roster lookup by key or canonical name, so a partially-populated actor
 * object still lands on the right side.
 */
const alignmentOf = (engine, resolvedActor) => {
  if (!resolvedActor) return null;
  if (resolvedActor.affiliation === 'ally' || resolvedActor.affiliation === 'opposition') {
    return resolvedActor.affiliation;
  }
  if (resolvedActor.affiliation === 'neutral') return 'neutral';
  if (!engine) return null;

  const key = engine.resolveEntityKey(resolvedActor.key || resolvedActor.canonical);
  const ent = key ? engine.entities[key] : null;
  return ent ? ent.alignment || null : null;
};

/**
 * The display name for a resolved actor/target — never the bare roster key or the raw
 * matched text ('bjp', 'dk-shivakumar', a bare @handle). `.canonical` is usually already
 * set by the resolver, but every call site here used to fall back straight to `.text`/
 * `.key` whenever it wasn't. Roster lookup by key is the correct fallback: it is only the
 * raw string when the entity genuinely isn't on the roster at all.
 */
const canonicalOf = (engine, resolvedActor) => {
  if (!resolvedActor) return '';
  if (resolvedActor.canonical) return resolvedActor.canonical;
  if (!engine) return resolvedActor.text || resolvedActor.key || '';
  const key = engine.resolveEntityKey(resolvedActor.key || resolvedActor.text);
  const ent = key ? engine.entities[key] : null;
  return (ent && ent.canonical) || resolvedActor.text || resolvedActor.key || '';
};

/**
 * An ally/opposition hit straight from the deterministic Stage 2 pre-scan. Used when the
 * LLM's actor extraction surfaced nobody resolvable — a passing mention, or a joke where
 * the entity is present in the text but the model did not treat them as "the actor".
 */
const findCtxHit = (ctx, alignment, engine = null) => {
  const list = ctx && Array.isArray(ctx.mentioned_entities) ? ctx.mentioned_entities : [];
  // Junior-partner rule: the client's own entity outranks a partner named alongside it
  // ("CBN and Pawan failed the farmers" is about the client).
  if (alignment === 'ally' && engine && engine.partnersNeutral) {
    const own = list.find((e) => e.alignment === 'ally' && !isCoalitionPartner(engine, e));
    if (own) return own;
  }
  return list.find((e) => e.alignment === alignment) || null;
};

/**
 * JUNIOR-PARTNER RULE (political_config.partner_stance = 'neutral', ported from the JSP
 * clone). The client is one party of a coalition: only its own party, leaders and
 * departments can be helped or hurt. An ally of ANY other party — a coalition partner, or
 * "the government" itself (no roster party) — is neither the client's problem nor its
 * credit, so it scores neutral. Off by default: the whole ally camp is the client.
 */
const isCoalitionPartner = (engine, actor) => {
  if (!engine || !engine.partnersNeutral || !engine.clientPartyCode || !actor) return false;
  if (alignmentOf(engine, actor) !== 'ally') return false;
  return String(partyOf(engine, actor) || '').toUpperCase() !== engine.clientPartyCode;
};

const partnerVerdict = (entityLabel, rationale) => ({
  stance: 'neutral',
  beneficiary: 'none',
  attack_target: '',
  rationale: `${rationale} — coalition partner, not the client party (neutral)`,
  scored_entity: entityLabel || '',
  scored_side: 'ally',
});

/**
 * THE DECISION MATRIX, IN ONE PLACE.
 *
 * Every branch below calls this, so the rules cannot drift apart per branch — which is
 * exactly how a matrix ends up disagreeing with itself.
 *
 * Note the deliberate asymmetry: PRAISE leaves `attack_target` empty — whether the praise
 * is of an ally or of the opposition, nobody is being attacked. Only a NEGATIVE tone names
 * the entity it lands on. Filling it on praise-of-opposition made cards read "attack on
 * <the leader being welcomed>" (seen on three Congress posts welcoming their own state
 * in-charge). This is pinned by the regression suite.
 */
const applyMatrix = (side, entityLabel, tone, rationale) => ({
  ...applyMatrixCore(side, entityLabel, tone, rationale),
  // The entity the verdict was scored on. Callers use it as `target_entity`, so leader
  // popularity credits the same person the stance is about.
  scored_entity: entityLabel || '',
  scored_side: side,
});

const applyMatrixCore = (side, entityLabel, tone, rationale) => {
  if (side === 'ally') {
    if (tone === 'negative') {
      return { stance: 'anti_client', beneficiary: 'opposition', attack_target: entityLabel || '', rationale };
    }
    if (tone === 'positive') {
      return { stance: 'pro_client', beneficiary: 'client', attack_target: '', rationale };
    }
    return { stance: 'neutral', beneficiary: 'none', attack_target: '', rationale };
  }

  // opposition
  if (tone === 'negative') {
    // Negative about the opposition helps our client indirectly.
    return { stance: 'pro_client_indirect', beneficiary: 'client', attack_target: entityLabel || '', rationale };
  }
  if (tone === 'positive') {
    // Praise, not an attack — see the asymmetry note on applyMatrix.
    return { stance: 'anti_client_indirect', beneficiary: 'opposition', attack_target: '', rationale };
  }
  return { stance: 'neutral', beneficiary: 'none', attack_target: '', rationale };
};

/**
 * Civic grievance with no named political actor. A service-failure complaint implicates the
 * RULING government by default, and a civic improvement credits it.
 *
 * TENANT-AWARE: this is only true when the tenant's client IS the ruling party. For an
 * opposition-party tenant a potholes complaint is good news, not bad — so the mapping
 * flips on `engine.clientInPower`. In the clone this was hardcoded, because its client was
 * always the Karnataka government.
 */
const civicVerdict = (engine, tone, ctx = null) => {
  const inPower = !engine || engine.clientInPower !== false;

  // Junior-partner rule: an unnamed complaint is the coalition government's, so neutral —
  // unless it is about a department the client's minister runs (ctx.client_department).
  if (engine && engine.partnersNeutral && inPower) {
    const dept = ctx && ctx.client_department;
    if (dept && dept.minister) {
      const why = `civic grievance about a client-run department (${dept.department})`;
      const scored = { scored_entity: dept.minister, scored_side: 'ally' };
      if (tone === 'negative') return { stance: 'anti_client', beneficiary: 'opposition', attack_target: dept.minister, rationale: why, ...scored };
      if (tone === 'positive') return { stance: 'pro_client', beneficiary: 'client', attack_target: '', rationale: why, ...scored };
      return { stance: 'neutral', beneficiary: 'none', attack_target: '', rationale: `${why}, neutral tone` };
    }
    return { stance: 'neutral', beneficiary: 'none', attack_target: '', rationale: 'civic grievance (unnamed) — coalition government, not the client party (neutral)' };
  }
  const blameSide = inPower ? 'ally' : 'opposition';

  if (tone === 'negative') {
    return blameSide === 'ally'
      ? { stance: 'anti_client', beneficiary: 'opposition', attack_target: '', rationale: 'civic grievance (unnamed, client in power)' }
      : { stance: 'pro_client_indirect', beneficiary: 'client', attack_target: '', rationale: 'civic grievance (unnamed, client not in power — blames the ruling opposition)' };
  }
  if (tone === 'positive') {
    return blameSide === 'ally'
      ? { stance: 'pro_client', beneficiary: 'client', attack_target: '', rationale: 'civic improvement (unnamed, client in power)' }
      : { stance: 'anti_client_indirect', beneficiary: 'opposition', attack_target: '', rationale: 'civic improvement (unnamed, client not in power — credits the ruling opposition)' };
  }
  return { stance: 'neutral', beneficiary: 'none', attack_target: '', rationale: 'civic grievance (unnamed, neutral tone)' };
};

/**
 * @param {object}   engine                   per-tenant roster snapshot (tenantEngineContext.getEngine)
 * @param {object}   input
 * @param {Array}    input.resolvedActors     entities appearing in the post
 * @param {object}   input.resolvedTarget     the entity the tone is aimed AT (may be null)
 * @param {Array}    input.candidateSubjects  beneficiary groups (students, farmers…)
 * @param {string}   input.generic_sentiment  the tone the matrix should consume — callers
 *                                            pass `target_tone` here when it was extracted
 * @param {string}   input.raw_sentiment      the post's own overall tone
 * @param {object}   input.ctx                politicalContextService snapshot
 */
const compute = (engine, {
  resolvedActors = [],
  resolvedTarget = null,
  candidateSubjects = [],
  generic_sentiment = 'neutral',
  raw_sentiment = null,
  tone_explicit = false,
  ctx = {},
} = {}) => {
  if (!engine) {
    // Scoring without a roster would silently produce one global verdict for every tenant.
    // That is the exact failure this port exists to prevent, so it is fatal, not a default.
    throw new Error('[stanceEngine] compute() called without a tenant engine. '
      + 'Get one from services/stance/tenantEngineContext.getEngine() inside a tenant context.');
  }

  // `generic_sentiment` here is the tone aimed AT the target. When the model could not read
  // one ('neutral') but the post itself clearly leans positive or negative ("CM inaugurated
  // the bridge, great relief!"), the post's raw sentiment decides. A deliberate mixed post
  // keeps its explicit target tone ("I back the farmers — the govt order must go" = negative).
  const rawTone = raw_sentiment === 'positive' || raw_sentiment === 'negative' ? raw_sentiment : null;
  // 'moderate' is the retired name of 'neutral' (tracker D1b).
  const targetTone = generic_sentiment === 'moderate' ? 'neutral' : generic_sentiment;
  const tone = targetTone === 'neutral' && rawTone ? rawTone : targetTone;
  // A civic complaint names no target, so its raw tone is the only signal.
  const civicTone = rawTone || tone;

  // The model READ the tone toward the target as neutral: the post's own negativity (a civic
  // complaint tagging leaders, a quoted directive, a leader's own demand) is not an attack
  // on that target. Only the praise fallback above survives an explicit neutral.
  const explicitNeutral = tone_explicit && targetTone === 'neutral';
  const toneFor = () => (explicitNeutral && tone === 'negative' ? 'neutral' : tone);

  const align = (actor) => alignmentOf(engine, actor);
  const label = (actor) => canonicalOf(engine, actor);
  // Every sided verdict goes through here, so the junior-partner rule applies on every route.
  const decide = (side, actor, t, rationale) => (side === 'ally' && isCoalitionPartner(engine, actor)
    ? partnerVerdict(label(actor), rationale)
    : applyMatrix(side, label(actor), t, rationale));

  // Nothing to reason about at all — except a civic grievance, which implicates the
  // government even when nobody is named ("no water in Jayanagar for 4 days").
  if (!resolvedActors.length && !candidateSubjects.length && !resolvedTarget) {
    if (ctx && ctx.mode === 'civic_grievance') return civicVerdict(engine, civicTone, ctx);
    // The extractor named nobody, but the post itself names roster entities of ONE camp
    // only (a tagged handle, 'ಸುಶಾಸನ ಸರ್ಕಾರ') and has a clear tone: that camp is what the
    // tone is about.
    const ctxSides = [...new Set((ctx?.mentioned_entities || [])
      .map((e) => e.alignment)
      .filter((a) => a === 'ally' || a === 'opposition'))];
    const sideTone = ctxSides.length === 1 ? toneFor(ctxSides[0]) : tone;
    if (ctxSides.length === 1 && (sideTone === 'positive' || sideTone === 'negative')) {
      const named = findCtxHit(ctx, ctxSides[0], engine);
      return decide(ctxSides[0], named, sideTone, 'context rule (one camp named)');
    }
    return { stance: 'unrelated', beneficiary: 'none', attack_target: '', rationale: 'no actors/subjects' };
  }

  // Junior-partner rule: the client's own actor outranks a partner listed first.
  const allyHit = resolvedActors.find((r) => align(r) === 'ally' && !isCoalitionPartner(engine, r))
    || resolvedActors.find((r) => align(r) === 'ally');
  const oppHit = resolvedActors.find((r) => align(r) === 'opposition');

  // Stage 2 found nothing political, but the extractor resolved a rostered actor or target
  // (typically a name written in a script Stage 2 has no alias for). The resolver is the
  // later, better-informed signal, so the 'irrelevant' short-circuit applies only when
  // nothing resolved to a side.
  const targetResolvesToSide = ['ally', 'opposition'].includes(align(resolvedTarget));
  if (ctx && ctx.mode === 'irrelevant' && !targetResolvesToSide && !allyHit && !oppHit) {
    return { stance: 'unrelated', beneficiary: 'none', attack_target: '', rationale: 'context not relevant' };
  }

  /**
   * AUTHORITATIVE: who the tone is actually directed AT.
   *
   * The actor list answers "who appears in this post", NOT "who is this post about" — and
   * `.find()` over it picks whichever side the extractor happened to list first, so a post
   * naming BOTH camps could resolve either way on different runs of the same text. That is
   * the non-determinism this field exists to kill.
   *
   * Purely additive: when `sentiment_target` is absent, or resolves to nothing/neutral,
   * every branch below runs exactly as it did before, so single-side posts are unaffected.
   */
  const targetAlignment = align(resolvedTarget);
  const targetSide = (targetAlignment === 'ally' || targetAlignment === 'opposition')
    ? targetAlignment
    : null;

  /**
   * CROSS-CAMP PRIOR — an opponent addressing our side is not endorsing it.
   *
   * A deterministic backstop for the case where the extractor picks the right target but
   * the wrong tone. When a roster-resolved OPPOSITION author addresses OUR side and the
   * extractor still claims the tone is positive, that is the far less likely reading:
   * genuine cross-camp praise is rare, whereas criticism wrapped around support for a
   * sympathetic group is the single most common political post shape.
   *
   * It does NOT silently invert the verdict — that would suppress real congratulations and
   * condolences. It downgrades the tone to `neutral`, so the post lands on `neutral` +
   * human review instead of asserting good news for the client. Symmetric for an ally
   * author addressing the opposition. Fires only when the author actually resolves to the
   * roster, so citizen and parody accounts are untouched.
   */
  const authorAlignment = ctx && ctx.author_alignment;
  const authorIsRostered = authorAlignment === 'ally' || authorAlignment === 'opposition';

  const baseTone = toneFor(targetSide);
  let effectiveTone = baseTone;
  if (targetSide && authorIsRostered && authorAlignment !== targetSide && baseTone === 'positive') {
    effectiveTone = 'neutral';
  }

  /**
   * CONSTITUENT SERVICE REQUEST — a civic appeal addressed to OUR OWN side.
   *
   * "<our leader> sir please help, no water for three days" is a voter asking their own
   * leader to act. It is a grievance to be worked, not an attack to be counted against the
   * client - matching the documented rule ("Citizen civic complaint addressed to the
   * CLIENT seeking help -> neutral"), which upstream left to the LLM and never encoded.
   *
   * Without this branch the ally matrix sees ally + negative and returns anti_client. That
   * is not merely a label: analysisService elevates anti_client to risk_level HIGH with a
   * floor of 75, so every constituent service request would raise a high-risk alert and
   * bury the posts that are genuinely hostile.
   *
   * `generic_sentiment` still carries the negative tone, so nothing is lost - the complaint
   * reads as negative in tone and neutral in client stance. THE ONE RULE, exactly.
   *
   * Narrow on purpose: it needs the ASK (ctx.has_civic_appeal, set only by an explicit
   * appeal token) AND our own side as the addressee. An angry post about the client that
   * merely mentions a civic topic has no appeal token, so it still scores anti_client.
   */
  if (ctx && ctx.mode === 'civic_grievance' && ctx.has_civic_appeal) {
    const askedSide = targetSide || (allyHit && !oppHit ? 'ally' : null);
    if (askedSide === 'ally') {
      return {
        stance: 'neutral',
        beneficiary: 'none',
        attack_target: '',
        rationale: 'civic appeal addressed to the client — constituent service request, not an attack',
      };
    }
  }

  if (targetSide) {
    /**
     * AUTHOR-IS-TARGET CORRECTION — "a speaker does not attack themselves".
     *
     * The extractor's most common failure is returning the SPEAKER as the sentiment target.
     * When the extracted target is the author's OWN side, the tone is negative, and the
     * OTHER camp is present in the post, the extraction is almost certainly inverted — so
     * re-point it.
     *
     * Kept deliberately narrow so it cannot corrupt legitimate cross-camp attacks.
     * Requires ALL of:
     *   • the author actually resolves to the roster (null ⇒ never fires);
     *   • the OPPOSITE camp is present, so an opposition account attacking another
     *     opposition party (no ally named) is untouched;
     *   • negative tone only — praise of one's own side is normal.
     */
    if (effectiveTone === 'negative' && authorIsRostered && targetSide === authorAlignment) {
      const otherSide = authorAlignment === 'ally' ? 'opposition' : 'ally';
      const otherHit = findCtxHit(ctx, otherSide, engine);
      if (otherHit) {
        return decide(
          otherSide,
          otherHit,
          effectiveTone,
          `author-is-target correction (author=${authorAlignment}, re-pointed to ${otherSide})`,
        );
      }
      // No other camp named, and the target is the author's OWN party: the speaker is
      // attacking someone the roster does not place (the Election Commission, an
      // institution, an unnamed "they"), not itself. Scoring it as an attack on its own
      // party would invert it, so it is neutral. A different party of the same camp (JDS
      // attacking Congress) is a real attack and is left alone.
      const targetParty = partyOf(engine, resolvedTarget);
      if (ctx.author_party && targetParty && ctx.author_party === targetParty) {
        return applyMatrix(
          targetSide,
          label(resolvedTarget),
          'neutral',
          `author-is-target correction (author party ${ctx.author_party} = target party, no other camp named — neutral)`,
        );
      }
    }

    return decide(
      targetSide,
      resolvedTarget,
      effectiveTone,
      `sentiment-target rule (${targetSide}${effectiveTone !== baseTone ? ', cross-camp prior applied' : ''})`,
    );
  }

  /**
   * Actor-based fallback (no usable target). Same "a speaker does not attack itself" guard
   * as the target branch: when the only side found is the AUTHOR'S OWN party and the tone
   * is negative, the anger is aimed at someone the roster does not place (the Election
   * Commission, an unnamed "they") — neutral, not an attack on the author's own party.
   */
  const scoreHit = (side, hit, rule) => {
    const t = toneFor(side);
    if (t === 'negative' && ctx && ctx.author_party && partyOf(engine, hit) === ctx.author_party) {
      return applyMatrix(side, label(hit), 'neutral',
        `${rule} — author's own party with negative tone, target not placed — neutral`);
    }
    return decide(side, hit, t, rule);
  };

  if (allyHit) return scoreHit('ally', allyHit, 'ally-based rule');
  if (oppHit) return scoreHit('opposition', oppHit, 'opposition-based rule');

  // Neither the extractor's actors nor the target resolved to a side. Before giving up,
  // consult the Stage 2 pre-scan directly — it can carry a hit the "candidate actor"
  // framing missed (a name mentioned only in passing, or inside a joke/parody post).
  const ctxAlly = findCtxHit(ctx, 'ally', engine);
  if (ctxAlly) return scoreHit('ally', ctxAlly, 'ally-based rule (context fallback)');

  const ctxOpp = findCtxHit(ctx, 'opposition');
  if (ctxOpp) return scoreHit('opposition', ctxOpp, 'opposition-based rule (context fallback)');

  // Civic grievance with no named political actor — still implicates the ruling side.
  if (ctx && ctx.mode === 'civic_grievance') return civicVerdict(engine, civicTone, ctx);

  /**
   * No identifiable political side at all.
   *
   * Do NOT mirror the generic text tone onto the client-relative stance (see THE ONE RULE
   * at the top). An off-topic, joke, or generically-emotional post with no resolvable actor
   * or target is politically NEUTRAL regardless of how positive or negative its language is.
   */
  return {
    stance: 'neutral',
    beneficiary: 'none',
    attack_target: '',
    rationale: 'no resolvable political actor — neutral (not mirroring generic sentiment)',
  };
};

/** Confidence in the verdict's ROUTE: a specific rule beats a fallback. Feeds Stage 5. */
const ruleConfidence = (verdict) => {
  const r = String((verdict && verdict.rationale) || '');
  if (r.startsWith('sentiment-target rule')) return 0.9;
  if (r.startsWith('author-is-target correction')) return 0.75;
  if (r.includes('context fallback')) return 0.5;
  if (r.startsWith('ally-based rule') || r.startsWith('opposition-based rule')) return 0.7;
  if (r.startsWith('civic')) return 0.6;
  if (r === 'no actors/subjects' || r === 'context not relevant') return 0.8;
  return 0.4;
};

module.exports = { compute, applyMatrix, alignmentOf, canonicalOf, partyOf, civicVerdict, ruleConfidence, isCoalitionPartner };
