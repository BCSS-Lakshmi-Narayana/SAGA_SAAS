/**
 * sentimentLabels.test.js — the label contract for the three feeds.
 *
 * WHY THIS EXISTS, AND WHY IT IS NOT A JEST TEST
 * ─────────────────────────────────────────────────
 * `src/lib/sentiment.js` decides the words a user reads on every alert, mention and
 * article card. It had no coverage at all, and its failures are the quiet kind: a wrong
 * label still renders, still looks confident, and simply says the opposite of the truth.
 *
 * This app has no jest suite set up, so rather than stand one up, the module is
 * transpiled here with the @babel/core already in node_modules and exercised under the
 * plain `node --test` runner the backend uses:
 *
 *     npm run test:labels
 *
 * ── THE TWO BUGS THIS FILE PINS ──────────────────────────────────────────────────
 *
 * 1. INVERTED VERDICT. The alert cards printed the badge off `risk_level`:
 *       (risk==='high'||'critical') ? 'negative' : risk==='medium' ? 'moderate' : 'positive'
 *    An attack on the OPPOSITION is high-risk content and GOOD news for the client, and
 *    it rendered "negative". The label said the opposite of the truth.
 *
 * 2. UNKNOWN READ AS GOOD NEWS. That same expression made every alert without a risk
 *    level — velocity spikes, new_post, captured stories, none of which run the
 *    political pipeline — fall to the final arm and render green "positive". The posts
 *    nobody had judged looked the safest on the page.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

// ── load the ESM module under test ──────────────────────────────────────────────
const S = (() => {
  const babel = require('@babel/core');
  const file = path.resolve(__dirname, '../src/lib/sentiment.js');
  const code = babel.transformSync(fs.readFileSync(file, 'utf8'), {
    plugins: [require.resolve('@babel/plugin-transform-modules-commonjs')],
    configFile: false,
    babelrc: false,
  }).code;
  const m = new Module(file);
  m._compile(code, file);
  return m.exports;
})();

/**
 * THE display rule, mirrored from components/StanceBadge.jsx -> VerdictBadge.
 * Stance label when the pipeline stored one; raw sentiment label otherwise.
 */
const badge = (verdict, sentiment) => {
  if (verdict && !verdict.inferred) {
    return { kind: 'stance', text: verdict.label, indirect: Boolean(verdict.indirect) };
  }
  return sentiment
    ? { kind: 'sentiment', text: S.sentimentLabel(sentiment) }
    : { kind: 'none', text: null };
};

const alertBadge = (a, content) => badge(S.getAlertStance(a), S.getAlertSentiment(a, content));
const mentionBadge = (g) => badge(S.getGrievanceStance(g), S.getGrievanceSentiment(g));
const articleBadge = (n) => badge(S.getNewsStance(n), S.getNewsSentiment(n));

// ════════════════════════ 1. the inverted verdict ════════════════════════════════

test('ALERTS: an attack on the opposition reads "supportive", not "negative"', () => {
  // The headline bug. Negative TONE, positive EFFECT on the client.
  const alert = {
    risk_level: 'high',
    analysis: { stance: 'pro_client', generic_sentiment: 'negative' },
  };
  const b = alertBadge(alert);
  assert.strictEqual(b.kind, 'stance');
  assert.strictEqual(b.text, 'supportive');
});

test('ALERTS: an attack on the client reads "opposing"', () => {
  const alert = { risk_level: 'high', analysis: { stance: 'anti_client', generic_sentiment: 'negative' } };
  assert.deepStrictEqual(alertBadge(alert).text, 'opposing');
});

test('MENTIONS and ARTICLES agree with ALERTS on the same verdict', () => {
  // RULE 1: one read order. The same stored stance must produce the same word on
  // all three feeds — three components once derived it three different ways.
  const stance = 'pro_client';
  const tone = 'negative';
  assert.strictEqual(
    alertBadge({ analysis: { stance, generic_sentiment: tone } }).text, 'supportive');
  assert.strictEqual(
    mentionBadge({ analysis: { stance, generic_sentiment: tone, analyzed_at: 'x' } }).text, 'supportive');
  assert.strictEqual(
    articleBadge({ analysis: { stance, generic_sentiment: tone, analyzed_at: 'x' } }).text, 'supportive');
});

