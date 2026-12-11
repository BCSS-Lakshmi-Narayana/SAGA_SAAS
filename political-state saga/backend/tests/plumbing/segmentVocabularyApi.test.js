/**
 * segmentVocabularyApi.test.js — the vocabulary writer and the seat-scope
 * middleware, ACTUALLY RUN (Section D / T3.2).
 *
 * WHY THIS FILE EXISTS
 * ────────────────────
 * `updateSegmentVocabulary` is the ONLY writer for mandals and AC keywords —
 * the two parts of the constituency master the bundled map cannot supply — and
 * `loadSeatScope` is the fix for a guard that was read in 10 places and
 * assigned nowhere. Both were shipped with source-text assertions only, which
 * prove a line is present and nothing about what a request does.
 *
 * Models and services are stubbed through `require.cache`, so there is no
 * database and nothing to install.
 *
 * WHAT IS WORTH TESTING HERE
 * ──────────────────────────
 *   A — the writer must REPLACE both lists, not merge: removing a bad keyword
 *       has to be possible at all. An empty array clears; `undefined` leaves
 *       the list alone. Those two are easy to conflate and behave oppositely.
 *   B — it must refuse a seat the tenant does not have, and a keyword too short
 *       to ever match. A term accepted at the door, listed in the UI and
 *       silently matching nothing is worse than a rejection.
 *   C — it must invalidate BOTH caches built from location_config, or a saved
 *       keyword does nothing until a TTL happens to expire — which reads as
 *       "the save did not work".
 *   D — loadSeatScope must attach the scope in the shape its 10 readers expect,
 *       and FAIL CLOSED. These routes serve electors' names and addresses.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'src');
const stub = (rel, exports) => {
  const p = path.join(SRC, ...rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};

/* ── state the stubs read ─────────────────────────────────────────────────── */

let TENANT = null;
let SAVED = 0;
let MARKED = [];
let INVALIDATED = { location: [], geo: [] };
let SCOPE_RESULT = null;
let SCOPE_THROWS = false;

const makeTenant = (segments) => ({
  id: 'tenant-abc',
  location_config: { assembly_segments: segments },
  markModified: (p) => MARKED.push(p),
  save: async () => { SAVED += 1; },
});

stub(['models', 'Tenant.js'], {
  findOne: (filter, projection) => ({
    lean: async () => (TENANT ? JSON.parse(JSON.stringify({ id: TENANT.id, location_config: TENANT.location_config })) : null),
    then: (ok, no) => Promise.resolve(TENANT).then(ok, no),
    select: () => ({ lean: async () => TENANT }),
  }),
  OWNED_TYPES: ['political', 'state'],
});

stub(['services', 'grievanceService.js'], {
  invalidateTenantLocationCache: (id) => INVALIDATED.location.push(id),
});
stub(['services', 'tenantGeoService.js'], {
  invalidateTenantGeo: (id) => INVALIDATED.geo.push(id),
  resolveTenantGeo: async () => ({ districts: [], constituencies: [] }),
});
stub(['services', 'userScopeService.js'], {
  constituencyScopeFor: async () => {
    if (SCOPE_THROWS) throw new Error('scope resolution blew up');
    return SCOPE_RESULT;
  },
});

// getBoothVoters' 403 branch resolves the tenant's seat list before it can know
// the asked-for seat is one the user cannot see; stubbed so D5 needs no database.
stub(['controllers', 'boothImportController.js'], {
  resolveTenantSeats: async () => ({ seats: [{ constituency: 'Tirupati (SC)', constituency_key: 'tirupati' }] }),
});

const ctrl = require('../../src/controllers/superAdminController');
const { loadSeatScope } = require('../../src/middleware/scopeMiddleware');

/* ── harness ──────────────────────────────────────────────────────────────── */

const mkRes = () => {
  const r = { statusCode: 200, body: null };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};

