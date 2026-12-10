/**
 * leaderPopularity.test.js — the leader-popularity leaderboard, with no database.
 *
 * WHAT IS WORTH TESTING HERE
 * ──────────────────────────
 * Three things in this controller produce a WRONG NUMBER rather than an error, so only a
 * test catches them:
 *
 *   1. The person-alignment flip. An opposition leader's stored sentiment is
 *      client-relative. Forget the flip and every opposition row reads backwards —
 *      "90% positive" under the name of someone being attacked. No exception, no log.
 *   2. The alias index. `target_entity` holds whichever form the pipeline resolved, so one
 *      leader arrives as a key, a canonical name AND an alias. Index canonical only and
 *      that leader's numbers split across two or three rows, each one too small to clear
 *      the listing floor — so the most-discussed person in a seat vanishes from the seat.
 *   3. Tenant scope inside $unionWith. A sub-pipeline does NOT inherit the outer $match.
 *      Leave tenant_id off and another tenant's alerts and news land in this tenant's
 *      leaderboard, which is a data leak that looks exactly like a busy seat.
 *
 * The models are replaced through require.cache before the controller is loaded, so the
 * aggregation pipeline can be inspected without a database. The fakes RECORD what they are
 * given rather than ignoring it — a fake that accepted any filter would make the isolation
 * test pass while proving nothing.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

/* ── model fakes, installed before the controller is required ─────────────────────── */

const SRC = path.join(__dirname, '..', '..', 'src');
const calls = { aggregate: [], find: [], count: [] };

const fakeModel = (name) => ({
  aggregate: (pipeline) => {
    calls.aggregate.push({ name, pipeline });
    return { allowDiskUse: () => Promise.resolve([]) };
  },
  find: (filter) => {
    calls.find.push({ name, filter });
    return { select: () => ({ sort: () => ({ limit: () => ({ lean: () => Promise.resolve([]) }) }) }) };
  },
  countDocuments: (filter) => { calls.count.push({ name, filter }); return Promise.resolve(0); },
});

for (const m of ['Grievance', 'Alert', 'NewsArticle']) {
  const p = path.join(SRC, 'models', `${m}.js`);
  require.cache[p] = { id: p, filename: p, loaded: true, exports: fakeModel(m) };
}
/**
 * getEngine() refuses to run without a tenant in AsyncLocalStorage — by design, so a
 * default roster can never score another tenant's posts. The handlers under test are
 * called directly here, outside that context, so it is stubbed to hand back the fake
 * roster below. `currentEngine` is reassignable so a test can swap rosters per tenant.
 */
let currentEngine = null;
const enginePath = path.join(SRC, 'services', 'stance', 'tenantEngineContext.js');
require.cache[enginePath] = {
  id: enginePath, filename: enginePath, loaded: true,
  exports: { getEngine: async () => currentEngine, getEngineFor: async () => currentEngine },
};

const cachePath = path.join(SRC, 'services', 'cacheService.js');
require.cache[cachePath] = {
  id: cachePath, filename: cachePath, loaded: true,
  exports: { get: async () => null, set: async () => {}, del: async () => {}, invalidatePrefix: async () => {} },
};

const ctrl = require('../../src/controllers/leaderPopularityController');
const { alignToPerson } = require('../../src/services/stance/labels');

/* ── a roster engine, shaped exactly like buildEngine's output ─────────────────────── */

const makeEngine = () => {
  const entities = {
    'leader-ally': {
      key: 'leader-ally', canonical: 'Dr. Ravi Kumar', type: 'person', alignment: 'ally',
      priority: 90, aliases: ['Ravi Kumar', 'Speaker Ravi Kumar', 'రవి కుమార్'],
    },
    'leader-opp': {
      key: 'leader-opp', canonical: 'S. Mohan Rao', type: 'person', alignment: 'opposition',
      priority: 80, aliases: ['Mohan Rao', 'Mohan'],
    },
    'party-ally': {
      key: 'party-ally', canonical: 'Alpha Party', type: 'party', alignment: 'ally',
      priority: 70, aliases: ['AP'],
    },
    'leader-neutral': {
      key: 'leader-neutral', canonical: 'Justice N. Iyer', type: 'person', alignment: 'neutral',
      priority: 10, aliases: [],
    },
  };
  const canonicalLower = {};
  for (const e of Object.values(entities)) canonicalLower[e.canonical.toLowerCase()] = e.key;
  return {
    entities,
    entityList: Object.values(entities),
    resolveEntityKey: (k) => {
      if (!k) return null;
      const raw = String(k).trim();
      if (entities[raw]) return raw;
      const lower = raw.toLowerCase();
      if (entities[lower]) return lower;
      return canonicalLower[lower] || null;
    },
  };
};

