/**
 * politicalContextService — Stage 3, roster-backed.
 *
 * These cases exist because Stage 3 decides `mode`, and `mode` is the one field that can
 * route a post past the stance matrix entirely (stanceEngine branches on 'civic_grievance'
 * and 'irrelevant'). A wrong mode does not produce a malformed verdict; it produces a
 * confident, well-formed, inverted one.
 *
 * Built on the two-tenant fixture rather than the files in rosters/, so editing a real
 * tenant's roster cannot turn these red.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { buildEngine } = require('../../src/services/stance/engineBuilder');
const { compute } = require('../../src/services/stance/stanceEngine');
const {
  buildPoliticalContext, containsCivicSignal, containsAppealSignal,
} = require('../../src/services/politicalContextService');
const { KARNATAKA_INC, KARNATAKA_BJP } = require('./fixtures/rosters');

const inPower = buildEngine(KARNATAKA_INC);    // INC client, governs
const outOfPower = buildEngine(KARNATAKA_BJP); // BJP client, opposition bench

const ctxFor = (engine, text, opts = {}) => buildPoliticalContext(text, { engine, ...opts });

test('a civic TOPIC word is not a civic COMPLAINT', async (t) => {
  await t.test('an attack that merely names a civic topic is not civic_grievance', () => {
    // 'farmer' is a civic token. The post is an attack on a party, not a request for help.
    const c = ctxFor(outOfPower, 'BJP has done nothing for farmers');
    assert.ok(containsCivicSignal('bjp has done nothing for farmers'),
      'precondition: the civic lexicon really does fire on this text');
    assert.notEqual(c.mode, 'civic_grievance');
    assert.equal(c.mode, 'about_client');
  });

  await t.test('and so it still scores as an attack, not as a civic grievance', () => {
    // The regression this guards: civic_grievance would route to civicVerdict, which blames
    // whoever holds office — returning pro_client_indirect for an out-of-power client. The
    // verdict would be confident, well-formed and backwards.
    const c = ctxFor(outOfPower, 'BJP has done nothing for farmers');
    const v = compute(outOfPower, {
      resolvedActors: [{ key: 'bjp', canonical: 'Bharatiya Janata Party' }],
      resolvedTarget: { key: 'bjp', canonical: 'Bharatiya Janata Party' },
      candidateSubjects: [], generic_sentiment: 'negative', ctx: c,
    });
    assert.equal(v.stance, 'anti_client');
  });

  await t.test('an explicit appeal DOES make it a civic grievance', () => {
    const c = ctxFor(outOfPower, 'Ashoka sir please help, no water supply for three days');
    assert.ok(containsAppealSignal('ashoka sir please help, no water supply for three days'));
    assert.equal(c.mode, 'civic_grievance');
    assert.equal(c.has_civic_appeal, true);
  });

  await t.test('a complaint naming nobody is a civic grievance without needing an appeal', () => {
    const c = ctxFor(outOfPower, 'no water supply for three days');
    assert.equal(c.mode, 'civic_grievance');
    assert.equal(c.mentioned_entities.length, 0);
  });
});

test('a constituent service request is neutral, not an attack', async (t) => {
  /**
   * analysisService elevates anti_client to risk_level HIGH with a score floor of 75, so
   * getting this wrong does not just mislabel a post - it raises a high-risk alert for every
   * voter who asks their own leader to fix a pipe.
   */
  const askOwnSide = (engine, allyKey, allyName) => {
    const c = ctxFor(engine, `${allyName} sir please help, no water supply for three days`);
    return compute(engine, {
      resolvedActors: [{ key: allyKey, canonical: allyName }],
      resolvedTarget: { key: allyKey, canonical: allyName },
      candidateSubjects: [], generic_sentiment: 'negative', ctx: c,
    });
  };

  await t.test('asking OUR side for help is neutral for an out-of-power client', () => {
    const v = askOwnSide(outOfPower, 'r-ashoka', 'Ashoka');
    assert.equal(v.stance, 'neutral');
    assert.match(v.rationale, /constituent service request/);
  });

  await t.test('and neutral for an in-power client too - power does not change the ask', () => {
    const v = askOwnSide(inPower, 'dk-shivakumar', 'DKS');
    assert.equal(v.stance, 'neutral');
  });

  await t.test('THE ONE RULE: the tone stays negative while the client stance is neutral', () => {
    const c = ctxFor(outOfPower, 'Ashoka sir please help, no water supply for three days');
    const v = compute(outOfPower, {
      resolvedActors: [{ key: 'r-ashoka', canonical: 'Ashoka' }],
      resolvedTarget: { key: 'r-ashoka', canonical: 'Ashoka' },
      candidateSubjects: [], generic_sentiment: 'negative', ctx: c,
    });
    assert.equal(v.stance, 'neutral', 'client stance: neutral');
    // generic_sentiment is the caller's input and is never rewritten by the engine.
    assert.equal(c.has_civic_signal, true);
  });

  await t.test('an angry post about our side with NO appeal still scores anti_client', () => {
    const c = ctxFor(outOfPower, 'Ashoka has failed the farmers completely');
    assert.notEqual(c.mode, 'civic_grievance', 'no appeal token, so not a service request');
    const v = compute(outOfPower, {
      resolvedActors: [{ key: 'r-ashoka', canonical: 'Ashoka' }],
      resolvedTarget: { key: 'r-ashoka', canonical: 'Ashoka' },
      candidateSubjects: [], generic_sentiment: 'negative', ctx: c,
    });
    assert.equal(v.stance, 'anti_client');
  });

  await t.test('an appeal aimed at the OPPOSITION is not a service request to us', () => {
    // A voter begging the ruling rival for help is bad news for the rival.
    const c = ctxFor(outOfPower, 'DKS sir please help, no water supply for three days');
    const v = compute(outOfPower, {
      resolvedActors: [{ key: 'dk-shivakumar', canonical: 'D. K. Shivakumar' }],
      resolvedTarget: { key: 'dk-shivakumar', canonical: 'D. K. Shivakumar' },
      candidateSubjects: [], generic_sentiment: 'negative', ctx: c,
    });
    assert.equal(v.stance, 'pro_client_indirect');
  });
});

