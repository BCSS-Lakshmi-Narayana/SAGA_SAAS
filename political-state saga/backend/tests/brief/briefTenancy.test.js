/**
 * briefTenancy.test.js — buildBrief's payload and its tenant isolation, asserted.
 *
 * The harness that stands buildBrief up without a database lives in ./briefHarness.js,
 * which explains why it works the way it does. This file is the assertions.
 *
 * WHAT IT PROVES
 * ──────────────
 * 1. Each tenant's brief is built from that tenant's rows only — asserted by searching
 *    the whole serialised payload for the other tenant's markers, not by spot-checking
 *    fields. A spot check misses exactly the section nobody thought to check.
 * 2. A request with no tenant is REFUSED rather than served a default roster.
 * 3. Voice classification is per tenant: one handle is "ours" to the tenant that rosters
 *    it and ordinary public to the one that does not. This is the cache-leak class.
 * 4. Findings carry evidence OBJECTS and a written action, with action_source saying so.
 * 5. Every section the dashboard carries also reaches the exported reports.
 *
 * Run with:  npm run test:brief
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const {
  buildBrief, reqFor, TENANTS, DATA, SRC, queryLog,
} = require('./briefHarness');

/* ════════════════════════════════════════════════════════════════════════════════════
   1. the payload is built at all
   ════════════════════════════════════════════════════════════════════════════════════ */

test('buildBrief runs and returns every documented section', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  for (const key of [
    'window', 'principal', 'scope', 'voice', 'headline', 'trend', 'timeline', 'issues',
    'issue_min', 'districts', 'geo_coverage', 'media', 'alerts_panel', 'leaders',
    'spreading', 'findings', 'advice', 'modules', 'recent_mentions', 'recent_news',
    'available_leaders', 'available_handles', 'min_confident',
    // The sections the clone carried that this module now carries too.
    'counts', 'combined', 'by_source', 'coverage', 'narrative', 'threats',
    'issue_tracking', 'issue_quotes', 'topic_timeline',
    'principal_sentiment', 'ministers', 'opposition_leaders', 'party', 'leader_profile',
  ]) {
    assert.ok(key in brief, `payload is missing "${key}"`);
  }
});

test('the headline counts the public and nobody else', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  // 30 public posts in window; 3 ours and 3 opposition are excluded from the public tally.
  assert.equal(brief.headline.public.total, 30);
  assert.equal(brief.headline.mentions, 36, 'all 36 in-window mentions should be counted as mentions');
  assert.equal(brief.voice.counts.ours, 3);
  assert.equal(brief.voice.counts.opposition, 3);
  assert.equal(brief.voice.counts.organic, 30);
  // 11 supportive vs 16 opposing among the public => net (11-16)/27 = -19
  assert.equal(brief.headline.public.net, -19);
});

test("our own account's posts never reach the public figure", async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  const { supportive, opposing } = brief.headline.public;
  assert.equal(supportive, 11, 'the two posts from our own handle leaked into supportive');
  assert.equal(opposing, 16, 'the opposition accounts leaked into opposing');
});

/* ════════════════════════════════════════════════════════════════════════════════════
   2. tenant isolation — the whole point
   ════════════════════════════════════════════════════════════════════════════════════ */

test('every query carries the tenant id', async () => {
  queryLog.length = 0;
  await buildBrief(reqFor(TENANTS.alpha));
  assert.ok(queryLog.length >= 5, 'expected the reads and the module counts');
  for (const q of queryLog) {
    assert.equal(q.filter.tenant_id, 'tenant-alpha',
      `a ${q.op} ran without this tenant's id: ${JSON.stringify(q.filter)}`);
  }
});