const engine = makeEngine();
currentEngine = engine;
const R = (raw) => ctrl.resolveEntity(engine, raw);

/* ════════════════════════════════════════════════════════════════════════════════════
   A. entity resolution — one field, three shapes
   ════════════════════════════════════════════════════════════════════════════════════ */

test('resolves a bare roster key', () => {
  assert.equal(R('leader-opp').key, 'leader-opp');
  assert.equal(R('leader-opp').name, 'S. Mohan Rao');
  assert.equal(R('leader-opp').alignment, 'opposition');
});

test('resolves a canonical name, ignoring case and periods', () => {
  for (const spelling of ['Dr. Ravi Kumar', 'dr ravi kumar', 'DR.  RAVI   KUMAR', 'Dr Ravi Kumar']) {
    assert.equal(R(spelling).key, 'leader-ally', `failed on "${spelling}"`);
  }
});

test('resolves an ALIAS, not just the canonical name — the split-row bug', () => {
  // All four spellings must land on ONE key, or this leader's numbers split.
  for (const spelling of ['Ravi Kumar', 'Speaker Ravi Kumar', 'రవి కుమార్', 'Dr. Ravi Kumar']) {
    assert.equal(R(spelling).key, 'leader-ally', `failed on "${spelling}"`);
  }
});

test('a space-separated key still resolves — the whitespace-to-hyphen guess', () => {
  // Stored values are not always hyphenated; "leader opp" must still find "leader-opp".
  assert.equal(R('leader opp').key, 'leader-opp');
  assert.equal(R('Leader Opp').key, 'leader-opp');
  // But it is a guess, not a wildcard: an unrelated phrase stays off-roster.
  assert.equal(R('leader of something else').key, null);
});

test('placeholders are never leaders', () => {
  for (const junk of ['none', 'None', 'N/A', 'n/a', 'unknown', 'null', 'undefined', '-', '—', 'other', '', '   ']) {
    assert.equal(R(junk), null, `"${junk}" should not resolve`);
  }
});

test('digit- and symbol-only strings are rejected', () => {
  for (const junk of ['123', '###', '@@@', '...', '42 ']) assert.equal(R(junk), null, `"${junk}"`);
});

test('a non-Latin name is NOT rejected for having "no letters"', () => {
  assert.equal(R('రవి కుమార్').key, 'leader-ally');
  assert.notEqual(R('एक नेता'), null);          // off-roster Devanagari: kept, not dropped
  assert.equal(R('एक नेता').key, null);
});

test('off-roster text is kept, with no alignment and no priority', () => {
  const r = R('Some Local Agitator');
  assert.equal(r.key, null);
  assert.equal(r.name, 'Some Local Agitator');
  assert.equal(r.alignment, 'unknown');
  assert.equal(r.priority, 0);
  assert.equal(r.type, 'unknown');
});

test('an alias cannot shadow another entity canonical name', () => {
  const e = makeEngine();
  e.entities['leader-opp'].aliases.push('Dr. Ravi Kumar');  // hostile alias
  e.entityList = Object.values(e.entities);
  // Canonical is written first per entity, and first writer wins, so the real owner keeps it.
  assert.equal(ctrl.resolveEntity(e, 'Dr. Ravi Kumar').key, 'leader-ally');
});

/* ════════════════════════════════════════════════════════════════════════════════════
   B. THE CRITICAL STEP — sentiment is flipped onto the person
   ════════════════════════════════════════════════════════════════════════════════════ */

test('an opposition leader reads person-relative, not client-relative', () => {
  // Stored "positive" means good FOR THE CLIENT — i.e. an attack on this man.
  assert.equal(alignToPerson('positive', 'opposition'), 'negative');
  assert.equal(alignToPerson('negative', 'opposition'), 'positive');
});

test('allies, neutrals and off-roster names are not flipped', () => {
  for (const a of ['ally', 'neutral', 'unknown', null, undefined]) {
    assert.equal(alignToPerson('positive', a), 'positive', `flipped for alignment=${a}`);
    assert.equal(alignToPerson('negative', a), 'negative', `flipped for alignment=${a}`);
  }
});

test('neutral has no side to flip', () => {
  assert.equal(alignToPerson('neutral', 'opposition'), 'neutral');
  assert.equal(alignToPerson('moderate', 'opposition'), 'neutral'); // retired spelling
});

