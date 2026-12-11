/**
 * boothEndpoints.test.js — the booth endpoints ACTUALLY RUN.
 *
 * WHY THIS FILE EXISTS SEPARATELY FROM boothVoterAccess.test.js
 * ────────────────────────────────────────────────────────────
 * That file asserts what the source SAYS. Every one of its 20 checks is a
 * regex over the file, which proves a line is present and nothing about what
 * happens when a request arrives. This file invokes the handlers: a real `req`,
 * a real `res`, the real `withTenant`, and the real control flow, with the
 * models stubbed. No database and nothing to install — same `require.cache`
 * injection settingsDiagnostics.test.js uses.
 *
 * THE FIXTURES ARE SHAPED LIKE THE ECI EXPORT ACTUALLY IS, not like clean data.
 * Every quirk below is one the `Voter` model's own header documents from real
 * imports (Kuppam, 219,284 rows):
 *   · 1,925 rows have an EMPTY name
 *   · 2,027 rows have an EMPTY voter_id, and 7,925 REPEAT one
 *   · 6,780 rows have a NULL age
 *   · gender arrives as both 'Others' and 'Other'; blanks become 'Unknown'
 *   · localities carry reservation/urban qualifiers — 'RENIGUNTA (U)'
 * A suite that only ever sees tidy rows proves nothing about this import path.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'src');
const stub = (rel, exports) => {
  const p = path.join(SRC, ...rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};

/* ── a chainable Mongoose-query stub that records the filter it was given ──── */

const CALLS = [];
const chain = (result, label) => {
  const q = {
    select: () => q, sort: () => q, skip: () => q, limit: () => q,
    lean: () => Promise.resolve(result),
    then: (ok, no) => Promise.resolve(result).then(ok, no),
  };
  return q;
};
const model = (name, handlers = {}) => ({
  findOne: (filter) => { CALLS.push({ model: name, op: 'findOne', filter }); return chain(handlers.findOne?.(filter) ?? null); },
  find: (filter) => { CALLS.push({ model: name, op: 'find', filter }); return chain(handlers.find?.(filter) ?? []); },
  countDocuments: async (filter) => { CALLS.push({ model: name, op: 'countDocuments', filter }); return handlers.countDocuments?.(filter) ?? 0; },
  aggregate: async (pipeline) => { CALLS.push({ model: name, op: 'aggregate', filter: pipeline?.[0]?.$match }); return handlers.aggregate?.(pipeline) ?? []; },
});

/* ── fixtures ─────────────────────────────────────────────────────────────── */

const SEATS = [
  { constituency: 'Tirupati', constituency_key: 'tirupati', district: 'Tirupati', ac_no: 110 },
  { constituency: 'Chandragiri', constituency_key: 'chandragiri', district: 'Tirupati', ac_no: 109 },
];

const ROLL_2025 = { id: 'imp-2025', constituency_key: 'tirupati', roll_year: 2025, roll_label: 'Final 2025', expected_parts: [42, 43, 44], committed_at: new Date('2025-02-01') };
const ROLL_2024 = { id: 'imp-2024', constituency_key: 'tirupati', roll_year: 2024, roll_label: 'Final 2024', expected_parts: [42, 43], committed_at: new Date('2024-02-01') };

const BOOTH_42 = {
  part: 42,
  // The urban qualifier the tokeniser has to strip, or '(U)' becomes a token.
  locality: 'RENIGUNTA (U)',
  polling_station: 'Z P High School, Renigunta',
  electors_male: 431, electors_female: 448, electors_third_gender: 2,
  electors_unclassified: 7, electors_total: 888,
  metrics: { counts: { male: 431, female: 448, third: 2, other: 7 }, avg_age: 41 },
  voter_count: 888,
};

// Deliberately dirty, exactly as the export arrives.
const VOTERS = [
  { sl: 1, voter_id: 'ABC1234567', name: 'Lakshmi Devi', relation: 'Ramesh', house_no: '4-12', age: 34, gender: 'Female' },
  { sl: 2, voter_id: '', name: '', relation: '', house_no: '', age: null, gender: 'Unknown' },
  { sl: 3, voter_id: 'ABC1234567', name: 'Ramesh Babu', relation: 'Subbaiah', house_no: '4-12', age: null, gender: 'Male' },
  { sl: 4, voter_id: 'XYZ9876543', name: 'తిరుపతి రావు', relation: 'Rao', house_no: '7', age: 61, gender: 'Others' },
];

