/**
 * stanceAggregation.test.js
 *
 * The builder emits Mongo `$group` accumulator expressions, so there is no
 * server here to run them against. These tests do two things instead:
 *
 *  1. Assert the SHAPE of the emitted expressions — which field each count
 *     reads. That is the whole bug class this module exists to prevent: a
 *     chart quietly counting `sentiment` while the list beside it filters on
 *     `client_sentiment`.
 *
 *  2. Evaluate the `$cond`/`$in`/`$ifNull` expressions against fixture
 *     documents with a small interpreter, so the counting LOGIC is tested and
 *     not just the JSON. The interpreter covers exactly the operators this
 *     module emits and throws on anything else, so it cannot silently pass an
 *     expression it does not understand.
 */

const test = require('node:test');
const assert = require('node:assert');

const {
  NEUTRAL_TONES,
  toneCounts,
  clientSentimentCounts,
  labelCounts,
  sentimentAccumulators,
  readBucket,
} = require('../../src/utils/stanceAggregation');
const { LABEL_TO_STANCES } = require('../../src/utils/stanceFilter');

// ───────────────────────── minimal $expr interpreter ─────────────────────────

/** Resolve a '$a.b.c' field path against a doc. Missing -> MISSING sentinel. */
const MISSING = Symbol('missing');
const resolvePath = (doc, path) => {
  let cur = doc;
  for (const part of path.split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object' || !(part in cur)) return MISSING;
    cur = cur[part];
  }
  return cur === undefined ? MISSING : cur;
};

const evalExpr = (expr, doc) => {
  if (typeof expr === 'string' && expr.startsWith('$')) return resolvePath(doc, expr.slice(1));
  if (expr === null || typeof expr !== 'object') return expr;
  if (Array.isArray(expr)) return expr.map((e) => evalExpr(e, doc));

  const keys = Object.keys(expr);
  assert.strictEqual(keys.length, 1, `expected one operator, got ${keys.join(',')}`);
  const [op] = keys;
  const arg = expr[op];

  switch (op) {
    case '$eq': {
      const [a, b] = evalExpr(arg, doc);
      // Mongo compares a missing field equal to null.
      const norm = (v) => (v === MISSING ? null : v);
      return norm(a) === norm(b);
    }
    case '$ne': {
      const [a, b] = evalExpr(arg, doc);
      const norm = (v) => (v === MISSING ? null : v);
      return norm(a) !== norm(b);
    }
    case '$in': {
      const [needle, haystack] = evalExpr(arg, doc);
      return Array.isArray(haystack) && haystack.includes(needle);
    }
    case '$and': return evalExpr(arg, doc).every(Boolean);
    case '$or': return evalExpr(arg, doc).some(Boolean);
    case '$cond': {
      const [cond, then, els] = arg;
      return evalExpr(cond, doc) ? evalExpr(then, doc) : evalExpr(els, doc);
    }
    case '$ifNull': {
      const [v, fallback] = evalExpr(arg, doc);
      return v === MISSING || v === null ? fallback : v;
    }
    case '$type': {
      const v = evalExpr(arg, doc);
      if (v === MISSING) return 'missing';
      if (v === null) return 'null';
      if (typeof v === 'number') return 'double';
      if (typeof v === 'string') return 'string';
      return typeof v;
    }
    case '$add': {
      const nums = evalExpr(arg, doc).map((v) => (v === MISSING || v === null ? 0 : v));
      return nums.reduce((a, b) => a + b, 0);
    }
    case '$divide': {
      const [a, b] = evalExpr(arg, doc).map((v) => (v === MISSING || v === null ? 0 : v));
      return b === 0 ? 0 : a / b;
    }
    case '$floor': {
      const v = evalExpr(arg, doc);
      return Math.floor(v === MISSING || v === null ? 0 : v);
    }
    default:
      throw new Error(`interpreter does not implement ${op} — extend it rather than skipping the case`);
  }
};

/** Run one `{$sum: {...}}` accumulator across docs. */
const accumulate = (acc, docs) => {
  if (acc.$sum !== undefined) {
    if (acc.$sum === 1) return docs.length;
    return docs.reduce((t, d) => t + (evalExpr(acc.$sum, d) || 0), 0);
  }
  if (acc.$avg !== undefined) {
    if (!docs.length) return null;
    return docs.reduce((t, d) => t + (evalExpr(acc.$avg, d) || 0), 0) / docs.length;
  }
  throw new Error(`unexpected accumulator ${Object.keys(acc).join(',')}`);
};

