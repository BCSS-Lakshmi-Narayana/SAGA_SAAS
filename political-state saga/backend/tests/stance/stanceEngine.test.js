/**
 * Deterministic regression suite for the Stage 4 stance engine.
 *
 * PORTED FROM: clone scripts/test_stance_engine.js (sections A–E), re-expressed in MT's
 * vocabulary (pro_client / anti_client / beneficiary 'client') and run against a FIXTURE
 * roster instead of the clone's hardcoded Karnataka config.
 *
 * Section F in the clone tested "is BJP opposition?" against its own config files. That
 * question no longer has one answer — it is per tenant — so F is replaced by
 * twoTenantIsolation.test.js, which asserts that the SAME text gets OPPOSITE verdicts under
 * two rosters. That is a stronger test than the one it replaces.
 *
 * No LLM, no DB, no network, no clock.
 *     node --test tests/stance/
 *
 * RUN THIS after ANY change to:
 *     src/services/stance/stanceEngine.js
 *     src/services/stance/entityResolver.js
 *     src/services/stance/engineBuilder.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildEngine } = require('../../src/services/stance/engineBuilder');
const { compute } = require('../../src/services/stance/stanceEngine');
const { KARNATAKA_INC } = require('./fixtures/rosters');

const engine = buildEngine(KARNATAKA_INC);

/* ─── helpers ─────────────────────────────────────────────────────────────────────── */

const ally = (n = 'D. K. Shivakumar') => ({ text: n, canonical: n, affiliation: 'ally', confidence: 0.9 });
const opp = (n = 'R. Ashoka') => ({ text: n, canonical: n, affiliation: 'opposition', confidence: 0.9 });
const neut = (n = 'Karnataka Police') => ({ text: n, canonical: n, affiliation: 'neutral', confidence: 0.9 });

const E = (canonical, alignment) => ({ canonical, alignment });
const ctxWith = (ents = [], mode = 'about_target') => ({ mode, mentioned_entities: ents });
const ctxAuthor = (align, ents = [], mode = 'about_target') => ({ mode, mentioned_entities: ents, author_alignment: align });

/** Assert stance + beneficiary together — they must never disagree. */
const expect = (input, stance, beneficiary) => {
  const got = compute(engine, input);
  assert.equal(got.stance, stance, `stance: got ${got.stance}, want ${stance} [${got.rationale}]`);
  assert.equal(got.beneficiary, beneficiary, `beneficiary: got ${got.beneficiary}, want ${beneficiary} [${got.rationale}]`);
  return got;
};

/* ═══ A. REGRESSION — actor-only logic, no sentiment_target ═══════════════════════ */