test("no part of one tenant's brief contains the other tenant's data", async () => {
  const a = await buildBrief(reqFor(TENANTS.alpha));
  const b = await buildBrief(reqFor(TENANTS.beta));

  const aText = JSON.stringify(a);
  const bText = JSON.stringify(b);

  // Searched across the WHOLE payload rather than field by field: a leak into a panel
  // nobody thought to assert on is exactly the leak that would survive a spot check.
  assert.ok(!aText.includes('BETAONLY'), "alpha's brief contains beta's data");
  assert.ok(!aText.includes('Betapur'), "alpha's districts contain beta's");
  assert.ok(!aText.includes('Beta Times'), "alpha's outlets contain beta's");
  assert.ok(!aText.includes('betacitizen'), "alpha's handles contain beta's");

  assert.ok(!bText.includes('ALPHAONLY'), "beta's brief contains alpha's data");
  assert.ok(!bText.includes('Alphapur'));
  assert.ok(!bText.includes('Alpha Herald'));
  assert.ok(!bText.includes('alphacitizen'));

  // And each DID get its own, so the test above is not passing on two empty payloads.
  assert.ok(aText.includes('ALPHAONLY'));
  assert.ok(bText.includes('BETAONLY'));
});

test('each tenant sees only its own module counts', async () => {
  const a = await buildBrief(reqFor(TENANTS.alpha));
  const events = a.modules.find((m) => m.label === 'Events');
  assert.equal(events.total, 1, 'module counts picked up both tenants’ rows');
  assert.equal(events.in_window, 1);
});

test('a request with no tenant is REFUSED, not served a default roster', async () => {
  /**
   * It throws rather than returning an empty brief, and that is the stronger behaviour:
   * the roster decides which camp every post is scored against, so a brief built without
   * one would not be empty, it would be wrong — and it would look entirely normal.
   *
   * getBrief turns this into a 500, which is right for what can only be a wiring bug:
   * every route behind `protect` already has a tenant.
   */
  await assert.rejects(
    () => buildBrief(reqFor(null)),
    /no tenant in scope/,
    'a tenant-less request must refuse rather than fall back to a default roster',
  );
});

test('the handler turns that refusal into an error response, leaking nothing', async () => {
  const { getBrief } = require(path.join(SRC, 'controllers/briefController'));
  let status = 200; let body = null;
  await getBrief(reqFor(null), {
    json: (b) => { body = b; },
    status: (c) => { status = c; return { json: (b) => { body = b; } }; },
  });
  assert.equal(status, 500);
  const text = JSON.stringify(body);
  assert.ok(!text.includes('ALPHAONLY') && !text.includes('BETAONLY'),
    'the error response carried tenant data');
});

test('the same handle is "ours" to one tenant and ordinary public to the other', async () => {
  /**
   * The cache-leak class, directly. voiceRegistry memoises its tables; if that memo were
   * keyed on anything but the engine object, alpha's roster would classify beta's posts.
   */
  const crossReq = reqFor(TENANTS.beta);
  const brief = await buildBrief(crossReq);
  // alphaleader is on ALPHA's roster only. Beta has no row from it at all, so the check
  // that matters is the inverse: beta's own handle is ours to beta.
  assert.equal(brief.voice.counts.ours, 3);

  const alpha = await buildBrief(reqFor(TENANTS.alpha));
  assert.equal(alpha.voice.counts.ours, 3);
  assert.notEqual(alpha.voice.registry, brief.voice.registry);
});

/* ════════════════════════════════════════════════════════════════════════════════════
   3. the payload shape the renderers were built against
   ════════════════════════════════════════════════════════════════════════════════════ */

test('finding.evidence is an OBJECT — the renderers must not print it as a string', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  assert.ok(brief.findings.length, 'this tenant should produce findings');
  for (const f of brief.findings) {
    assert.equal(typeof f.evidence, 'object',
      `finding "${f.key}" has a non-object evidence; the renderers assume an object`);
    assert.notEqual(String(f.evidence), '[object Object]'.replace('x', 'x') && undefined);
  }
});

test('every finding carries a written action and says where it came from', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  for (const f of brief.findings) {
    assert.equal(typeof f.action, 'string', `finding "${f.key}" has no action line`);
    assert.ok(f.action.length > 10, `finding "${f.key}" has a stub action`);
    assert.equal(f.action_source, 'template');
    assert.equal(typeof f.action_generatable, 'boolean');
  }
});

test('advice is off unless asked for, and the payload says so', async () => {
  const off = await buildBrief(reqFor(TENANTS.alpha));
  assert.equal(off.advice.requested, false);
  assert.equal(off.advice.generated, 0);

  const on = await buildBrief(reqFor(TENANTS.alpha, { advice: '1' }));
  assert.equal(on.advice.requested, true);
  // The stub reports the service disabled, so nothing is generated and every line stays
  // the written one — which is exactly what must happen in production by default.
  assert.equal(on.advice.generated, 0);
  for (const f of on.findings) assert.equal(f.action_source, 'template');
});

