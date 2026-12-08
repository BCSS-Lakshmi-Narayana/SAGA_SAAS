/**
 * stancePipeline — Stage 3 output → the Grievance.analysis payload.
 *
 * This is where THE ONE RULE is enforced in code rather than in a comment, so most of these
 * cases assert the RELATIONSHIP between two fields rather than one field's value.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { buildEngine } = require('../../src/services/stance/engineBuilder');
const { analyze, cleanTone } = require('../../src/services/stance/stancePipeline');
const { KARNATAKA_INC, KARNATAKA_BJP } = require('./fixtures/rosters');

const engine = buildEngine(KARNATAKA_INC);

const run = (stage3, ctx = { mode: 'about_target', mentioned_entities: [] }) => analyze(engine, stage3, ctx);

test('THE ONE RULE: generic_sentiment and client_sentiment are independent', async (t) => {
  await t.test('attacking the opposition is generic-NEGATIVE and client-POSITIVE', () => {
    const a = run({ candidate_actors: [{ text: 'BJP' }], sentiment_target: 'BJP', target_tone: 'negative', generic_sentiment: 'negative' });
    assert.equal(a.generic_sentiment, 'negative');
    assert.equal(a.client_sentiment, 'positive');
    assert.equal(a.stance, 'pro_client_indirect');
  });

  await t.test('praising the opposition is generic-POSITIVE and client-NEGATIVE', () => {
    const a = run({ candidate_actors: [{ text: 'BJP' }], sentiment_target: 'BJP', target_tone: 'positive', generic_sentiment: 'positive' });
    assert.equal(a.generic_sentiment, 'positive');
    assert.equal(a.client_sentiment, 'negative');
  });

  await t.test('client_sentiment is derived from the STANCE, never from the text', () => {
    // No resolvable actor → neutral stance → neutral client_sentiment, even though the text
    // is strongly negative. The old bug was mirroring the text tone here.
    const a = run({ candidate_actors: [{ text: 'nobody' }], target_tone: 'negative', generic_sentiment: 'negative' },
      { mode: 'general_politics', mentioned_entities: [] });
    assert.equal(a.stance, 'neutral');
    assert.equal(a.client_sentiment, 'neutral');
    assert.equal(a.generic_sentiment, 'negative', 'the text tone is still recorded faithfully');
  });
});

test('target_tone takes precedence over generic_sentiment (mixed posts)', () => {
  const a = run({ candidate_actors: [{ text: 'DKS' }], sentiment_target: 'DKS', target_tone: 'negative', generic_sentiment: 'positive' });
  assert.equal(a.stance, 'anti_client', '"I back the farmers — the govt order must go"');
  assert.equal(a.target_tone, 'negative');
  assert.equal(a.generic_sentiment, 'positive');
});

test('the payload shape matches the Grievance.analysis schema', () => {
  const a = run({ candidate_actors: [{ text: 'DKS' }], sentiment_target: 'DKS', target_tone: 'negative', generic_sentiment: 'negative', emotion: 'anger', confidence: 0.9 });
  for (const f of ['stance', 'beneficiary', 'attack_target', 'client_sentiment', 'generic_sentiment',
    'target_tone', 'target_entity', 'target', 'target_party', 'emotion', 'confidence',
    'validation_status', 'needs_review', 'review_reason', 'relevance_label',
    'client_relevance', 'relevance_score', 'stance_rationale']) {
    assert.ok(Object.prototype.hasOwnProperty.call(a, f), `missing field: ${f}`);
  }
  assert.equal(a.emotion, 'anger');
  assert.equal(a.target_party, 'inc');
  assert.equal(a.target, 'ruling_party');
  assert.equal(typeof a.confidence.score, 'number');
  assert.deepEqual(Object.keys(a.confidence.components).sort(), ['llm', 'resolver', 'rule']);
});

test('an unrecognised emotion falls back to neutral rather than being stored raw', () => {
  assert.equal(run({ candidate_actors: [{ text: 'DKS' }], emotion: 'incandescent' }).emotion, 'neutral');
});

test('review routing', async (t) => {
  await t.test('a confident, cleanly-resolved verdict is published', () => {
    const a = run({ candidate_actors: [{ text: 'DKS' }], sentiment_target: 'DKS', target_tone: 'negative', generic_sentiment: 'negative', confidence: 0.95 });
    assert.equal(a.needs_review, false);
    assert.equal(a.validation_status, 'passed');
  });

  await t.test('an unresolvable entity reached through a fallback goes to review', () => {
    const a = run({ candidate_actors: [{ text: 'someone unknown' }], target_tone: 'negative', generic_sentiment: 'negative', confidence: 0.5 },
      { mode: 'general_politics', mentioned_entities: [] });
    assert.equal(a.needs_review, true);
    assert.match(a.review_reason, /below floor/);
  });

  await t.test('the cross-camp prior ALWAYS forces review, whatever the arithmetic says', () => {
    // The prior deliberately says "we are not sure" rather than asserting good news, so a
    // high fused score must not let it through unreviewed.
    const a = analyze(engine, {
      candidate_actors: [{ text: 'R. Ashoka' }, { text: 'DKS' }],
      sentiment_target: 'DKS', target_tone: 'positive', generic_sentiment: 'positive', confidence: 0.99,
    }, {
      mode: 'about_target', author_alignment: 'opposition',
      mentioned_entities: [{ key: 'r-ashoka', canonical: 'R. Ashoka', alignment: 'opposition' }, { key: 'dk-shivakumar', canonical: 'D. K. Shivakumar', alignment: 'ally' }],
    });
    assert.equal(a.stance, 'neutral');
    assert.equal(a.needs_review, true);
    assert.match(a.review_reason, /cross-camp prior/);
  });

  await t.test('the author-is-target correction also forces review', () => {
    const a = analyze(engine, {
      candidate_actors: [{ text: 'R. Ashoka' }], sentiment_target: 'R. Ashoka',
      target_tone: 'negative', generic_sentiment: 'negative', confidence: 0.99,
    }, {
      mode: 'about_target', author_alignment: 'opposition',
      mentioned_entities: [{ key: 'r-ashoka', canonical: 'R. Ashoka', alignment: 'opposition' }, { key: 'dk-shivakumar', canonical: 'D. K. Shivakumar', alignment: 'ally' }],
    });
    assert.equal(a.needs_review, true);
    assert.match(a.review_reason, /author-is-target/);
  });

  await t.test('a per-tenant review floor overrides the global default', () => {
    const strict = buildEngine({ tenantId: 't', config: { ...KARNATAKA_INC.config, review_confidence_floor: 0.99 }, entities: KARNATAKA_INC.entities });
    const a = analyze(strict, { candidate_actors: [{ text: 'DKS' }], sentiment_target: 'DKS', target_tone: 'negative', generic_sentiment: 'negative', confidence: 0.9 }, { mode: 'about_target', mentioned_entities: [] });
    assert.equal(a.needs_review, true);
    assert.equal(a.confidence.threshold, 0.99);
  });
});

test('relevance', async (t) => {
  await t.test('an unrelated post is marked not_relevant with zero relevance', () => {
    const a = run({ candidate_actors: [], target_tone: 'negative', generic_sentiment: 'negative' }, { mode: 'about_target', mentioned_entities: [] });
    assert.equal(a.stance, 'unrelated');
    assert.equal(a.relevance_label, 'not_relevant');
    assert.equal(a.client_relevance, 0);
  });

  await t.test('an INDIRECT verdict is relevant — the opposition is part of the universe', () => {
    const a = run({ candidate_actors: [{ text: 'BJP' }], sentiment_target: 'BJP', target_tone: 'negative', generic_sentiment: 'negative' });
    assert.equal(a.relevance_label, 'relevant');
    assert.ok(a.client_relevance > 0);
  });

  await t.test('client_relevance is a NUMBER and relevance_label a STRING (tracker D1a)', () => {
    const a = run({ candidate_actors: [{ text: 'DKS' }], sentiment_target: 'DKS', target_tone: 'negative' });
    assert.equal(typeof a.client_relevance, 'number');
    assert.equal(typeof a.relevance_label, 'string');
  });
});

test('cleanTone normalises the retired and the invalid', () => {
  assert.equal(cleanTone('moderate'), 'neutral');
  assert.equal(cleanTone('POSITIVE'), 'positive');
  assert.equal(cleanTone('wildly enthusiastic'), null);
  assert.equal(cleanTone(undefined), null);
});

test('the pipeline is deterministic — same input, same output', () => {
  const input = { candidate_actors: [{ text: 'DKS' }, { text: 'BJP' }], sentiment_target: 'DKS', target_tone: 'negative', generic_sentiment: 'negative', confidence: 0.8 };
  assert.deepEqual(run(input), run(input));
});

test('analyze() refuses to run without an engine', () => {
  assert.throws(() => analyze(null, {}, {}), /without a tenant engine/);
});
/**
 * analysis.target answers "which camp", not "who holds office". The two coincide only for a
 * client that governs - which the clone's client did, so the distinction was never tested
 * there. Both live state tenants are on the opposition benches, so it is the normal case.
 */
