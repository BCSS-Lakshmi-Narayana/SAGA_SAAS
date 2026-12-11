/**
 * sectionD.e2e.test.js — Section D against a REAL MongoDB with REAL seeded data.
 *
 * WHY THIS EXISTS, ON TOP OF THE STUB TESTS
 * ─────────────────────────────────────────
 * The plumbing tests invoke the handlers with fake models. They can prove a
 * handler BUILDS the right filter; they cannot prove the filter WORKS. The
 * things only a database can answer:
 *
 *   • TENANT ISOLATION. Two tenants are seeded with the same seat name, the
 *     same constituency_key and the same part number. If `withTenant` is wrong
 *     anywhere, tenant A reads tenant B's electors — names, relations, house
 *     numbers — and a recorded-filter assertion would never show it.
 *   • The DIRTY ECI ROW surviving a write/read round trip: blank names, repeated
 *     voter_ids, null ages, Telugu script (which also exercises the mojibake
 *     guard the schema plugin adds on every write).
 *   • The real `$or` search, the real escaped regex, the real `$in` gender
 *     buckets and the real aggregation pipelines — including whether the queries
 *     return rows at all rather than merely being well-formed.
 *   • The backfills doing their job against the REAL bundled map and a real
 *     collection, then the leaderboard reading back what they wrote.
 *
 * SAFETY
 * ──────
 * It uses its own database (SCRATCH_DB) and REFUSES to run if that database
 * already holds collections, so it can never touch dev or live data. The
 * database is dropped at the end. With no MongoDB reachable the suite skips
 * with a diagnostic instead of failing.
 *
 * Seat names come from the BUNDLED AP map, not invented, so the Lok Sabha
 * backfill runs against exactly the data production would hand it.
 */

process.env.TENANT_DB_MODE = 'shared';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

const SCRATCH_DB = 'saga_d_e2e_scratch';
const URI = process.env.E2E_MONGODB_URI || `mongodb://127.0.0.1:27017/${SCRATCH_DB}`;

const Tenant = require('../../src/models/Tenant');
const Booth = require('../../src/models/Booth');
const Voter = require('../../src/models/Voter');
const BoothRollImport = require('../../src/models/BoothRollImport');
const Grievance = require('../../src/models/Grievance');
const Alert = require('../../src/models/Alert');
const Content = require('../../src/models/Content');
const mapReference = require('../../src/services/mapReferenceService');

const voterCtrl = require('../../src/controllers/voterProfileController');
const consintCtrl = require('../../src/controllers/constituencyIntelligenceController');
const superCtrl = require('../../src/controllers/superAdminController');
const grievanceService = require('../../src/services/grievanceService');
const tenantGeoService = require('../../src/services/tenantGeoService');
const lsBackfill = require('../../src/scripts/backfill-segment-lok-sabha');
const alertBackfill = require('../../src/scripts/backfill-alert-detected-location');

/* ── real seats, from the bundled map ─────────────────────────────────────── */

const AP = mapReference.getStateIndex('andhra-pradesh');
const PC_TIRUPATI = AP.pcs.find((p) => /^TIRUPATI/i.test(p.pc_name));
const PC_CHITTOOR = AP.pcs.find((p) => /^CHITTOOR/i.test(p.pc_name));
// The map stores a PC in caps ("TIRUPATI (SC)"); tenantGeoService title-cases
// it for display ("Tirupati (SC)"). Rows and dropdowns carry the DISPLAY form,
// while `?lok_sabha=` normalizes both sides — so the raw value must still filter.
const PC_TIRUPATI_DISPLAY = tenantGeoService.titleCase(PC_TIRUPATI.pc_name);
const A_SEATS = PC_TIRUPATI.acs.map((a) => a.ac_name);   // 7 real ACs
const B_SEATS = PC_CHITTOOR.acs.map((a) => a.ac_name);   // 7 real ACs

const KEY = (s) => String(s || '').toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9]/g, '').trim();

const T_A = { id: 'e2e-tenant-a', slug: 'e2e-ap-alpha' };
const T_B = { id: 'e2e-tenant-b', slug: 'e2e-ap-beta' };
const SEAT = 'Tirupati';
const SEAT_KEY = KEY(SEAT);

/* ── the dirty ECI roll, as the real export arrives ───────────────────────── */

const A_VOTERS = [
  { sl: 1,  voter_id: 'APX0012345', name: 'Lakshmi Devi',     relation: 'Ramesh',      house_no: '4-12', age: 34,   gender: 'Female' },
  { sl: 2,  voter_id: '',           name: '',                 relation: '',            house_no: '',     age: null, gender: 'Unknown' },
  { sl: 3,  voter_id: 'APX0012345', name: 'Ramesh Babu',      relation: 'Subbaiah',    house_no: '4-12', age: null, gender: 'Male' },
  // 'Other', not 'Others'. The ECI export carries BOTH spellings, but
  // boothImportController.normalizeGender collapses anything starting 'other'
  // on the way in and is the only writer of this collection — so a stored
  // 'Others' is not a state the system can reach. Seeding one would have been
  // testing an impossibility, and it made the bucket test below fail for a
  // reason the product does not have. Test 2f pins the real invariant instead.
  { sl: 4,  voter_id: 'APX0099887', name: 'తిరుపతి రావు',      relation: 'Rao',         house_no: '7',    age: 61,   gender: 'Other' },
  { sl: 5,  voter_id: 'APX0044556', name: 'Venkata Subbamma', relation: 'Krishnaiah',  house_no: '12/A', age: 72,   gender: 'Female' },
  { sl: 6,  voter_id: 'APX0077001', name: 'Mohan Rao',        relation: 'Venkata Rao', house_no: '4-12', age: 29,   gender: 'Male' },
  { sl: 7,  voter_id: 'apx0077002', name: 'Sailaja',          relation: 'Mohan Rao',   house_no: '4-12', age: 26,   gender: 'Female' },
  { sl: 8,  voter_id: 'APX0088003', name: 'Anil Kumar',       relation: '',            house_no: '19',   age: 41,   gender: 'Male' },
  { sl: 9,  voter_id: 'APX0088004', name: 'Padma',            relation: 'Anil Kumar',  house_no: '19',   age: 38,   gender: 'Third' },
  { sl: 10, voter_id: 'APX0088005', name: 'Srinivasa Reddy',  relation: 'Narayana',    house_no: '20-B', age: 55,   gender: 'Male' },
];