test('the flip is its own inverse, so the drill-down filter round-trips', () => {
  for (const s of ['positive', 'negative', 'neutral']) {
    assert.equal(alignToPerson(alignToPerson(s, 'opposition'), 'opposition'), s);
  }
});

/* ════════════════════════════════════════════════════════════════════════════════════
   C. the leaderboard
   ════════════════════════════════════════════════════════════════════════════════════ */

const row = (constituency, entity_raw, sentiment, count) => ({ _id: { constituency, entity_raw, sentiment }, count });

test('three spellings of one leader become ONE row, not three', () => {
  const board = ctrl.buildLeaderboard(engine, [
    row('Alphapur', 'leader-ally', 'positive', 5),
    row('Alphapur', 'Dr. Ravi Kumar', 'positive', 7),
    row('Alphapur', 'Speaker Ravi Kumar', 'negative', 3),
  ]);
  const leaders = [...board.get('Alphapur').values()];
  assert.equal(leaders.length, 1, 'the same leader was counted as more than one person');
  assert.equal(leaders[0].total, 15);
  assert.equal(leaders[0].pos, 12);
  assert.equal(leaders[0].neg, 3);
});

test('an opposition leader is tallied on the flipped value', () => {
  const board = ctrl.buildLeaderboard(engine, [
    row('Betapur', 'leader-opp', 'positive', 8),   // 8 attacks on him
    row('Betapur', 'leader-opp', 'negative', 2),   // 2 defences of him
    row('Betapur', 'leader-opp', 'neutral', 1),
  ]);
  const l = [...board.get('Betapur').values()][0];
  assert.equal(l.neg, 8, 'client-positive about an opposition figure must count as negative FOR HIM');
  assert.equal(l.pos, 2);
  assert.equal(l.neu, 1);
  assert.equal(l.total, 11);
});

test('an ally is tallied as stored', () => {
  const board = ctrl.buildLeaderboard(engine, [row('Alphapur', 'leader-ally', 'positive', 4)]);
  assert.equal([...board.get('Alphapur').values()][0].pos, 4);
});

test('placeholder rows are dropped, not counted as a leader called "none"', () => {
  const board = ctrl.buildLeaderboard(engine, [
    row('Alphapur', 'none', 'positive', 99),
    row('Alphapur', 'leader-ally', 'positive', 1),
  ]);
  const leaders = [...board.get('Alphapur').values()];
  assert.equal(leaders.length, 1);
  assert.equal(leaders[0].key, 'leader-ally');
});

test('two off-roster spellings stay two rows — nothing says they are one person', () => {
  const board = ctrl.buildLeaderboard(engine, [
    row('Alphapur', 'Local Agitator', 'positive', 2),
    row('Alphapur', 'The Local Agitator', 'positive', 3),
  ]);
  assert.equal([...board.get('Alphapur').values()].length, 2);
});

test('seats are kept apart', () => {
  const board = ctrl.buildLeaderboard(engine, [
    row('Alphapur', 'leader-ally', 'positive', 3),
    row('Betapur', 'leader-ally', 'negative', 4),
  ]);
  assert.equal(board.size, 2);
  assert.equal([...board.get('Alphapur').values()][0].pos, 3);
  assert.equal([...board.get('Betapur').values()][0].neg, 4);
});

/* ════════════════════════════════════════════════════════════════════════════════════
   D. rawAliasesForKey — finding the records behind a number
   ════════════════════════════════════════════════════════════════════════════════════ */

test('every stored spelling of a leader is searched for, deduped', () => {
  const a = ctrl.rawAliasesForKey(engine, 'leader-ally');
  for (const expected of ['leader-ally', 'Dr. Ravi Kumar', 'Ravi Kumar', 'Speaker Ravi Kumar', 'రవి కుమార్']) {
    assert.ok(a.includes(expected), `missing "${expected}"`);
  }
  assert.equal(a.length, new Set(a).size, 'duplicates would run the same regex twice');
});

test('an unknown key degrades to itself rather than throwing', () => {
  assert.deepEqual(ctrl.rawAliasesForKey(engine, 'no-such-leader'), ['no-such-leader']);
});

/* ════════════════════════════════════════════════════════════════════════════════════
   E. the index follows the roster, and is not global
   ════════════════════════════════════════════════════════════════════════════════════ */