test('analysis.target separates CAMP from OFFICE', async (t) => {
  const inPower = engine;                        // INC client, client_in_power: true
  const outOfPower = buildEngine(KARNATAKA_BJP); // BJP client, client_in_power: false
  const ctx = { mode: 'about_target', mentioned_entities: [] };
  const about = (text) => ({
    candidate_actors: [{ text }], sentiment_target: text,
    target_tone: 'negative', generic_sentiment: 'negative', confidence: 0.9,
  });

  await t.test('a client that governs is ruling_party', () => {
    assert.equal(analyze(inPower, about('DKS'), ctx).target, 'ruling_party');
  });

  await t.test('a client on the opposition benches is client_party, never other', () => {
    const a = analyze(outOfPower, about('Ashoka'), ctx);
    assert.equal(a.target, 'client_party',
      'an ally bucketed as "other" sits beside the police and hides the client from every rollup');
  });

  await t.test('the opposition camp stays "opposition" even when it governs the state', () => {
    // INC really does govern Karnataka, so for the BJP tenant the opposition camp IS the
    // ruling party. The field reports the camp, and the stance stays correct regardless.
    const a = analyze(outOfPower, about('DKS'), ctx);
    assert.equal(a.target, 'opposition');
    assert.equal(a.stance, 'pro_client_indirect');
  });

  await t.test('institutions are "other" in both tenants', () => {
    for (const e of [inPower, outOfPower]) {
      assert.equal(analyze(e, about('state police'), ctx).target, 'other');
    }
  });

  await t.test('every value this function can return is in the Grievance enum', () => {
    const { Schema } = require('mongoose');
    void Schema;
    const src = require('fs').readFileSync(
      require('path').join(__dirname, '../../src/models/Grievance.js'), 'utf8');
    for (const v of ['ruling_party', 'client_party', 'state_government', 'opposition', 'other', 'unknown']) {
      assert.ok(src.includes(`'${v}'`), `Grievance.analysis.target enum is missing '${v}'`);
    }
  });
});