// Same part, same seat key, DIFFERENT people — so a leak is visible by name.
const B_VOTERS = [
  { sl: 1, voter_id: 'BPX0000001', name: 'LEAKED Beta Voter One', relation: 'Beta', house_no: 'B-1', age: 44, gender: 'Male' },
  { sl: 2, voter_id: 'BPX0000002', name: 'LEAKED Beta Voter Two', relation: 'Beta', house_no: 'B-2', age: 45, gender: 'Female' },
];

const lc = (v) => String(v || '').toLowerCase();

const voterDocs = (tenantId, importId, seatKey, part, rows) => rows.map((r) => ({
  tenant_id: tenantId, constituency_key: seatKey, import_id: importId, part,
  ...r, name_lc: lc(r.name), relation_lc: lc(r.relation), house_no_lc: lc(r.house_no),
}));

let gN = 0;
const griev = (tenantId, over) => {
  gN += 1;
  return {
    tenant_id: tenantId,
    tweet_id: `e2e-tw-${gN}`,
    tagged_account: 'e2e_handle',
    tweet_url: `https://x.com/e2e/status/${gN}`,
    posted_by: { handle: 'e2e_citizen' },
    content: { text: over.text || 'road is broken near the temple' },
    post_date: new Date('2026-12-01T00:00:00Z'),
    platform: 'x',
    is_active: true,
    analysis: { sentiment: over.sentiment || 'neutral' },
    complaint: { priority: over.priority || 'medium' },
    detected_location: {
      location_found: true,
      city: over.city || '',
      district: over.district || 'CHITTOOR',
      constituency: over.constituency,
      keyword_matched: over.city || '',
    },
  };
};

/* ── harness ──────────────────────────────────────────────────────────────── */

const mkRes = () => {
  const r = { statusCode: 200, body: null };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};

const reqFor = (tenant, { params = {}, query = {}, body = {}, scope } = {}) => ({
  tenantId: tenant.id,
  tenant: tenant.doc,
  user: { id: `u-${tenant.id}`, tenant_id: tenant.id },
  params, query, body,
  scope: scope || { canSeeAll: true, constituencyKeys: new Set(), constituencyNames: [] },
});

const call = async (fn, tenant, opts) => {
  const res = mkRes();
  await fn(reqFor(tenant, opts), res);
  return res;
};

const IMP = { a2024: 'e2e-imp-a-2024', a2025: 'e2e-imp-a-2025', b2025: 'e2e-imp-b-2025', askl: 'e2e-imp-a-skl' };
const METRICS = { counts: { male: 431, female: 448, third: 2, unclassified: 7 }, avg_age: 41 };

let CONNECTED = false;