test('A. actor-only truth table', async (t) => {
  await t.test('ally attacked → anti_client', () => {
    expect({ resolvedActors: [ally()], generic_sentiment: 'negative', ctx: ctxWith() }, 'anti_client', 'opposition');
  });

  await t.test('ally praised → pro_client', () => {
    expect({ resolvedActors: [ally()], generic_sentiment: 'positive', ctx: ctxWith() }, 'pro_client', 'client');
  });

  await t.test('ally, neutral tone → neutral', () => {
    expect({ resolvedActors: [ally()], generic_sentiment: 'neutral', ctx: ctxWith() }, 'neutral', 'none');
  });

  await t.test('opposition attacked → pro_client_indirect', () => {
    expect({ resolvedActors: [opp()], generic_sentiment: 'negative', ctx: ctxWith() }, 'pro_client_indirect', 'client');
  });

  await t.test('opposition praised → anti_client_indirect', () => {
    expect({ resolvedActors: [opp()], generic_sentiment: 'positive', ctx: ctxWith() }, 'anti_client_indirect', 'opposition');
  });

  await t.test('opposition, neutral tone → neutral', () => {
    expect({ resolvedActors: [opp()], generic_sentiment: 'neutral', ctx: ctxWith() }, 'neutral', 'none');
  });

  await t.test('actor order honoured when no target (ally first)', () => {
    expect({ resolvedActors: [ally(), opp()], generic_sentiment: 'negative', ctx: ctxWith() }, 'anti_client', 'opposition');
  });

  await t.test('ctx fallback: neutral actors, ally in mentioned_entities', () => {
    expect({
      resolvedActors: [neut()],
      generic_sentiment: 'negative',
      ctx: ctxWith([E('D. K. Shivakumar', 'ally')]),
    }, 'anti_client', 'opposition');
  });

  await t.test('ctx fallback: neutral actors, opposition in mentioned_entities', () => {
    expect({
      resolvedActors: [neut()],
      generic_sentiment: 'negative',
      ctx: ctxWith([E('R. Ashoka', 'opposition')]),
    }, 'pro_client_indirect', 'client');
  });

  await t.test('civic grievance, nobody named, negative → anti_client (client in power)', () => {
    expect({
      resolvedActors: [], candidateSubjects: [{ text: 'farmers' }],
      generic_sentiment: 'negative', ctx: ctxWith([], 'civic_grievance'),
    }, 'anti_client', 'opposition');
  });

  await t.test('civic improvement, nobody named, positive → pro_client', () => {
    expect({
      resolvedActors: [], candidateSubjects: [{ text: 'farmers' }],
      generic_sentiment: 'positive', ctx: ctxWith([], 'civic_grievance'),
    }, 'pro_client', 'client');
  });

  // THE ONE RULE, as a test. These two are the reason the whole module exists.
  await t.test('NO TONE MIRRORING: general_politics, nothing resolvable, negative → neutral', () => {
    expect({ resolvedActors: [neut()], generic_sentiment: 'negative', ctx: ctxWith([], 'general_politics') }, 'neutral', 'none');
  });

  await t.test('NO TONE MIRRORING: general_politics, nothing resolvable, positive → neutral', () => {
    expect({ resolvedActors: [neut()], generic_sentiment: 'positive', ctx: ctxWith([], 'general_politics') }, 'neutral', 'none');
  });

  await t.test('mode=irrelevant, nothing resolves to a side → unrelated', () => {
    expect({ resolvedActors: [neut()], generic_sentiment: 'negative', ctx: ctxWith([], 'irrelevant') }, 'unrelated', 'none');
  });

  await t.test('mode=irrelevant but resolver found an ally → scored, not discarded', () => {
    expect({ resolvedActors: [ally()], generic_sentiment: 'negative', ctx: ctxWith([], 'irrelevant') }, 'anti_client', 'opposition');
  });

  await t.test('ally named, target tone neutral, raw positive → pro_client', () => {
    expect({ resolvedActors: [ally()], generic_sentiment: 'neutral', raw_sentiment: 'positive', ctx: ctxWith() }, 'pro_client', 'client');
  });

  await t.test('civic grievance, target tone neutral, raw negative → anti_client', () => {
    expect({
      resolvedActors: [], candidateSubjects: ['residents'],
      generic_sentiment: 'neutral', raw_sentiment: 'negative', ctx: ctxWith([], 'civic_grievance'),
    }, 'anti_client', 'opposition');
  });

  await t.test('explicit negative target tone beats positive raw mood (mixed post)', () => {
    expect({ resolvedActors: [ally()], generic_sentiment: 'negative', raw_sentiment: 'positive', ctx: ctxWith() }, 'anti_client', 'opposition');
  });

  await t.test('civic grievance naming nobody, negative → anti_client', () => {
    expect({ resolvedActors: [], candidateSubjects: [], generic_sentiment: 'negative', ctx: ctxWith([], 'civic_grievance') }, 'anti_client', 'opposition');
  });

  await t.test('completely empty input → unrelated', () => {
    expect({ resolvedActors: [], candidateSubjects: [], generic_sentiment: 'negative', ctx: ctxWith() }, 'unrelated', 'none');
  });

  await t.test("'moderate' is treated as the retired name of neutral", () => {
    expect({ resolvedActors: [ally()], generic_sentiment: 'moderate', ctx: ctxWith() }, 'neutral', 'none');
  });
});

/* ═══ B. attack_target field shape ═══════════════════════════════════════════════ */

