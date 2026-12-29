/**
 * analysisService ← the deterministic stance pipeline (tracker M1.20).
 *
 * The unit tests elsewhere prove the matrix is right. These prove it is actually CONNECTED,
 * which is a different claim and the one that was outstanding: every stage could be correct
 * while nothing calls it.
 *
 * The LLM stages are stubbed, so no model runs and no network is touched. What is real: the
 * roster engine, Stage 3, the matrix, the merge into `political`, and the risk elevation.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

/* ─── stub the outside world BEFORE analysisService is required ──────────────────────── */

const stub = (rel, exports) => {
  const p = require.resolve(rel);
  require.cache[p] = {
    id: p, filename: p, path: path.dirname(p), loaded: true, exports, children: [], paths: [],
  };
};

/** Mutable, so each case can choose what the models "said". */
let llmReply = { category: 'Normal', reasoning: 'stub', risk_level: 'low', risk_score: 10 };
let sentimentReply = {};
/** The attack check's answer; null = no answer, which keeps the verdict. */
let attackReply = null;

stub('../../src/services/llmService', { categorizeText: async () => llmReply });
stub('../../src/services/politicalSentimentService', {
  analyzePoliticalSentiment: async () => sentimentReply,
  verifyAttack: async () => attackReply,
});
stub('../../src/services/mappingService', {
  ensureLoaded: async () => {},
  resolveMapping: () => ({ platform_policies: [], legal_sections: [], triggered_keywords: [] }),
});
stub('../../src/models/LegalSection', {});
stub('../../src/models/PlatformPolicy', {});

const { runWithTenant } = require('../../src/config/tenantContext');
const engineCtx = require('../../src/services/stance/tenantEngineContext');
const { KARNATAKA_INC, KARNATAKA_BJP } = require('./fixtures/rosters');
const { analyzeContent } = require('../../src/services/analysisService');
const { DEFAULT_THRESHOLDS } = require('../../src/utils/riskThresholds');

const FIXTURES = {
  [KARNATAKA_INC.tenantId]: KARNATAKA_INC,
  [KARNATAKA_BJP.tenantId]: KARNATAKA_BJP,
  'tenant-empty': { config: KARNATAKA_INC.config, entities: [] },
};

engineCtx.__setLoader(async (tenantId) => {
  const fx = FIXTURES[tenantId];
  if (!fx) throw new Error(`no fixture for ${tenantId}`);
  return { config: fx.config, entities: fx.entities };
});

/** analyzeContent is chatty; the logs are not what is under test. */
const quiet = async (fn) => {
  const real = console.log;
  console.log = () => {};
  try { return await fn(); } finally { console.log = real; }
};

const sentiment = (over = {}) => ({
  target_entity: 'opposition',
  target_entity_canonical: null,
  target_name: '',
  target_tone: null,
  relevance_score: 0.9,
  stance: 'unrelated',
  beneficiary: 'none',
  client_sentiment: 'neutral',
  generic_sentiment: 'neutral',
  attack_target: '',
  narrative_direction: '',
  political_alignment: 'unclear',
  toxicity_level: 'none',
  hate_speech: false,
  propaganda_probability: 0,
  sarcasm_detected: false,
  emotional_intensity: 0,
  misinformation_probability: 0,
  language_detected: 'english',
  english_translation: '',
  analysis: '',
  reasoning: '',
  provider: 'stub',
  ...over,
});

const analyse = (tenantId, text, over, opts = {}) => {
  sentimentReply = sentiment(over);
  const run = () => analyzeContent(text, {
    skipForensics: true, tenantContext: {}, platform: 'x', ...opts,
  });
  return quiet(() => (tenantId ? runWithTenant({ tenantId }, run) : run()));
};

test('the matrix is wired in and decides the stance', async (t) => {
  await t.test('an attack on the opposition becomes pro_client_indirect', async () => {
    const r = await analyse(KARNATAKA_INC.tenantId, 'BJP has looted the state treasury', {
      target_name: 'BJP', target_tone: 'negative', generic_sentiment: 'negative',
      stance: 'unrelated', // the model got it wrong on purpose
    });
    assert.equal(r.stance, 'pro_client_indirect', 'the matrix, not the stub, decided this');
    assert.equal(r.client_sentiment, 'positive');
    assert.equal(r.generic_sentiment, 'negative', 'THE ONE RULE: the tone is still negative');
    assert.equal(r.stance_source, 'roster_matrix');
  });

  await t.test('the stance is traceable to a named rule', async () => {
    const r = await analyse(KARNATAKA_INC.tenantId, 'BJP has looted the state treasury', {
      target_name: 'BJP', target_tone: 'negative', generic_sentiment: 'negative',
    });
    assert.ok(r.stance_rationale && r.stance_rationale.length > 0);
    assert.equal(typeof r.confidence.score, 'number');
    assert.ok(['passed', 'needs_review'].includes(r.validation_status));
  });
});