const reset = (segments) => {
  TENANT = segments === null ? null : makeTenant(segments);
  SAVED = 0;
  MARKED = [];
  INVALIDATED = { location: [], geo: [] };
};

const put = async (body, segments) => {
  reset(segments);
  const res = mkRes();
  await ctrl.updateSegmentVocabulary({ params: { tenantId: 'tenant-abc' }, body }, res);
  return res;
};

const SEGMENTS = () => ([
  {
    name: 'Tirupati (SC)',
    district: 'Tirupati',
    lok_sabha: 'Tirupati',
    villages: ['Renigunta', 'Alipiri'],
    mandals: [{ name: 'Chandragiri', aliases: ['Chandragiri Mandal'] }],
    keywords: ['TTD', 'Tirumala'],
  },
  { name: 'Srikalahasti', district: 'Tirupati', lok_sabha: 'Tirupati', villages: [] },
]);

/* ════════════════════════════════════════════════════════════════════════════
   A · replace, don't merge
   ══════════════════════════════════════════════════════════════════════════ */

test('A. updateSegmentVocabulary writes', async (t) => {
  await t.test('A1 keywords REPLACE, so a bad term can be removed', async () => {
    const res = await put({ constituency: 'Tirupati (SC)', keywords: ['Tirumala'] }, SEGMENTS());
    assert.equal(res.statusCode, 200);
    // 'TTD' is gone, not merged back in. A merge-only endpoint can add a term
    // that places posts wrongly and never take it back.
    assert.deepEqual(res.body.keywords, ['Tirumala']);
    assert.equal(SAVED, 1);
  });

  await t.test('A2 an EMPTY array clears the list', async () => {
    const res = await put({ constituency: 'Tirupati (SC)', keywords: [], mandals: [] }, SEGMENTS());
    assert.deepEqual(res.body.keywords, []);
    assert.deepEqual(res.body.mandals, []);
  });

  await t.test('A3 omitting a key LEAVES THAT LIST ALONE', async () => {
    // The opposite of A2, and the two are one keystroke apart in a client.
    const res = await put({ constituency: 'Tirupati (SC)', keywords: ['Tirumala'] }, SEGMENTS());
    assert.deepEqual(res.body.mandals, [{ name: 'Chandragiri', aliases: ['Chandragiri Mandal'] }]);
  });

  await t.test('A4 the seat is matched on the NORMALIZED name', async () => {
    // The stored name carries '(SC)'; an operator types the plain name.
    for (const asked of ['Tirupati', 'TIRUPATI (SC)', 'tirupati']) {
      const res = await put({ constituency: asked, keywords: ['X-Ray'] }, SEGMENTS());
      assert.equal(res.statusCode, 200, `"${asked}" should resolve to Tirupati (SC)`);
      assert.equal(res.body.constituency, 'Tirupati (SC)', 'it echoes the CANONICAL name');
    }
  });

  await t.test('A5 mandals accept a bare string or an object', async () => {
    const res = await put({
      constituency: 'Tirupati (SC)',
      mandals: ['Renigunta', { name: 'Chandragiri', aliases: ['Chandragiri Mandal', ''] }],
    }, SEGMENTS());
    assert.deepEqual(res.body.mandals, [
      { name: 'Renigunta', aliases: [] },
      { name: 'Chandragiri', aliases: ['Chandragiri Mandal'] },
    ]);
  });

  await t.test('A6 blanks and duplicates are dropped, case-insensitively', async () => {
    const res = await put({
      constituency: 'Tirupati (SC)',
      keywords: ['TTD', '  ttd  ', '', '   ', 'Tirumala'],
      mandals: [{ name: 'Chandragiri' }, { name: 'CHANDRAGIRI' }, { name: '  ' }],
    }, SEGMENTS());
    assert.deepEqual(res.body.keywords, ['TTD', 'Tirumala']);
    assert.equal(res.body.mandals.length, 1);
  });

  await t.test('A7 a term the classifier cannot index is REFUSED, not dropped', async () => {
    // FOUND BY THIS TEST. An operator in Andhra types the Telugu name; both
    // normalizers keep only [a-z0-9], so it indexed as '' and matched nothing.
    // The endpoint answered 200 with `keywords: []` — the typed term simply
    // disappeared from the editor, which reads as a broken Save.
    for (const body of [
      { constituency: 'Tirupati (SC)', keywords: ['తిరుమల'] },
      { constituency: 'Tirupati (SC)', mandals: ['చంద్రగిరి'] },
    ]) {
      const res = await put(body, SEGMENTS());
      assert.equal(res.statusCode, 400);
      assert.match(res.body.message, /English letters/);
      assert.equal(SAVED, 0);
    }
  });

  await t.test('A7b punctuation around a Latin term is still accepted', async () => {
    // The refusal must key on "normalizes to nothing", not on "contains
    // punctuation" — 'X-Ray Road' and 'R.T.C. Complex' are ordinary entries.
    const res = await put({ constituency: 'Tirupati (SC)', keywords: ['R.T.C. Complex', 'X-Ray'] }, SEGMENTS());
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.keywords, ['R.T.C. Complex', 'X-Ray']);
  });

  await t.test('A8 markModified is called, or Mongoose ignores the array edit', async () => {
    // The segments are a nested array of subdocuments mutated in place; without
    // this, save() writes nothing and the endpoint reports success.
    await put({ constituency: 'Tirupati (SC)', keywords: ['TTD'] }, SEGMENTS());
    assert.deepEqual(MARKED, ['location_config.assembly_segments']);
  });
});

