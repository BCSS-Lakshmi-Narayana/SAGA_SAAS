/**
 * THE ACCEPTANCE TEST for the whole port.
 *
 * Replaces section F of the clone's suite, which asserted "BJP is opposition" against the
 * clone's own config files. That question no longer has a single answer — it is per tenant —
 * so asserting it would be asserting the bug.
 *
 * What is asserted instead is stronger: the SAME TEXT, through the SAME CODE, must produce
 * OPPOSITE verdicts under two rosters, and the rosters differ ONLY in `alignment` and the
 * party-code sets (tests/stance/fixtures/rosters.js proves the aliases are identical).
 *
 * If any of these fail, something in the pipeline is still reading a global roster, and the
 * port is not done — a unit test passing tells you nothing about that.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildEngine } = require('../../src/services/stance/engineBuilder');
const { analyze } = require('../../src/services/stance/stancePipeline');
const { compute } = require('../../src/services/stance/stanceEngine');
const { getGrievanceStance } = require('../../src/services/stance/labels');
const { KARNATAKA_INC, KARNATAKA_BJP } = require('./fixtures/rosters');

const inc = buildEngine(KARNATAKA_INC);
const bjp = buildEngine(KARNATAKA_BJP);

/** The Stage 2/3 output for one post, identical for both tenants. */
const post = ({ actors = [], target = null, targetTone = 'neutral', generic = 'neutral', mentioned = [], mode = 'about_target', author = null, confidence = 0.8 }) => ({
  stage3: {
    candidate_actors: actors.map((text) => ({ text })),
    sentiment_target: target,
    target_tone: targetTone,
    generic_sentiment: generic,
    confidence,
  },
  ctx: { mode, mentioned_entities: mentioned, author_alignment: author },
});

test('1. identical text, opposite rosters, opposite verdicts', async (t) => {
  await t.test('"DK Shivakumar has failed Karnataka" — anti for INC, pro-indirect for BJP', () => {
    const { stage3, ctx } = post({ actors: ['DK Shivakumar'], target: 'DK Shivakumar', targetTone: 'negative', generic: 'negative' });

    const a = analyze(inc, stage3, ctx);
    const b = analyze(bjp, stage3, ctx);

    assert.equal(a.stance, 'anti_client');
    assert.equal(a.beneficiary, 'opposition');
    assert.equal(a.client_sentiment, 'negative');

    assert.equal(b.stance, 'pro_client_indirect');
    assert.equal(b.beneficiary, 'client');
    assert.equal(b.client_sentiment, 'positive');

    // The display label flips with it, from the same stored field.
    assert.equal(getGrievanceStance({ analysis: a }).label, 'opposing');
    assert.equal(getGrievanceStance({ analysis: b }).label, 'supportive');
  });

  await t.test('"Congress govt delivered Gruha Lakshmi" — pro for INC, anti-indirect for BJP', () => {
    const { stage3, ctx } = post({ actors: ['Congress'], target: 'Congress', targetTone: 'positive', generic: 'positive' });
    assert.equal(analyze(inc, stage3, ctx).stance, 'pro_client');
    assert.equal(analyze(bjp, stage3, ctx).stance, 'anti_client_indirect');
  });

  await t.test('"R. Ashoka exposed in scam" — pro-indirect for INC, anti for BJP', () => {
    const { stage3, ctx } = post({ actors: ['R. Ashoka'], target: 'R. Ashoka', targetTone: 'negative', generic: 'negative' });
    assert.equal(analyze(inc, stage3, ctx).stance, 'pro_client_indirect');
    assert.equal(analyze(bjp, stage3, ctx).stance, 'anti_client');
  });

  await t.test('THE ONE RULE: generic_sentiment is IDENTICAL while client_sentiment inverts', () => {
    const { stage3, ctx } = post({ actors: ['BJP'], target: 'BJP', targetTone: 'negative', generic: 'negative' });
    const a = analyze(inc, stage3, ctx);
    const b = analyze(bjp, stage3, ctx);

    // The text's own tone does not depend on who is reading it.
    assert.equal(a.generic_sentiment, 'negative');
    assert.equal(b.generic_sentiment, 'negative');
    // Its effect on the client does.
    assert.equal(a.client_sentiment, 'positive');
    assert.equal(b.client_sentiment, 'negative');
  });
});