// ════════════════════════ 2. unknown is not good news ════════════════════════════

test('ALERTS: a never-analysed low-risk alert does NOT read positive', () => {
  // This is the exact record the old expression painted green: a velocity spike with
  // no political analysis and risk_level 'low'.
  const b = alertBadge({ alert_type: 'velocity', risk_level: 'low' });
  assert.notStrictEqual(b.text, 'Positive');
  assert.strictEqual(b.text, 'Neutral');
});

test('ALERTS: an alert with no risk level at all does NOT read positive', () => {
  const b = alertBadge({ alert_type: 'new_post' });
  assert.strictEqual(b.text, 'Neutral');
});

test('ALERTS: risk implies a negative tone, but low risk never implies a positive one', () => {
  // Risk follows tone upward only. 'low' is shared by positive AND neutral posts, so
  // it cannot claim good news.
  for (const level of ['medium', 'high', 'critical']) {
    assert.strictEqual(S.getAlertSentiment({ risk_level: level }), 'negative', level);
  }
  assert.strictEqual(S.getAlertSentiment({ risk_level: 'low' }), 'neutral');
});

test('an unresolved stance never produces a stance label', () => {
  // It must fall through to the sentiment badge rather than assert a verdict the
  // pipeline did not reach.
  assert.strictEqual(alertBadge({ analysis: { generic_sentiment: 'negative' } }).kind, 'sentiment');
  assert.strictEqual(S.getAlertStance({ analysis: {} }).inferred, true);
});

// ════════════════════════ the one-badge rule ═════════════════════════════════════

test('stance and sentiment are never shown together', () => {
  // Showing both restated the same thing in two vocabularies, and when they disagreed
  // (negative tone + supportive stance) they read as a contradiction.
  const withStance = alertBadge({ analysis: { stance: 'anti_client', generic_sentiment: 'negative' } });
  assert.strictEqual(withStance.kind, 'stance');
  const withoutStance = alertBadge({ analysis: { generic_sentiment: 'negative' } });
  assert.strictEqual(withoutStance.kind, 'sentiment');
});

test('the indirect family is marked, not silently merged into supportive', () => {
  const b = alertBadge({ analysis: { stance: 'pro_client_indirect', generic_sentiment: 'negative' } });
  assert.strictEqual(b.text, 'supportive');
  assert.strictEqual(b.indirect, true, 'indirect support must be distinguishable');
});

// ════════════════════════ legacy vocabulary stays readable ═══════════════════════

test('legacy pro_target / anti_target rows still resolve', () => {
  // Records written before the rename. Dropping them would relabel history as
  // whatever the fallback happened to be.
  assert.strictEqual(
    alertBadge({ political: { stance: 'pro_target' }, analysis: { generic_sentiment: 'negative' } }).text,
    'supportive');
  assert.strictEqual(
    mentionBadge({ analysis: { stance: 'anti_target', analyzed_at: 'x' } }).text,
    'opposing');
});

test('ALERTS read the political block when analysis has no stance', () => {
  // mirror.js writes an Alert's verdict under `political`, not `analysis`.
  assert.strictEqual(alertBadge({ political: { stance: 'anti_client' } }).text, 'opposing');
});

// ════════════════════════ raw sentiment read order ═══════════════════════════════

test('generic_sentiment wins over the legacy flat sentiment field', () => {
  // The flat field is pre-stance. On a re-scored record it holds a stale value, and
  // reading it first would show the old verdict.
  assert.strictEqual(
    S.getGrievanceSentiment({ analysis: { generic_sentiment: 'negative', sentiment: 'positive' } }),
    'negative');
});

test('the legacy flat sentiment is still read when it is all there is', () => {
  assert.strictEqual(S.getGrievanceSentiment({ analysis: { sentiment: 'positive' } }), 'positive');
});

test("'moderate' still resolves — it is the retired name for neutral", () => {
  assert.strictEqual(S.normalizeSentiment('moderate'), 'neutral');
  assert.strictEqual(S.getGrievanceSentiment({ analysis: { sentiment: 'moderate' } }), 'neutral');
});

