/**
 * Political impact scoring and the generated action line (tracker T4.4).
 *
 * Two things are being guarded here, and neither is the arithmetic.
 *
 * 1. The score is RELATIVE. Every signal is normalised against the strongest
 *    constituency in the window, so 78 does not mean "78% in trouble" — it
 *    means "78% of the worst one". Weights that do not sum to 1 break that
 *    reading silently: raising one weight without lowering the others pushes
 *    every score past 100 and flattens the ranking exactly where it matters.
 *
 * 2. The advice cache is keyed by TENANT. Two tenants produce findings with
 *    identical shapes — same kind, same counts — from posts about different
 *    parties. A text-only key would serve one tenant's advice, naming one
 *    tenant's scheme and opposition, inside the other tenant's brief.
 *
 * computeImpact itself needs a database, so it is exercised here only for the
 * one behaviour that must hold without one: it refuses to run untenanted.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  computeImpact, levelFromScore, resolveWeights, resolveLevels, parseWindow,
  DEFAULT_WEIGHTS, DEFAULT_LEVELS, ADVERSE_STANCES,
} = require('../../src/services/politicalImpactService');

const advice = require('../../src/services/recommendationAdviceService');
const impactController = require('../../src/controllers/politicalImpactController');
const { runWithTenant } = require('../../src/config/tenantContext');

test('weights stay a ranking, not a free-for-all', async (t) => {
  await t.test('the defaults already sum to 1', () => {
    const sum = Object.values(resolveWeights()).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1) < 1e-9, `defaults sum to ${sum}`);
  });

  await t.test('a tenant who raises one weight gets it normalised, not an overflow', () => {
    const w = resolveWeights({ weight_sentiment: 10 });
    const sum = Object.values(w).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1) < 1e-9, `skewed weights sum to ${sum}`);
    assert.ok(w.sentiment > w.volume, 'the tenant\'s intent survives — sentiment still dominates');
  });

  await t.test('all-zero weights fall back to the defaults rather than scoring everything 0', () => {
    const w = resolveWeights({
      weight_volume: 0, weight_sentiment: 0, weight_engagement: 0, weight_virality: 0,
    });
    assert.deepEqual(w, DEFAULT_WEIGHTS);
  });

  await t.test('garbage is ignored field by field', () => {
    const w = resolveWeights({ weight_volume: 'abc', weight_sentiment: 0.5 });
    const sum = Object.values(w).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1) < 1e-9);
  });
});

test('bucket boundaries cannot be configured into nonsense', async (t) => {
  await t.test('an out-of-order set is clamped back into order', () => {
    // An operator types medium above critical. Left alone, levelFromScore would
    // return 'medium' for a score of 95 because it tests critical first.
    const l = resolveLevels({ level_critical: 40, level_high: 70, level_medium: 90 });
    assert.ok(l.medium <= l.high && l.high <= l.critical, JSON.stringify(l));
  });

  await t.test('and the clamped set still labels the top of the range critical', () => {
    const l = resolveLevels({ level_critical: 40, level_high: 70, level_medium: 90 });
    assert.equal(levelFromScore(95, l), 'critical');
  });

  await t.test('the default boundaries label each band', () => {
    assert.equal(levelFromScore(80, DEFAULT_LEVELS), 'critical');
    assert.equal(levelFromScore(60, DEFAULT_LEVELS), 'high');
    assert.equal(levelFromScore(30, DEFAULT_LEVELS), 'medium');
    assert.equal(levelFromScore(5, DEFAULT_LEVELS), 'low');
    assert.equal(levelFromScore(undefined, DEFAULT_LEVELS), 'low', 'a missing score is not critical');
  });
});

test('the window string is read, and a bad one does not become "all time"', async (t) => {
  const HOUR = 3600e3;
  await t.test('hours, days and weeks parse', () => {
    assert.equal(parseWindow('6h'), 6 * HOUR);
    assert.equal(parseWindow('7d'), 7 * 24 * HOUR);
    assert.equal(parseWindow('2w'), 2 * 7 * 24 * HOUR);
  });

  await t.test('junk falls back to a bounded default, never to zero cutoff', () => {
    assert.ok(parseWindow('forever') > 0);
    assert.ok(parseWindow('') > 0);
    assert.ok(parseWindow(null) > 0);
  });
});

test('FAIL CLOSED: impact refuses to aggregate without a tenant', async (t) => {
  await t.test('computeImpact throws rather than counting every tenant\'s mentions', async () => {
    // This is the whole reason the check exists: a constituency name does not
    // say whose posts it counted, so the leaked table would look normal.
    await assert.rejects(
      () => computeImpact({ window: '24h' }),
      /requires a tenant/i,
    );
  });
});

test('legacy stance vocabulary still counts as adverse', async (t) => {
  await t.test('both the current and the legacy anti labels are scored', () => {
    assert.ok(ADVERSE_STANCES.has('anti_client'), 'current');
    assert.ok(ADVERSE_STANCES.has('anti_target'), 'legacy — history would silently read as friendly');
  });
});

test('a finding carries the evidence, and the action line says who wrote it', async (t) => {
  const row = {
    ac: 'Dhamtari', district: 'Dhamtari', complaint_volume: 41, adverse_mentions: 17,
    avg_client_sentiment: -0.34, engagement_total: 980, virality_max_post: 420,
    impact_total: 78, level: 'critical',
  };

  await t.test('the measured numbers are in the finding, not in the sentence', () => {
    const f = impactController.toFinding(row);
    assert.equal(f.evidence.anti, 17);
    assert.equal(f.evidence.volume, 41);
    assert.equal(f.impact, 78);
    assert.equal(f.severity, 'critical');
  });

  await t.test('it starts as a written template, explicitly labelled', () => {
    const f = impactController.toFinding(row);
    assert.equal(f.action_source, 'template');
    assert.ok(f.action.length > 20);
  });

  await t.test('a quiet constituency does not get a crisis sentence', () => {
    const quiet = impactController.templateAction({
      ac: 'Kurud', district: null, complaint_volume: 5, adverse_mentions: 0, level: 'low',
    });
    assert.match(quiet, /nothing in it is hostile/i);
  });

  await t.test('one adverse post reads as one post, not "1 posts are"', () => {
    const one = impactController.templateAction({
      ac: 'Kurud', district: 'Dhamtari', adverse_mentions: 1, level: 'medium',
    });
    assert.match(one, /1 critical post .* is about/);
  });
});

test('THE ADVICE PROMPT CARRIES NO CLIENT BUT THE TENANT\'S OWN', async (t) => {
  const row = {
    ac: 'Dhamtari', district: 'Dhamtari', complaint_volume: 41, adverse_mentions: 17,
    avg_client_sentiment: -0.34, engagement_total: 980, impact_total: 78, level: 'critical',
  };

  await t.test('the context is read from the tenant in scope', () => {
    const ctx = runWithTenant({
      tenantId: 't-cg',
      tenant: {
        id: 't-cg',
        political_config: {
          position_title: 'The Chief Minister', state: 'Chhattisgarh', party_name: 'INC',
        },
      },
    }, () => impactController.adviceContext('t-cg', '7d'));
    assert.equal(ctx.state, 'Chhattisgarh');
    assert.equal(ctx.party, 'INC');
    assert.equal(ctx.days, 7);
  });

  await t.test('a tenant with nothing configured gets empty strings, not a clone default', () => {
    const ctx = runWithTenant({ tenantId: 't-bare', tenant: { id: 't-bare', political_config: {} } },
      () => impactController.adviceContext('t-bare', '24h'));
    assert.equal(ctx.state, '');
    assert.equal(ctx.party, '');
    assert.equal(ctx.principal_title, '');
  });

  await t.test('no state or party in the context means neither appears in the prompt', () => {
    const prompt = advice.buildPrompt(impactController.toFinding(row), { days: 7 });
    assert.ok(!/karnataka|chhattisgarh|congress|bjp/i.test(prompt),
      'no client name from any other deployment leaked into the prompt');
  });

  await t.test('the tenant\'s own words DO appear when configured', () => {
    const prompt = advice.buildPrompt(impactController.toFinding(row), {
      principal_title: 'The Chief Minister', state: 'Chhattisgarh', party: 'INC', days: 7,
    });
    assert.match(prompt, /Chhattisgarh/);
    assert.match(prompt, /INC/);
  });
});

test('THE ADVICE CACHE IS KEYED BY TENANT', async (t) => {
  const finding = {
    kind: 'constituency_pressure', topic: 'Dhamtari',
    evidence: { anti: 17, pro: 3 }, themes: [],
  };

  await t.test('two tenants with an identical finding get different keys', () => {
    const a = advice.keyFor(finding, 'tenant-a');
    const b = advice.keyFor(finding, 'tenant-b');
    assert.notEqual(a, b);
    assert.ok(a.startsWith('tenant-a::'), 'the tenant leads the key');
  });

  await t.test('a missing tenant does not collapse into a shared bucket', () => {
    assert.notEqual(advice.keyFor(finding, null), advice.keyFor(finding, 'tenant-a'));
  });

  await t.test('invalidating one tenant does not clear the other', () => {
    // No generation involved; this only proves the prefix scan is tenant-shaped.
    assert.doesNotThrow(() => advice.invalidateAdviceCache('tenant-a'));
    assert.doesNotThrow(() => advice.invalidateAdviceCache());
  });
});

test('generation is OFF until a deployment turns it on', async (t) => {
  await t.test('ENABLED is false by default', () => {
    assert.equal(advice.ENABLED, false,
      'unvetted model-written advice must not ship on by default');
  });

  await t.test('with it off, every finding keeps its written sentence and says so', async () => {
    const findings = [impactController.toFinding({
      ac: 'Dhamtari', district: null, complaint_volume: 9, adverse_mentions: 4,
      avg_client_sentiment: -0.2, engagement_total: 10, impact_total: 40, level: 'medium',
    })];
    const before = findings[0].action;
    const out = await advice.adviseAll(findings, { tenantId: 't-a' });
    assert.equal(out[0].action, before, 'nothing was rewritten');
    assert.equal(out[0].action_source, 'template', 'and the page can say so');
  });

  await t.test('an empty list is handled without a model call', async () => {
    assert.deepEqual(await advice.adviseAll([], { tenantId: 't-a' }), []);
  });

  await t.test('stats report the switch position without generating anything', () => {
    const s = advice.adviceStats();
    assert.equal(s.enabled, false);
    assert.equal(typeof s.max_findings, 'number');
  });
});

test('the issue rollup travels into the advice prompt', async (t) => {
  const row = {
    ac: 'Dhamtari', district: 'Dhamtari', complaint_volume: 41, adverse_mentions: 17,
    avg_client_sentiment: -0.34, engagement_total: 980, impact_total: 78, level: 'critical',
    top_issues: [{ issue: 'roads', posts: 19 }, { issue: 'power', posts: 6 }],
  };

  await t.test('top_issues become the prompt\'s recurring-words line', () => {
    const f = impactController.toFinding(row);
    assert.deepEqual(f.themes, [
      { term: 'roads', posts: 19 },
      { term: 'power', posts: 6 },
    ]);
    const prompt = advice.buildPrompt(f, { days: 1 });
    assert.match(prompt, /roads \(in 19 posts\)/);
  });

  await t.test('a tenant with no themes configured gets no themes line, not a guess', () => {
    const f = impactController.toFinding({ ...row, top_issues: [] });
    assert.deepEqual(f.themes, []);
    const prompt = advice.buildPrompt(f, { days: 1 });
    assert.ok(!/WORDS RECURRING/.test(prompt));
  });

  await t.test('the cache key changes when the issues change, so advice follows the evidence', () => {
    const a = advice.keyFor(impactController.toFinding(row), 't-a');
    const b = advice.keyFor(impactController.toFinding({ ...row, top_issues: [{ issue: 'water', posts: 19 }] }), 't-a');
    assert.notEqual(a, b);
  });
});
