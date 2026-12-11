/**
 * lokSabhaLeaderboard.test.js — the parliamentary tier of the leaderboard,
 * ACTUALLY RUN (Section D / D4).
 *
 * WHY THIS FILE EXISTS
 * ────────────────────
 * D4 added the PC to the leaderboard in two places that fail the same silent
 * way — by returning an EMPTY BOARD instead of an error:
 *
 *   buildSeatFilter  — a PC is not a tag value. `detected_location.constituency`
 *                      always holds an ASSEMBLY segment, so matching a PC by its
 *                      own name can never hit. It has to be expanded into the
 *                      segments location_config says sit inside it.
 *   ?lok_sabha=      — a row-level filter on a field that did not exist in the
 *                      cached v3 payload, which is why the cache key was bumped.
 *
 * Both were shipped with source-text assertions only. Models, the cache and the
 * geo service are stubbed through `require.cache`, so there is no database.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'src');
const stub = (rel, exports) => {
  const p = path.join(SRC, ...rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};

/* ── the tenant: one PC of three ACs, plus an AC in a different PC ─────────── */

const SEGMENTS = [
  { name: 'Tirupati (SC)', district: 'Tirupati', lok_sabha: 'Tirupati' },
  { name: 'Srikalahasti', district: 'Tirupati', lok_sabha: 'Tirupati' },
  { name: 'Satyavedu', district: 'Tirupati', lok_sabha: 'Tirupati' },
  { name: 'Kuppam', district: 'Chittoor', lok_sabha: 'Chittoor' },
  // Onboarded before the PC was carried through from the map.
  { name: 'Punganur', district: 'Chittoor' },
];

/* Grievance rows keyed by the ASSEMBLY segment, as the tagger writes them —
 * note 'Tirupati' with no '(SC)', which is the usual case. */
const AGG = [
  { _id: 'Tirupati', total: 40, positive: 6, negative: 22, neutral: 12, high_priority: 9 },
  { _id: 'Srikalahasti', total: 10, positive: 4, negative: 3, neutral: 3, high_priority: 1 },
  { _id: 'Satyavedu', total: 4, positive: 1, negative: 1, neutral: 2, high_priority: 0 },
  { _id: 'Kuppam', total: 25, positive: 15, negative: 4, neutral: 6, high_priority: 2 },
  { _id: 'Punganur', total: 7, positive: 2, negative: 3, neutral: 2, high_priority: 1 },
];

let MATCH_SEEN = null;
let CACHE = new Map();

stub(['models', 'Grievance.js'], {
  aggregate: async (pipeline) => { MATCH_SEEN = pipeline[0].$match; return AGG; },
});
stub(['models', 'Candidate.js'], { find: () => ({ lean: async () => [] }) });
stub(['services', 'cacheService.js'], {
  get: async (k) => (CACHE.has(k) ? CACHE.get(k) : null),
  set: async (k, v) => { CACHE.set(k, v); },
  del: async () => {},
});
stub(['services', 'tenantGeoService.js'], {
  resolveTenantGeo: async () => ({
    state: 'Andhra Pradesh',
    districts: [{ key: 'tirupati', name: 'Tirupati' }, { key: 'chittoor', name: 'Chittoor' }],
    constituencies: SEGMENTS.map((s) => ({
      key: s.name.toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9]/g, ''),
      name: s.name,
      district: s.district,
      lokSabha: s.lok_sabha || '',
    })),
    lokSabhas: [
      { key: 'tirupati', name: 'Tirupati', constituencyKeys: ['tirupati', 'srikalahasti', 'satyavedu'] },
      { key: 'chittoor', name: 'Chittoor', constituencyKeys: ['kuppam'] },
    ],
  }),
});
stub(['services', 'userScopeService.js'], {
  constituencyScopeFor: async () => ({ unrestricted: true, keys: new Set(), names: [] }),
  constituencyMatch: async () => ({}),
  filterCandidates: (_req, c) => c,
  scopeCacheKey: () => 'all',
});