let STATE = {};
const reset = (over = {}) => {
  CALLS.length = 0;
  STATE = {
    seats: SEATS,
    rolls: [ROLL_2025, ROLL_2024],
    booth: BOOTH_42,
    voters: VOTERS,
    voterTotal: VOTERS.length,
    grievanceSent: [],
    grievanceTopics: [],
    ...over,
  };
};

stub(['controllers', 'boothImportController.js'], {
  resolveTenantSeats: async () => ({ state: 'Andhra Pradesh', state_slug: 'andhra-pradesh', level: 'state', scope: 'Andhra Pradesh', seats: STATE.seats }),
  normalizeConstituencyKey: (n) => String(n || '').toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9]/g, '').trim(),
  computeBoothMetrics: () => ({ counts: {} }),
  normalizeGender: (g) => g,
});
stub(['models', 'Candidate.js'], model('Candidate'));
stub(['models', 'Booth.js'], model('Booth', {
  findOne: () => STATE.booth,
  aggregate: () => [],
  find: () => [],
}));
stub(['models', 'Voter.js'], model('Voter', {
  find: () => STATE.voters,
  countDocuments: () => STATE.voterTotal,
}));
stub(['models', 'BoothRollImport.js'], model('BoothRollImport', { find: () => STATE.rolls }));
stub(['models', 'Grievance.js'], model('Grievance', {
  aggregate: (pipe) => {
    // Two pipelines run: the sentiment $group and the topic $group. The topic one
    // adds a campaign_topic clause to its $match — that is how they are told apart.
    if (pipe?.[0]?.$match?.['analysis.campaign_topic']) {
      const t = STATE.grievanceTopics;
      return typeof t === 'function' ? t() : t;
    }
    // A FUNCTION lets a test script SUCCESSIVE calls — the handler runs this
    // pipeline twice (locality, then the seat fallback) and the whole point of
    // the fallback is that the two answers differ. Re-stubbing the module after
    // the controller has been required cannot work: it captured the reference.
    const g = STATE.grievanceSent;
    return typeof g === 'function' ? g() : g;
  },
}));

const ctrl = require('../../src/controllers/voterProfileController');

/* ── a real-enough req/res ────────────────────────────────────────────────── */

const mkRes = () => {
  const r = { statusCode: 200, body: null };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};
const mkReq = (over = {}) => ({
  tenantId: 'tenant-abc',
  params: {},
  query: {},
  scope: { canSeeAll: true, constituencyKeys: new Set(['tirupati', 'chandragiri']) },
  ...over,
});

const callVoters = async (req) => { const res = mkRes(); await ctrl.getBoothVoters(req, res); return res; };
const callSentiment = async (req) => { const res = mkRes(); await ctrl.getBoothSentiment(req, res); return res; };

/* ════════════════════════════════════════════════════════════════════════════
   A · the voter list, actually invoked
   ══════════════════════════════════════════════════════════════════════════ */