/* ════════════════════════════════════════════════════════════════════════════
   B · refusals
   ══════════════════════════════════════════════════════════════════════════ */

test('B. updateSegmentVocabulary refuses', async (t) => {
  await t.test('B1 no constituency is a 400', async () => {
    for (const body of [{}, { constituency: '' }, { constituency: '   ' }]) {
      const res = await put(body, SEGMENTS());
      assert.equal(res.statusCode, 400);
      assert.match(res.body.message, /constituency is required/);
    }
  });

  await t.test('B2 a seat the tenant does not have is a 404', async () => {
    const res = await put({ constituency: 'Hyderabad', keywords: ['X'] }, SEGMENTS());
    assert.equal(res.statusCode, 404);
    assert.match(res.body.message, /not an assembly segment/);
    assert.equal(SAVED, 0, 'nothing may be written');
  });

  await t.test('B3 an unknown tenant is a 404', async () => {
    const res = await put({ constituency: 'Tirupati', keywords: ['X'] }, null);
    assert.equal(res.statusCode, 404);
    assert.match(res.body.message, /Tenant not found/);
  });

  await t.test('B4 a keyword under 3 characters is REFUSED, naming it', async () => {
    // The classifier's single-token tier already refuses anything shorter, so a
    // 2-char term accepted here would sit in the UI matching nothing forever.
    const res = await put({ constituency: 'Tirupati', keywords: ['TTD', 'TT'] }, SEGMENTS());
    assert.equal(res.statusCode, 400);
    assert.match(res.body.message, /at least 3 characters/);
    assert.match(res.body.message, /TT/);
    assert.equal(SAVED, 0, 'the whole request is rejected, not partly applied');
  });

  await t.test('B5 a non-array keywords/mandals value is a 400', async () => {
    for (const body of [
      { constituency: 'Tirupati', keywords: 'TTD' },
      { constituency: 'Tirupati', mandals: 'Chandragiri' },
    ]) {
      const res = await put(body, SEGMENTS());
      assert.equal(res.statusCode, 400);
      assert.match(res.body.message, /must be an array/);
    }
  });

  await t.test('B6 a segment list that is missing entirely does not crash', async () => {
    const res = await put({ constituency: 'Tirupati', keywords: ['TTD'] }, undefined);
    assert.equal(res.statusCode, 404);
  });
});