test('THE HEADLINE: one text, two tenants, opposite verdicts', async () => {
  const TEXT = 'BJP has looted the state treasury';
  const over = { target_name: 'BJP', target_tone: 'negative', generic_sentiment: 'negative' };

  const inc = await analyse(KARNATAKA_INC.tenantId, TEXT, over);
  const bjp = await analyse(KARNATAKA_BJP.tenantId, TEXT, over);

  assert.equal(inc.stance, 'pro_client_indirect', 'BJP is the opposition for this tenant');
  assert.equal(bjp.stance, 'anti_client', 'BJP is the client for this tenant');
  assert.equal(inc.client_sentiment, 'positive');
  assert.equal(bjp.client_sentiment, 'negative');
  assert.notEqual(inc.stance, bjp.stance);
});

test('risk elevation follows the matrix, not the model', async (t) => {
  await t.test('anti_client elevates to high even though the model said low risk', async () => {
    llmReply = { category: 'Normal', reasoning: 'stub', risk_level: 'low', risk_score: 10 };
    const r = await analyse(KARNATAKA_BJP.tenantId, 'BJP has looted the state treasury', {
      target_name: 'BJP', target_tone: 'negative', generic_sentiment: 'negative',
      stance: 'unrelated',
    });
    assert.equal(r.stance, 'anti_client');
    assert.equal(r.risk_level, 'high', 'the elevation must see the OVERRIDDEN stance');
    // The floor is the DEFAULT high threshold, not a literal 75. Asserting 75 was
    // what hid R8: analysisService used 75 while every other path used the
    // configured value, so the two disagreed on the same post.
    assert.ok(
      r.risk_score >= DEFAULT_THRESHOLDS.high,
      `expected the default high floor (${DEFAULT_THRESHOLDS.high}), got ${r.risk_score}`
    );
  });

  await t.test('an anti_client the attack check rejects is neutral, flagged, and NOT elevated', async () => {
    llmReply = { category: 'Normal', reasoning: 'stub', risk_level: 'low', risk_score: 10 };
    attackReply = { attacks: false, quote: '' };
    try {
      const r = await analyse(KARNATAKA_BJP.tenantId, 'Why BJP? Why now? A leader explains', {
        target_name: 'BJP', target_tone: 'negative', generic_sentiment: 'negative',
      });
      assert.equal(r.stance, 'neutral');
      assert.equal(r.client_sentiment, 'neutral');
      assert.equal(r.needs_review, true);
      assert.match(r.stance_rationale, /attack check/);
      assert.notEqual(r.risk_level, 'high');
    } finally {
      attackReply = null;
    }
  });

  await t.test('a rival\'s own account: its attack stands, even when the check reads it as harmless', async () => {
    llmReply = { category: 'Normal', reasoning: 'stub', risk_level: 'low', risk_score: 10 };
    attackReply = { attacks: false, quote: '' };
    const { isRivalAccount } = require('../../src/services/stance/stanceGuards');
    const engine = await runWithTenant({ tenant: { id: KARNATAKA_BJP.tenantId }, tenantId: KARNATAKA_BJP.tenantId }, () => engineCtx.getEngineFor(KARNATAKA_BJP.tenantId));
    const rival = engine.entityList.flatMap((e) => (e.alignment === 'opposition' ? (e.handles || []).map((h) => h.handle || h) : []))[0];
    const ally = engine.entityList.flatMap((e) => (e.alignment === 'ally' ? (e.handles || []).map((h) => h.handle || h) : []))[0];
    assert.ok(rival && ally, 'the fixture roster has accounts on both sides');
    assert.equal(isRivalAccount(engine, { handle: rival }), true);
    assert.equal(isRivalAccount(engine, { handle: ally }), false);
    assert.equal(isRivalAccount(engine, { handle: 'somebody' }), false);
    assert.equal(isRivalAccount(engine, {}), false);
    const says = { target_name: 'BJP', target_tone: 'negative', generic_sentiment: 'negative' };
    try {
      for (const options of [{ authorHandle: rival }, { content: { author_handle: rival, author: 'x' } }]) {
        const r = await analyse(KARNATAKA_BJP.tenantId, 'BJP, do you not see this destruction?', says, options);
        assert.equal(r.stance, 'anti_client');
      }
      const other = await analyse(KARNATAKA_BJP.tenantId, 'BJP, do you not see this destruction?', says, { authorHandle: 'somebody' });
      assert.equal(other.stance, 'neutral', 'anybody else is still checked');
    } finally {
      attackReply = null;
    }
  });

  await t.test('the model said pro, the matrix said anti_client → neutral + review, no elevation', async () => {
    llmReply = { category: 'Normal', reasoning: 'stub', risk_level: 'low', risk_score: 10 };
    attackReply = { attacks: true, quote: 'would be ignored' };
    try {
      const r = await analyse(KARNATAKA_BJP.tenantId, 'BJP has looted the state treasury', {
        target_name: 'BJP', target_tone: 'negative', generic_sentiment: 'negative', stance: 'pro_client_indirect',
      });
      assert.equal(r.stance, 'neutral');
      assert.equal(r.needs_review, true);
      assert.match(r.stance_rationale, /conflict/);
      assert.notEqual(r.risk_level, 'high');
    } finally {
      attackReply = null;
    }
  });

  await t.test('a confirmed attack keeps anti_client and its elevation', async () => {
    llmReply = { category: 'Normal', reasoning: 'stub', risk_level: 'low', risk_score: 10 };
    attackReply = { attacks: true, quote: 'looted the state treasury' };
    try {
      const r = await analyse(KARNATAKA_BJP.tenantId, 'BJP has looted the state treasury', {
        target_name: 'BJP', target_tone: 'negative', generic_sentiment: 'negative',
      });
      assert.equal(r.stance, 'anti_client');
      assert.equal(r.risk_level, 'high');
    } finally {
      attackReply = null;
    }
  });

  await t.test('a constituent service request does NOT elevate', async () => {
    // The whole point of the service-request branch: a voter asking their own leader for
    // help must not raise a high-risk alert.
    llmReply = { category: 'Normal', reasoning: 'stub', risk_level: 'low', risk_score: 10 };
    const r = await analyse(KARNATAKA_INC.tenantId,
      'DKS sir please help, no water supply for three days', {
        target_name: 'DKS', target_tone: 'negative', generic_sentiment: 'negative',
      });
    assert.equal(r.stance, 'neutral');
    assert.equal(r.client_sentiment, 'neutral');
    assert.equal(r.generic_sentiment, 'negative', 'the complaint is still negative in tone');
    assert.notEqual(r.risk_level, 'high');
  });
});