test('a monitored target outranks raw priority as primary_target', () => {
  /**
   * In this tenant the client's own leader sits at the OPPOSITION_LEADER rung (70) while the
   * rival Chief Minister sits at 100. Reporting the rival as the subject of a post that names
   * both would also contradict `mode`, which the Stage 4 prompt prints on the same line.
   */
  const c = ctxFor(outOfPower, 'DKS and Ashoka clashed in the assembly today');
  const keys = c.mentioned_entities.map((e) => e.key);
  assert.ok(keys.includes('dk-shivakumar') && keys.includes('r-ashoka'), 'both were detected');

  assert.equal(c.primary_target, 'r-ashoka', 'the monitored target wins');
  assert.equal(c.primary_target_alignment, 'ally');
  assert.equal(c.mode, 'about_client');
  assert.equal(c.mentioned_entities[0].key, 'dk-shivakumar',
    'mentioned_entities stays priority-ordered — only primary_target prefers the target');
});

test('the author is read from the roster handle index', async (t) => {
  await t.test('a rostered author supplies author_alignment and author_party', () => {
    const c = ctxFor(inPower, 'great work on the new metro line', { authorHandle: '@DKShivakumar' });
    assert.equal(c.author_entity, 'dk-shivakumar');
    assert.equal(c.author_alignment, 'ally');
    assert.equal(c.author_party, 'inc');
  });

  await t.test('the SAME handle is the opposition in the other tenant', () => {
    const c = ctxFor(outOfPower, 'great work on the new metro line', { authorHandle: '@DKShivakumar' });
    assert.equal(c.author_alignment, 'opposition');
  });

  await t.test('an unrostered author leaves them null, so author rules cannot fire', () => {
    const c = ctxFor(inPower, 'great work on the new metro line', { authorHandle: '@some_citizen' });
    assert.equal(c.author_entity, null);
    assert.equal(c.author_alignment, null);
    assert.equal(c.author_party, null);
  });
});

test('Stage 3 falls back when no usable engine is supplied', async (t) => {
  await t.test('no engine at all → the legacy alias-array context', () => {
    const c = buildPoliticalContext('no water supply for three days', { tenantContext: {} });
    assert.equal(c.roster_backed, false);
    assert.equal(c.mode, 'civic_grievance');
  });

  await t.test('an EMPTY roster also falls back rather than matching nothing', () => {
    // A tenant mid-onboarding has no roster. Scoring against an empty one would silently
    // mark every post irrelevant, which is worse than the coarse legacy read.
    const empty = buildEngine({ tenantId: 't', config: KARNATAKA_INC.config, entities: [] });
    const c = buildPoliticalContext('DKS did well', { engine: empty, tenantContext: {} });
    assert.equal(c.roster_backed, false);
  });

  await t.test('a populated roster is used and says so', () => {
    const c = ctxFor(inPower, 'DKS did well');
    assert.equal(c.roster_backed, true);
    assert.ok(c.roster_entities > 0);
  });
});