/** Run a whole accumulator block, as $group would. */
const group = (block, docs) => {
  const out = {};
  for (const [k, acc] of Object.entries(block)) out[k] = accumulate(acc, docs);
  return out;
};

// ───────────────────────────────── fixtures ──────────────────────────────────

const doc = (analysis) => ({ analysis });

// ───────────────────────── 1. which field is read ────────────────────────────

test('toneCounts reads analysis.sentiment, never client_sentiment', () => {
  const json = JSON.stringify(toneCounts());
  assert.match(json, /\$analysis\.sentiment/);
  assert.ok(!json.includes('client_sentiment'), 'tone counts must not read client_sentiment');
});

test('clientSentimentCounts prefers client_sentiment and falls back to sentiment', () => {
  const json = JSON.stringify(clientSentimentCounts());
  assert.match(json, /\$analysis\.client_sentiment/);
  // The fallback is deliberate, so the legacy field must appear too.
  assert.match(json, /\$analysis\.sentiment/);
});

test('labelCounts reads analysis.stance, not either sentiment field', () => {
  const json = JSON.stringify(labelCounts());
  assert.match(json, /\$analysis\.stance/);
  assert.ok(!json.includes('sentiment'), 'stance counts must not read a sentiment field');
});

test('prefix switches the whole block to political.* for Content/Alert', () => {
  const json = JSON.stringify(sentimentAccumulators({ prefix: 'political' }));
  assert.match(json, /\$political\.sentiment/);
  assert.match(json, /\$political\.client_sentiment/);
  assert.match(json, /\$political\.stance/);
  assert.ok(!json.includes('$analysis.'), 'no analysis.* path should survive a political prefix');
});

test('every label in LABEL_TO_STANCES gets a count — no hand-listed subset', () => {
  const counts = labelCounts();
  for (const label of Object.keys(LABEL_TO_STANCES)) {
    assert.ok(`stance_${label}` in counts, `missing stance_${label}`);
  }
});

test('label expansion is taken from stanceFilter, legacy aliases included', () => {
  const counts = labelCounts();
  // The legacy pro_target/anti_target family must still be counted, or old
  // records vanish from charts while still appearing in filtered lists.
  const supportive = JSON.stringify(counts.stance_supportive);
  assert.ok(
    supportive.includes('pro_target') || LABEL_TO_STANCES.supportive.every((v) => supportive.includes(v)),
    'supportive must expand to exactly stanceFilter\'s list',
  );
  for (const stance of LABEL_TO_STANCES.supportive) {
    assert.ok(supportive.includes(stance), `supportive expansion missing ${stance}`);
  }
  for (const stance of LABEL_TO_STANCES.opposing) {
    assert.ok(JSON.stringify(counts.stance_opposing).includes(stance), `opposing expansion missing ${stance}`);
  }
});

test('NEUTRAL_TONES keeps the legacy "moderate" spelling', () => {
  assert.ok(NEUTRAL_TONES.includes('neutral'));
  assert.ok(NEUTRAL_TONES.includes('moderate'), '"moderate" is a historical spelling and must still count');
});

// ─────────────────────── 2. the counting logic itself ────────────────────────

test('tone counts classify each tone once', () => {
  const docs = [
    doc({ sentiment: 'positive' }),
    doc({ sentiment: 'positive' }),
    doc({ sentiment: 'negative' }),
    doc({ sentiment: 'neutral' }),
    doc({ sentiment: 'moderate' }),
    doc({}),
  ];
  const r = group(sentimentAccumulators(), docs);
  assert.strictEqual(r.total, 6);
  assert.strictEqual(r.positive, 2);
  assert.strictEqual(r.negative, 1);
  assert.strictEqual(r.neutral, 2, 'moderate folds into neutral');
});

test('THE ONE RULE: negative text that is good for the client counts both ways', () => {
  // "The opposition has looted the treasury" — negative tone, pro-client.
  const docs = [doc({ sentiment: 'negative', client_sentiment: 'positive', stance: 'pro_client' })];
  const r = group(sentimentAccumulators(), docs);
  assert.strictEqual(r.negative, 1, 'the TEXT is negative');
  assert.strictEqual(r.client_positive, 1, 'the EFFECT on the client is positive');
  assert.strictEqual(r.client_negative, 0);
});