test('B. attack_target — the praise/attack asymmetry', async (t) => {
  await t.test('praise-of-ally leaves attack_target EMPTY', () => {
    assert.equal(compute(engine, { resolvedActors: [ally()], generic_sentiment: 'positive', ctx: ctxWith() }).attack_target, '');
  });

  await t.test('attack-on-ally names the ally', () => {
    assert.equal(compute(engine, { resolvedActors: [ally()], generic_sentiment: 'negative', ctx: ctxWith() }).attack_target, 'D. K. Shivakumar');
  });

  await t.test('attack-on-opposition names the opposition', () => {
    assert.equal(compute(engine, { resolvedActors: [opp()], generic_sentiment: 'negative', ctx: ctxWith() }).attack_target, 'R. Ashoka');
  });

  // Regression: filling this on praise made cards read "attack on <leader being welcomed>".
  await t.test('praise-of-opposition leaves attack_target EMPTY (praise is not an attack)', () => {
    assert.equal(compute(engine, { resolvedActors: [opp()], generic_sentiment: 'positive', ctx: ctxWith() }).attack_target, '');
  });

  await t.test('scored_entity always names who the verdict is about', () => {
    const got = compute(engine, { resolvedActors: [opp()], generic_sentiment: 'positive', ctx: ctxWith() });
    assert.equal(got.scored_entity, 'R. Ashoka');
    assert.equal(got.scored_side, 'opposition');
  });
});

/* ═══ C. multi-entity posts — sentiment_target breaks the tie ═══════════════════ */

test('C. multi-entity posts resolved via sentiment_target', async (t) => {
  await t.test('THE FAILING SHAPE: opposition speaker, our govt is the target, negative → anti_client', () => {
    expect({
      resolvedActors: [opp('BJP'), ally('D. K. Shivakumar'), neut()],
      resolvedTarget: ally('D. K. Shivakumar'),
      generic_sentiment: 'negative',
      ctx: ctxWith([E('BJP', 'opposition'), E('D. K. Shivakumar', 'ally')]),
    }, 'anti_client', 'opposition');
  });

  await t.test('opposition figure praising our CM (both named) → pro_client', () => {
    expect({
      resolvedActors: [opp(), ally()],
      resolvedTarget: ally(),
      generic_sentiment: 'positive',
      ctx: ctxWith([E('R. Ashoka', 'opposition'), E('D. K. Shivakumar', 'ally')]),
    }, 'pro_client', 'client');
  });

  await t.test('MUST NOT REGRESS: attack on opposition with a passing ally mention → pro_client_indirect', () => {
    expect({
      resolvedActors: [ally(), opp()],
      resolvedTarget: opp(),
      generic_sentiment: 'negative',
      ctx: ctxWith([E('D. K. Shivakumar', 'ally'), E('R. Ashoka', 'opposition')]),
    }, 'pro_client_indirect', 'client');
  });

  await t.test('neutral-aligned target falls back to actor logic', () => {
    expect({
      resolvedActors: [opp()], resolvedTarget: neut(),
      generic_sentiment: 'negative', ctx: ctxWith(),
    }, 'pro_client_indirect', 'client');
  });

  await t.test('unresolvable target (affiliation null) falls back to actor logic', () => {
    expect({
      resolvedActors: [ally()],
      resolvedTarget: { text: 'farmers', canonical: null, affiliation: null },
      generic_sentiment: 'negative', ctx: ctxWith(),
    }, 'anti_client', 'opposition');
  });

  await t.test('target resolves with NO actors at all → still scored', () => {
    expect({ resolvedActors: [], resolvedTarget: ally(), generic_sentiment: 'negative', ctx: ctxWith() }, 'anti_client', 'opposition');
  });

  await t.test('target=opposition, neutral tone → neutral', () => {
    expect({
      resolvedActors: [ally(), opp()], resolvedTarget: opp(),
      generic_sentiment: 'neutral', ctx: ctxWith(),
    }, 'neutral', 'none');
  });

  // Determinism: the actor LIST order must not change the verdict once a target is known.
  await t.test('DETERMINISM: actor order cannot change the verdict when a target is set', () => {
    const base = { resolvedTarget: ally(), generic_sentiment: 'negative', ctx: ctxWith([E('R. Ashoka', 'opposition'), E('D. K. Shivakumar', 'ally')]) };
    const a = compute(engine, { ...base, resolvedActors: [ally(), opp()] });
    const b = compute(engine, { ...base, resolvedActors: [opp(), ally()] });
    assert.equal(a.stance, b.stance);
    assert.equal(a.beneficiary, b.beneficiary);
    assert.equal(a.attack_target, b.attack_target);
  });
});

/* ═══ D. author-is-target correction ════════════════════════════════════════════ */