test('2. civic grievances follow who holds office, not who the client is', async (t) => {
  // INC governs (client_in_power: true) → a potholes complaint blames the client.
  // BJP does not (client_in_power: false) → the same complaint blames the party in office,
  // which is the opposition from the BJP tenant's point of view, so it HELPS the client.
  await t.test('unnamed civic complaint: bad news for the party in office', () => {
    const { stage3, ctx } = post({ mode: 'civic_grievance', targetTone: 'negative', generic: 'negative' });
    const a = analyze(inc, stage3, ctx);
    const b = analyze(bjp, stage3, ctx);

    assert.equal(a.stance, 'anti_client', 'INC is in office — a complaint hurts them');
    assert.equal(b.stance, 'pro_client_indirect', 'BJP is not — the same complaint hurts the incumbent');
  });

  await t.test('unnamed civic improvement: good news for the party in office', () => {
    const { stage3, ctx } = post({ mode: 'civic_grievance', targetTone: 'positive', generic: 'positive' });
    assert.equal(analyze(inc, stage3, ctx).stance, 'pro_client');
    assert.equal(analyze(bjp, stage3, ctx).stance, 'anti_client_indirect');
  });
});

test('3. "the government" resolves per tenant', async (t) => {
  await t.test('generic government reference is ally for the incumbent, opposition otherwise', () => {
    const { stage3, ctx } = post({ actors: ['the state government'], target: 'the state government', targetTone: 'negative', generic: 'negative' });
    const a = analyze(inc, stage3, ctx);
    const b = analyze(bjp, stage3, ctx);
    assert.equal(a.stance, 'anti_client');
    assert.equal(b.stance, 'pro_client_indirect');
  });

  await t.test('the regex names each tenant\'s own state and rejects the centre', () => {
    for (const e of [inc, bjp]) {
      assert.equal(e.genericGovernmentRx.test('Karnataka government'), true);
      assert.equal(e.genericGovernmentRx.test('the state govt'), true);
      // Union references are a different actor; scoring them as the client inverts verdicts.
      assert.equal(e.genericGovernmentRx.test('the central government'), false);
      assert.equal(e.genericGovernmentRx.test('union government'), false);
    }
  });

  await t.test('a Maharashtra tenant\'s "the government" is Maharashtra\'s, with no special case', () => {
    // The clone needed a hardcoded `ctx.vertical === 'mh'` branch for this, which fails open.
    // Tenancy makes it structural: a different tenant, a different state, a different regex.
    const mh = buildEngine({
      tenantId: 't-mh',
      config: { ...KARNATAKA_INC.config, state: 'Maharashtra', state_name_native: 'महाराष्ट्र' },
      entities: KARNATAKA_INC.entities,
    });
    assert.equal(mh.genericGovernmentRx.test('Maharashtra government'), true);
    assert.equal(mh.genericGovernmentRx.test('Karnataka government'), false);
    assert.equal(inc.genericGovernmentRx.test('Maharashtra government'), false);
  });
});

test('4. neutral institutions stay neutral for BOTH tenants', () => {
  // The one alignment that must NOT flip. If attacking the police became pro-client for
  // somebody, the roster has been built wrong.
  const { stage3, ctx } = post({ actors: ['Karnataka Police'], target: 'Karnataka Police', targetTone: 'negative', generic: 'negative', mode: 'general_politics' });
  assert.equal(analyze(inc, stage3, ctx).stance, 'neutral');
  assert.equal(analyze(bjp, stage3, ctx).stance, 'neutral');
});

