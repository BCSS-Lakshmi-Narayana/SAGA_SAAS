/**
 * Client-context fixes from the JSP live review (18 Dec 2026). Each case is a real
 * mislabelling, re-expressed against the fixture roster so it holds for any tenant.
 *
 *   A. an explicit neutral tone toward the target is never turned negative (either camp)
 *   B. a handle curated as an '@alias' identifies the author
 *   C. a short alias seen only inside a longer name is not a separate mention
 *   D. zero-width joiners do not break Indic alias matches
 *   E. birthday greetings are ceremonial courtesy
 *   F. the default prompt carries the speaker / sympathy / civic-tag / courtesy rules
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { buildEngine } = require('../../src/services/stance/engineBuilder');
const { compute } = require('../../src/services/stance/stanceEngine');
const { analyze } = require('../../src/services/stance/stancePipeline');
const { findAliasMatches, buildAliasIndex } = require('../../src/services/stance/aliasIndex');
const { buildPoliticalContext } = require('../../src/services/politicalContextService');
const { DEFAULT_SENTIMENT_TEMPLATE } = require('../../src/services/promptTemplateService');
const { KARNATAKA_INC } = require('./fixtures/rosters');

const engine = buildEngine(KARNATAKA_INC);
const ally = (n = 'D. K. Shivakumar') => ({ text: n, canonical: n, affiliation: 'ally', confidence: 0.9 });
const opp = (n = 'R. Ashoka') => ({ text: n, canonical: n, affiliation: 'opposition', confidence: 0.9 });
const ctx = (ents = []) => ({ mode: 'about_target', mentioned_entities: ents });

test('A. an explicit neutral tone is never turned negative', async (t) => {
  await t.test('A1 civic complaint tagging our leader (model: neutral toward him) → neutral, not anti_client', () => {
    const got = compute(engine, {
      resolvedActors: [ally()], resolvedTarget: ally(),
      generic_sentiment: 'neutral', raw_sentiment: 'negative', tone_explicit: true, ctx: ctx(),
    });
    assert.equal(got.stance, 'neutral', got.rationale);
  });

  await t.test('A2 same post via the actor fallback (no usable target) → neutral', () => {
    const got = compute(engine, {
      resolvedActors: [ally()], generic_sentiment: 'neutral', raw_sentiment: 'negative', tone_explicit: true, ctx: ctx(),
    });
    assert.equal(got.stance, 'neutral', got.rationale);
  });

  await t.test('A3 no tone extracted at all → the raw tone still decides (unchanged)', () => {
    const got = compute(engine, {
      resolvedActors: [ally()], resolvedTarget: ally(),
      generic_sentiment: 'neutral', raw_sentiment: 'negative', tone_explicit: false, ctx: ctx(),
    });
    assert.equal(got.stance, 'anti_client');
  });

  await t.test('A4 explicit neutral + positive post about our leader → still pro_client (praise fallback kept)', () => {
    const got = compute(engine, {
      resolvedActors: [ally()], resolvedTarget: ally(),
      generic_sentiment: 'neutral', raw_sentiment: 'positive', tone_explicit: true, ctx: ctx(),
    });
    assert.equal(got.stance, 'pro_client');
  });

  await t.test('A5 explicit neutral + negative post about the opposition → neutral too (a leader\'s own demand is not an attack on him)', () => {
    const got = compute(engine, {
      resolvedActors: [opp()], resolvedTarget: opp(),
      generic_sentiment: 'neutral', raw_sentiment: 'negative', tone_explicit: true, ctx: ctx(),
    });
    assert.equal(got.stance, 'neutral');
  });

  await t.test('A6 an explicit NEGATIVE tone toward our side is still anti_client', () => {
    const got = compute(engine, {
      resolvedActors: [ally()], resolvedTarget: ally(),
      generic_sentiment: 'negative', raw_sentiment: 'negative', tone_explicit: true, ctx: ctx(),
    });
    assert.equal(got.stance, 'anti_client');
  });

  await t.test('A7 the pipeline passes tone_explicit from target_tone', () => {
    const run = (target_tone) => analyze(engine, {
      candidate_actors: [{ text: 'DK Shivakumar' }], sentiment_target: 'DK Shivakumar',
      target_tone, generic_sentiment: 'negative', confidence: 0.9,
    }, ctx([{ key: 'dk-shivakumar', canonical: 'D. K. Shivakumar', alignment: 'ally' }]));
    assert.equal(run('neutral').stance, 'neutral');
    assert.equal(run(undefined).stance, 'anti_client');
  });
});

test('B. an @alias identifies the author', () => {
  const roster = {
    ...KARNATAKA_INC,
    entities: KARNATAKA_INC.entities.map((e) => (e.key === 'r-ashoka'
      ? { ...e, handles: [], aliases: [...e.aliases, '@AshokaOfficial'] } : e)),
  };
  const eng = buildEngine(roster);
  assert.equal(eng.entityForHandle('ashokaofficial')?.key, 'r-ashoka');
  assert.equal(eng.entityForHandle('@AshokaOfficial')?.key, 'r-ashoka');
  // A curated `handles` entry still works, and a plain-word alias is not a handle.
  assert.equal(eng.entityForHandle('@DKShivakumar')?.key, 'dk-shivakumar');
  assert.equal(eng.entityForHandle('Ashoka'), null);
});

test('C. a short alias inside a longer name is not a separate mention', async (t) => {
  const { aliasCandidates } = buildAliasIndex([
    { key: 'ysrcp', canonical: 'YSR Congress Party', aliases: ['YSR Congress', 'వైఎస్ఆర్ కాంగ్రెస్'], priority: 80 },
    { key: 'inc', canonical: 'Indian National Congress', aliases: ['Congress', 'కాంగ్రెస్'], priority: 80 },
  ]);
  const keys = (text) => findAliasMatches(aliasCandidates, text).flatMap((m) => m.entityKeys);

  await t.test('C1 "YSR Congress Party" names only YSRCP', () => {
    assert.deepEqual([...new Set(keys('Leaders of the YSR Congress Party protested'))], ['ysrcp']);
  });
  await t.test('C2 the Telugu name names only YSRCP', () => {
    assert.deepEqual([...new Set(keys('వైఎస్ఆర్ కాంగ్రెస్ పార్టీ నాయకులు'))], ['ysrcp']);
  });
  await t.test('C3 a separate "Congress" in the same post still names the INC', () => {
    assert.deepEqual(new Set(keys('YSR Congress and the Congress both walked out')), new Set(['ysrcp', 'inc']));
  });
});

test('D. zero-width joiners do not break Indic matches', () => {
  const { aliasCandidates } = buildAliasIndex([
    { key: 'ysrcp', canonical: 'YSRCP', aliases: ['వైఎస్‌ఆర్‌సీపీ'], priority: 80 },
  ]);
  assert.equal(findAliasMatches(aliasCandidates, 'వైఎస్ఆర్సీపీ నేతలు')[0]?.entityKeys[0], 'ysrcp');
  assert.equal(findAliasMatches(aliasCandidates, 'వైఎస్‌ఆర్‌సీపీ నేతలు')[0]?.entityKeys[0], 'ysrcp');
});

test('E. birthday greetings are ceremonial', () => {
  for (const text of [
    'Wishing APCC President Smt. Y. S. Sharmila a very happy birthday',
    '#HBDJagananna 3 days to go',
    'జగన్ గారికి పుట్టినరోజు శుభాకాంక్షలు',
    'जन्मदिन की हार्दिक शुभकामनाएं',
  ]) {
    assert.equal(buildPoliticalContext(text, { engine }).ceremonial, true, text);
  }
  assert.equal(buildPoliticalContext('The government failed the farmers again', { engine }).ceremonial, false);
});

test('F0. the default prompt asks for a compact answer: every output token is GPU time', () => {
  const out = DEFAULT_SENTIMENT_TEMPLATE.slice(DEFAULT_SENTIMENT_TEMPLATE.indexOf('── OUTPUT'), DEFAULT_SENTIMENT_TEMPLATE.indexOf('── TEXT'));
  assert.match(out, /EMPTY STRING if the text is already English/);
  assert.equal(out.split(/\r?\n/).filter((l) => l.trim().startsWith('{')).length, 1, 'the JSON example must stay on one line; the model copies its layout');
  assert.doesNotMatch(out, /"analysis"|"narrative_direction"|"propaganda_probability"|"misinformation_probability"/);
  // The explanation comes before the verdict it explains.
  assert.ok(out.indexOf('"reasoning"') < out.indexOf('"stance"'));
});

test('F. the default prompt carries the client-context rules', () => {
  const p = DEFAULT_SENTIMENT_TEMPLATE;
  assert.match(p, /Speaker ≠ target/);
  assert.match(p, /Own side first/);
  assert.match(p, /courtesy or no political target → unrelated/);
  assert.match(p, /Tagging \(@\) leaders on a civic complaint/);
  assert.match(p, /Courtesy — birthday wishes/);
  assert.match(p, /attack, threat or allegation \(incl\. scams, crimes, infighting\)/);
  // The output contract the parser and Stage 5 read is unchanged.
  for (const f of ['"target_name"', '"target_tone"', '"praised"', '"criticised"', '"stance"', '"generic_sentiment"']) {
    assert.ok(p.includes(f), f);
  }
});

test('G. the attack check guards anti_client before it raises an alert', async (t) => {
  const { attackCheckCorrection } = require('../../src/services/stance/stanceGuards');
  const svc = require('../../src/services/politicalSentimentService');
  const axios = require('axios');

  await t.test('G1 an explicit "no attack" downgrades anti_client to neutral', () => {
    assert.equal(attackCheckCorrection('anti_client', { attacks: false, quote: '' }).stance, 'neutral');
  });
  await t.test('G2 a confirmed attack, no answer, or another stance changes nothing', () => {
    assert.equal(attackCheckCorrection('anti_client', { attacks: true, quote: 'x' }), null);
    assert.equal(attackCheckCorrection('anti_client', null), null);
    assert.equal(attackCheckCorrection('pro_client', { attacks: false }), null);
    assert.equal(attackCheckCorrection('anti_client_indirect', { attacks: false }), null);
  });
  await t.test('G3 the prompt names the target and asks for the attacking words', () => {
    const p = svc.buildAttackCheckPrompt('Why Pawan Kalyan? Why JanaSena?', 'Pawan Kalyan');
    assert.match(p, /attack, accuse, insult, threaten or mock Pawan Kalyan\?/);
    const wide = svc.buildAttackCheckPrompt('x', 'Pawan Kalyan', 'Jana Sena Party');
    assert.match(wide, /Pawan Kalyan or anyone from Jana Sena Party \(its leaders, members or supporters\)/);
    const party = svc.buildAttackCheckPrompt('x', 'Jana Sena Party', 'Jana Sena Party');
    assert.match(party, /Jana Sena Party or anyone from it \(its leaders, members or supporters\)/);
    assert.match(p, /asks or teases a news question/);
    assert.match(p, /"attacks": true or false, "quote"/);
  });
  await t.test('G4 verifyAttack parses the model answer and returns null on junk', async () => {
    const original = axios.post;
    try {
      axios.post = async () => ({ data: { message: { content: '{"attacks": false, "quote": ""}' } } });
      assert.deepEqual(await svc.verifyAttack('Why Pawan Kalyan?', 'Pawan Kalyan'), { attacks: false, quote: '' });
      axios.post = async () => ({ data: { message: { content: '{"answer": "maybe"}' } } });
      assert.equal(await svc.verifyAttack('Why Pawan Kalyan?', 'Pawan Kalyan'), null);
      assert.equal(await svc.verifyAttack('', 'Pawan Kalyan'), null);
      assert.equal(await svc.verifyAttack('text', ''), null);
    } finally {
      axios.post = original;
    }
  });
  await t.test('G5 analyzeContent runs the check on anti_client BEFORE the risk elevation', () => {
    const src = require('node:fs').readFileSync(require.resolve('../../src/services/analysisService.js'), 'utf8');
    const check = src.indexOf("if (political.stance === 'anti_client' && !options.skipAttackCheck)");
    const elevate = src.indexOf('// ── Political-risk elevation');
    assert.ok(check > 0 && elevate > check, 'the check must settle the stance before risk is raised from it');
    assert.match(src, /needs_review: true,[\s\S]{0,80}validation_status: 'needs_review'/);
  });
});

test('H. a doubtful attack is neutral + review, never a high alert', async (t) => {
  const { doubtfulAttack } = require('../../src/services/stance/stanceGuards');
  const jsp = buildEngine({
    tenantId: 't-jsp',
    config: { ...KARNATAKA_INC.config, party_name: 'Jana Sena Party', client_party_code: 'JSP' },
    entities: KARNATAKA_INC.entities,
  });

  await t.test('H1 the client handle tokens come from the party code and name', () => {
    assert.deepEqual(jsp.clientHandleTokens, ['jsp', 'janasena']);
  });
  await t.test('H2 model said pro_*, matrix said anti_client → neutral', () => {
    assert.equal(doubtfulAttack(jsp, { stance: 'anti_client', stage4Stance: 'pro_client_indirect' }).stance, 'neutral');
    assert.equal(doubtfulAttack(jsp, { stance: 'anti_client', stage4Stance: 'pro_client' }).stance, 'neutral');
  });
  await t.test('H3 a supporter handle carrying the party name → neutral', () => {
    for (const h of ['ManoharJSP', 'Kiranroyal Jsp', 'JanasenaNayak']) {
      assert.equal(doubtfulAttack(jsp, { stance: 'anti_client', stage4Stance: 'anti_client', authorHandle: h })?.stance, 'neutral', h);
    }
  });
  await t.test('H4 an ordinary attack is not doubted', () => {
    assert.equal(doubtfulAttack(jsp, { stance: 'anti_client', stage4Stance: 'anti_client', authorHandle: 'VoicesOfAndhra' }), null);
    assert.equal(doubtfulAttack(jsp, { stance: 'anti_client', stage4Stance: 'neutral', authorHandle: '' }), null);
    assert.equal(doubtfulAttack(jsp, { stance: 'pro_client', stage4Stance: 'pro_client', authorHandle: 'ManoharJSP' }), null);
  });
  await t.test('H5 the rebuttal rule is in both prompts', () => {
    assert.match(DEFAULT_SENTIMENT_TEMPLATE, /Rebuttal ≠ attack/);
    const p = require('../../src/services/politicalSentimentService').buildAttackCheckPrompt('x', 'Pawan Kalyan');
    assert.match(p, /quotes what critics say about them in order to reject them/);
  });
});