test('D. author-is-target correction (speaker mistaken for target)', async (t) => {
  await t.test('opposition author, target mis-extracted as itself, ally present → re-pointed', () => {
    expect({
      resolvedActors: [opp()], resolvedTarget: opp(), generic_sentiment: 'negative',
      ctx: ctxAuthor('opposition', [E('R. Ashoka', 'opposition'), E('D. K. Shivakumar', 'ally')]),
    }, 'anti_client', 'opposition');
  });

  await t.test('ally author, target mis-extracted as itself, opposition present → re-pointed', () => {
    expect({
      resolvedActors: [ally()], resolvedTarget: ally(), generic_sentiment: 'negative',
      ctx: ctxAuthor('ally', [E('D. K. Shivakumar', 'ally'), E('R. Ashoka', 'opposition')]),
    }, 'pro_client_indirect', 'client');
  });

  await t.test('SAFETY: opposition author attacking another opposition party, NO ally present → untouched', () => {
    expect({
      resolvedActors: [opp()], resolvedTarget: opp(), generic_sentiment: 'negative',
      ctx: ctxAuthor('opposition', [E('R. Ashoka', 'opposition')]),
    }, 'pro_client_indirect', 'client');
  });

  await t.test('own party as target, negative, no other camp named → neutral (attacking an unplaced actor)', () => {
    const bjp = { text: 'BJP', key: 'bjp', canonical: 'Bharatiya Janata Party', affiliation: 'opposition', confidence: 0.9 };
    expect({
      resolvedActors: [bjp], resolvedTarget: bjp, generic_sentiment: 'negative',
      ctx: { ...ctxAuthor('opposition', [E('Bharatiya Janata Party', 'opposition')]), author_party: 'bjp' },
    }, 'neutral', 'none');
  });

  await t.test('own party as the only actor (target unplaced), negative → neutral', () => {
    const bjp = { text: 'BJP', key: 'bjp', canonical: 'Bharatiya Janata Party', affiliation: 'opposition', confidence: 0.9 };
    expect({
      resolvedActors: [bjp],
      resolvedTarget: { text: 'Chief Election Commissioner', key: null, canonical: null, affiliation: null, confidence: 0.25 },
      generic_sentiment: 'negative',
      ctx: { ...ctxAuthor('opposition', [E('Bharatiya Janata Party', 'opposition')]), author_party: 'bjp' },
    }, 'neutral', 'none');
  });

  await t.test('citizen attacking BJP (no author party) is still pro-client', () => {
    expect({
      resolvedActors: [{ text: 'BJP', key: 'bjp', canonical: 'Bharatiya Janata Party', affiliation: 'opposition', confidence: 0.9 }],
      generic_sentiment: 'negative',
      ctx: ctxAuthor(null, [E('Bharatiya Janata Party', 'opposition')]),
    }, 'pro_client_indirect', 'client');
  });

  await t.test('SAFETY: target already correct (cross-camp) → correction does not fire', () => {
    expect({
      resolvedActors: [opp(), ally()], resolvedTarget: ally(), generic_sentiment: 'negative',
      ctx: ctxAuthor('opposition', [E('R. Ashoka', 'opposition'), E('D. K. Shivakumar', 'ally')]),
    }, 'anti_client', 'opposition');
  });

  await t.test('SAFETY: positive tone is never re-pointed', () => {
    expect({
      resolvedActors: [opp()], resolvedTarget: opp(), generic_sentiment: 'positive',
      ctx: ctxAuthor('opposition', [E('R. Ashoka', 'opposition'), E('D. K. Shivakumar', 'ally')]),
    }, 'anti_client_indirect', 'opposition');
  });

  await t.test('SAFETY: unknown author (null alignment) → correction never fires', () => {
    expect({
      resolvedActors: [opp()], resolvedTarget: opp(), generic_sentiment: 'negative',
      ctx: ctxAuthor(null, [E('R. Ashoka', 'opposition'), E('D. K. Shivakumar', 'ally')]),
    }, 'pro_client_indirect', 'client');
  });
});

/* ═══ E. cross-camp prior ═══════════════════════════════════════════════════════ */

