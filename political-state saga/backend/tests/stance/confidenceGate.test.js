/**
 * confidenceGate — Stage 5. The weights are PINNED: do not retune them to make one case
 * behave, add a signal instead.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { fuse, resolverConfidenceOf, WEIGHTS, REVIEW_THRESHOLD } = require('../../src/services/stance/confidenceGate');

test('the weights are 0.5 / 0.3 / 0.2', () => {
  assert.deepEqual(WEIGHTS, { llm: 0.5, resolver: 0.3, rule: 0.2 });
  assert.equal(WEIGHTS.llm + WEIGHTS.resolver + WEIGHTS.rule, 1);
});

test('the fused score is the weighted mean', () => {
  const r = fuse({ llmConfidence: 1, resolverConfidence: 1, ruleConfidence: 1 });
  assert.equal(r.confidence, 1);
  assert.equal(r.needs_review, false);

  const z = fuse({ llmConfidence: 0, resolverConfidence: 0, ruleConfidence: 0 });
  assert.equal(z.confidence, 0);
  assert.equal(z.needs_review, true);
});

test('the realistic bad-verdict shape IS caught: unresolved entity via a fallback route', () => {
  // 0.5(0.7) + 0.3(0.25) + 0.2(0.4) = 0.505
  const r = fuse({ llmConfidence: 0.7, resolverConfidence: 0.25, ruleConfidence: 0.4 });
  assert.ok(r.confidence < REVIEW_THRESHOLD);
  assert.equal(r.needs_review, true);
});

test('ONE weak component does not by itself force review — know the arithmetic', () => {
  // 0.5(0.9) + 0.3(0.25) + 0.2(0.9) = 0.705. Documented, not accidental: the pipeline adds
  // its own unconditional review triggers on top of this (see stancePipeline).
  const r = fuse({ llmConfidence: 0.9, resolverConfidence: 0.25, ruleConfidence: 0.9 });
  assert.equal(Number(r.confidence.toFixed(3)), 0.705);
  assert.equal(r.needs_review, false);
});

test('inputs are clamped to 0..1 so a bad signal cannot inflate the score', () => {
  assert.equal(fuse({ llmConfidence: 99, resolverConfidence: 99, ruleConfidence: 99 }).confidence, 1);
  assert.equal(fuse({ llmConfidence: -5, resolverConfidence: -5, ruleConfidence: -5 }).confidence, 0);
  assert.equal(fuse({ llmConfidence: NaN }).components.llm, 0);
  assert.equal(fuse({ llmConfidence: 'nonsense' }).components.llm, 0);
});

test('a per-tenant threshold overrides the default', () => {
  const r = fuse({ llmConfidence: 0.8, resolverConfidence: 0.8, ruleConfidence: 0.8, threshold: 0.95 });
  assert.equal(r.threshold, 0.95);
  assert.equal(r.needs_review, true);
});

test('the component breakdown is returned, so a disputed verdict stays diagnosable', () => {
  const r = fuse({ llmConfidence: 0.9, resolverConfidence: 0.5, ruleConfidence: 0.7 });
  assert.deepEqual(r.components, { llm: 0.9, resolver: 0.5, rule: 0.7 });
});

test('resolverConfidenceOf averages the actors and the target', () => {
  assert.equal(resolverConfidenceOf([{ confidence: 0.9 }], { confidence: 0.7 }), 0.8);
  assert.equal(resolverConfidenceOf([{ confidence: 1 }, { confidence: 0 }]), 0.5);
});

test('resolverConfidenceOf returns the low floor when nothing resolved', () => {
  // This is what drags an unresolvable post into review. It is the intent, not a bug.
  assert.equal(resolverConfidenceOf([], null), 0.25);
  assert.equal(resolverConfidenceOf(null, null), 0.25);
});

test('defaults are usable when the extractor returns no confidence at all', () => {
  const r = fuse();
  assert.equal(Number(r.confidence.toFixed(2)), 0.67);
});