const ctrl = require('../../src/controllers/constituencyIntelligenceController');
const { buildSeatFilter, normSeat } = ctrl.__private;

/* ── harness ──────────────────────────────────────────────────────────────── */

const REQ = (query = {}) => ({
  tenantId: 'tenant-abc',
  user: { id: 'u1' },
  query,
  tenant: {
    location_config: {
      state_name: 'Andhra Pradesh',
      selected_constituency: 'Tirupati',
      assembly_segments: SEGMENTS,
    },
  },
});

const mkRes = () => {
  const r = { statusCode: 200, body: null };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};

const board = async (query) => {
  CACHE = new Map();
  const res = mkRes();
  await ctrl.getLeaderboard(REQ({ roster: 'seats', ...query }), res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  return res.body;
};

/* ════════════════════════════════════════════════════════════════════════════
   A · buildSeatFilter — a PC must expand, an AC must not
   ══════════════════════════════════════════════════════════════════════════ */

test('A. buildSeatFilter', async (t) => {
  const req = REQ();
  // A STATEWIDE tenant: its own "seat" is the state, so no PC can take the
  // own-seat branch. Without this the PC assertions below would be masked —
  // asking a Tirupati-onboarded tenant for the Tirupati PC hits own-seat and
  // returns every segment, which LOOKS like a correct expansion and is not.
  const stateReq = {
    tenantId: 'tenant-state', query: {},
    tenant: { location_config: { region_name: 'Andhra Pradesh', assembly_segments: SEGMENTS } },
  };

  await t.test('A1 a PC expands to ITS OWN assembly segments', () => {
    const f = buildSeatFilter(req, 'Chittoor');
    // Not a regex on "Chittoor": no grievance is ever tagged with a PC name, so
    // the exact match returns nothing and the PC reads as having no activity.
    assert.ok(Array.isArray(f.$in), 'must be an $in over segments');
    assert.equal(f.$in.length, 1, 'Chittoor owns exactly Kuppam here');
    assert.ok(f.$in[0].test('Kuppam'));
    assert.ok(!f.$in[0].test('Tirupati'));
  });

  await t.test('A2 a PC the tenant was NOT onboarded on still expands', () => {
    // The whole point of D4. Before it, only the tenant's own seat could expand,
    // so a statewide tenant asking for any PC at all got an empty board.
    const f = buildSeatFilter(stateReq, 'Tirupati');
    assert.ok(Array.isArray(f.$in), 'the PC branch, not the exact-name fallback');
    assert.equal(f.$in.length, 3);
    assert.ok(!f.$in.some((rx) => rx.test('Kuppam')), 'another PC is not swept in');
    assert.ok(!f.$in.some((rx) => rx.test('Punganur')), 'a segment with no PC is NOT swept in');
  });

  await t.test('A3 an assembly seat matches ONLY itself', () => {
    const f = buildSeatFilter(req, 'Srikalahasti');
    assert.ok(f instanceof RegExp, 'a single AC is a plain name match');
    assert.ok(f.test('Srikalahasti'));
    assert.ok(!f.test('Tirupati'));
  });

  await t.test('A4 the reservation suffix is optional in both directions', () => {
    // The tagger writes 'Tirupati'; the config stores 'Tirupati (SC)'.
    const f = buildSeatFilter(req, 'Satyavedu');
    assert.ok(f.test('Satyavedu'));
    const pc = buildSeatFilter(stateReq, 'Tirupati');
    assert.ok(pc.$in.some((rx) => rx.test('Tirupati')), 'matches the untagged spelling');
    assert.ok(pc.$in.some((rx) => rx.test('Tirupati (SC)')), 'and the stored one');
  });

  await t.test('A5 a suffixed segment name is matched literally, not as a group', () => {
    // 'Tirupati (SC)' goes into a RegExp. Unescaped, the parens are a capture
    // group and '(SC)' matches the empty string, so the pattern loosens to
    // anything beginning 'Tirupati' — and a seat like 'R.T.C. Nagar' would have
    // its dots match any character at all.
    const f = buildSeatFilter(stateReq, 'Tirupati');
    assert.ok(!f.$in.some((rx) => rx.test('Tirupatix')));
    assert.ok(!f.$in.some((rx) => rx.test('Kuppam')));
    assert.ok(!f.$in.some((rx) => rx.test('Hyderabad')));
  });

  await t.test('A5b the tenant OWN seat still wins over the PC branch', () => {
    // A seat-level tenant asking for its own name wants everything it monitors,
    // which for a PC-onboarded tenant is the same set and for a single-AC
    // tenant is just the one. Asserted so the new branch cannot reorder it.
    const f = buildSeatFilter(req, 'Tirupati');
    assert.equal(f.$in.length, SEGMENTS.length, 'every monitored segment');
  });

  await t.test('A6 a PC name is matched case- and punctuation-insensitively', () => {
    for (const asked of ['chittoor', 'CHITTOOR', ' Chittoor ']) {
      const f = buildSeatFilter(stateReq, asked);
      assert.ok(Array.isArray(f.$in), `"${asked}" should still expand`);
    }
  });

  await t.test('A7 an unknown name falls back to an exact match, not everything', () => {
    const f = buildSeatFilter(req, 'Nowhere');
    assert.ok(f instanceof RegExp);
    assert.ok(!f.test('Kuppam'));
    assert.ok(f.test('Nowhere'));
  });

  await t.test('A8 a tenant with NO segments does not expand anything', () => {
    const bare = { tenant: { location_config: {} }, tenantId: 't', query: {} };
    const f = buildSeatFilter(bare, 'Chittoor');
    assert.ok(f instanceof RegExp, 'with no config there is nothing to expand into');
  });

  await t.test('A9 string-only segments (legacy config) do not crash', () => {
    const legacy = {
      tenantId: 't', query: {},
      tenant: { location_config: { assembly_segments: ['Kuppam', 'Punganur'] } },
    };
    assert.doesNotThrow(() => buildSeatFilter(legacy, 'Chittoor'));
    assert.ok(buildSeatFilter(legacy, 'Chittoor') instanceof RegExp);
  });

  await t.test('A10 normSeat drops the suffix and the punctuation', () => {
    assert.equal(normSeat('Tirupati (SC)'), 'tirupati');
    assert.equal(normSeat('R.T.C. Nagar'), 'r t c nagar');
    assert.equal(normSeat(null), '');
  });
});

/* ════════════════════════════════════════════════════════════════════════════
   B · the leaderboard rows and ?lok_sabha=
   ══════════════════════════════════════════════════════════════════════════ */

test('B. getLeaderboard with the PC tier', async (t) => {
  await t.test('B1 every row carries its PC, or null — never a guess', async () => {
    const body = await board({});
    const by = new Map(body.data.map((r) => [r.constituency, r]));
    assert.equal(by.get('Tirupati (SC)').lok_sabha, 'Tirupati');
    assert.equal(by.get('Kuppam').lok_sabha, 'Chittoor');
    // RULE 2 applied to geography: an unplaced seat reports null, so the UI can
    // print '—' rather than filing it under whatever PC happens to be first.
    assert.equal(by.get('Punganur').lok_sabha, null);
  });

  await t.test('B2 ?lok_sabha= keeps only that PC\'s seats', async () => {
    const body = await board({ lok_sabha: 'Tirupati' });
    assert.deepEqual(
      body.data.map((r) => r.constituency).sort(),
      ['Satyavedu', 'Srikalahasti', 'Tirupati (SC)'],
    );
  });

  await t.test('B3 the filter is case- and suffix-insensitive', async () => {
    for (const asked of ['tirupati', 'TIRUPATI', 'Tirupati (SC)']) {
      const body = await board({ lok_sabha: asked });
      assert.equal(body.data.length, 3, `"${asked}" should match the PC`);
    }
  });

  await t.test('B4 an unplaced seat is DROPPED, not kept', async () => {
    // Punganur has no PC. Keeping it would assert it belongs to the PC asked
    // for, which nothing in the config says.
    const body = await board({ lok_sabha: 'Chittoor' });
    assert.deepEqual(body.data.map((r) => r.constituency), ['Kuppam']);
  });

  await t.test('B5 an unknown PC returns an EMPTY board, not every seat', async () => {
    const body = await board({ lok_sabha: 'Visakhapatnam' });
    assert.equal(body.data.length, 0);
  });

  await t.test('B6 no ?lok_sabha= returns every seat', async () => {
    const body = await board({});
    assert.equal(body.data.length, SEGMENTS.length);
  });

  await t.test('B7 the numbers themselves are untouched by the PC filter', async () => {
    const all = (await board({})).data.find((r) => r.constituency === 'Kuppam');
    const pc = (await board({ lok_sabha: 'Chittoor' })).data.find((r) => r.constituency === 'Kuppam');
    // The filter selects rows; it must never re-scale a row it keeps.
    assert.deepEqual(
      { g: pc.grievances, n: pc.negative, s: pc.negative_share, i: pc.sentiment_index },
      { g: all.grievances, n: all.negative, s: all.negative_share, i: all.sentiment_index },
    );
    assert.equal(pc.grievances, 25);
    assert.equal(pc.negative_share, 16);
  });

  await t.test('B8 the cache key is v4, so a v3 payload cannot be served', async () => {
    // A cached v3 row has no lok_sabha at all, so ?lok_sabha= would drop EVERY
    // row for a full TTL and read as "this PC has no seats".
    CACHE = new Map();
    await ctrl.getLeaderboard(REQ({ roster: 'seats' }), mkRes());
    const keys = [...CACHE.keys()].filter((k) => k.includes('leaderboard'));
    assert.equal(keys.length, 1);
    assert.ok(keys[0].includes(':v4:'), keys[0]);
    assert.ok(keys[0].includes('tenant=tenant-abc'), 'and it is per-tenant');
  });

  await t.test('B9 the cache key does NOT vary by ?lok_sabha=', async () => {
    // The filter runs on the rows AFTER the cache, so one computation serves
    // every PC. A key that varied by filter would recompute per dropdown pick.
    CACHE = new Map();
    await ctrl.getLeaderboard(REQ({ roster: 'seats' }), mkRes());
    await ctrl.getLeaderboard(REQ({ roster: 'seats', lok_sabha: 'Tirupati' }), mkRes());
    assert.equal([...CACHE.keys()].filter((k) => k.includes('leaderboard')).length, 1);
  });

  await t.test('B10 the aggregation stays tenant-scoped', async () => {
    MATCH_SEEN = null;
    await board({ lok_sabha: 'Tirupati' });
    assert.equal(MATCH_SEEN.tenant_id, 'tenant-abc');
    assert.equal(MATCH_SEEN.is_active, true);
  });

  await t.test('B11 ?days= narrows the window; the PC filter is independent', async () => {
    MATCH_SEEN = null;
    await board({ lok_sabha: 'Tirupati', days: '30' });
    assert.ok(MATCH_SEEN.post_date?.$gte instanceof Date);
  });

  await t.test('B12 the PC filter composes with ?district=', async () => {
    const body = await board({ lok_sabha: 'Tirupati', district: 'Tirupati' });
    assert.equal(body.data.length, 3);
    const none = await board({ lok_sabha: 'Tirupati', district: 'Chittoor' });
    assert.equal(none.data.length, 0, 'both filters apply, not whichever is last');
  });
});