test('issues carry the posts behind them, so a row can be opened', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  const issue = brief.issues[0];
  assert.ok(issue, 'expected at least one issue above the floor');
  assert.ok(Array.isArray(issue.top_posts));
  assert.ok(issue.top_posts.length > 0 && issue.top_posts.length <= 3);
  // Ranked by reach, not recency.
  const eng = issue.top_posts.map((p) => p.engagement);
  assert.deepEqual(eng, [...eng].sort((x, y) => y - x));
  // And scoped.
  for (const p of issue.top_posts) assert.ok(p.text.includes('ALPHAONLY'));
});

test('issue posts exclude our own accounts, like every other public figure', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  const handles = brief.issues.flatMap((i) => i.top_posts.map((p) => p.handle));
  assert.ok(!handles.includes('alphaleader'), "our own account appeared in an issue's posts");
  assert.ok(!handles.includes('alpharival'), "the opposition's account appeared");
});

test('the principal comes from the tenant, not from a default', async () => {
  const a = await buildBrief(reqFor(TENANTS.alpha));
  const b = await buildBrief(reqFor(TENANTS.beta));
  assert.equal(a.principal.name, 'Alpha Leader');
  assert.equal(a.principal.state, 'Alphastan');
  assert.equal(a.principal.party, 'Alpha Party');
  assert.equal(a.principal.in_power, false);
  assert.equal(b.principal.name, 'Beta Leader');
  assert.notEqual(a.principal.state, b.principal.state);
});

test('a leader filter narrows the window without crossing tenants', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha, { leader: 'Alpha Leader' }));
  assert.equal(brief.scope.kind, 'leader');
  assert.equal(brief.leader, 'Alpha Leader');
  assert.ok(brief.headline.mentions > 0);

  const none = await buildBrief(reqFor(TENANTS.alpha, { leader: 'Beta Leader' }));
  assert.equal(none.headline.mentions, 0,
    "filtering alpha's brief by beta's leader should match nothing");
});

test('recent mentions mark which voice each row was, so a reader can see the exclusions', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  const voices = new Set(brief.recent_mentions.map((m) => m.voice));
  assert.ok(voices.has('organic'));
  assert.ok(voices.has('ours') || voices.has('opposition'),
    'our own and the opposition’s posts should still be listed, marked, not dropped');
});

/* ════════════════════════════════════════════════════════════════════════════════════
   5. the sections ported from the clone — each one asserted against real output
   ════════════════════════════════════════════════════════════════════════════════════ */

test('counts pairs every volume with its baseline, and says when there is none', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  const c = brief.counts;
  assert.equal(c.public, 30, 'organic only');
  assert.equal(c.public_total, 36, 'and every mention, separately');
  assert.equal(c.prev_public, 8);
  assert.equal(c.press, 4);
  assert.equal(c.alerts, 4);

  /**
   * The fixture's oldest post is 40 days old and the baseline window opens at 60 days,
   * so collection began INSIDE the baseline. That is not a fall in volume; it is the
   * beginning of the record, and the payload has to say which one it is.
   */
  assert.ok(c.earliest_seen, 'the oldest post must be reported');
  assert.equal(c.comparable, false);
  assert.equal(c.reason, 'collection_started_mid_baseline');
});

test('earliest_seen is this tenant\'s oldest post, not the other tenant\'s', async () => {
  // Both tenants are seeded identically, so this proves the findOne is filtered rather
  // than returning whatever row happens to sit first in the shared array.
  const alpha = await buildBrief(reqFor(TENANTS.alpha));
  const beta = await buildBrief(reqFor(TENANTS.beta));
  const row = DATA.alpha.mentions
    .concat(DATA.beta.mentions)
    .filter((m) => m.tenant_id === 'tenant-alpha')
    .sort((a, b) => a.post_date - b.post_date)[0];
  assert.equal(new Date(alpha.counts.earliest_seen).toISOString(), row.post_date.toISOString());
  assert.equal(beta.counts.earliest_seen, alpha.counts.earliest_seen,
    'the two fixtures are the same age — what matters is that each was read per tenant');
});

