/**
 * backfillScripts.test.js — the two Section D backfills, ACTUALLY RUN.
 *
 * WHY THIS FILE EXISTS
 * ────────────────────
 * Neither script had ever executed, not even with --dry-run. Both WRITE to
 * live tenant databases, and both can be wrong in a way that looks like
 * success:
 *
 *   backfill-alert-detected-location — if its PENDING filter misses the rows
 *     that carry an empty schema-default subdocument (which is most of them),
 *     it reports "0 unplaced, nothing to do" on a database full of unplaced
 *     alerts. And if it copies a location whose own constituency is empty, an
 *     alert becomes indistinguishable from one that was genuinely placed, so
 *     a later re-run can never find it again.
 *
 *   backfill-segment-lok-sabha — if it stamps a PC on a seat whose name the map
 *     does not carry, every seat gets filed under some neighbour's Lok Sabha
 *     and the rollups are quietly wrong.
 *
 * Both cores take their collaborators as arguments, so a fake db handle and a
 * fake map are enough — no database, nothing to install.
 *
 * NOTE both run here with DRY=false (the scripts read --dry-run from argv at
 * load), which is deliberate: it is the WRITE path that matters, and the fakes
 * record the operations instead of applying them.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const alertBf = require('../../src/scripts/backfill-alert-detected-location');
const lsBf = require('../../src/scripts/backfill-segment-lok-sabha');

/* ════════════════════════════════════════════════════════════════════════════
   A · backfill-alert-detected-location
   ══════════════════════════════════════════════════════════════════════════ */

/** A minimal stand-in for the four driver calls the script makes on a db. */
const fakeDb = ({ alerts, contents }) => {
  const WRITES = [];
  const QUERIES = [];
  const matches = (doc, filter) => {
    if (filter.$or) return filter.$or.some((f) => matches(doc, f));
    return Object.entries(filter).every(([k, v]) => {
      const val = k.split('.').reduce((o, part) => (o == null ? undefined : o[part]), doc);
      if (v && typeof v === 'object' && '$exists' in v) return (val !== undefined) === v.$exists;
      if (v && typeof v === 'object' && '$in' in v) return v.$in.includes(val);
      return val === v;
    });
  };
  const col = (rows, name) => ({
    countDocuments: async (filter) => {
      if (filter) QUERIES.push({ name, filter });
      return filter ? rows.filter((r) => matches(r, filter)).length : rows.length;
    },
    find: (filter) => {
      QUERIES.push({ name, filter });
      const hits = rows.filter((r) => matches(r, filter));
      return { toArray: async () => hits, [Symbol.asyncIterator]: async function* () { for (const h of hits) yield h; } };
    },
    bulkWrite: async (ops) => { WRITES.push(...ops); },
  });
  return {
    WRITES,
    QUERIES,
    collection: (n) => (n === 'alerts' ? col(alerts, 'alerts') : col(contents, 'contents')),
  };
};

/* The three states an alert is really in, plus the two that must be skipped. */
const PLACED_CONTENT = {
  id: 'c-1',
  detected_location: {
    location_found: true, district: 'Tirupati', city: 'Renigunta',
    state: 'Andhra Pradesh', constituency: 'Tirupati (SC)', keyword_matched: 'renigunta',
    // Fields Content carries that Alert.detected_location does NOT define.
    confidence: 0.95, source: 'village_match', raw_text: 'a long translated post',
  },
};
const UNPLACED_CONTENT = {
  id: 'c-2',
  detected_location: { location_found: false, district: '', city: '', state: '', constituency: '', keyword_matched: '' },
};