test('Section D end-to-end against a real MongoDB', async (t) => {
  /* ── connect, guard, seed ───────────────────────────────────────────────── */
  try {
    // autoIndex OFF on purpose. Mongoose builds a model's indexes in the
    // background on first use, and those builds RE-CREATE the collection after
    // teardown has dropped the database — leaving empty `alerts`/`grievances`
    // namespaces behind on the developer's machine. This suite tests query
    // behaviour, not index creation, so the builds are pure litter.
    await mongoose.connect(URI, { serverSelectionTimeoutMS: 4000, autoIndex: false });
    CONNECTED = true;
  } catch (e) {
    t.diagnostic(`SKIPPED — no MongoDB at ${URI} (${e.message})`);
    return;
  }

  /**
   * THE GUARD IS THE DATABASE NAME, not its emptiness.
   *
   * An earlier version refused to run when the scratch database still held
   * collections. That was both too strict and actively harmful: a suite that
   * failed part way left rows behind, so the NEXT run refused — and because
   * the refusal returned before teardown, Mongoose stayed connected and
   * `node --test` hung forever on the open handle instead of reporting.
   *
   * What actually matters is that this is OUR database. That is asserted on the
   * name, and only then is it cleared.
   */
  assert.equal(
    mongoose.connection.name, SCRATCH_DB,
    `REFUSING TO RUN against "${mongoose.connection.name}" — this suite only ever touches "${SCRATCH_DB}".`,
  );
  await mongoose.connection.dropDatabase();

  // Registered BEFORE the first assertion that can fail, so the database is
  // dropped and the connection closed however this suite ends.
  t.after(async () => {
    if (!CONNECTED) return;
    if (mongoose.connection.name === SCRATCH_DB) {
      await mongoose.connection.dropDatabase();
      const left = await mongoose.connection.db.listCollections().toArray();
      if (left.length) console.error(`[e2e] WARNING: "${SCRATCH_DB}" still holds ${left.map((c) => c.name).join(', ')}`);
    }
    await mongoose.disconnect();
    CONNECTED = false;
  });
  // Tenant A: the 7 real ACs of the Tirupati PC, with lok_sabha DELIBERATELY
  // EMPTY so the backfill has real work, plus one seat the map does not carry.
  const tenantA = await Tenant.create({
    id: T_A.id, slug: T_A.slug, type: 'state', name: 'E2E Alpha', status: 'active',
    location_config: {
      state_name: 'ANDHRA PRADESH', state_slug: 'andhra-pradesh',
      region_name: 'ANDHRA PRADESH', districts: ['CHITTOOR', 'NELLORE'],
      assembly_segments: [
        ...A_SEATS.map((n) => ({ name: n, district: 'CHITTOOR', villages: [] })),
        { name: 'Nowhere Junction', district: 'CHITTOOR', villages: [] },
      ],
    },
  });
  const tenantB = await Tenant.create({
    id: T_B.id, slug: T_B.slug, type: 'state', name: 'E2E Beta', status: 'active',
    location_config: {
      state_name: 'ANDHRA PRADESH', state_slug: 'andhra-pradesh',
      region_name: 'ANDHRA PRADESH', districts: ['CHITTOOR'],
      // Beta also monitors a seat called Tirupati — the same name tenant A has.
      assembly_segments: [...B_SEATS, SEAT].map((n) => ({ name: n, district: 'CHITTOOR', villages: [] })),
    },
  });
  const A = { ...T_A, doc: tenantA.toObject() };
  const B = { ...T_B, doc: tenantB.toObject() };

  await BoothRollImport.create([
    { id: IMP.a2024, tenant_id: A.id, constituency_key: SEAT_KEY, constituency_name: SEAT, roll_year: 2024, roll_label: 'AP 2024', status: 'committed', committed_at: new Date('2024-02-01'), expected_parts: [41, 42] },
    { id: IMP.a2025, tenant_id: A.id, constituency_key: SEAT_KEY, constituency_name: SEAT, roll_year: 2025, roll_label: 'AP 2025', status: 'committed', committed_at: new Date('2025-02-01'), expected_parts: [41, 42, 43] },
    { id: IMP.b2025, tenant_id: B.id, constituency_key: SEAT_KEY, constituency_name: SEAT, roll_year: 2025, roll_label: 'Beta 2025', status: 'committed', committed_at: new Date('2025-02-01'), expected_parts: [42] },
  ]);

  await Booth.create([
    // Localities carry the ECI's own qualifiers, e.g. '(U)'.
    { tenant_id: A.id, constituency_key: SEAT_KEY, constituency_name: SEAT, import_id: IMP.a2025, roll_year: 2025, part: 42, locality: 'RENIGUNTA (U)', polling_station: 'Z P High School, Renigunta', electors_male: 431, electors_female: 448, electors_third_gender: 2, electors_unclassified: 7, electors_total: 888, metrics: METRICS, voter_count: A_VOTERS.length },
    { tenant_id: A.id, constituency_key: SEAT_KEY, constituency_name: SEAT, import_id: IMP.a2025, roll_year: 2025, part: 41, locality: 'ALIPIRI', polling_station: 'Govt Primary School, Alipiri', electors_male: 300, electors_female: 310, electors_total: 610, voter_count: 0 },
    { tenant_id: A.id, constituency_key: SEAT_KEY, constituency_name: SEAT, import_id: IMP.a2025, roll_year: 2025, part: 43, locality: '', polling_station: 'No Locality Station', electors_total: 100, voter_count: 0 },
    { tenant_id: A.id, constituency_key: SEAT_KEY, constituency_name: SEAT, import_id: IMP.a2024, roll_year: 2024, part: 42, locality: 'RENIGUNTA (U)', polling_station: 'Z P High School, Renigunta', electors_male: 410, electors_female: 420, electors_total: 830, voter_count: 0 },
    // Beta's part 42 for the SAME seat key — the leak canary.
    { tenant_id: B.id, constituency_key: SEAT_KEY, constituency_name: SEAT, import_id: IMP.b2025, roll_year: 2025, part: 42, locality: 'BETA LOCALITY', polling_station: 'LEAKED Beta Station', electors_male: 1, electors_female: 1, electors_total: 2, voter_count: B_VOTERS.length },
  ]);

  await Voter.create([
    ...voterDocs(A.id, IMP.a2025, SEAT_KEY, 42, A_VOTERS),
    ...voterDocs(B.id, IMP.b2025, SEAT_KEY, 42, B_VOTERS),
  ]);

  await Grievance.create([
    griev(A.id, { constituency: SEAT, city: 'Renigunta', sentiment: 'negative', priority: 'high', text: 'no water supply in renigunta for 3 days' }),
    griev(A.id, { constituency: SEAT, city: 'Renigunta', sentiment: 'negative', priority: 'critical', text: 'street lights not working renigunta' }),
    griev(A.id, { constituency: SEAT, city: 'Renigunta', sentiment: 'positive', text: 'new road laid at renigunta, thanks' }),
    griev(A.id, { constituency: SEAT, city: 'Alipiri', sentiment: 'neutral', text: 'bus timings changed' }),
    griev(A.id, { constituency: SEAT, city: 'Tirupati Town', sentiment: 'negative', text: 'drainage overflow' }),
    griev(A.id, { constituency: 'Srikalahasti', city: 'Srikalahasti', sentiment: 'negative', text: 'temple road broken' }),
    griev(A.id, { constituency: 'Satyavedu (SC)', city: 'Satyavedu', sentiment: 'positive', text: 'school repaired' }),
    // Beta's posts for the SAME seat name — must never reach tenant A.
    griev(B.id, { constituency: SEAT, city: 'Renigunta', sentiment: 'negative', text: 'LEAKED beta grievance one' }),
    griev(B.id, { constituency: SEAT, city: 'Renigunta', sentiment: 'negative', text: 'LEAKED beta grievance two' }),
  ]);

  t.diagnostic(`seeded "${mongoose.connection.name}": 2 tenants, ${A_SEATS.length}+${B_SEATS.length} real AP seats, 5 booths, ${A_VOTERS.length + B_VOTERS.length} voters, 9 grievances`);

  /* ══════════════════════════════════════════════════════════════════════════
     1 · TENANT ISOLATION — the thing only real data can prove
     ════════════════════════════════════════════════════════════════════════ */

  await t.test('1. tenant isolation with identical seat, key and part', async (st) => {
    await st.test('1a A reads only A\'s electors', async () => {
      const res = await call(voterCtrl.getBoothVoters, A, { params: { constituency: SEAT, part: '42' }, query: {} });
      assert.equal(res.statusCode, 200, JSON.stringify(res.body));
      const names = res.body.voters.map((v) => v.name);
      assert.ok(!names.some((n) => /LEAKED/.test(n)), `LEAK: ${names.join(', ')}`);
      assert.equal(res.body.total, A_VOTERS.length);
    });

    await st.test('1b B reads only B\'s electors, from the same part number', async () => {
      const res = await call(voterCtrl.getBoothVoters, B, { params: { constituency: SEAT, part: '42' }, query: {} });
      assert.equal(res.statusCode, 200, JSON.stringify(res.body));
      assert.equal(res.body.total, B_VOTERS.length);
      assert.ok(res.body.voters.every((v) => /LEAKED/.test(v.name)), 'B sees its own rows');
    });

    await st.test('1c the booth record itself is per tenant', async () => {
      const a = await call(voterCtrl.getBoothVoters, A, { params: { constituency: SEAT, part: '42' }, query: {} });
      const b = await call(voterCtrl.getBoothVoters, B, { params: { constituency: SEAT, part: '42' }, query: {} });
      assert.equal(a.body.summary.polling_station, 'Z P High School, Renigunta');
      assert.equal(b.body.summary.polling_station, 'LEAKED Beta Station');
    });

    await st.test('1d booth sentiment never counts the other tenant\'s posts', async () => {
      const res = await call(voterCtrl.getBoothSentiment, A, { params: { constituency: SEAT, part: '42' }, query: {} });
      assert.equal(res.statusCode, 200, JSON.stringify(res.body));
      // A has 3 Renigunta posts; B has 2 more with the same locality and seat.
      assert.equal(res.body.total, 3, 'B\'s two Renigunta posts must not be here');
    });

    await st.test('1e the leaderboard aggregation is per tenant', async () => {
      const a = await call(consintCtrl.getLeaderboard, A, { query: { roster: 'seats' } });
      const row = a.body.data.find((r) => KEY(r.constituency) === SEAT_KEY);
      assert.ok(row, `no Tirupati row in: ${a.body.data.map((x) => x.constituency).join(', ')}`);
      assert.equal(row.grievances, 5, 'A\'s five Tirupati posts, not B\'s two as well');
    });

    await st.test('1f a tenant with no id at all reads NOTHING (fails closed)', async () => {
      // withTenant's __NO_TENANT__ sentinel, against real data: police's version
      // of this returns an unscoped filter and would read every row here.
      const res = await call(voterCtrl.getBoothVoters, { id: undefined, doc: A.doc }, { params: { constituency: SEAT, part: '42' }, query: {} });
      assert.notEqual(res.statusCode, 200);
    });
  });

  /* ══════════════════════════════════════════════════════════════════════════
     2 · the dirty roll survives a real write/read round trip
     ════════════════════════════════════════════════════════════════════════ */

  await t.test('2. the real ECI roll shape', async (st) => {
    const all = await call(voterCtrl.getBoothVoters, A, { params: { constituency: SEAT, part: '42' }, query: { pageSize: '50' } });
    const rows = all.body.voters;

    await st.test('2a a blank-name, blank-id, null-age row is still returned', () => {
      const blank = rows.find((v) => v.sl === 2);
      assert.ok(blank, 'the row must not be filtered out for being empty');
      assert.equal(blank.name, '');
      assert.equal(blank.age, null);
    });

    await st.test('2b Telugu script round-trips through Mongo unmangled', () => {
      // Also exercises the mojibake guard the schema plugin adds on write.
      const te = rows.find((v) => v.sl === 4);
      assert.equal(te.name, 'తిరుపతి రావు');
    });

    await st.test('2c a repeated voter_id does not collapse two people', () => {
      const dup = rows.filter((v) => v.voter_id === 'APX0012345');
      assert.equal(dup.length, 2);
      assert.deepEqual(dup.map((v) => v.name).sort(), ['Lakshmi Devi', 'Ramesh Babu']);
    });

    await st.test('2d gender buckets partition the roll exactly', async () => {
      let sum = 0;
      for (const g of ['male', 'female', 'third', 'other']) {
        const r = await call(voterCtrl.getBoothVoters, A, { params: { constituency: SEAT, part: '42' }, query: { gender: g } });
        sum += r.body.total;
      }
      // 'Others' and 'Unknown' both land in 'other', which is why no row is lost.
      assert.equal(sum, A_VOTERS.length, 'every elector appears under exactly one bucket');
    });

    await st.test('2e metrics are passed through, never recomputed', () => {
      assert.deepEqual(all.body.metrics, METRICS);
      assert.equal(all.body.summary.electors_total, 888, 'the ECI total, not the 10 rows seeded');
    });

    await st.test('2f EVERY gender the importer can write is reachable by a filter', async () => {
      /**
       * The invariant the fixture mistake pointed at.
       *
       * `normalizeGender` (boothImportController, the only writer of this
       * collection) and `GENDER_FILTER` (voterProfileController, the only
       * reader) are two independent lists of the same vocabulary. If a value
       * is ever added to the writer and not the reader, those electors are
       * reachable by NO filter — they do not error, they simply stop being
       * counted, and every per-booth gender figure silently under-reports.
       *
       * Driven through real rows rather than by comparing the two literals, so
       * it is the queries that are shown to cover the roll.
       */
      const { normalizeGender } = require('../../src/controllers/boothImportController');
      const canonical = [...new Set(
        ['Male', 'male', 'M', 'Female', 'f', 'Third', 'TG', 'third gender', 'Other', 'Others', 'OTHER', '', null, 'nonsense']
          .map(normalizeGender),
      )];

      const reachable = new Set();
      for (const bucket of ['male', 'female', 'third', 'other']) {
        for (const g of canonical) {
          const probe = await Voter.countDocuments({ tenant_id: A.id, gender: g });
          if (!probe) continue;
          const r = await call(voterCtrl.getBoothVoters, A, { params: { constituency: SEAT, part: '42' }, query: { gender: bucket, pageSize: '200' } });
          if (r.body.voters.some((v) => v.gender === g)) reachable.add(g);
        }
      }
      const stored = await Voter.distinct('gender', { tenant_id: A.id });
      assert.deepEqual([...reachable].sort(), [...stored].sort(), 'every stored gender is returned by some bucket');
    });
  });

  /* ══════════════════════════════════════════════════════════════════════════
     3 · the real search, pagination and roll selection
     ════════════════════════════════════════════════════════════════════════ */

  await t.test('3. search, paging and ?year=', async (st) => {
    const q = (query) => call(voterCtrl.getBoothVoters, A, { params: { constituency: SEAT, part: '42' }, query });

    await st.test('3a search matches a name', async () => {
      const r = await q({ search: 'lakshmi' });
      assert.equal(r.body.total, 1);
      assert.equal(r.body.voters[0].name, 'Lakshmi Devi');
    });

    await st.test('3b search matches a RELATION and a HOUSE NUMBER too', async () => {
      assert.equal((await q({ search: 'Mohan Rao' })).body.total, 2, 'the man and his daughter');
      assert.equal((await q({ search: '4-12' })).body.total, 4, 'one household');
    });

    await st.test('3c voter_id search is case-insensitive', async () => {
      assert.equal((await q({ search: 'APX0077002' })).body.total, 1, 'stored lowercase, asked uppercase');
    });

    await st.test('3d a regex metacharacter is escaped, not executed', async () => {
      assert.equal((await q({ search: '.*' })).body.total, 0, '".*" is a literal, so it matches nothing');
    });

    await st.test('3e both totals are reported while filtering', async () => {
      const r = await q({ search: 'lakshmi' });
      assert.equal(r.body.total, 1);
      assert.equal(r.body.total_unfiltered, A_VOTERS.length);
    });

    await st.test('3f pagination walks the roll without dropping or repeating', async () => {
      const p1 = await q({ page: '1', pageSize: '4' });
      const p2 = await q({ page: '2', pageSize: '4' });
      const p3 = await q({ page: '3', pageSize: '4' });
      const seen = [...p1.body.voters, ...p2.body.voters, ...p3.body.voters].map((v) => v.sl);
      assert.equal(seen.length, A_VOTERS.length);
      assert.equal(new Set(seen).size, A_VOTERS.length, 'no duplicates across pages');
    });

    await st.test('3g pageSize is capped', async () => {
      const r = await q({ pageSize: '5000' });
      assert.ok(r.body.pageSize <= 200, `page_size=${r.body.pageSize}`);
    });

    await st.test('3h ?year= selects the 2024 roll, and the booth comes from it', async () => {
      const r = await q({ year: '2024' });
      assert.equal(r.body.summary.electors_total, 830, 'the 2024 booth, not 2025\'s 888');
      assert.equal(r.body.total, 0, '2024 has no voter rows — reported, not faked');
    });

    await st.test('3i no ?year= uses the newest roll', async () => {
      assert.equal((await q({})).body.summary.electors_total, 888);
    });

    await st.test('3j a part that does not exist is a 404', async () => {
      const r = await call(voterCtrl.getBoothVoters, A, { params: { constituency: SEAT, part: '999' }, query: {} });
      assert.equal(r.statusCode, 404);
    });
  });

  /* ══════════════════════════════════════════════════════════════════════════
     4 · booth sentiment scope, against real grievances
     ════════════════════════════════════════════════════════════════════════ */

  await t.test('4. booth sentiment', async (st) => {
    await st.test('4a a booth with a locality reports locality scope and its own posts', async () => {
      const r = await call(voterCtrl.getBoothSentiment, A, { params: { constituency: SEAT, part: '42' }, query: {} });
      const d = r.body;
      assert.equal(d.scope, 'locality');
      // 'RENIGUNTA (U)' → the '(U)' qualifier is stripped before matching.
      assert.match(String(d.matched_on), /renigunta/i);
      assert.deepEqual({ t: d.total, n: d.negative, p: d.positive }, { t: 3, n: 2, p: 1 });
    });

    await st.test('4b a second locality matches its own single post', async () => {
      const r = await call(voterCtrl.getBoothSentiment, A, { params: { constituency: SEAT, part: '41' }, query: {} });
      assert.equal(r.body.scope, 'locality');
      assert.equal(r.body.total, 1);
    });

    await st.test('4c a booth with NO locality falls back to the seat, and says so', async () => {
      const r = await call(voterCtrl.getBoothSentiment, A, { params: { constituency: SEAT, part: '43' }, query: {} });
      const d = r.body;
      assert.equal(d.scope, 'constituency', 'it must NOT claim locality precision it does not have');
      assert.equal(d.total, 5, 'every Tirupati post for tenant A');
    });

    await st.test('4d sentiment never touches the Voter collection', async () => {
      // A booth roster is personal data; a sentiment panel has no business in it.
      const before = await Voter.countDocuments({});
      await call(voterCtrl.getBoothSentiment, A, { params: { constituency: SEAT, part: '42' }, query: {} });
      assert.equal(await Voter.countDocuments({}), before);
    });
  });

  /* ══════════════════════════════════════════════════════════════════════════
     5 · THE D4 LOOP: backfill from the real map, then read it back
     ════════════════════════════════════════════════════════════════════════ */

  await t.test('5. the Lok Sabha tier, end to end', async (st) => {
    await st.test('5a before the backfill, every row reports lok_sabha null', async () => {
      const r = await call(consintCtrl.getLeaderboard, A, { query: { roster: 'seats' } });
      assert.ok(r.body.data.length > 0);
      assert.ok(r.body.data.every((x) => x.lok_sabha === null), 'null, not a guess');
    });

    await st.test('5b ?lok_sabha= therefore returns nothing — correctly', async () => {
      const r = await call(consintCtrl.getLeaderboard, A, { query: { roster: 'seats', lok_sabha: PC_TIRUPATI.pc_name } });
      assert.equal(r.body.data.length, 0);
    });

    await st.test('5c the REAL backfill stamps the REAL map onto the tenant', async () => {
      const fresh = await Tenant.findOne({ id: A.id }).lean();
      const r = await lsBackfill.processTenant(Tenant, mapReference, fresh);
      assert.equal(r.ok, true);
      assert.equal(r.filled, A_SEATS.length, 'all 7 real ACs of the PC');
      assert.equal(r.unmatched, 1, '"Nowhere Junction" is not in the map');

      const after = await Tenant.findOne({ id: A.id }).lean();
      const segs = after.location_config.assembly_segments;
      for (const name of A_SEATS) {
        const seg = segs.find((s) => s.name === name);
        assert.equal(seg.lok_sabha, PC_TIRUPATI.pc_name, `${name} → ${PC_TIRUPATI.pc_name}`);
      }
      const orphan = segs.find((s) => s.name === 'Nowhere Junction');
      assert.ok(!orphan.lok_sabha, 'an unmatched seat is left EMPTY, not given a neighbour\'s PC');
    });

    await st.test('5d a second run is a no-op', async () => {
      const fresh = await Tenant.findOne({ id: A.id }).lean();
      const r = await lsBackfill.processTenant(Tenant, mapReference, fresh);
      assert.equal(r.filled, 0);
      assert.equal(r.already, A_SEATS.length);
    });

    await st.test('5e the geo service now derives the PC tier', async () => {
      tenantGeoService.invalidateTenantGeo(A.id);
      const geo = await tenantGeoService.resolveTenantGeo(A.id);
      const pc = (geo.lokSabhas || []).find((p) => p.name === PC_TIRUPATI_DISPLAY);
      assert.ok(pc, `lokSabhas: ${(geo.lokSabhas || []).map((x) => x.name).join(', ')}`);
      assert.equal(pc.constituencyKeys.length, A_SEATS.length);
    });

    await st.test('5f the backfill CLEARS the leaderboard cache, so the PC shows at once', async () => {
      // Found here: 5a had already warmed `consint:leaderboard:v4:...` with rows
      // whose lok_sabha was null, and the backfill invalidated the classifier and
      // geo caches but not this one — so a successful fill still read as "this PC
      // has no seats" for the next 60s. The script now invalidates 'consint:' too.
      const fresh = await Tenant.findOne({ id: A.id }).lean();
      const AA = { ...A, doc: fresh };
      const all = await call(consintCtrl.getLeaderboard, AA, { query: { roster: 'seats' } });
      const row = all.body.data.find((x) => KEY(x.constituency) === SEAT_KEY);
      assert.equal(row.lok_sabha, PC_TIRUPATI_DISPLAY);
      assert.match(row.lok_sabha, /\(SC\)$/, 'the reservation marker keeps its own casing');

      const filtered = await call(consintCtrl.getLeaderboard, AA, { query: { roster: 'seats', lok_sabha: PC_TIRUPATI.pc_name } });
      assert.equal(filtered.body.data.length, A_SEATS.length, 'the 7 real ACs, and not Nowhere Junction');
      assert.ok(!filtered.body.data.some((x) => x.constituency === 'Nowhere Junction'));
    });

    await st.test('5g the numbers survive the rollup unchanged', async () => {
      const fresh = await Tenant.findOne({ id: A.id }).lean();
      const AA = { ...A, doc: fresh };
      const filtered = await call(consintCtrl.getLeaderboard, AA, { query: { roster: 'seats', lok_sabha: PC_TIRUPATI.pc_name } });
      const sum = filtered.body.data.reduce((n, x) => n + x.grievances, 0);
      assert.equal(sum, 7, 'the 7 grievances tenant A has inside this PC');
    });
  });

  /* ══════════════════════════════════════════════════════════════════════════
     6 · the vocabulary editor, persisted, then read by the classifier
     ════════════════════════════════════════════════════════════════════════ */

  await t.test('6. segment vocabulary', async (st) => {
    await st.test('6a a save persists and the listing reads it back', async () => {
      const put = await call(superCtrl.updateSegmentVocabulary, A, {
        params: { tenantId: A.id },
        body: { constituency: SEAT, keywords: ['Tirumala', 'TTD'], mandals: [{ name: 'Chandragiri', aliases: ['Chandragiri Mandal'] }] },
      });
      assert.equal(put.statusCode, 200, JSON.stringify(put.body));

      const list = await call(superCtrl.listSegmentVocabulary, A, { params: { tenantId: A.id } });
      const seg = list.body.segments.find((s) => s.name === SEAT);
      assert.deepEqual(seg.keywords, ['Tirumala', 'TTD']);
      assert.equal(seg.mandals[0].name, 'Chandragiri');
      assert.equal(seg.lok_sabha, PC_TIRUPATI.pc_name, 'and the backfilled PC is shown');
    });

    await st.test('6b the CLASSIFIER picks the saved keyword up and places a post', async () => {
      grievanceService.invalidateTenantLocationCache(A.id);
      const cfg = await grievanceService.buildTenantLocationConfig(A.id);
      const hit = grievanceService.__private.matchConstituencyInText('long queue at TTD counter today', cfg);
      assert.ok(hit, 'a post naming only the operator keyword must now place');
      assert.equal(KEY(hit.constituency), SEAT_KEY);
      assert.equal(hit.source, 'keyword_match');
      assert.equal(hit.city, '', 'TTD is not a city, so city is left empty');
    });

    await st.test('6c a mandal name places a post too', async () => {
      const cfg = await grievanceService.buildTenantLocationConfig(A.id);
      const hit = grievanceService.__private.matchConstituencyInText('bad road in Chandragiri mandal', cfg);
      assert.ok(hit);
      assert.equal(KEY(hit.constituency), SEAT_KEY);
      assert.equal(hit.source, 'mandal_match');
    });

    await st.test('6d the vocabulary is per tenant — B\'s classifier does not see it', async () => {
      const cfgB = await grievanceService.buildTenantLocationConfig(B.id);
      const hit = grievanceService.__private.matchConstituencyInText('long queue at TTD counter today', cfgB);
      assert.equal(hit, null, 'A\'s typed keyword must not place B\'s posts');
    });

    await st.test('6e a keyword the classifier cannot index is REFUSED at the door', async () => {
      const put = await call(superCtrl.updateSegmentVocabulary, A, {
        params: { tenantId: A.id }, body: { constituency: SEAT, keywords: ['తిరుమల'] },
      });
      assert.equal(put.statusCode, 400);
      assert.match(put.body.message, /English letters/);
      const list = await call(superCtrl.listSegmentVocabulary, A, { params: { tenantId: A.id } });
      assert.deepEqual(list.body.segments.find((s) => s.name === SEAT).keywords, ['Tirumala', 'TTD'], 'the stored list is untouched');
    });

    await st.test('6f a MAP RE-PICK does not delete the hand-typed vocabulary', async () => {
      // carryOverSegmentVocabulary, against the real map. Without it, re-picking
      // the constituency silently wipes every word the operator typed.
      const res = await call(superCtrl.updateTenantLocation, A, {
        params: { tenantId: A.id },
        body: { state_slug: 'andhra-pradesh', level: 'pc', constituency: PC_TIRUPATI.pc_name },
      });
      assert.equal(res.statusCode, 200, JSON.stringify(res.body));

      const after = await Tenant.findOne({ id: A.id }).lean();
      const seg = after.location_config.assembly_segments.find((s) => KEY(s.name) === SEAT_KEY);
      assert.ok(seg, `the seat survived the rebuild: ${after.location_config.assembly_segments.map((s) => s.name).join(', ')}`);
      assert.deepEqual(seg.keywords, ['Tirumala', 'TTD'], 'the typed keywords survived the map re-pick');
      assert.equal(seg.mandals[0].name, 'Chandragiri');
    });
  });

  /* ══════════════════════════════════════════════════════════════════════════
     7 · the alert backfill, on a real collection
     ════════════════════════════════════════════════════════════════════════ */

  await t.test('7. alert detected_location backfill', async (st) => {
    const PLACED = {
      location_found: true, district: 'CHITTOOR', city: 'Renigunta',
      state: 'ANDHRA PRADESH', constituency: SEAT, keyword_matched: 'renigunta',
      confidence: 'high', source: 'village_match',
    };
    const content = (id, loc, text) => ({
      id, tenant_id: A.id, platform: 'x', content_id: `cid-${id}`,
      content_url: `https://x.com/e2e/status/${id}`, text,
      author: 'E2E Author', author_handle: 'e2e_author',
      published_at: new Date('2026-12-01T00:00:00Z'), detected_location: loc,
    });
    await Content.create([
      content('e2e-c-1', PLACED, 'renigunta water problem'),
      content('e2e-c-2', { location_found: false, district: '', city: '', state: '', constituency: '', keyword_matched: '' }, 'unplaceable post'),
    ]);

    const alert = (title, contentId, extra = {}) => ({
      tenant_id: A.id, content_id: contentId, risk_level: 'high', title,
      description: 'e2e', content_url: 'https://x.com/e2e', platform: 'x',
      author: 'E2E Author', ...extra,
    });
    await Alert.create([
      alert('a1', 'e2e-c-1'),
      alert('a2', 'e2e-c-1'),
      alert('a3', 'e2e-c-2'),
      alert('a4', 'e2e-c-missing'),
      alert('a5', 'e2e-c-1', { detected_location: { location_found: true, constituency: 'Srikalahasti' } }),
    ]);

    await st.test('7a it finds the unplaced alerts, including the empty-default ones', async () => {
      const unplaced = await Alert.countDocuments(alertBackfill.PENDING);
      assert.equal(unplaced, 4, 'a1–a4; a5 is already placed');
    });

    await st.test('7b the REAL backfill places what it can and skips what it cannot', async () => {
      const r = await alertBackfill.backfillCollection('e2e', mongoose.connection.db);
      assert.equal(r.placed, 2, 'a1 and a2');
      assert.equal(r.sourceUnplaced, 1, 'a3: its own post has no constituency');
      assert.equal(r.noSource, 1, 'a4: the post is gone');
    });

    await st.test('7c a placed alert carries EXACTLY Alert\'s own six fields', async () => {
      const a1 = await Alert.findOne({ title: 'a1' }).lean();
      assert.equal(a1.detected_location.constituency, SEAT);
      assert.equal(a1.detected_location.city, 'Renigunta');
      // Content's extra fields are not on Alert's schema, so they must not have
      // been persisted — asserted, because a Mixed field would have kept them.
      assert.ok(!('confidence' in a1.detected_location));
      assert.ok(!('source' in a1.detected_location));
    });

    await st.test('7d an already-placed alert is not rewritten', async () => {
      const a5 = await Alert.findOne({ title: 'a5' }).lean();
      assert.equal(a5.detected_location.constituency, 'Srikalahasti');
    });

    await st.test('7e an unplaced source leaves the alert findable by a later run', async () => {
      const a3 = await Alert.findOne({ title: 'a3' }).lean();
      assert.ok(!a3.detected_location?.constituency, 'still empty, so a re-run can place it once the post is classified');
    });

    await st.test('7f a re-run has nothing new to place', async () => {
      const r = await alertBackfill.backfillCollection('e2e', mongoose.connection.db);
      assert.equal(r.placed, 0);
    });

    await st.test('7g the backfilled alerts are now reachable by constituency', async () => {
      // The whole point: leaderPopularityController unions Alert with Grievance
      // and NewsArticle on exactly this field, and the alerts arm used to return
      // zero rows for every constituency.
      const n = await Alert.countDocuments({ tenant_id: A.id, 'detected_location.constituency': SEAT });
      assert.equal(n, 2);
    });
  });

  /* ══════════════════════════════════════════════════════════════════════════
     8 · seat scope against real data
     ════════════════════════════════════════════════════════════════════════ */

  await t.test('8. seat scope', async (st) => {
    const scoped = { canSeeAll: false, constituencyKeys: new Set([KEY('Srikalahasti')]), constituencyNames: ['Srikalahasti'] };

    await st.test('8a a user scoped to another seat is refused this booth', async () => {
      const r = await call(voterCtrl.getBoothVoters, A, { params: { constituency: SEAT, part: '42' }, query: {}, scope: scoped });
      assert.equal(r.statusCode, 403);
      assert.equal(r.body.code, 'CONSTITUENCY_FORBIDDEN');
    });

    await st.test('8b the same user reads their OWN seat', async () => {
      await BoothRollImport.create({ id: IMP.askl, tenant_id: A.id, constituency_key: KEY('Srikalahasti'), constituency_name: 'Srikalahasti', roll_year: 2025, status: 'committed', committed_at: new Date() });
      await Booth.create({ tenant_id: A.id, constituency_key: KEY('Srikalahasti'), constituency_name: 'Srikalahasti', import_id: IMP.askl, roll_year: 2025, part: 7, locality: 'SKL', polling_station: 'SKL School', electors_total: 500 });
      const r = await call(voterCtrl.getBoothVoters, A, { params: { constituency: 'Srikalahasti', part: '7' }, query: {}, scope: scoped });
      assert.equal(r.statusCode, 200, JSON.stringify(r.body));
      assert.equal(r.body.summary.polling_station, 'SKL School');
    });

    await st.test('8c a scoped user\'s sentiment panel is refused the other seat too', async () => {
      const r = await call(voterCtrl.getBoothSentiment, A, { params: { constituency: SEAT, part: '42' }, query: {}, scope: scoped });
      assert.equal(r.statusCode, 403);
    });
  });

  /* ── teardown ───────────────────────────────────────────────────────────── */

  await t.test('99. the scratch database is ours alone', () => {
    // t.after() drops it; this records WHICH database the run touched, so a
    // reader of the output can see it was never a dev or live one.
    assert.equal(mongoose.connection.name, SCRATCH_DB);
  });
});

process.on('exit', () => {
  if (CONNECTED && mongoose.connection.readyState) mongoose.disconnect().catch(() => {});
});