test('client_sentiment is NOT read as the raw tone', () => {
  // THE ONE RULE. client_sentiment is the effect on the client; using it as the tone
  // is the conflation this whole subsystem exists to prevent.
  const tone = S.getGrievanceSentiment({ analysis: { client_sentiment: 'positive' } });
  assert.strictEqual(tone, 'neutral', 'client_sentiment must not supply the raw tone');
});

// ════════════════════════ articles: absent vs neutral ════════════════════════════

test('ARTICLES: no tone stored yields no badge rather than a claimed neutral', () => {
  const b = articleBadge({ analysis: { analyzed_at: 'x' } });
  assert.strictEqual(b.kind, 'none');
  assert.strictEqual(S.getNewsSentiment({ analysis: {} }), null);
});

test("ARTICLES: the stored stance default of '' counts as unscored", () => {
  // NewsArticle.analysis.stance defaults to '' rather than null.
  const b = articleBadge({ analysis: { stance: '', generic_sentiment: 'negative', analyzed_at: 'x' } });
  assert.strictEqual(b.kind, 'sentiment');
  assert.strictEqual(b.text, 'Negative');
});

// ════════════════════════ review flag ═══════════════════════════════════════════

test('needsReview finds the flag wherever each feed stores it', () => {
  assert.strictEqual(S.needsReview({ analysis: { needs_review: true } }), true);
  assert.strictEqual(S.needsReview({ political: { needs_review: true } }), true);
  assert.strictEqual(S.needsReview({ needs_review: true }), true);
  assert.strictEqual(S.needsReview({ analysis: {} }), false);
});

// ═════════ DELIBERATE DIVERGENCE FROM KARNATAKA (do not "align" this) ═══════════
//
// Karnataka is a SINGLE-CLIENT app. Two things in its lib/sentiment.js are shaped by
// that and must NOT be copied here:
//
//   1. Its STANCE_LABELS hardcode `pro_bsk` / `anti_bsk` — one client baked into the
//      label table. A multi-tenant app cannot name a client in shared code.
//
//   2. Its getAlertStance passes the RAW TONE as the stance fallback:
//         resolveStance(stance, getAlertSentiment(alert, content))
//      so a positive-toned post with no stored stance is inferred "supportive". That
//      works in a one-client app where sentiment was effectively the stance's tone.
//      Here it is a direct ONE RULE violation: tone is not client effect, and
//      "positive tone therefore good for you" is the precise conflation this whole
//      subsystem exists to prevent. We pass `client_sentiment` instead.
//
// These tests exist so a future change that makes us "match Karnataka" fails loudly.

test('raw tone must NEVER be inferred into a stance label', () => {
  // A post with positive TONE and no stored stance, and no client-relative verdict.
  // Karnataka would call this "supportive". For a tenant it says nothing of the kind:
  // praise for a rival is positive in tone and bad news for the client.
  const r = S.getGrievanceStance({ analysis: { generic_sentiment: 'positive' } });
  assert.strictEqual(r.inferred, true, 'no stance was stored, so this must be inferred');
  assert.strictEqual(r.label, 'neutral',
    'positive TONE must not become a supportive STANCE — that is THE ONE RULE');
});

test('negative tone must NEVER be inferred into an opposing stance', () => {
  const r = S.getGrievanceStance({ analysis: { generic_sentiment: 'negative' } });
  assert.strictEqual(r.label, 'neutral',
    'negative tone is not evidence the post opposes the client — it may attack their rival');
});

test('the stance fallback is client_sentiment, which IS client-relative', () => {
  // client_sentiment already answers "good or bad for this client", so inferring a
  // label from it is legitimate — it is only marked `inferred` because no explicit
  // stance value was stored.
  const r = S.getGrievanceStance({ analysis: { client_sentiment: 'positive' } });
  assert.strictEqual(r.label, 'supportive');
  assert.strictEqual(r.inferred, true, 'still inferred: no stance value was stored');
});