const ALERTS = () => ([
  // The common case: the subdocument EXISTS with schema defaults.
  { id: 'a-1', content_id: 'c-1', detected_location: { location_found: false, district: '', city: '', state: '', constituency: '', keyword_matched: '' } },
  // No subdocument at all (written before the field was added).
  { id: 'a-2', content_id: 'c-1' },
  // Explicit null.
  { id: 'a-3', content_id: 'c-1', detected_location: { constituency: null } },
  // Already placed — must not be touched.
  { id: 'a-4', content_id: 'c-1', detected_location: { constituency: 'Srikalahasti' } },
  // Its source post is itself unplaced.
  { id: 'a-5', content_id: 'c-2', detected_location: { constituency: '' } },
  // Names a content row that no longer exists.
  { id: 'a-6', content_id: 'c-gone', detected_location: { constituency: '' } },
  // Older producers wrote content_ref_id instead.
  { id: 'a-7', content_ref_id: 'c-1', detected_location: { constituency: '' } },
  // Names no post at all.
  { id: 'a-8', detected_location: { constituency: '' } },
]);

test('A. backfill-alert-detected-location', async (t) => {
  await t.test('A1 PENDING finds the empty-default rows, which are most of them', async () => {
    // The bug this guards: `{ detected_location: { $exists: false } }` would
    // find only a-2 and report "1 unplaced" on a table where 6 are unplaced.
    const db = fakeDb({ alerts: ALERTS(), contents: [PLACED_CONTENT, UNPLACED_CONTENT] });
    const pending = await db.collection('alerts').countDocuments(alertBf.PENDING);
    assert.equal(pending, 7, 'a-1,2,3,5,6,7,8 — everything except the placed a-4');
  });

  await t.test('A2 it places the alerts it can and reports the rest honestly', async () => {
    const db = fakeDb({ alerts: ALERTS(), contents: [PLACED_CONTENT, UNPLACED_CONTENT] });
    const r = await alertBf.backfillCollection('test', db);
    assert.equal(r.ok, true);
    assert.equal(r.placed, 4, 'a-1, a-2, a-3, a-7');
    assert.equal(r.sourceUnplaced, 1, 'a-5: the post itself has no constituency');
    assert.equal(r.noSource, 2, 'a-6 (content gone) and a-8 (names no post)');
  });

  await t.test('A3 an unplaced SOURCE is skipped, never copied as a placement', async () => {
    // Copying an empty location would overwrite the empty default with another
    // empty value — and a re-run after the classifier improves could no longer
    // tell it apart from an alert that was genuinely placed.
    const db = fakeDb({ alerts: ALERTS(), contents: [PLACED_CONTENT, UNPLACED_CONTENT] });
    await alertBf.backfillCollection('test', db);
    assert.ok(!db.WRITES.some((w) => w.updateOne.filter.id === 'a-5'));
  });

  await t.test('A4 an already-placed alert is never rewritten', async () => {
    const db = fakeDb({ alerts: ALERTS(), contents: [PLACED_CONTENT, UNPLACED_CONTENT] });
    await alertBf.backfillCollection('test', db);
    assert.ok(!db.WRITES.some((w) => w.updateOne.filter.id === 'a-4'));
  });

  await t.test('A5 it writes EXACTLY the six fields Alert defines', async () => {
    const db = fakeDb({ alerts: ALERTS(), contents: [PLACED_CONTENT, UNPLACED_CONTENT] });
    await alertBf.backfillCollection('test', db);
    const w = db.WRITES.find((x) => x.updateOne.filter.id === 'a-1');
    assert.deepEqual(w.updateOne.update.$set.detected_location, {
      location_found: true, district: 'Tirupati', city: 'Renigunta',
      state: 'Andhra Pradesh', constituency: 'Tirupati (SC)', keyword_matched: 'renigunta',
    });
    // confidence/source/raw_text are Content's, not Alert's — a strict schema
    // would reject them, and raw_text is the whole post text per alert.
    for (const extra of ['confidence', 'source', 'raw_text']) {
      assert.ok(!(extra in w.updateOne.update.$set.detected_location), extra);
    }
  });

  await t.test('A6 content_ref_id is honoured as well as content_id', async () => {
    const db = fakeDb({ alerts: ALERTS(), contents: [PLACED_CONTENT, UNPLACED_CONTENT] });
    await alertBf.backfillCollection('test', db);
    const w = db.WRITES.find((x) => x.updateOne.filter.id === 'a-7');
    assert.ok(w, 'an alert that names its post only via content_ref_id still places');
    assert.equal(w.updateOne.update.$set.detected_location.constituency, 'Tirupati (SC)');
  });

  await t.test('A7 each update targets ONE alert by its own id', async () => {
    const db = fakeDb({ alerts: ALERTS(), contents: [PLACED_CONTENT, UNPLACED_CONTENT] });
    await alertBf.backfillCollection('test', db);
    for (const w of db.WRITES) {
      assert.deepEqual(Object.keys(w.updateOne.filter), ['id']);
      assert.ok(w.updateOne.update.$set, 'a $set, never a whole-document replace');
    }
  });

  await t.test('A8 an empty collection does no work and no writes', async () => {
    const db = fakeDb({ alerts: [], contents: [] });
    const r = await alertBf.backfillCollection('empty', db);
    assert.deepEqual({ placed: r.placed, ok: r.ok }, { placed: 0, ok: true });
    assert.equal(db.WRITES.length, 0);
  });

  await t.test('A9 a fully-placed collection stops before it queries contents', async () => {
    const db = fakeDb({ alerts: [{ id: 'x', content_id: 'c-1', detected_location: { constituency: 'Kuppam' } }], contents: [PLACED_CONTENT] });
    const r = await alertBf.backfillCollection('done', db);
    assert.equal(r.placed, 0);
    assert.ok(!db.QUERIES.some((q) => q.name === 'contents'), 'no join on a no-op run');
  });

  await t.test('A10 pickLocation ignores fields the source does not have', async () => {
    assert.deepEqual(alertBf.pickLocation({ constituency: 'Kuppam' }), { constituency: 'Kuppam' });
    assert.deepEqual(alertBf.pickLocation({}), {});
    // An explicit false/'' IS a value and must be carried through.
    assert.deepEqual(alertBf.pickLocation({ location_found: false, district: '' }), { location_found: false, district: '' });
  });
});