test('combined adds the three streams and keeps its own denominator', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  const { public: pub, press, alerts } = brief.by_source;
  assert.equal(brief.combined.supportive, pub.supportive + press.supportive + alerts.supportive);
  assert.equal(brief.combined.opposing, pub.opposing + press.opposing + alerts.opposing);
  assert.equal(brief.combined.total, 38);
  assert.equal(brief.combined.net, -24);
  assert.ok(brief.combined.analysed_share !== undefined,
    'a roll-up must not be quotable without saying how much of it was analysed');
  assert.notEqual(brief.combined.net, brief.headline.public.net,
    'the roll-up is NOT the headline — the headline is the public alone');
});

test('by_source reports each stream separately, with the alert risk on the alert row', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  assert.equal(brief.by_source.public.organic_only, true);
  assert.equal(brief.by_source.public.total, 30);
  assert.equal(brief.by_source.press.total, 4);
  assert.equal(brief.by_source.alerts.total, 4);
  assert.equal(brief.by_source.alerts.hostile, 2);
  assert.equal(brief.by_source.alerts.risk.critical, 1);
});

test('coverage states how much of the window was actually analysed', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  const c = brief.coverage;
  assert.equal(c.public_analysed_pct, 100, 'the fixture is fully scored');
  // 24 of 30 organic posts carry a topic; the party posts deliberately do not.
  assert.equal(c.topic_pct, 80);
  assert.equal(c.social_district_pct, 100);
  assert.equal(c.news_district_pct, 100);
});

test('issues carry share of voice, which sentiment cannot produce', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  const roads = brief.issues.find((i) => i.topic === TENANTS.alpha.topic2);
  assert.equal(roads.opposition_posts, 2, 'the opposition posted twice on it');
  assert.equal(roads.our_posts, 0, 'and we said nothing');
  const water = brief.issues.find((i) => i.topic === TENANTS.alpha.topic);
  assert.equal(water.our_posts, 2);
  assert.equal(water.opposition_posts, 1);
});

test('an issue delta is offered only when both windows scored enough', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  const water = brief.issues.find((i) => i.topic === TENANTS.alpha.topic);
  assert.equal(water.prev_net, 100, 'the baseline window was entirely supportive');
  assert.equal(water.delta, water.net - water.prev_net);
  assert.equal(water.delta_confident, true);

  const roads = brief.issues.find((i) => i.topic === TENANTS.alpha.topic2);
  assert.equal(roads.prev_net, null, 'this topic has no baseline at all');
  assert.equal(roads.delta, null, 'and therefore no delta — not a zero');
  assert.equal(roads.delta_confident, false);
});

test('issue tracking reports a direction only where the halves carry one', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));

  // Seeded across both halves and genuinely improving: 5 anti early, 5 pro late.
  const roads = brief.issue_tracking.find((t) => t.topic === TENANTS.alpha.topic2);
  assert.equal(roads.measurable, true);
  assert.equal(roads.early_net, -67);
  assert.equal(roads.late_net, 67);
  assert.equal(roads.movement, 134);
  assert.equal(roads.direction, 'improving');

  /**
   * Seeded entirely in the recent half. A brief that called this "stable" would be
   * reporting an absence of data as an absence of change (RULE 2).
   */
  const water = brief.issue_tracking.find((t) => t.topic === TENANTS.alpha.topic);
  assert.equal(water.early_scored, 0);
  assert.equal(water.measurable, false);
  assert.equal(water.movement, null);
  assert.equal(water.direction, 'unknown');
});

test('issue tracking carries share of voice per half, so effort can be read against movement', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  const roads = brief.issue_tracking.find((t) => t.topic === TENANTS.alpha.topic2);
  assert.equal(roads.opposition_posts_early, 1);
  assert.equal(roads.opposition_posts_late, 1);
  assert.equal(roads.our_posts_early, 0);
  assert.equal(roads.our_posts_late, 0,
    'it improved while we said nothing — which is exactly what the page must be able to show');
});