test('no hardcoded client name appears in the label vocabulary', () => {
  // Karnataka has pro_bsk / anti_bsk. A tenant-scoped app must not name a client in
  // shared code — the tenant supplies its own ally/opposition party codes.
  const keys = Object.keys(S.STANCE_LABELS).join(',');
  assert.doesNotMatch(keys, /bsk/i, 'single-client vocabulary must not be ported');
});

// ════════════════════════ the rationale under the badge ══════════════════════════

test("getReasoning never returns Pass A's generic reasoning", () => {
  // THE BUG. `llm_analysis.reasoning` is an earlier, separate LLM call whose own
  // political read is not what the badge shows. Printing it under a "supportive"
  // label is what made the explanation argue against the verdict above it.
  const record = {
    analysis: {
      stance: 'pro_client',
      stance_rationale: 'Attacks the opposition leader, which benefits the client.',
      llm_analysis: { reasoning: 'This post is hostile and negative in tone.' },
    },
  };
  const text = S.getReasoning(record);
  assert.match(text, /benefits the client/);
  assert.doesNotMatch(text, /hostile and negative/);
});

test('stance_rationale outranks political_reasoning', () => {
  // stance_rationale is the Stage 5 matrix's own reasoning — the only field that
  // explains the stance actually displayed.
  const text = S.getReasoning({
    analysis: { stance_rationale: 'matrix: ally attacked by rival', political_reasoning: 'model: negative' },
  });
  assert.strictEqual(text, 'matrix: ally attacked by rival');
});

test('ALERTS: the rationale is read from the political block', () => {
  // mirror.js stores an alert's verdict under `political`, and Alert.political has
  // stance_rationale but NO `reasoning` field at all.
  assert.strictEqual(
    S.getReasoning({ political: { stance_rationale: 'rival indicted' } }),
    'rival indicted');
});

test('CONTENT: political.reasoning is still read', () => {
  assert.strictEqual(S.getReasoning({ political: { reasoning: 'content rationale' } }), 'content rationale');
});

test('getReasoning returns empty string when there is no political rationale', () => {
  // So a caller can fall back to its own generic explanation instead of rendering a
  // blank panel. NewsArticle has no rationale field, so articles always land here.
  assert.strictEqual(S.getReasoning({ analysis: { llm_analysis: { reasoning: 'pass A' } } }), '');
  assert.strictEqual(S.getReasoning({}), '');
  assert.strictEqual(S.getReasoning(null), '');
});

// ════════════════════════ vocabulary agreement with the backend ══════════════════

test('the four display labels match the backend LABEL_TO_STANCES keys', () => {
  // backend/src/utils/stanceFilter.js keys the chip filters by these exact words. A
  // rename on one side without the other gives a chip that returns nothing.
  const labels = new Set(Object.values(S.STANCE_LABELS).map((v) => v.label));
  assert.deepStrictEqual([...labels].sort(), ['neutral', 'opposing', 'supportive', 'unrelated']);
});

test('every stance the backend can store resolves to a label here', () => {
  // Mirrors ALL_STANCES in backend/src/utils/stanceFilter.js.
  const stored = [
    'pro_client', 'pro_client_indirect', 'pro_target', 'pro_target_indirect',
    'anti_client', 'anti_client_indirect', 'anti_target', 'anti_target_indirect',
    'neutral', 'unrelated',
  ];
  for (const v of stored) {
    const r = S.resolveStance(v);
    assert.strictEqual(r.inferred, false, `${v} did not resolve to a stored label`);
    assert.ok(r.label, `${v} produced no label`);
  }
});

test('tone classes exist for every label, so no chip renders unstyled', () => {
  for (const { tone } of Object.values(S.STANCE_LABELS)) {
    assert.ok(S.stanceClasses(tone), `no classes for tone ${tone}`);
    assert.ok(S.sentimentBadgeClass(tone), `no badge class for ${tone}`);
    assert.ok(S.sentimentBorderClass(tone), `no border class for ${tone}`);
  }
});

test('neutral is grey, not amber — it carries no risk', () => {
  // An amber neutral reads as a warning about a post that is merely unremarkable.
  assert.match(S.sentimentBadgeClass('neutral'), /slate/);
  assert.match(S.sentimentBorderClass('neutral'), /slate/);
});
