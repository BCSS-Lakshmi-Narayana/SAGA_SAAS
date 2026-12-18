/**
 * Complete-or-pending across every writer (P6), engagement-only polls (P11) and the
 * review floor default (P12). A failed or fallback analysis must never be stored as a
 * neutral/unrelated verdict; it stays pending and the retry sweep re-runs it.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

process.env.TENANT_DB_MODE = process.env.TENANT_DB_MODE || 'shared';

const { STATUS } = require('../../src/models/analysisState');
const { buildEngine } = require('../../src/services/stance/engineBuilder');
const { KARNATAKA_INC } = require('../stance/fixtures/rosters');

const complete = {
  analysisData: {
    analysis_complete: true, analysis_incomplete_reasons: [],
    stance: 'pro_client', sentiment: 'positive', risk_level: 'low',
  },
  sentiment: 'positive',
  videoTranscript: null,
};
const fallback = {
  analysisData: {
    analysis_complete: false, analysis_incomplete_reasons: ['stance_llm_fallback'],
    stance: 'unrelated', sentiment: 'neutral', risk_level: 'low',
  },
  sentiment: 'neutral',
  videoTranscript: null,
};

test('P6 mentions saved at fetch time', async (t) => {
  const { preSaveAnalysisFields } = require('../../src/services/grievanceService');

  await t.test('a complete result becomes the verdict and is marked complete', () => {
    const f = preSaveAnalysisFields(complete);
    assert.equal(f.analysis_status, STATUS.COMPLETE);
    assert.equal(f.analysis.stance, 'pro_client');
    assert.ok(f.analysis_completed_at instanceof Date);
  });

  await t.test('a fallback result stores NO verdict and is pending', () => {
    const f = preSaveAnalysisFields(fallback);
    assert.equal(f.analysis_status, STATUS.PENDING);
    assert.equal(f.analysis, undefined, 'unrelated/neutral from a fallback must not be saved');
    assert.equal(f.analysis_attempts, 1);
    assert.equal(f.analysis_error, 'stance_llm_fallback');
  });

  await t.test('no result or a thrown error is pending with the reason', () => {
    assert.equal(preSaveAnalysisFields(null).analysis_status, STATUS.PENDING);
    const f = preSaveAnalysisFields(null, new Error('ollama timeout'));
    assert.equal(f.analysis_status, STATUS.PENDING);
    assert.equal(f.analysis_error, 'error: ollama timeout');
  });
});

test('P6 the retry sweep can read a mention\'s text', () => {
  const src = fs.readFileSync(require.resolve('../../src/services/analysisRetryService.js'), 'utf8');
  assert.match(src, /'content\.text': 1/, 'Grievance keeps its text in content.text');
  const idx = fs.readFileSync(require.resolve('../../src/index.js'), 'utf8');
  assert.match(idx, /record\.content\?\.text \|\| record\.text/);
  assert.match(idx, /posts:\s*\{\s*model: Content/, 'monitored-source posts are swept too');
});

test('P6 monitor and news writers check completeness', () => {
  const mon = fs.readFileSync(require.resolve('../../src/services/monitorService.js'), 'utf8');
  assert.match(mon, /if \(!isAnalysisComplete\(analysisData\)\) \{\s*await markAnalysisPending\(Content/);
  assert.match(mon, /analysis_status: 'complete'/);
  const rss = fs.readFileSync(require.resolve('../../src/services/rssAnalysisService.js'), 'utf8');
  assert.match(rss, /if \(!isAnalysisComplete\(result\)\)/);
  assert.match(rss, /analysis_attempts: \{ \$not: \{ \$gte: MAX_ANALYSIS_ATTEMPTS \} \}/,
    'a failing article must stop being picked');
});

test('P11 an engagement-only poll does not re-run the model', () => {
  const mon = fs.readFileSync(require.resolve('../../src/services/monitorService.js'), 'utf8');
  assert.match(mon, /const needsAnalysis = !content\.is_update \|\| content\.analysis_status === 'pending';/);
  assert.match(mon, /const analysis = needsAnalysis\s*\?\s*await performFullAnalysis/);
});

test('P12 review floor: null means the default, not 0', () => {
  const build = (floor) => buildEngine({
    tenantId: 't', entities: KARNATAKA_INC.entities,
    config: { ...KARNATAKA_INC.config, review_confidence_floor: floor },
  }).reviewConfidenceFloor;
  assert.equal(build(null), null);
  assert.equal(build(''), null);
  assert.equal(build(undefined), null);
  assert.equal(build(0.6), 0.6);
  assert.equal(build('0.5'), 0.5);
});