test('A. getBoothVoters', async (t) => {
  await t.test('A1 returns the booth roster for a named seat', async () => {
    reset();
    const res = await callVoters(mkReq({ params: { constituency: 'Tirupati', part: '42' } }));
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.part, 42);
    assert.equal(res.body.constituency, 'Tirupati');
    assert.equal(res.body.voters.length, 4);
    // Newest roll by default — committedRollsFor sorts roll_year desc.
    assert.equal(res.body.roll_year, 2025);
  });

  await t.test('A2 EVERY query it issues is tenant-scoped', async () => {
    reset();
    await callVoters(mkReq({ params: { constituency: 'Tirupati', part: '42' } }));
    const scoped = CALLS.filter((c) => c.filter && !Array.isArray(c.filter));
    assert.ok(scoped.length >= 3, `expected several queries, saw ${scoped.length}`);
    for (const c of scoped) {
      assert.equal(c.filter.tenant_id, 'tenant-abc', `${c.model}.${c.op} was not tenant-scoped`);
    }
  });

  await t.test('A3 a missing tenantId FAILS CLOSED, it does not read everything', async () => {
    reset();
    await callVoters(mkReq({ tenantId: undefined, params: { constituency: 'Tirupati', part: '42' } }));
    const scoped = CALLS.filter((c) => c.filter && !Array.isArray(c.filter));
    assert.ok(scoped.length > 0);
    for (const c of scoped) {
      assert.equal(c.filter.tenant_id, '__NO_TENANT__', `${c.model}.${c.op} leaked past the sentinel`);
    }
  });

  await t.test('A4 an AREA name is REFUSED with AC_REQUIRED, not answered', async () => {
    reset();
    // 'Andhra Pradesh' is not one of the tenant's seats, so it is an area.
    const res = await callVoters(mkReq({ params: { constituency: 'Andhra Pradesh', part: '42' } }));
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, 'AC_REQUIRED');
    // And it names what could have been asked for.
    assert.deepEqual(res.body.constituencies, ['Tirupati', 'Chandragiri']);
  });

  await t.test('A5 an area request WITH ?ac= resolves to that seat', async () => {
    reset();
    const res = await callVoters(mkReq({
      params: { constituency: 'Andhra Pradesh', part: '42' },
      query: { ac: 'Chandragiri' },
    }));
    // Chandragiri has no roll in the fixture, so it 404s on the ROLL — which is
    // the proof it resolved to Chandragiri rather than silently using Tirupati.
    assert.equal(res.statusCode, 404);
    assert.match(res.body.message, /Chandragiri/);
  });

  await t.test('A6 a seat outside the caller\'s scope is 403, not an empty list', async () => {
    reset();
    const res = await callVoters(mkReq({
      params: { constituency: 'Tirupati', part: '42' },
      scope: { canSeeAll: false, constituencyKeys: new Set(['chandragiri']) },
    }));
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, 'CONSTITUENCY_FORBIDDEN');
  });

  await t.test('A7 a non-numeric part is rejected before any query runs', async () => {
    reset();
    const res = await callVoters(mkReq({ params: { constituency: 'Tirupati', part: 'abc' } }));
    assert.equal(res.statusCode, 400);
    assert.equal(CALLS.length, 0, 'no query should run for a malformed part');
  });

  await t.test('A8 ?year= selects that roll, and 2024 is a DIFFERENT import', async () => {
    reset();
    const res = await callVoters(mkReq({
      params: { constituency: 'Tirupati', part: '42' },
      query: { year: '2024' },
    }));
    assert.equal(res.body.roll_year, 2024);
    const voterQuery = CALLS.find((c) => c.model === 'Voter' && c.op === 'find');
    assert.equal(voterQuery.filter.import_id, 'imp-2024',
      'the electors must come from the roll the year selected, not the newest');
  });

  await t.test('A9 search builds an indexed $or over the _lc twins', async () => {
    reset();
    await callVoters(mkReq({
      params: { constituency: 'Tirupati', part: '42' },
      query: { search: 'Ramesh' },
    }));
    const q = CALLS.find((c) => c.model === 'Voter' && c.op === 'find');
    const fields = q.filter.$or.map((c) => Object.keys(c)[0]);
    assert.deepEqual(fields, ['name_lc', 'relation_lc', 'house_no_lc', 'voter_id']);
    // Lower-cased for the twins, which store the lower-cased copy.
    assert.ok(q.filter.$or[0].name_lc.test('ramesh babu'));
    assert.ok(!q.filter.$or[0].name_lc.test('Ramesh Babu'), 'the twin holds lower case only');
    // voter_id is stored upper-case, so its term must be case-insensitive.
    assert.ok(q.filter.$or[3].voter_id.flags.includes('i'));
  });

  await t.test('A10 a search with regex metacharacters is taken literally', async () => {
    reset();
    // A house number like '4-12' is normal; '.*' in a search box must not match all.
    await callVoters(mkReq({
      params: { constituency: 'Tirupati', part: '42' },
      query: { search: '.*' },
    }));
    const q = CALLS.find((c) => c.model === 'Voter' && c.op === 'find');
    assert.ok(!q.filter.$or[0].name_lc.test('lakshmi devi'),
      'an escaped .* must not match an arbitrary name');
    assert.ok(q.filter.$or[0].name_lc.test('a.*b'));
  });

  await t.test('A11 the gender filter maps to STORED values, blanks included', async () => {
    reset();
    await callVoters(mkReq({
      params: { constituency: 'Tirupati', part: '42' },
      query: { gender: 'other' },
    }));
    const q = CALLS.find((c) => c.model === 'Voter' && c.op === 'find');
    // 'Unknown' must be in the bucket or a voter whose gender the export left
    // blank matches none of the four filters and vanishes from all of them.
    assert.deepEqual(q.filter.gender, { $in: ['Other', 'Unknown'] });
  });

  await t.test('A12 an unknown gender value is IGNORED, not passed through', async () => {
    reset();
    await callVoters(mkReq({
      params: { constituency: 'Tirupati', part: '42' },
      query: { gender: 'wat' },
    }));
    const q = CALLS.find((c) => c.model === 'Voter' && c.op === 'find');
    assert.equal(q.filter.gender, undefined, 'a bogus bucket must not filter everything out');
  });

  await t.test('A13 pageSize is capped at 200 and page floors at 1', async () => {
    reset();
    let res = await callVoters(mkReq({
      params: { constituency: 'Tirupati', part: '42' },
      query: { pageSize: '99999', page: '-3' },
    }));
    assert.equal(res.body.pageSize, 200);
    assert.equal(res.body.page, 1);

    reset();
    res = await callVoters(mkReq({
      params: { constituency: 'Tirupati', part: '42' },
      query: { pageSize: 'abc' },
    }));
    assert.equal(res.body.pageSize, 50, 'a junk pageSize falls back to the default');
  });

  await t.test('A14 both totals are returned, and they differ under a filter', async () => {
    reset({ voterTotal: 1 });
    const res = await callVoters(mkReq({
      params: { constituency: 'Tirupati', part: '42' },
      query: { search: 'Ramesh' },
    }));
    assert.equal(res.body.total, 1, 'the filtered count');
    assert.equal(res.body.total_unfiltered, 888, "the booth's own count, from voter_count");
  });

  await t.test('A15 dirty rows pass through UNCHANGED — the API does not invent values', async () => {
    reset();
    const res = await callVoters(mkReq({ params: { constituency: 'Tirupati', part: '42' } }));
    const [, blank, , telugu] = res.body.voters;
    // A blank name must stay blank. Substituting 'Unknown' server-side would
    // make 1,925 real rows per seat indistinguishable from a voter so named.
    assert.equal(blank.name, '');
    assert.equal(blank.age, null, 'a null age must not become 0');
    assert.equal(blank.voter_id, '');
    assert.equal(telugu.name, 'తిరుపతి రావు', 'Telugu names must survive intact');
  });

  await t.test('A16 metrics are passed through, never recomputed', async () => {
    reset();
    const res = await callVoters(mkReq({ params: { constituency: 'Tirupati', part: '42' } }));
    assert.deepEqual(res.body.counts, BOOTH_42.metrics.counts);
    // And the heavy fields are not echoed inside `summary`.
    assert.equal(res.body.summary.metrics, undefined);
    assert.equal(res.body.summary.voter_count, undefined);
  });

  await t.test('A17 a booth missing from the roll is a 404 naming the year', async () => {
    reset({ booth: null });
    const res = await callVoters(mkReq({ params: { constituency: 'Tirupati', part: '99' } }));
    assert.equal(res.statusCode, 404);
    assert.match(res.body.message, /99/);
    assert.match(res.body.message, /2025/);
  });

  await t.test('A18 a seat with no committed roll is a 404, not an empty roster', async () => {
    reset({ rolls: [] });
    const res = await callVoters(mkReq({ params: { constituency: 'Tirupati', part: '42' } }));
    assert.equal(res.statusCode, 404);
    assert.match(res.body.message, /No committed roll/);
  });
});