test('without target_tone the model keeps the verdict but the disagreement is surfaced', async () => {
  const r = await analyse(KARNATAKA_INC.tenantId, 'BJP has looted the state treasury', {
    target_name: 'BJP', target_tone: null, generic_sentiment: 'negative',
    stance: 'anti_client', client_sentiment: 'negative',
  });
  assert.equal(r.stance, 'anti_client', 'Stage 4 is NOT overridden on a guessed input');
  assert.equal(r.stance_source, 'llm_matrix_advisory');
  assert.equal(r.needs_review, true, 'but the disagreement must not vanish');
  assert.match(r.review_reason, /no target_tone/);
});

test('the pipeline degrades instead of failing', async (t) => {
  await t.test('an EMPTY roster falls back to the model with stance_source=llm', async () => {
    const r = await analyse('tenant-empty', 'BJP has looted the state treasury', {
      target_name: 'BJP', target_tone: 'negative', stance: 'anti_client',
    });
    assert.equal(r.stance_source, 'llm');
    assert.equal(r.stance, 'anti_client', 'the model verdict survives untouched');
    assert.equal(r.needs_review, undefined, 'no deterministic fields are invented');
  });

  await t.test('NO tenant in scope does not throw', async () => {
    const r = await analyse(null, 'BJP has looted the state treasury', {
      target_name: 'BJP', target_tone: 'negative', stance: 'anti_client',
    });
    assert.equal(r.stance_source, 'llm');
    assert.equal(r.risk_level !== undefined, true, 'a usable result is still returned');
  });

  await t.test('an unknown tenant does not throw either', async () => {
    const r = await analyse('tenant-does-not-exist', 'anything', { stance: 'unrelated' });
    assert.equal(r.stance_source, 'llm');
  });
});

test('empty text short-circuits before any of this', async () => {
  const r = await quiet(() => analyzeContent('   ', { skipForensics: true }));
  assert.equal(r.risk_level, 'low');
  assert.equal(r.risk_score, 0);
});