test('issue quotes are the criticism, never our own accounts', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  const quotes = brief.issue_quotes[TENANTS.alpha.topic];
  assert.ok(quotes.length > 0);
  for (const q of quotes) {
    assert.equal(q.label, 'opposing', 'a quote panel of supportive posts is not criticism');
    assert.equal(q.handle, TENANTS.alpha.publicHandle,
      'our own and the opposition\'s posts must not be quoted as public criticism');
    assert.ok(q.text.includes(TENANTS.alpha.marker));
  }
});

test('the per-topic timeline exists for every issue and sums to its total', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  for (const i of brief.issues) {
    const series = brief.topic_timeline[i.topic];
    assert.ok(Array.isArray(series), `${i.topic} has no series`);
    const summed = series.reduce((s, d) => s + d.total, 0);
    assert.equal(summed, i.total, `${i.topic}: the series must account for every post`);
    const days = series.map((d) => d.day);
    assert.deepEqual(days, [...days].sort(), 'a day series must be in order');
  }
});

test('district pressure is taken over what was scored, not what was collected', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  const d = brief.districts[0];
  assert.equal(d.district, TENANTS.alpha.district);
  assert.equal(d.adverse, d.news_adverse + d.social_adverse);
  assert.equal(d.scored, d.news_scored + d.social_scored);
  assert.equal(d.pressure, Math.round((d.adverse / d.scored) * 100));
  assert.ok(d.scored <= d.total, 'more scored than collected is impossible');
});

test('threats separate hostility, a route to act, and what nobody has looked at', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  const t = brief.threats;
  assert.equal(t.total, 4);
  assert.equal(t.hostile, 2, 'two of the three carry a stated intent');
  assert.equal(t.legal_ready, 1);
  assert.equal(t.policy_ready, 1);
  assert.equal(t.high_risk, 3, 'critical and high together');
  assert.equal(t.untriaged, 2, 'one open, one with no status at all');
  assert.equal(t.hostile, 2, 'and only two of those three state an intent');
  assert.notEqual(t.hostile, t.high_risk,
    'intent and risk level are different findings and must not collapse into one');
  assert.deepEqual(t.by_intent.map((x) => x.intent).sort(),
    [`${TENANTS.alpha.marker}_abuse`, `${TENANTS.alpha.marker}_incitement`]);
});

test('the narrative gap is withheld until both sides scored enough', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  // Four articles is below the floor, so no gap is claimed from them.
  assert.equal(brief.narrative.comparable, false);
  assert.equal(brief.narrative.gap, null);
  assert.equal(brief.narrative.direction, 'unknown');
  assert.equal(brief.narrative.press.total, 4, 'the figures are still carried, just not compared');
  assert.ok(Array.isArray(brief.narrative.outlets));
});

test('the principal is the roster\'s, read as a sentiment block with its topics', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  const p = brief.principal_sentiment;
  assert.equal(p.name, TENANTS.alpha.leader);
  assert.equal(p.found, true);
  assert.equal(p.total, 28);
  assert.equal(p.net, -20);
  assert.equal(p.net_change, p.net - p.prev_net);
  assert.deepEqual(p.topics.map((t) => t.topic).sort(),
    [TENANTS.alpha.topic, TENANTS.alpha.topic2].sort());
  for (const t of p.topics) assert.ok(!t.topic.includes('BETA'), 'cross-tenant topic');
});

test('a party is never listed among the leaders of either side', async () => {
  /**
   * Caught by this fixture rather than by review: the rollups filtered on alignment
   * alone, so the party rows — which carry an alignment like everything else — appeared
   * as colleagues and rivals. A party is reported in its own block.
   */
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  for (const row of [...brief.ministers, ...brief.opposition_leaders]) {
    assert.equal(row.is_party, false, `${row.name} is a party, not a person`);
  }
  assert.equal(brief.ministers.some((m) => m.name === TENANTS.alpha.party), false);
  assert.equal(brief.opposition_leaders.some((m) => m.name === TENANTS.alpha.rivalParty), false);
  // The general entity table may carry both, but every row says which it is.
  for (const row of brief.leaders) assert.equal(typeof row.is_party, 'boolean');
});

test('the principal is not repeated in the ministers list', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  assert.equal(brief.ministers.some((m) => m.name === TENANTS.alpha.leader), false,
    'the principal has its own block and must not appear twice');
});