/* ════════════════════════════════════════════════════════════════════════════
   B · booth sentiment, actually invoked
   ══════════════════════════════════════════════════════════════════════════ */

const SENT = (total, pos, neg, neu) => [{ _id: null, total, positive: pos, negative: neg, neutral: neu }];

test('B. getBoothSentiment', async (t) => {
  await t.test('B1 a locality match reports scope "locality"', async () => {
    reset({ grievanceSent: SENT(12, 3, 7, 2) });
    const res = await callSentiment(mkReq({ params: { constituency: 'Tirupati', part: '42' } }));
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.scope, 'locality');
    assert.equal(res.body.matched_on, 'RENIGUNTA (U)');
    assert.equal(res.body.total, 12);
    assert.equal(res.body.negative, 7);
  });

  await t.test('B2 the locality regex drops the "(U)" qualifier', async () => {
    reset({ grievanceSent: SENT(1, 1, 0, 0) });
    await callSentiment(mkReq({ params: { constituency: 'Tirupati', part: '42' } }));
    const cityQuery = CALLS.find((c) => c.model === 'Grievance' && c.filter?.['detected_location.city']);
    const rx = cityQuery.filter['detected_location.city'].$regex;
    assert.ok(rx.test('Renigunta'), 'the locality token must match');
    assert.ok(!rx.test('U'), "'(U)' must not become a token");
    assert.ok(!rx.test('somewhere else'));
  });

  await t.test('B3 NO locality match falls back to the seat AND SAYS SO', async () => {
    // The field that stops a seat-wide figure being read as this booth's.
    // Locality pass finds nothing; the seat pass finds 40.
    let call = 0;
    reset({
      grievanceSent: () => {
        call += 1;
        return call <= 1 ? SENT(0, 0, 0, 0) : SENT(40, 10, 25, 5);
      },
    });
    const res = await callSentiment(mkReq({ params: { constituency: 'Tirupati', part: '42' } }));
    assert.equal(res.body.scope, 'constituency');
    assert.equal(res.body.matched_on, 'Tirupati');
    assert.equal(res.body.total, 40);
    // It really did try the locality first.
    assert.ok(CALLS.some((c) => c.model === 'Grievance' && c.filter?.['detected_location.city']),
      'the locality pass must run before the fallback');
  });

  await t.test('B4 a booth with no locality cannot match one', async () => {
    reset({ booth: { ...BOOTH_42, locality: '', polling_station: '' }, grievanceSent: SENT(5, 1, 3, 1) });
    const res = await callSentiment(mkReq({ params: { constituency: 'Tirupati', part: '42' } }));
    // No tokens, so the locality pass never runs — it falls straight to the seat.
    assert.equal(res.body.scope, 'constituency');
    const cityQuery = CALLS.find((c) => c.model === 'Grievance' && c.filter?.['detected_location.city']);
    assert.equal(cityQuery, undefined, 'no city query should be issued without a locality');
  });

  await t.test('B5 ?days= narrows the window; omitting it does not', async () => {
    reset({ grievanceSent: SENT(3, 1, 1, 1) });
    await callSentiment(mkReq({ params: { constituency: 'Tirupati', part: '42' }, query: { days: '30' } }));
    let q = CALLS.find((c) => c.model === 'Grievance');
    assert.ok(q.filter.post_date?.$gte instanceof Date);

    reset({ grievanceSent: SENT(3, 1, 1, 1) });
    await callSentiment(mkReq({ params: { constituency: 'Tirupati', part: '42' } }));
    q = CALLS.find((c) => c.model === 'Grievance');
    assert.equal(q.filter.post_date, undefined, 'no window means all time, not a default');
  });

  await t.test('B6 the grievance query is tenant-scoped and active-only', async () => {
    reset({ grievanceSent: SENT(1, 1, 0, 0) });
    await callSentiment(mkReq({ params: { constituency: 'Tirupati', part: '42' } }));
    const q = CALLS.find((c) => c.model === 'Grievance');
    assert.equal(q.filter.tenant_id, 'tenant-abc');
    assert.equal(q.filter.is_active, true);
    // Matched on the CANONICAL seat name, anchored, so 'Tirupati' cannot also
    // pull in a seat whose name merely contains it.
    const rx = q.filter['detected_location.constituency'];
    assert.ok(rx.test('Tirupati') && rx.test('tirupati'));
    assert.ok(!rx.test('Tirupati Rural'));
  });

  await t.test('B7 zero posts returns zeros, NOT a missing object', async () => {
    reset({ grievanceSent: [] });
    const res = await callSentiment(mkReq({ params: { constituency: 'Tirupati', part: '42' } }));
    assert.equal(res.body.total, 0);
    assert.equal(res.body.positive, 0);
    assert.equal(res.body.negative, 0);
    assert.equal(res.body.neutral, 0);
    assert.deepEqual(res.body.topics, []);
  });

  await t.test('B8 top topics are returned when present', async () => {
    reset({
      grievanceSent: SENT(9, 2, 6, 1),
      grievanceTopics: [{ _id: 'Water Supply', count: 5 }, { _id: 'Roads & Transport', count: 3 }],
    });
    const res = await callSentiment(mkReq({ params: { constituency: 'Tirupati', part: '42' } }));
    assert.deepEqual(res.body.topics, [
      { topic: 'Water Supply', count: 5 },
      { topic: 'Roads & Transport', count: 3 },
    ]);
  });

  await t.test('B9 a sentiment read never touches the voter collection', async () => {
    reset({ grievanceSent: SENT(2, 1, 1, 0) });
    await callSentiment(mkReq({ params: { constituency: 'Tirupati', part: '42' } }));
    assert.equal(CALLS.filter((c) => c.model === 'Voter').length, 0,
      'it must not query ~250k voter rows to count posts');
  });

  await t.test('B10 scope and 403 behave as on the voter list', async () => {
    reset({ grievanceSent: SENT(1, 1, 0, 0) });
    let res = await callSentiment(mkReq({
      params: { constituency: 'Tirupati', part: '42' },
      scope: { canSeeAll: false, constituencyKeys: new Set(['chandragiri']) },
    }));
    assert.equal(res.statusCode, 403);

    reset({ grievanceSent: SENT(1, 1, 0, 0) });
    res = await callSentiment(mkReq({ params: { constituency: 'Andhra Pradesh', part: '42' } }));
    assert.equal(res.body.code, 'AC_REQUIRED');
  });
});