test('a generic government reference reaches the resolver', async (t) => {
  /**
   * "the government" is not a roster entity, so it is absent from mentioned_entities - but
   * entityResolver CAN place it, via the generic-government path that follows
   * client_in_power. analysisService has to feed it explicitly; before it did, these posts
   * scored `unrelated`, which for an opposition-bench client silently discarded one of the
   * most common post shapes in Indian political social media.
   */
  await t.test('English: blaming the government helps an out-of-power client', async () => {
    const r = await analyse(KARNATAKA_BJP.tenantId, 'the state government has failed completely', {
      target_name: '', target_tone: 'negative', generic_sentiment: 'negative', stance: 'unrelated',
    });
    assert.notEqual(r.stance, 'unrelated', 'the government reference must be resolved');
    assert.equal(r.stance, 'pro_client_indirect');
    assert.equal(r.client_sentiment, 'positive');
  });

  await t.test('and hurts an IN-power client, from the same text', async () => {
    const r = await analyse(KARNATAKA_INC.tenantId, 'the state government has failed completely', {
      target_name: '', target_tone: 'negative', generic_sentiment: 'negative', stance: 'unrelated',
    });
    assert.equal(r.stance, 'anti_client');
    assert.equal(r.client_sentiment, 'negative');
  });

  // "రాష్ట్ర" (state): a bare "ఈ ప్రభుత్వం" may be Telangana's, so it is off-state (JSP clone rule).
  await t.test('Telugu: రాష్ట్ర ప్రభుత్వం resolves the same way', async () => {
    const r = await analyse(KARNATAKA_BJP.tenantId, 'రాష్ట్ర ప్రభుత్వం విఫలమైంది', {
      target_name: '', target_tone: 'negative', generic_sentiment: 'negative', stance: 'unrelated',
    });
    assert.notEqual(r.stance, 'unrelated', 'Telugu must not be a blind spot');
    assert.equal(r.stance, 'pro_client_indirect');
  });
});

/**
 * The signal layer rides along, and is stored (T4.5).
 *
 * The layer could be correct in isolation and still be dead: Stage 3 computes
 * it, and until it was added to the analysis result nothing downstream could
 * see it. These cases prove it travels, and that it never touches the verdict.
 */
FIXTURES['tenant-signals-ally'] = {
  config: {
    ...KARNATAKA_INC.config,
    stance_hashtags: [{ tag: '#ATMSarkara', target: 'inc', direction: 'attack' }],
    agenda_themes: [{ key: 'potholes', label: 'Road condition', pattern: 'pothole', issue: 'roads' }],
  },
  entities: KARNATAKA_INC.entities,
};
FIXTURES['tenant-signals-opp'] = {
  config: {
    ...KARNATAKA_BJP.config,
    stance_hashtags: [{ tag: '#ATMSarkara', target: 'inc', direction: 'attack' }],
    agenda_themes: [{ key: 'potholes', label: 'Road condition', pattern: 'pothole', issue: 'roads' }],
  },
  entities: KARNATAKA_BJP.entities,
};

test('signals reach the analysis result', async (t) => {
  const text = 'Another pothole here #ATMSarkara';

  await t.test('the tags, themes and issues are on the result', async () => {
    const r = await analyse('tenant-signals-ally', text, {
      target_name: '', target_tone: null, generic_sentiment: 'negative', stance: 'unrelated',
    });
    assert.ok(r.signals, 'signals were computed and kept, not dropped');
    assert.deepEqual(r.signals.hashtags, ['ATMSarkara']);
    assert.equal(r.signals.agenda_themes[0].key, 'potholes');
    assert.deepEqual(r.signals.issues.map((i) => i.issue), ['roads']);
    assert.equal(r.signals.advisory, true);
  });

  await t.test('the SAME tag cuts the other way for the other tenant', async () => {
    const ally = await analyse('tenant-signals-ally', text, {
      target_name: '', target_tone: null, generic_sentiment: 'negative', stance: 'unrelated',
    });
    const opp = await analyse('tenant-signals-opp', text, {
      target_name: '', target_tone: null, generic_sentiment: 'negative', stance: 'unrelated',
    });
    assert.equal(ally.signals.stance_hashtags[0].effect, 'anti_client');
    assert.equal(opp.signals.stance_hashtags[0].effect, 'pro_client');
  });

  await t.test('a tenant with no signal config stores empty lists, not another tenant\'s table', async () => {
    const r = await analyse(KARNATAKA_INC.tenantId, text, {
      target_name: '', target_tone: null, generic_sentiment: 'negative', stance: 'unrelated',
    });
    assert.deepEqual(r.signals.stance_hashtags, []);
    assert.deepEqual(r.signals.agenda_themes, []);
  });

  await t.test('ADVISORY: a hashtag alone does not move the stance', async () => {
    // The tag says "attack on our side". The matrix was given no target tone,
    // so the verdict must stay where the matrix put it.
    const r = await analyse('tenant-signals-ally', text, {
      target_name: '', target_tone: null, generic_sentiment: 'negative', stance: 'unrelated',
    });
    assert.equal(r.signals.stance_hashtags[0].effect, 'anti_client');
    assert.notEqual(r.stance, 'anti_client',
      'the signal layer must not be able to decide a verdict');
  });
});