test('E. cross-camp prior (an opponent addressing our side is not endorsing it)', async (t) => {
  await t.test('opposition author + ally target + mislabelled positive → downgraded to neutral', () => {
    const got = expect({
      resolvedActors: [opp(), ally()], resolvedTarget: ally(), generic_sentiment: 'positive',
      ctx: ctxAuthor('opposition', [E('R. Ashoka', 'opposition'), E('D. K. Shivakumar', 'ally')]),
    }, 'neutral', 'none');
    // It must be visible WHY, so a reviewer is not guessing.
    assert.match(got.rationale, /cross-camp prior applied/);
  });

  await t.test('ally author + opposition target + positive → downgraded (symmetric)', () => {
    expect({
      resolvedActors: [ally(), opp()], resolvedTarget: opp(), generic_sentiment: 'positive',
      ctx: ctxAuthor('ally', [E('D. K. Shivakumar', 'ally'), E('R. Ashoka', 'opposition')]),
    }, 'neutral', 'none');
  });

  await t.test('SAFETY: ally author praising ally → genuine praise NOT downgraded', () => {
    expect({
      resolvedActors: [ally()], resolvedTarget: ally(), generic_sentiment: 'positive',
      ctx: ctxAuthor('ally', [E('D. K. Shivakumar', 'ally')]),
    }, 'pro_client', 'client');
  });

  await t.test('SAFETY: opposition author praising own side → NOT downgraded', () => {
    expect({
      resolvedActors: [opp()], resolvedTarget: opp(), generic_sentiment: 'positive',
      ctx: ctxAuthor('opposition', [E('R. Ashoka', 'opposition')]),
    }, 'anti_client_indirect', 'opposition');
  });

  await t.test('SAFETY: unknown author + positive about ally → stays pro_client', () => {
    expect({
      resolvedActors: [ally()], resolvedTarget: ally(), generic_sentiment: 'positive',
      ctx: ctxAuthor(null, [E('D. K. Shivakumar', 'ally')]),
    }, 'pro_client', 'client');
  });

  await t.test('SAFETY: does not fire on negative tone (author correction owns that)', () => {
    expect({
      resolvedActors: [opp(), ally()], resolvedTarget: ally(), generic_sentiment: 'negative',
      ctx: ctxAuthor('opposition', [E('R. Ashoka', 'opposition'), E('D. K. Shivakumar', 'ally')]),
    }, 'anti_client', 'opposition');
  });
});

/* ═══ F. roster-driven alignment (replaces the clone's hardcoded config assertions) ═══ */

test('F. alignment comes from the roster, not from the caller', async (t) => {
  await t.test('actor carrying only a roster KEY (no affiliation) still resolves to ally', () => {
    expect({
      resolvedActors: [{ text: 'DKS', key: 'dk-shivakumar', canonical: 'D. K. Shivakumar', affiliation: null }],
      generic_sentiment: 'negative', ctx: ctxWith(),
    }, 'anti_client', 'opposition');
  });

  await t.test('target carrying only a roster KEY (no affiliation) still resolves to opposition', () => {
    expect({
      resolvedActors: [],
      resolvedTarget: { text: 'BJP', key: 'bjp', canonical: 'Bharatiya Janata Party', affiliation: null },
      generic_sentiment: 'negative', ctx: ctxWith(),
    }, 'pro_client_indirect', 'client');
  });

  await t.test('actor resolvable by CANONICAL NAME alone (no key, no affiliation)', () => {
    expect({
      resolvedActors: [{ text: 'whatever', canonical: 'Bharatiya Janata Party', affiliation: null }],
      generic_sentiment: 'negative', ctx: ctxWith(),
    }, 'pro_client_indirect', 'client');
  });

  await t.test('an entity NOT on the roster scores nothing — no tone mirroring', () => {
    expect({
      resolvedActors: [{ text: 'Some Unknown Person', canonical: 'Some Unknown Person', affiliation: null }],
      generic_sentiment: 'negative', ctx: ctxWith([], 'general_politics'),
    }, 'neutral', 'none');
  });

  await t.test('institutions are neutral: attacking the police is neither pro nor anti', () => {
    expect({
      resolvedActors: [{ text: 'Karnataka Police', key: 'ka-police', affiliation: null }],
      resolvedTarget: { text: 'Karnataka Police', key: 'ka-police', affiliation: null },
      generic_sentiment: 'negative', ctx: ctxWith([], 'general_politics'),
    }, 'neutral', 'none');
  });
});

/* ═══ G. the engine is mandatory ════════════════════════════════════════════════ */

test('G. compute() refuses to run without a roster', () => {
  // A default roster here would score every tenant's posts against one set of camps and the
  // output would look entirely normal. It must be fatal.
  assert.throws(
    () => compute(null, { resolvedActors: [ally()], generic_sentiment: 'negative', ctx: ctxWith() }),
    /without a tenant engine/,
  );
});