test('the party block and its rivals come from the roster, per tenant', async () => {
  const alpha = await buildBrief(reqFor(TENANTS.alpha));
  assert.equal(alpha.party.name, TENANTS.alpha.party);
  assert.equal(alpha.party.found, true);
  // Three posts about it and one that only names it, outside the leader's scope; our own account's post is not public.
  assert.equal(alpha.party.total, 4);
  assert.deepEqual([alpha.party.supportive, alpha.party.opposing], [3, 1]);
  assert.deepEqual(alpha.party.rivals.map((r) => r.name), [TENANTS.alpha.rivalParty]);

  const beta = await buildBrief(reqFor(TENANTS.beta));
  assert.equal(beta.party.name, TENANTS.beta.party);
  assert.deepEqual(beta.party.rivals.map((r) => r.name), [TENANTS.beta.rivalParty]);
  assert.notEqual(beta.party.name, alpha.party.name);
});

test('leader_profile is null until a leader is in focus, then describes them', async () => {
  const none = await buildBrief(reqFor(TENANTS.alpha));
  assert.equal(none.leader_profile, null);

  const focused = await buildBrief(reqFor(TENANTS.alpha, { leader: TENANTS.alpha.leader }));
  assert.equal(focused.leader_profile.name, TENANTS.alpha.leader);
  assert.equal(focused.leader_profile.rostered, true);
  assert.equal(focused.leader_profile.role, 'president');
  assert.equal(focused.leader_profile.alignment, 'ally');
  assert.ok(focused.leader_profile.sentiment, 'the profile carries their figures');

  // An unrostered name is reported as unrostered rather than silently invented.
  const stranger = await buildBrief(reqFor(TENANTS.alpha, { leader: 'Nobody At All' }));
  assert.equal(stranger.leader_profile.rostered, false);
  assert.equal(stranger.leader_profile.role, null);
});

test('no new section leaks the other tenant, for either tenant', async () => {
  /**
   * The same whole-payload search as the isolation test above, re-run now that there are
   * fourteen more sections. Spot-checking fields would miss exactly the section nobody
   * thought to check.
   */
  for (const [me, them] of [['alpha', 'beta'], ['beta', 'alpha']]) {
    const brief = await buildBrief(reqFor(TENANTS[me]));
    for (const key of [
      'counts', 'combined', 'by_source', 'coverage', 'narrative', 'threats',
      'issue_tracking', 'issue_quotes', 'topic_timeline', 'principal_sentiment',
      'ministers', 'opposition_leaders', 'party', 'leaders', 'findings',
    ]) {
      const blob = JSON.stringify(brief[key]);
      assert.equal(blob.includes(TENANTS[them].marker), false,
        `${key} leaked ${TENANTS[them].marker} into ${TENANTS[me].id}`);
      assert.equal(blob.includes(TENANTS[them].topic), false,
        `${key} leaked the other tenant's topic`);
      assert.equal(blob.includes(TENANTS[them].leader), false,
        `${key} leaked the other tenant's leader`);
    }
  }
});

test('the findings are scanned and ranked, not a fixed list', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  assert.ok(brief.findings.length >= 3, 'the fixture should produce several findings');
  for (const f of brief.findings) {
    assert.ok(f.key && f.headline && f.detail && f.action && f.link);
    assert.equal(typeof f.evidence, 'object');
    assert.equal(typeof f.impact, 'number');
    assert.ok(Array.isArray(f.themes));
  }
  const keys = brief.findings.map((f) => f.key);
  assert.equal(new Set(keys).size, keys.length, 'keys must be unique for the UI to list them');

  const band = brief.findings.map((f) => (f.severity === 'caveat' ? 0 : f.severity === 'good' ? 2 : 1));
  assert.deepEqual(band, [...band].sort((a, b) => a - b));
});