/* ════════════════════════════════════════════════════════════════════════════
   B · backfill-segment-lok-sabha
   ══════════════════════════════════════════════════════════════════════════ */

const MAP = {
  getStateIndex: (slug) => (slug !== 'andhra-pradesh' ? null : {
    state: 'Andhra Pradesh',
    pcs: [
      { pc_name: 'Tirupati', acs: [{ ac_name: 'Tirupati' }, { ac_name: 'Srikalahasti' }, { ac_name: 'Satyavedu' }] },
      { pc_name: 'Chittoor', acs: [{ ac_name: 'Kuppam' }, { ac_name: 'Punganur' }] },
    ],
  }),
};

const fakeTenantModel = () => {
  const UPDATES = [];
  return { UPDATES, updateOne: async (filter, update) => { UPDATES.push({ filter, update }); } };
};

const TENANT = (over = {}) => ({
  id: 't-1', slug: 'ap-state',
  location_config: {
    state_slug: 'andhra-pradesh',
    assembly_segments: [
      { name: 'Tirupati (SC)' },
      { name: 'Srikalahasti' },
      { name: 'Kuppam', lok_sabha: 'Chittoor' },
      { name: 'Nowhere AC' },
    ],
  },
  ...over,
});

test('B. backfill-segment-lok-sabha', async (t) => {
  await t.test('B1 it stamps the PC from the map and counts what was already right', async () => {
    const T = fakeTenantModel();
    const t1 = TENANT();
    const r = await lsBf.processTenant(T, MAP, t1);
    assert.equal(r.ok, true);
    assert.equal(r.filled, 2, 'Tirupati (SC) and Srikalahasti');
    assert.equal(r.already, 1, 'Kuppam was already Chittoor');
    assert.equal(r.unmatched, 1, 'Nowhere AC');
  });

  await t.test('B2 the suffix is normalized away, so "(SC)" still matches the map', async () => {
    const T = fakeTenantModel();
    const t1 = TENANT();
    await lsBf.processTenant(T, MAP, t1);
    assert.equal(t1.location_config.assembly_segments[0].lok_sabha, 'Tirupati');
  });

  await t.test('B3 an unmatched seat is LEFT EMPTY, not given a neighbour\'s PC', async () => {
    // The dangerous failure: a near-miss fallback would file the seat under
    // whichever PC happened to be closest and the rollup would be wrong with
    // no sign of it. An empty PC renders as '—' instead.
    const T = fakeTenantModel();
    const t1 = TENANT();
    await lsBf.processTenant(T, MAP, t1);
    const seg = t1.location_config.assembly_segments.find((s) => s.name === 'Nowhere AC');
    assert.equal(seg.lok_sabha, undefined);
  });

  await t.test('B4 it writes ONLY the segment list, scoped to that tenant id', async () => {
    const T = fakeTenantModel();
    await lsBf.processTenant(T, MAP, TENANT());
    assert.equal(T.UPDATES.length, 1);
    assert.deepEqual(T.UPDATES[0].filter, { id: 't-1' });
    assert.deepEqual(
      Object.keys(T.UPDATES[0].update.$set).sort(),
      ['location_config.assembly_segments', 'updated_at'],
    );
  });

  await t.test('B5 nothing to fill means NO write at all', async () => {
    const T = fakeTenantModel();
    const done = TENANT({
      location_config: {
        state_slug: 'andhra-pradesh',
        assembly_segments: [{ name: 'Kuppam', lok_sabha: 'Chittoor' }],
      },
    });
    const r = await lsBf.processTenant(T, MAP, done);
    assert.equal(r.filled, 0);
    assert.equal(T.UPDATES.length, 0, 'a re-run is a no-op, not a rewrite');
  });

  await t.test('B6 it is idempotent — a second pass fills nothing', async () => {
    const T = fakeTenantModel();
    const t1 = TENANT();
    await lsBf.processTenant(T, MAP, t1);
    const second = await lsBf.processTenant(T, MAP, t1);
    assert.equal(second.filled, 0);
    assert.equal(second.already, 3);
  });

  await t.test('B7 no state_slug is a REPORTED FAILURE, not a guess', async () => {
    const T = fakeTenantModel();
    const r = await lsBf.processTenant(T, MAP, TENANT({
      location_config: { assembly_segments: [{ name: 'Kuppam' }] },
    }));
    assert.equal(r.ok, false);
    assert.match(r.reason, /no state_slug/);
    assert.equal(T.UPDATES.length, 0);
  });

  await t.test('B8 an unknown state slug is a reported failure', async () => {
    const T = fakeTenantModel();
    const r = await lsBf.processTenant(T, MAP, TENANT({
      location_config: { state_slug: 'atlantis', assembly_segments: [{ name: 'Kuppam' }] },
    }));
    assert.equal(r.ok, false);
    assert.match(r.reason, /atlantis/);
  });

  await t.test('B9 state_config.state_slug is accepted as a fallback source', async () => {
    const T = fakeTenantModel();
    const r = await lsBf.processTenant(T, MAP, {
      id: 't-2', slug: 'ap2',
      state_config: { state_slug: 'andhra-pradesh' },
      location_config: { assembly_segments: [{ name: 'Kuppam' }] },
    });
    assert.equal(r.ok, true);
    assert.equal(r.filled, 1);
  });

  await t.test('B10 a tenant with no segments is an OK no-op', async () => {
    const T = fakeTenantModel();
    const r = await lsBf.processTenant(T, MAP, TENANT({ location_config: {} }));
    assert.equal(r.ok, true);
    assert.equal(r.filled, 0);
    assert.equal(T.UPDATES.length, 0);
  });

  await t.test('B11 normAcKey strips the suffix, case and punctuation', () => {
    assert.equal(lsBf.normAcKey('Tirupati (SC)'), 'tirupati');
    assert.equal(lsBf.normAcKey('SRIKALAHASTI'), 'srikalahasti');
    assert.equal(lsBf.normAcKey('R.T.C.  Nagar'), 'rtcnagar');
    assert.equal(lsBf.normAcKey(undefined), '');
  });
});