test('client counts fall back to legacy tone when client_sentiment is absent', () => {
  const docs = [
    doc({ sentiment: 'negative' }),                               // legacy only
    doc({ sentiment: 'negative', client_sentiment: 'positive' }), // scored
  ];
  const r = group(sentimentAccumulators(), docs);
  assert.strictEqual(r.client_negative, 1, 'the legacy-only row falls back to its tone');
  assert.strictEqual(r.client_positive, 1, 'the scored row uses its client verdict');
  assert.strictEqual(r.from_client_sentiment, 1);
  assert.strictEqual(r.from_legacy_sentiment, 1);
});

test('a null client_sentiment is a fallback, not a value', () => {
  // Mongoose writes explicit null for an unscored field; it must behave the
  // same as the field being absent, or coverage is overstated.
  const docs = [doc({ sentiment: 'positive', client_sentiment: null })];
  const r = group(sentimentAccumulators(), docs);
  assert.strictEqual(r.from_client_sentiment, 0, 'null is not a client verdict');
  assert.strictEqual(r.from_legacy_sentiment, 1);
  assert.strictEqual(r.client_positive, 1);
});

test('a row with neither field counts toward neither provenance bucket', () => {
  const r = group(sentimentAccumulators(), [doc({})]);
  assert.strictEqual(r.total, 1);
  assert.strictEqual(r.from_client_sentiment, 0);
  assert.strictEqual(r.from_legacy_sentiment, 0);
});

test('stance counts split supportive from opposing without double counting', () => {
  const docs = [
    doc({ stance: LABEL_TO_STANCES.supportive[0] }),
    doc({ stance: LABEL_TO_STANCES.opposing[0] }),
    doc({ stance: LABEL_TO_STANCES.unrelated[0] }),
  ];
  const r = group(labelCounts(), docs);
  assert.strictEqual(r.stance_supportive, 1);
  assert.strictEqual(r.stance_opposing, 1);
  assert.strictEqual(r.stance_unrelated, 1);
  assert.strictEqual(r.stance_unscored, 0);
});

test('an unscored stance is counted as unscored, NOT as neutral', () => {
  // Folding "we have not scored this" into neutral overstates what we know.
  const docs = [doc({}), doc({ stance: null }), doc({ stance: '' })];
  const r = group(labelCounts(), docs);
  assert.strictEqual(r.stance_unscored, 3);
  assert.strictEqual(r.stance_neutral, 0, 'unscored must never be reported as neutral');
});

test('legacy pro_target records still count as supportive', () => {
  if (!LABEL_TO_STANCES.supportive.includes('pro_target')) return; // mapping changed
  const r = group(labelCounts(), [doc({ stance: 'pro_target' })]);
  assert.strictEqual(r.stance_supportive, 1, 'legacy records must not fall out of charts');
  assert.strictEqual(r.stance_unscored, 0);
});

test('options toggle risk and engagement off by default', () => {
  const bare = sentimentAccumulators();
  assert.ok(!('avg_risk_score' in bare));
  assert.ok(!('engagement' in bare));
  const full = sentimentAccumulators({ risk: true, engagement: true });
  assert.ok('avg_risk_score' in full);
  assert.ok('engagement' in full);
});

test('tone/client/stance can each be switched off independently', () => {
  const stanceOnly = sentimentAccumulators({ tone: false, client: false });
  assert.deepStrictEqual(
    Object.keys(stanceOnly).filter((k) => k !== 'total').every((k) => k.startsWith('stance_')),
    true,
  );
  const toneOnly = sentimentAccumulators({ client: false, stance: false });
  assert.deepStrictEqual(Object.keys(toneOnly).sort(), ['negative', 'neutral', 'positive', 'total']);
});

test('avg_risk_score treats a missing score as 0 rather than skipping the row', () => {
  const docs = [doc({ risk_score: 100 }), doc({})];
  const r = group(sentimentAccumulators({ risk: true }), docs);
  assert.strictEqual(r.avg_risk_score, 50, 'missing risk must count as 0, not be excluded');
});

test('engagement damps views by 10x so they cannot dominate', () => {
  const block = sentimentAccumulators({ engagement: true });
  const docs = [{ analysis: {}, engagement: { likes: 1, retweets: 2, replies: 3, quotes: 4, views: 100 } }];
  const r = group(block, docs);
  assert.strictEqual(r.engagement, 1 + 2 + 3 + 4 + 10);
});