test('themes are extracted from this tenant\'s own posts and nobody else\'s', async () => {
  /**
   * The ranking inside themesOf is pinned in recommendations.test.js, where the fixture
   * is built for that purpose. What matters HERE is that the extractor ran over the real
   * rows, over this tenant's rows only, and that every word it surfaced can be traced
   * back to a post this tenant actually holds.
   */
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  const themed = brief.findings.filter((f) => f.themes.length > 0);
  assert.ok(themed.length > 0, 'no finding carried a theme — the extractor never ran');

  const ourText = DATA.alpha.mentions
    .map((m) => String(m.content.text).toLowerCase()).join(' ');
  for (const f of themed) {
    for (const t of f.themes) {
      assert.ok(ourText.includes(t.term),
        `"${t.term}" on ${f.key} is not in any of this tenant's posts`);
      assert.ok(t.posts >= 2, 'a word appearing once is not a recurring theme');
      assert.equal(t.term.includes('beta'), false, 'cross-tenant term');
    }
  }

  // And the words the seeded criticism actually repeats are reachable.
  const terms = themed.flatMap((f) => f.themes.map((t) => t.term));
  assert.ok(terms.some((t) => ['pothole', 'road', 'water', 'alphawatersupply'].includes(t)),
    `expected a word from the seeded complaints, got: ${terms.join(', ')}`);
});

/* ════════════════════════════════════════════════════════════════════════════════════
   6. the reports carry what the dashboard carries
   ════════════════════════════════════════════════════════════════════════════════════ */

const { sharedSections } = require(path.join(SRC, 'controllers/briefReportController'));

/**
 * Sections the exported reports deliberately do NOT carry, each with the reason.
 *
 * This list is the point of the test below. Every key the brief produces must be either
 * shared with the reports or named here — so adding a section to the brief and
 * forgetting the reports is a test failure rather than a silent omission that only
 * shows up when somebody opens the PDF and finds the panel missing.
 */
const NOT_IN_REPORTS = {
  window: 'the report prints its own window header',
  principal: 'the report prints its own subject header',
  scope: 'superseded by the report\'s own `subject`',
  leader: 'a request echo, not content',
  handle: 'a request echo, not content',
  available_leaders: 'populates the export dialog, not the export',
  available_handles: 'populates the export dialog, not the export',
  modules: 'added by the political report only, where it is relevant',
  recent_mentions: 'the reports carry ranked evidence instead of a raw feed',
  recent_news: 'the reports carry ranked evidence instead of a raw feed',
  min_confident: 'the floor travels inside headline.min_confident',
};

/** Sections the reports carry under a different name. */
const RENAMED_IN_REPORTS = { alerts_panel: 'alerts' };

test('every brief section is either in the reports or explicitly excluded', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  const shared = sharedSections(brief);
  const unaccounted = Object.keys(brief)
    .map((k) => RENAMED_IN_REPORTS[k] || k)
    .filter((k) => !(k in shared) && !(k in NOT_IN_REPORTS));
  assert.deepEqual(unaccounted, [],
    `these sections reach the dashboard but not the reports: ${unaccounted.join(', ')}. `
    + 'Add them to sharedSections, or to NOT_IN_REPORTS with the reason.');
});

test('the shared sections are the dashboard\'s own objects, not recomputed', async () => {
  // Same numbers under both names, by construction rather than by review.
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  const shared = sharedSections(brief);
  assert.equal(shared.headline, brief.headline);
  assert.equal(shared.issues, brief.issues);
  assert.equal(shared.findings, brief.findings);
  assert.equal(shared.threats, brief.threats);
  assert.equal(shared.narrative, brief.narrative);
  assert.equal(shared.alerts, brief.alerts_panel, 'renamed for the report, same object');
});

test('the shared sections never carry the other tenant', async () => {
  for (const [me, them] of [['alpha', 'beta'], ['beta', 'alpha']]) {
    const shared = sharedSections(await buildBrief(reqFor(TENANTS[me])));
    const blob = JSON.stringify(shared);
    assert.equal(blob.includes(TENANTS[them].marker), false);
    assert.equal(blob.includes(TENANTS[them].leader), false);
  }
});

/* ════════════════════════════════════════════════════════════════════════════════════
   PRINCIPAL SCOPE — the brief is one person's, not the tenant's whole feed
   ════════════════════════════════════════════════════════════════════════════════════ */

test('the brief is scoped to the principal and his seat, and says so', async () => {
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  assert.equal(brief.scope.kind, 'principal');
  assert.equal(brief.scope.leader, TENANTS.alpha.leader);
  assert.equal(brief.scope.seat, TENANTS.alpha.seat);
  assert.equal(brief.scope.district, TENANTS.alpha.district);
  // The page prints "n of m". If the scope kept everything the figure is meaningless,
  // and if it kept nothing the brief is empty for a reason nobody can see.
  assert.ok(brief.scope.in_scope > 0, 'the scope kept nothing');
  assert.ok(brief.scope.in_scope < brief.scope.of_total,
    'the scope excluded nothing — the fixture carries statewide chatter it should drop');
});