test('mentioned_entities carries real roster keys, not synthetic buckets', () => {
  /**
   * entityResolver's highest-confidence route (0.9) matches a candidate against
   * ctx.mentioned_entities by `key` or `canonical`. The legacy builder emitted the literal
   * strings 'client' / 'party' / 'opposition', which that lookup can never match against a
   * roster key, so the pre-scan path was dead for every tenant.
   */
  const c = ctxFor(inPower, 'DKS and Ashoka met today');
  for (const e of c.mentioned_entities) {
    assert.ok(inPower.entities[e.key], `${e.key} is a real roster key`);
    assert.equal(e.canonical, inPower.entities[e.key].canonical);
    assert.ok(['ally', 'opposition', 'neutral'].includes(e.alignment));
  }
  assert.ok(c.mentioned_entities.some((e) => e.key === 'dk-shivakumar'));
});

test('a government reference is FOUND in running text, not anchor-tested', async (t) => {
  /**
   * `engine.genericGovernmentRx` is anchored ^…$ because entityResolver uses it to ask "is
   * this ONE CANDIDATE the government?". Stage 3 needs the opposite operation — search a
   * whole post — and an earlier version of this file called the anchored regex on the full
   * text, so the signal was false for every real sentence and silently dead.
   */
  await t.test('the anchored regex really is unusable on a whole sentence', () => {
    assert.equal(inPower.genericGovernmentRx.test('the state government'), true);
    assert.equal(inPower.genericGovernmentRx.test('the state government has failed'), false,
      'anchored: this is exactly why a separate search regex is needed');
  });

  await t.test('Stage 3 finds it and reports what matched', () => {
    const c = ctxFor(inPower, 'the state government has failed completely');
    assert.equal(c.has_generic_government, true);
    assert.equal(typeof c.generic_government_match, 'string');
    assert.ok(c.generic_government_match.length > 0);
  });

  await t.test('whatever it reports is re-accepted by the anchored resolver regex', () => {
    // The handoff: Stage 3 finds the phrase, the resolver re-tests it. If these two
    // disagreed, Stage 3 would hand over a phrase the resolver then throws away.
    for (const text of ['the state government has failed', 'this govt is useless']) {
      const c = ctxFor(inPower, text);
      assert.ok(inPower.genericGovernmentRx.test(c.generic_government_match),
        `resolver must accept ${JSON.stringify(c.generic_government_match)}`);
    }
  });

  await t.test('it does not fire on ordinary prose', () => {
    for (const text of ['the administration of the exam was poor', 'governance training programme']) {
      assert.equal(ctxFor(inPower, text).has_generic_government, false, text);
    }
  });
});

test('Telugu government references are recognised', async (t) => {
  /**
   * The clone served Karnataka, so its government patterns covered Kannada and Hindi only.
   * Both live state tenants are Telugu-speaking: without Telugu, "ఈ ప్రభుత్వం విఫలమైంది"
   * resolved to nothing and scored `unrelated` instead of implicating whoever governs.
   */
  const telugu = buildEngine({
    tenantId: 'te',
    config: { ...KARNATAKA_BJP.config, state: 'Telangana', state_name_native: 'తెలంగాణ' },
    entities: KARNATAKA_BJP.entities,
  });

  await t.test('ప్రభుత్వం / సర్కార్ are found', () => {
    for (const text of ['ఈ ప్రభుత్వం విఫలమైంది', 'ప్రభుత్వంపై తీవ్ర విమర్శలు', 'సర్కార్ నిర్లక్ష్యం']) {
      assert.ok(telugu.findGovernmentMention(text), text);
    }
  });

  await t.test('and the other scripts still work', () => {
    assert.ok(telugu.findGovernmentMention('यह सरकार विफल है'), 'Hindi');
    assert.ok(telugu.findGovernmentMention('ಈ ಸರ್ಕಾರ ವಿಫಲವಾಗಿದೆ'), 'Kannada');
    assert.ok(telugu.findGovernmentMention('this govt is useless'), 'Latin');
  });

  await t.test('a Telugu hit is accepted by the anchored resolver regex', () => {
    const m = telugu.findGovernmentMention('ఈ ప్రభుత్వం విఫలమైంది');
    assert.ok(telugu.genericGovernmentRx.test(m), `resolver must accept ${JSON.stringify(m)}`);
  });
});
