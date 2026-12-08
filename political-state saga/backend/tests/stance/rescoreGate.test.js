/**
 * The two gates that decide whether history gets rewritten.
 *
 * These exist because of a measured near-miss, not a hypothetical. On
 * 2026-12-08 the re-score sweep offered to rewrite 770 real records whose
 * `target_tone` was absent. Had it been applied:
 *
 *   • 259 of 326 mentions (79%) would have gone from a definite stance to
 *     `unrelated` — detail destroyed
 *   • 99 would have INVERTED — `pro_client` → `anti_client_indirect` and
 *     `anti_client` → `pro_client_indirect`
 *
 * An inverted verdict is the worst outcome this codebase can produce: it is
 * confident, well-formed, and backwards, and nothing on screen says so. The
 * gate that permitted it accepted `generic_sentiment || stance` — the tone of
 * the TEXT, and the matrix's own previous OUTPUT. Neither is matrix input.
 *
 * So: no test here asserts arithmetic. They assert that the sweep refuses.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { hasModelOutput, TYPES: SWEEP_TYPES } = require('../../src/scripts/rescore-stance');
const { TYPES: REANALYSE_TYPES, pendingFilter } = require('../../src/scripts/reanalyze-stance');
const { writeAlertVerdict, writeVerdict } = require('../../src/services/stance/mirror');

test('the deterministic sweep requires the matrix\'s INPUT, not its output', async (t) => {
  await t.test('a stored tone makes a record re-scorable', () => {
    assert.equal(hasModelOutput({ target_tone: 'negative' }), true);
  });

  await t.test('a NEUTRAL tone still counts — it is a tone, not an absence', () => {
    // THE ONE RULE: "neutral tone" and "no tone extracted" are different facts,
    // and only the second one blocks a re-score.
    assert.equal(hasModelOutput({ target_tone: 'neutral' }), true);
  });

  await t.test('stance + generic_sentiment WITHOUT a tone is refused', () => {
    // This is the exact shape of all 642 real mentions. The old gate said yes.
    assert.equal(
      hasModelOutput({ stance: 'pro_client', generic_sentiment: 'negative' }),
      false,
      'accepting this is what flattened 79% and inverted 99 records',
    );
  });

  await t.test('generic_sentiment alone is refused — it is the tone of the TEXT', () => {
    assert.equal(hasModelOutput({ generic_sentiment: 'negative' }), false);
  });

  await t.test('a previous stance alone is refused — it is the matrix\'s own output', () => {
    assert.equal(hasModelOutput({ stance: 'anti_client' }), false);
  });

  await t.test('an explicit null tone is refused even beside a confident stance', () => {
    assert.equal(hasModelOutput({ target_tone: null, stance: 'anti_client' }), false);
  });

  await t.test('an empty string is not a tone', () => {
    assert.equal(hasModelOutput({ target_tone: '' }), false);
  });

  await t.test('an empty or missing block is refused rather than throwing', () => {
    assert.equal(hasModelOutput({}), false);
    assert.equal(hasModelOutput(null), false);
    assert.equal(hasModelOutput(undefined), false);
  });
});

test('ONE definition of the field accessors', async (t) => {
  await t.test('every sweep accessor resolves to a real schema path', () => {
    // Reading a field a schema does not define returns undefined and falls
    // through to '' — it does not throw. That is how `textOf` came to read
    // `description`/`text`/`title` on Grievance, which has none of them, and
    // skipped all 642 records as "no text".
    const expect = {
      mentions: ['content.full_text', 'content.text', 'posted_by.handle', 'tagged_account'],
      content: ['text', 'author_handle', 'detected_location.keyword_matched'],
      alerts: ['title', 'description', 'author_handle', 'matched_keywords'],
      news: ['title', 'content', 'source_name', 'keywords_matched'],
    };
    for (const [typeName, paths] of Object.entries(expect)) {
      const Model = SWEEP_TYPES[typeName].model();
      for (const p of paths) {
        assert.ok(Model.schema.path(p), `${typeName}: ${p} is not a path on this schema`);
      }
    }
  });

  await t.test('the accessors actually extract from a realistic document', () => {
    const spec = SWEEP_TYPES.mentions;
    const doc = {
      id: 'g-1',
      content: { full_text: 'the long one', text: 'the short one' },
      posted_by: { handle: '@someone' },
      tagged_account: '@ourparty',
    };
    // full_text wins: `text` is the truncated display copy on some platforms,
    // and scoring the truncation loses the clause that carries the verdict.
    assert.equal(spec.textOf(doc), 'the long one');
    assert.equal(spec.handleOf(doc), '@someone');
    assert.equal(spec.keywordOf(doc), '@ourparty');
  });

  await t.test('a document missing the nested block yields \'\', not a throw', () => {
    const spec = SWEEP_TYPES.mentions;
    assert.equal(spec.textOf({}), '');
    assert.equal(spec.handleOf({}), '');
    assert.equal(spec.keywordOf({}), '');
  });

  await t.test('an ARRAY keyword field is joined, not indexed', () => {
    // Alert.matched_keywords is an array. `d.matched_keyword` (singular) was
    // read for a long time and is not a path on any of these schemas.
    assert.equal(SWEEP_TYPES.alerts.keywordOf({ matched_keywords: ['water', 'roads'] }), 'water roads');
    assert.equal(SWEEP_TYPES.alerts.keywordOf({}), '');
  });
});

test('the re-analysis sweep targets exactly what the gate refused', async (t) => {
  await t.test('it looks for a MISSING tone, in all three ways it can be missing', () => {
    const f = pendingFilter('t-1', REANALYSE_TYPES.mentions, null);
    assert.deepEqual(f['$or'], [
      { 'analysis.target_tone': { $exists: false } },
      { 'analysis.target_tone': null },
      { 'analysis.target_tone': '' },
    ]);
  });

  await t.test('it is tenant-scoped', () => {
    assert.equal(pendingFilter('t-1', REANALYSE_TYPES.mentions, null).tenant_id, 't-1');
  });

  await t.test('human-reviewed records are excluded by default', () => {
    const f = pendingFilter('t-1', REANALYSE_TYPES.mentions, null);
    assert.deepEqual(f['analysis.manual_override'], { $ne: true });
  });

  await t.test('a window is applied to the type\'s own date field', () => {
    const cutoff = new Date('2026-09-01');
    assert.equal(pendingFilter('t-1', REANALYSE_TYPES.mentions, cutoff).post_date.$gte, cutoff);
    assert.equal(pendingFilter('t-1', REANALYSE_TYPES.alerts, cutoff).created_at.$gte, cutoff);
  });

  await t.test('it does NOT claim content — that has its own sanctioned writer', () => {
    // check-stance-writers RULE A allows only mirror.js and
    // backfill-content-political.js to write Content.political. A second writer
    // for one field is the drift this rule exists to prevent.
    assert.deepEqual(Object.keys(REANALYSE_TYPES).sort(), ['alerts', 'mentions']);
  });
});

test('FAIL CLOSED: the stance writers refuse without a tenant', async (t) => {
  await t.test('writeAlertVerdict throws rather than guessing a database', async () => {
    await assert.rejects(
      () => writeAlertVerdict({ analysis: { stance: 'anti_client' }, alertId: 'a-1' }),
      /outside a tenant context/i,
    );
  });

  await t.test('writeVerdict throws the same way', async () => {
    await assert.rejects(
      () => writeVerdict({ analysis: { stance: 'anti_client' }, grievanceId: 'g-1' }),
      /outside a tenant context/i,
    );
  });

  await t.test('and both refuse an empty payload', async () => {
    const { runWithTenant } = require('../../src/config/tenantContext');
    await assert.rejects(
      () => runWithTenant({ tenantId: 't-1' }, () => writeAlertVerdict({ alertId: 'a-1' })),
      /requires an analysis payload/i,
    );
    await assert.rejects(
      () => runWithTenant({ tenantId: 't-1' }, () => writeAlertVerdict({ analysis: { stance: 'neutral' } })),
      /requires an alertId/i,
    );
  });
});

test('the replaced verdict is kept, so a bad sweep is reversible', async (t) => {
  await t.test('stance_previous is declared on all four schemas', () => {
    // Undeclared, Mongoose strict mode drops the copy SILENTLY — the sweep
    // would report a clean backup it never wrote.
    const G = require('../../src/models/Grievance');
    const C = require('../../src/models/Content');
    const A = require('../../src/models/Alert');
    const N = require('../../src/models/NewsArticle');
    assert.ok(G.schema.path('analysis.stance_previous'), 'Grievance');
    assert.ok(C.schema.path('political.stance_previous'), 'Content');
    assert.ok(A.schema.path('political.stance_previous'), 'Alert');
    assert.ok(N.schema.path('analysis').schema.path('stance_previous'), 'NewsArticle');
  });

  await t.test('it carries NO enum, so legacy values can be archived', () => {
    // An archival copy must accept what was actually stored, including the
    // legacy pro_target/anti_target vocabulary and ''. An enum here would fail
    // validation on exactly the old records it exists to protect.
    const G = require('../../src/models/Grievance');
    const path = G.schema.path('analysis.stance_previous');
    const validators = (path.validators || []).map((v) => v.type);
    assert.ok(!validators.includes('enum'),
      'an enum would reject the legacy values this field exists to preserve');
  });
});