test('the name index is memoised per engine, so a re-imported roster is not read stale', () => {
  const e1 = makeEngine();
  const e2 = makeEngine();
  assert.equal(ctrl.nameIndexFor(e1), ctrl.nameIndexFor(e1), 'rebuilt on every call');
  assert.notEqual(ctrl.nameIndexFor(e1), ctrl.nameIndexFor(e2), 'two tenants shared one index');
});

test('each engine resolves against its OWN roster', () => {
  const other = makeEngine();
  other.entities = {
    'leader-ally': { key: 'leader-ally', canonical: 'Someone Else', alignment: 'opposition', priority: 5, type: 'person', aliases: [] },
  };
  other.entityList = Object.values(other.entities);
  assert.equal(ctrl.resolveEntity(engine, 'Dr. Ravi Kumar').alignment, 'ally');
  // The same key is opposition in the other tenant's roster, so the same post flips there.
  assert.equal(ctrl.resolveEntity(other, 'leader-ally').alignment, 'opposition');
});

/* ════════════════════════════════════════════════════════════════════════════════════
   F. date window
   ════════════════════════════════════════════════════════════════════════════════════ */

test('an explicit from/to covers the whole last day', () => {
  const r = ctrl.dateRange({ from: '2026-01-01', to: '2026-01-31' });
  assert.equal(r.$lte.getHours(), 23);
  assert.equal(r.$lte.getMinutes(), 59);
  assert.ok(r.$gte <= r.$lte);
});

test('days gives an open-ended lower bound', () => {
  const r = ctrl.dateRange({ days: 30 });
  assert.ok(r.$gte instanceof Date);
  assert.equal(r.$lte, undefined);
});

test('no window at all is null, not an empty filter object', () => {
  assert.equal(ctrl.dateRange({}), null);
  assert.equal(ctrl.dateRange({ days: 0 }), null);
  assert.equal(ctrl.dateRange({ days: -5 }), null);
  assert.equal(ctrl.dateRange({ days: 'soon' }), null);
});

/* ════════════════════════════════════════════════════════════════════════════════════
   G. TENANT ISOLATION — including inside $unionWith
   ════════════════════════════════════════════════════════════════════════════════════ */

const res = () => {
  const out = { code: null, body: null };
  return {
    out,
    status(c) { out.code = c; return this; },
    json(b) { out.body = b; return out; },
  };
};

/** Every $match in a pipeline, at any depth (the unionWith stages nest). */
const everyMatch = (pipeline, found = []) => {
  for (const stage of pipeline || []) {
    if (stage.$match) found.push(stage.$match);
    if (stage.$unionWith?.pipeline) everyMatch(stage.$unionWith.pipeline, found);
  }
  return found;
};

test('every $match carries the tenant — the two $unionWith sub-pipelines included', async () => {
  calls.aggregate.length = 0;
  const r = res();
  await ctrl.getLeaderPopularity({ query: {}, tenantId: 'tenant-alpha' }, r);

  assert.equal(calls.aggregate.length, 1, 'expected exactly one aggregation');
  const matches = everyMatch(calls.aggregate[0].pipeline);
  assert.equal(matches.length, 3, 'expected a $match for mentions, alerts and news');
  matches.forEach((m, i) => {
    assert.equal(m.tenant_id, 'tenant-alpha', `$match ${i} is not tenant-scoped — it would union another tenant's rows`);
  });
});

test('the three unioned collections are the ones intended', async () => {
  calls.aggregate.length = 0;
  await ctrl.getLeaderPopularity({ query: {}, tenantId: 'tenant-alpha' }, res());
  const unions = calls.aggregate[0].pipeline.filter((s) => s.$unionWith).map((s) => s.$unionWith.coll);
  assert.deepEqual(unions, ['alerts', 'newsarticles']);
});

test('no tenant in scope fails CLOSED — a sentinel nobody can match, not an open read', async () => {
  calls.aggregate.length = 0;
  await ctrl.getLeaderPopularity({ query: {} }, res());
  for (const m of everyMatch(calls.aggregate[0].pipeline)) {
    assert.equal(m.tenant_id, '__NO_TENANT__');
  }
});

test('the drill-down scopes all three collections, counts included', async () => {
  calls.find.length = 0; calls.count.length = 0;
  await ctrl.getLeaderPopularityPosts(
    { query: { constituency: 'Alphapur', entity_key: 'leader-ally' }, tenantId: 'tenant-alpha' },
    res(),
  );
  assert.equal(calls.find.length, 3);
  assert.equal(calls.count.length, 3);
  for (const c of [...calls.find, ...calls.count]) {
    assert.equal(c.filter.tenant_id, 'tenant-alpha', `${c.name} query is not tenant-scoped`);
  }
});