/* ════════════════════════════════════════════════════════════════════════════
   C · caches
   ══════════════════════════════════════════════════════════════════════════ */

test('C. cache invalidation', async (t) => {
  await t.test('C1 a successful write invalidates BOTH caches', async () => {
    await put({ constituency: 'Tirupati', keywords: ['TTD'] }, SEGMENTS());
    assert.deepEqual(INVALIDATED.location, ['tenant-abc'], 'the classifier index');
    assert.deepEqual(INVALIDATED.geo, ['tenant-abc'], 'the geo / seat list');
  });

  await t.test('C2 a REFUSED write invalidates nothing', async () => {
    await put({ constituency: 'Hyderabad', keywords: ['TTD'] }, SEGMENTS());
    assert.deepEqual(INVALIDATED.location, []);
    assert.deepEqual(INVALIDATED.geo, []);
  });
});

/* ════════════════════════════════════════════════════════════════════════════
   D · loadSeatScope
   ══════════════════════════════════════════════════════════════════════════ */

test('D. loadSeatScope', async (t) => {
  const run = async (scopeResult, throws = false) => {
    SCOPE_RESULT = scopeResult;
    SCOPE_THROWS = throws;
    const req = { tenantId: 'tenant-abc', user: { id: 'u1' } };
    const res = mkRes();
    let nexted = false;
    await loadSeatScope(req, res, () => { nexted = true; });
    return { req, res, nexted };
  };

  await t.test('D1 attaches the scope in the shape its 10 readers expect', async () => {
    const keys = new Set(['tirupati']);
    const { req, nexted } = await run({ unrestricted: false, keys, names: ['Tirupati'] });
    assert.ok(nexted);
    assert.equal(req.scope.canSeeAll, false);
    assert.equal(req.scope.constituencyKeys, keys);
    assert.deepEqual(req.scope.constituencyNames, ['Tirupati']);
  });

  await t.test('D2 an unrestricted user gets canSeeAll', async () => {
    const { req } = await run({ unrestricted: true, keys: new Set(['a', 'b']), names: ['A', 'B'] });
    assert.equal(req.scope.canSeeAll, true);
  });

  await t.test('D3 a restricted user with NO seats gets an empty set, not undefined', async () => {
    // `isInScope` does `(scope.constituencyKeys || new Set()).has(...)`, so an
    // undefined set would still work — but `leaderPopularityController` spreads
    // it into an array for its cache key, which would throw instead.
    const { req } = await run({ unrestricted: false, keys: undefined, names: undefined });
    assert.ok(req.scope.constituencyKeys instanceof Set);
    assert.equal(req.scope.constituencyKeys.size, 0);
    assert.deepEqual(req.scope.constituencyNames, []);
    // And it is genuinely spreadable, which is what the cache key does.
    assert.deepEqual([...req.scope.constituencyKeys], []);
  });

  await t.test('D4 FAILS CLOSED when the scope cannot be resolved', async () => {
    const { req, res, nexted } = await run(null, true);
    assert.equal(nexted, false, 'it must not continue with no scope attached');
    assert.equal(res.statusCode, 500);
    assert.equal(req.scope, undefined, 'and it must not attach a permissive scope');
  });

  await t.test('D5 the resulting scope actually RESTRICTS a booth request', async () => {
    // End to end through the real guard: the middleware's output fed to the
    // handler must produce the 403, not just look right in isolation.
    const { req } = await run({ unrestricted: false, keys: new Set(['chandragiri']), names: ['Chandragiri'] });
    const vp = require('../../src/controllers/voterProfileController');
    const res = mkRes();
    await vp.getBoothVoters({ ...req, params: { constituency: 'Tirupati', part: '42' }, query: {} }, res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, 'CONSTITUENCY_FORBIDDEN');
  });
});