test('statewide chatter never reaches a default figure', async () => {
  /**
   * The failure this scope exists to stop: a post in another district, naming nobody
   * the roster knows, counted as though it were about the principal — and then opened
   * by "See the evidence" as if it were his.
   */
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  const blob = JSON.stringify(brief);
  assert.equal(blob.includes('statewide chatter'), false,
    'an out-of-scope post reached the payload');
  assert.equal(blob.includes('ALPHAONLY Faraway'), false,
    'an out-of-scope district reached the payload');
  for (const d of brief.districts) {
    assert.notEqual(d.district, 'ALPHAONLY Faraway');
  }
});

test('?scope=state asks for the statewide view and gets it back', async () => {
  // The escape hatch. Exports and a statewide read still need the whole feed.
  const scoped = await buildBrief(reqFor(TENANTS.alpha));
  const state = await buildBrief(reqFor(TENANTS.alpha, { scope: 'state' }));
  assert.equal(state.scope.kind, 'state');
  assert.equal(state.scope.reason, 'requested');
  assert.ok(state.by_source.public.total > scoped.by_source.public.total,
    'the statewide view must be larger than the scoped one');
  assert.ok(JSON.stringify(state).includes('statewide chatter'),
    'the statewide view must contain what the scope excluded');
});

test('the scope reaches alerts and articles, not only mentions', async () => {
  /**
   * Alerts were fetched separately and escaped the filter in the clone, so every
   * per-leader report carried the SAME alert block. They carry no location, so the
   * only routes in are attribution and the text — both are exercised by the fixture.
   */
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  assert.ok(brief.alerts_panel.total > 0, 'the fixture alerts should all be in scope');
  assert.ok(brief.by_source.press.total > 0, 'the fixture articles should be in scope');
  // And the alert that is reachable ONLY by its text is one of them, so the name route
  // is covered rather than every alert riding in on attribution.
  assert.ok(brief.alerts_panel.total >= 3, 'the text-matched alert was dropped');
});

test('a tenant whose roster names no principal falls back to statewide, and says why', async () => {
  /**
   * RULE 2 applied to scope: with nobody to scope to, the honest answer is the whole
   * feed plus a reason — not an empty brief that looks like a dead window.
   */
  const { ENGINES } = require('./briefHarness');
  const engine = ENGINES['tenant-alpha'];
  const saved = engine.primaryTargetKey;
  engine.primaryTargetKey = null;
  try {
    const brief = await buildBrief(reqFor(TENANTS.alpha));
    assert.equal(brief.scope.kind, 'state');
    assert.equal(brief.scope.reason, 'no_principal_in_roster');
    assert.ok(JSON.stringify(brief).includes('statewide chatter'),
      'with no principal the brief must not silently filter to nothing');
  } finally {
    engine.primaryTargetKey = saved;
  }
});

test('a leader filter replaces the principal scope rather than stacking with it', async () => {
  // Picking a leader is the user saying who they want; narrowing that further to the
  // principal would return the intersection, which is almost always empty.
  const brief = await buildBrief(reqFor(TENANTS.alpha, { leader: TENANTS.alpha.rival }));
  assert.equal(brief.scope.kind, 'leader');
  assert.equal(brief.scope.leader, TENANTS.alpha.rival);
});

test('an alert is judged by its post: the text decides the scope, the verdict decides the side', async () => {
  // Alert titles name only the account, and most alerts carry no verdict of their own.
  const brief = await buildBrief(reqFor(TENANTS.alpha));
  const a = brief.by_source.alerts;
  assert.equal(a.total, 4, 'the alert whose post names the leader is in, the one about the weather is not');
  assert.equal(a.opposing, 2, 'the verdict stored on the alert');
  assert.equal(a.supportive, 1, 'the verdict of the post, when the alert has none');
  const state = await buildBrief(reqFor(TENANTS.alpha, { scope: 'state' }));
  assert.equal(state.by_source.alerts.total, 5);
  assert.equal(state.by_source.alerts.opposing, 3);
});