test('the drill-down demands a seat and an entity before it reads anything', async () => {
  calls.find.length = 0;
  const a = res();
  await ctrl.getLeaderPopularityPosts({ query: { entity_key: 'leader-ally' }, tenantId: 't' }, a);
  assert.equal(a.out.code, 400);
  const b = res();
  await ctrl.getLeaderPopularityPosts({ query: { constituency: 'Alphapur' }, tenantId: 't' }, b);
  assert.equal(b.out.code, 400);
  assert.equal(calls.find.length, 0, 'read the database before validating its inputs');
});

test('the canonical/fallback $or mirrors the aggregation, so counts and rows agree', async () => {
  calls.find.length = 0;
  await ctrl.getLeaderPopularityPosts(
    { query: { constituency: 'Alphapur', entity_key: 'leader-ally' }, tenantId: 'tenant-alpha' },
    res(),
  );
  const g = calls.find.find((c) => c.name === 'Grievance').filter;
  assert.equal(g.$or.length, 2);
  // The fallback arm fires ONLY when canonical is absent — a plain $or over both
  // fields over-matched by 38 rows in the clone.
  assert.deepEqual(g.$or[1]['analysis.target_entity_canonical'], { $in: [null, ''] });
  assert.ok(g.$or[1]['analysis.target_entity']);
  // Alerts and News carry only the canonical field in this schema, so no $or there.
  assert.equal(calls.find.find((c) => c.name === 'Alert').filter.$or, undefined);
  assert.equal(calls.find.find((c) => c.name === 'NewsArticle').filter.$or, undefined);
});

test('a person-relative sentiment filter is turned back into the stored value', async () => {
  calls.find.length = 0;
  // "negative for S. Mohan Rao" (opposition) is stored as client-POSITIVE.
  await ctrl.getLeaderPopularityPosts(
    { query: { constituency: 'Betapur', entity_key: 'leader-opp', sentiment: 'negative' }, tenantId: 't' },
    res(),
  );
  const g = calls.find.find((c) => c.name === 'Grievance').filter;
  assert.equal(g['analysis.client_sentiment'], 'positive',
    'queried the stored value as-is — the drill-down would contradict the card that opened it');
});

test('for an ally the filter is passed through unchanged', async () => {
  calls.find.length = 0;
  await ctrl.getLeaderPopularityPosts(
    { query: { constituency: 'Alphapur', entity_key: 'leader-ally', sentiment: 'negative' }, tenantId: 't' },
    res(),
  );
  assert.equal(calls.find.find((c) => c.name === 'Grievance').filter['analysis.client_sentiment'], 'negative');
});

test('a neutral filter matches the retired spelling too', async () => {
  calls.find.length = 0;
  await ctrl.getLeaderPopularityPosts(
    { query: { constituency: 'Alphapur', entity_key: 'leader-ally', sentiment: 'neutral' }, tenantId: 't' },
    res(),
  );
  assert.deepEqual(
    calls.find.find((c) => c.name === 'Grievance').filter['analysis.client_sentiment'],
    { $in: ['neutral', 'moderate'] },
  );
});

test('a junk sentiment is ignored rather than filtering on nonsense', async () => {
  calls.find.length = 0;
  await ctrl.getLeaderPopularityPosts(
    { query: { constituency: 'Alphapur', entity_key: 'leader-ally', sentiment: 'DROP TABLE' }, tenantId: 't' },
    res(),
  );
  assert.equal(calls.find.find((c) => c.name === 'Grievance').filter['analysis.client_sentiment'], undefined);
});

test('the response states the basis its numbers are on', async () => {
  const r = res();
  await ctrl.getLeaderPopularity({ query: {}, tenantId: 'tenant-alpha' }, r);
  assert.equal(r.out.body.sentiment_basis, 'aligned_to_person');
  assert.equal(r.out.code, 200);
});

test('a seat outside an MLA\'s scope is refused, not quietly emptied', async () => {
  calls.find.length = 0;
  const r = res();
  await ctrl.getLeaderPopularityPosts({
    query: { constituency: 'Faraway', entity_key: 'leader-ally' },
    tenantId: 't',
    scope: { canSeeAll: false, constituencyKeys: new Set(['alphapur']) },
  }, r);
  assert.equal(r.out.code, 403);
  assert.equal(calls.find.length, 0);
});