test('5. targets, aliases and party codes are per tenant', async (t) => {
  await t.test('the primary target differs', () => {
    assert.equal(inc.primaryTargetKey, 'dk-shivakumar');
    assert.equal(bjp.primaryTargetKey, 'r-ashoka');
  });

  await t.test('the SAME alias resolves to the SAME person with OPPOSITE alignment', () => {
    const [m] = inc.aliasMatches('ಡಿಕೆ ಶಿವಕುಮಾರ್ ಹೇಳಿಕೆ');
    const [n] = bjp.aliasMatches('ಡಿಕೆ ಶಿವಕುಮಾರ್ ಹೇಳಿಕೆ');
    assert.equal(m.entityKeys[0], 'dk-shivakumar');
    assert.equal(n.entityKeys[0], 'dk-shivakumar');
    assert.equal(inc.entities['dk-shivakumar'].alignment, 'ally');
    assert.equal(bjp.entities['dk-shivakumar'].alignment, 'opposition');
  });

  await t.test('party codes invert', () => {
    assert.equal(inc.sideForParty('INC'), 'ally');
    assert.equal(bjp.sideForParty('INC'), 'opposition');
    assert.equal(inc.sideForParty('BJP'), 'opposition');
    assert.equal(bjp.sideForParty('BJP'), 'ally');
  });

  await t.test('independents follow each tenant\'s own alliance pattern', () => {
    assert.equal(inc.sideForParty('IND', 'INDIA'), 'ally');
    assert.equal(inc.sideForParty('IND', 'NDA'), 'opposition');
    assert.equal(bjp.sideForParty('IND', 'NDA'), 'ally');
    assert.equal(bjp.sideForParty('IND', 'INDIA'), 'opposition');
  });

  await t.test('JDS is opposition for BOTH — not everything inverts', () => {
    assert.equal(inc.entities['hd-kumaraswamy'].alignment, 'opposition');
    assert.equal(bjp.entities['hd-kumaraswamy'].alignment, 'opposition');
  });
});

test('6. no cross-tenant state: engines never share a mutable structure', async (t) => {
  await t.test('alias indexes are separate objects', () => {
    assert.notEqual(inc.aliasCandidates, bjp.aliasCandidates);
    assert.notEqual(inc.entities, bjp.entities);
  });

  await t.test('mutating one engine cannot affect the other', () => {
    const before = bjp.entities['dk-shivakumar'].alignment;
    inc.entities['dk-shivakumar'].alignment = 'tampered';
    assert.equal(bjp.entities['dk-shivakumar'].alignment, before);
    inc.entities['dk-shivakumar'].alignment = 'ally'; // restore
  });

  await t.test('the two engines rebuild identically from the same fixture (determinism)', () => {
    const a1 = buildEngine(KARNATAKA_INC);
    const a2 = buildEngine(KARNATAKA_INC);
    assert.deepEqual(a1.stats, a2.stats);
    assert.deepEqual(Object.keys(a1.aliasCandidates).sort(), Object.keys(a2.aliasCandidates).sort());
  });
});

test('7. a post naming BOTH camps is deterministic under each roster', () => {
  // The non-determinism `sentiment_target` exists to kill: .find() over the actor list
  // would pick whichever camp the extractor happened to list first.
  const mentioned = [{ canonical: 'R. Ashoka', alignment: 'opposition' }, { canonical: 'D. K. Shivakumar', alignment: 'ally' }];
  for (const [name, engine] of [['INC', inc], ['BJP', bjp]]) {
    const one = compute(engine, {
      resolvedActors: [{ text: 'R. Ashoka', canonical: 'R. Ashoka' }, { text: 'D. K. Shivakumar', canonical: 'D. K. Shivakumar' }],
      resolvedTarget: { text: 'D. K. Shivakumar', canonical: 'D. K. Shivakumar' },
      generic_sentiment: 'negative',
      ctx: { mode: 'about_target', mentioned_entities: mentioned },
    });
    const two = compute(engine, {
      resolvedActors: [{ text: 'D. K. Shivakumar', canonical: 'D. K. Shivakumar' }, { text: 'R. Ashoka', canonical: 'R. Ashoka' }],
      resolvedTarget: { text: 'D. K. Shivakumar', canonical: 'D. K. Shivakumar' },
      generic_sentiment: 'negative',
      ctx: { mode: 'about_target', mentioned_entities: mentioned },
    });
    assert.equal(one.stance, two.stance, `${name}: actor order changed the verdict`);
  }
});