// ────────────────────────────── 3. readBucket ────────────────────────────────

test('readBucket separates tone from client so neither can be mistaken for the other', () => {
  const row = group(sentimentAccumulators(), [
    doc({ sentiment: 'negative', client_sentiment: 'positive', stance: LABEL_TO_STANCES.supportive[0] }),
  ]);
  const b = readBucket(row);
  assert.strictEqual(b.tone.negative, 1);
  assert.strictEqual(b.client.positive, 1);
  assert.strictEqual(b.stance.supportive, 1);
  assert.strictEqual(b.coverage.client_relative_pct, 100);
});

test('readBucket reports coverage so a legacy-only window is visible', () => {
  const row = group(sentimentAccumulators(), [
    doc({ sentiment: 'negative' }),
    doc({ sentiment: 'negative' }),
    doc({ sentiment: 'negative', client_sentiment: 'negative' }),
    doc({ sentiment: 'negative', client_sentiment: 'negative' }),
  ]);
  const b = readBucket(row);
  assert.strictEqual(b.coverage.from_client_sentiment, 2);
  assert.strictEqual(b.coverage.from_legacy_sentiment, 2);
  assert.strictEqual(b.coverage.client_relative_pct, 50);
});

test('readBucket counts rows with no sentiment of any kind as unscored coverage', () => {
  const row = group(sentimentAccumulators(), [doc({}), doc({ sentiment: 'positive' })]);
  const b = readBucket(row);
  assert.strictEqual(b.coverage.unscored, 1);
  assert.strictEqual(b.coverage.client_relative_pct, 0);
});

test('coverage carries its own total so it can be passed around alone', () => {
  // A UI guards on `stance_coverage.total > 0` before showing a low-coverage warning.
  // Without `total` on the coverage object that guard is `undefined > 0` — always
  // false — so the warning silently never renders and provisional verdicts read as
  // settled ones.
  const row = group(sentimentAccumulators(), [doc({ sentiment: 'positive' }), doc({})]);
  const b = readBucket(row);
  assert.strictEqual(b.coverage.total, 2);
  assert.strictEqual(b.coverage.total, b.total, 'coverage.total must equal the bucket total');
});

test('readBucket on an empty row yields zeros, not NaN or undefined', () => {
  const b = readBucket({});
  assert.strictEqual(b.total, 0);
  assert.strictEqual(b.tone.positive, 0);
  assert.strictEqual(b.client.negative, 0);
  assert.strictEqual(b.stance.unscored, 0);
  assert.strictEqual(b.coverage.client_relative_pct, 0);
  assert.strictEqual(b.coverage.unscored, 0);
  assert.strictEqual(b.coverage.total, 0);
});

test('readBucket omits risk and engagement when the group did not compute them', () => {
  const b = readBucket(group(sentimentAccumulators(), [doc({})]));
  assert.ok(!('avg_risk_score' in b));
  assert.ok(!('engagement' in b));
});

test('readBucket never reports negative unscored coverage', () => {
  // Defensive: a hand-built row could claim more provenance than total.
  const b = readBucket({ total: 1, from_client_sentiment: 2, from_legacy_sentiment: 2 });
  assert.strictEqual(b.coverage.unscored, 0);
});

test('readBucket rounds avg_risk_score to one decimal', () => {
  const b = readBucket({ total: 3, avg_risk_score: 66.6666 });
  assert.strictEqual(b.avg_risk_score, 66.7);
});

// ───────────────────── 4. the drift this module replaces ─────────────────────

test('one shared block means every call site counts neutral identically', () => {
  // The three hand-written copies disagreed: only one folded 'moderate'. Any
  // two blocks from the builder must be byte-identical for the same options.
  const a = JSON.stringify(sentimentAccumulators());
  const b = JSON.stringify(sentimentAccumulators());
  assert.strictEqual(a, b);
});

test('the builder never emits a bare `sentiment` read under a client key', () => {
  // Guards the inverse mistake: a key named client_* that actually reads tone
  // with no fallback marker would silently answer the wrong question.
  const block = clientSentimentCounts();
  for (const key of ['client_positive', 'client_negative', 'client_neutral']) {
    const json = JSON.stringify(block[key]);
    assert.match(json, /\$ifNull/, `${key} must read client_sentiment with an explicit fallback`);
    assert.match(json, /client_sentiment/, `${key} must read client_sentiment first`);
  }
});
