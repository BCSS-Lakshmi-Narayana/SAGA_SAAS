/**
 * constituencyMaster.test.js — Section D: the constituency master and the two
 * tiers the bundled map cannot supply (tracker T3.2, T4.3, decision D4).
 *
 * WHAT IS ACTUALLY WORTH TESTING HERE
 * ───────────────────────────────────
 *   A — TIER ORDER. Four indexes can place a post and they disagree on
 *       purpose. A post naming a village AND its seat must resolve to the
 *       village's AC, and an operator keyword must never outrank a real place
 *       name. Order is the whole design; a passing "it matched something" test
 *       would not notice the order inverting.
 *   B — the Lok Sabha tier is DERIVED, never stored per row. A test that
 *       accepted a stored PC would let the next change quietly introduce a
 *       field that goes stale the day a boundary is redrawn.
 *   C — operator-entered vocabulary SURVIVES a map re-pick. The map rebuild
 *       replaces location_config wholesale, so without the carry-over a seat
 *       re-pick silently deletes hand-typed mandals and the classifier stops
 *       placing posts it placed yesterday — with no error anywhere.
 *   D — ALERTS GET PLACED. leaderPopularityController unions three
 *       collections on `detected_location.constituency` and Alert had no such
 *       field, so its arm returned zero rows for every constituency while
 *       reporting success. These pin the field, every producer that fills it,
 *       and the backfill's refusal to invent a location.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'src');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');

const { __private, lokSabhaForConstituency } = require('../../src/services/grievanceService');
const { matchConstituencyInText } = __private;

const _norm = (s) => String(s || '')
  .toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();

/** Build the cfg shape buildTenantLocationConfig produces, without a database. */
const cfg = ({ acs = [], villages = [], mandals = [], keywords = [], pcs = {} } = {}) => {
  const acByKey = new Map();
  const villageIndex = new Map();
  const mandalIndex = new Map();
  const keywordIndex = new Map();
  const lokSabhaByAc = new Map();
  for (const a of acs) {
    const [name, district = ''] = Array.isArray(a) ? a : [a, ''];
    acByKey.set(_norm(name), { ac: name, district });
    if (pcs[name]) lokSabhaByAc.set(_norm(name), pcs[name]);
  }
  for (const [v, ac, district = ''] of villages) villageIndex.set(_norm(v), { ac, district, village: v });
  for (const [m, ac, district = ''] of mandals) mandalIndex.set(_norm(m), { ac, district, mandal: m });
  for (const [k, ac, district = ''] of keywords) keywordIndex.set(_norm(k), { ac, district, keyword: k });
  return {
    hasConfig: acs.length > 0,
    acNames: acs.map((a) => (Array.isArray(a) ? a[0] : a)),
    acList: [],
    acByKey,
    villageIndex,
    mandalIndex,
    keywordIndex,
    lokSabhaByAc,
    stateName: 'Andhra Pradesh',
    regionName: '',
    defaultDistrict: 'Tirupati',
  };
};

/* ── A. tier order ──────────────────────────────────────────────────────────── */

test('A1: a village resolves to its AC', () => {
  const c = cfg({ acs: [['Tirupati', 'Tirupati']], villages: [['Renigunta', 'Tirupati', 'Tirupati']] });
  const hit = matchConstituencyInText('Bad roads near Renigunta again', c);
  assert.equal(hit.constituency, 'Tirupati');
  assert.equal(hit.source, 'village_match');
});

test('A2: a mandal resolves to its AC', () => {
  const c = cfg({ acs: [['Tirupati', 'Tirupati']], mandals: [['Chandragiri', 'Tirupati', 'Tirupati']] });
  const hit = matchConstituencyInText('Water shortage across Chandragiri', c);
  assert.equal(hit.constituency, 'Tirupati');
  assert.equal(hit.source, 'mandal_match');
});

test('A3: an operator keyword resolves to its AC, and is NOT written into `city`', () => {
  const c = cfg({ acs: [['Tirupati', 'Tirupati']], keywords: [['TTD', 'Tirupati', 'Tirupati']] });
  const hit = matchConstituencyInText('TTD announced new darshan timings', c);
  assert.equal(hit.constituency, 'Tirupati');
  assert.equal(hit.source, 'keyword_match');
  // 'TTD' is an institution. Echoing it into `city` would put it on the map
  // where a place belongs.
  assert.equal(hit.city, '');
});

test('A4: village BEATS mandal, mandal BEATS AC, AC BEATS keyword', () => {
  // One text naming all four, each pointing at a DIFFERENT seat, so whichever
  // tier won is unambiguous from the answer alone.
  const c = cfg({
    acs: [['Chandragiri', ''], ['Tirupati', '']],
    villages: [['Renigunta', 'VillageSeat']],
    mandals: [['Srikalahasti', 'MandalSeat']],
    keywords: [['TTD', 'KeywordSeat']],
  });
  const text = 'TTD Tirupati Srikalahasti Renigunta';
  assert.equal(matchConstituencyInText(text, c).constituency, 'VillageSeat');

  const noVillage = { ...c, villageIndex: new Map() };
  assert.equal(matchConstituencyInText(text, noVillage).constituency, 'MandalSeat');

  const noMandal = { ...noVillage, mandalIndex: new Map() };
  assert.equal(matchConstituencyInText(text, noMandal).constituency, 'Tirupati');

  const noAc = { ...noMandal, acByKey: new Map() };
  assert.equal(matchConstituencyInText(text, noAc).constituency, 'KeywordSeat');
});

test('A5: confidence descends with the tier, so a consumer can threshold on it', () => {
  const vc = matchConstituencyInText('Renigunta', cfg({ acs: [['A']], villages: [['Renigunta', 'A']] }));
  const mc = matchConstituencyInText('Chandragiri', cfg({ acs: [['A']], mandals: [['Chandragiri', 'A']] }));
  const ac = matchConstituencyInText('Tirupati', cfg({ acs: [['Tirupati']] }));
  const kc = matchConstituencyInText('TTD', cfg({ acs: [['A']], keywords: [['TTD', 'A']] }));
  assert.ok(vc.confidence > mc.confidence, `village ${vc.confidence} > mandal ${mc.confidence}`);
  assert.ok(mc.confidence > ac.confidence, `mandal ${mc.confidence} > ac ${ac.confidence}`);
  assert.ok(ac.confidence > kc.confidence, `ac ${ac.confidence} > keyword ${kc.confidence}`);
});

test('A6: a mandal alias resolves exactly like the mandal name', () => {
  // buildTenantLocationConfig indexes name AND aliases into the same map, so
  // from the matcher's side an alias is indistinguishable — which is the point.
  const c = cfg({ acs: [['Tirupati']], mandals: [['Renigunda', 'Tirupati']] });
  assert.equal(matchConstituencyInText('potholes in Renigunda', c).constituency, 'Tirupati');
});

test('A7: generic words never place a post on their own', () => {
  // 'nagar', 'road', 'mandal' appear inside hundreds of real names. A single
  // stopword token matching would place most of a state's traffic on one seat.
  const c = cfg({ acs: [['A']], mandals: [['nagar', 'WrongSeat']], keywords: [['road', 'WrongSeat']] });
  assert.equal(matchConstituencyInText('the nagar road is bad', c), null);
});

test('A8: a two-character keyword cannot match, even if one is stored', () => {
  // The write path rejects these; this pins that a row already in the database
  // from before that check still cannot place a post.
  const c = cfg({ acs: [['A']], keywords: [['TT', 'WrongSeat']] });
  assert.equal(matchConstituencyInText('TT is in the news', c), null);
});

test('A9: a cfg built before these tiers existed does not throw', () => {
  // _tenantLocationCache is a TTL cache, so a running process can hold a cfg
  // object with no mandalIndex/keywordIndex. Reading .get on undefined would
  // turn a missing tier into a thrown classification and sink the post.
  const legacy = cfg({ acs: [['Tirupati']] });
  delete legacy.mandalIndex;
  delete legacy.keywordIndex;
  assert.equal(matchConstituencyInText('Tirupati news', legacy).constituency, 'Tirupati');
  assert.equal(matchConstituencyInText('nothing here', legacy), null);
});

test('A10: no match returns null, never a seat', () => {
  const c = cfg({ acs: [['Tirupati']], villages: [['Renigunta', 'Tirupati']] });
  assert.equal(matchConstituencyInText('Mumbai local train delays', c), null);
});

/* ── B. the Lok Sabha tier is derived ───────────────────────────────────────── */

test('B1: lokSabhaForConstituency resolves an AC to its parent PC', () => {
  const c = cfg({ acs: [['Tirupati']], pcs: { Tirupati: 'Tirupati (SC)' } });
  assert.equal(lokSabhaForConstituency(c, 'Tirupati'), 'Tirupati (SC)');
});

test('B2: an unconfigured PC is EMPTY, never a guess', () => {
  const c = cfg({ acs: [['Tirupati']] });
  assert.equal(lokSabhaForConstituency(c, 'Tirupati'), '');
  assert.equal(lokSabhaForConstituency(c, 'Nowhere'), '');
  assert.equal(lokSabhaForConstituency(null, 'Tirupati'), '');
  assert.equal(lokSabhaForConstituency(c, ''), '');
});

test('B3: the PC lookup is spelling-insensitive the same way seats are', () => {
  const c = cfg({ acs: [['Tirupati']], pcs: { Tirupati: 'Chittoor' } });
  assert.equal(lokSabhaForConstituency(c, 'TIRUPATI'), 'Chittoor');
  assert.equal(lokSabhaForConstituency(c, 'Tirupati (SC)'), 'Chittoor');
});

test('B4: NO per-row detected_location schema carries a lok_sabha field', () => {
  // D4 was answered "store PC per AC only". A stored per-row PC goes stale the
  // day a boundary is redrawn and needs a backfill across every collection;
  // the tier is derived from location_config instead.
  for (const m of ['models/Content.js', 'models/Grievance.js', 'models/Alert.js', 'models/NewsArticle.js']) {
    const src = read(m);
    const block = src.slice(src.indexOf('detected_location'), src.indexOf('detected_location') + 1200);
    assert.ok(!/lok_sabha/.test(block), `${m} stores lok_sabha on the row — it must be derived`);
  }
});

test('B5: the map index stamps the parent PC onto each AC', () => {
  const src = read('services/mapReferenceService.js');
  assert.match(src, /lok_sabha:\s*pcName/, 'getStateIndex must stamp lok_sabha from PC_NAME');
  // Both resolvers flatten `pcs` and would otherwise lose the parent.
  assert.equal((src.match(/lok_sabha:\s*ac\.lok_sabha/g) || []).length, 2,
    'both resolveConstituency and resolveStatewide must carry lok_sabha into assembly_segments');
});

test('B6: tenantGeoService derives lokSabhas from its own seat list', () => {
  const src = read('services/tenantGeoService.js');
  assert.match(src, /lokSabhas/, 'geo must expose the parliamentary tier');
  // Derived from `constituencies`, so a PC can never appear with no seats under
  // it and a seat moved between PCs updates both sides at once.
  const i = src.indexOf('const pcMap = new Map()');
  assert.ok(i > 0, 'lokSabhas must be built from the resolved constituency list');
  assert.match(src.slice(i, i + 400), /for \(const c of constituencies\)/);
});

test('B7: any PC name expands to its assembly segments, not just the tenant\'s own', () => {
  // The tagger writes the ASSEMBLY segment into detected_location.constituency,
  // never the PC — so a PC matched by name returns nothing at all.
  const src = read('controllers/constituencyIntelligenceController.js');
  const i = src.indexOf('const buildSeatFilter');
  const fn = src.slice(i, src.indexOf('const buildBaseMatch'));
  assert.match(fn, /s\.lok_sabha && normSeat\(s\.lok_sabha\) === normSeat\(seatName\)/);
  assert.match(fn, /if \(inPc\.length\) return \{ \$in: inPc\.map\(seatNameMatch\) \}/);
});

test('B8: the leaderboard cache key was bumped with the row shape', () => {
  // `?lok_sabha=` FILTERS on the new field. A cached payload from the previous
  // shape has no such field, so without the bump the filter drops every row for
  // a full TTL and reads as "this PC has no seats".
  const src = read('controllers/constituencyIntelligenceController.js');
  assert.match(src, /consint:leaderboard:v4:/);
  assert.ok(!/consint:leaderboard:v3:/.test(src), 'the v3 key must be gone, not merely shadowed');
});

test('B9: the lok_sabha stamping script reads the map and invents nothing', () => {
  // `lok_sabha` is written when location_config is BUILT, so every tenant
  // onboarded before the field existed carries it empty — and the only other
  // way to fill it is a map re-pick, which also re-tags every grievance.
  const src = fs.readFileSync(path.join(SRC, 'scripts', 'backfill-segment-lok-sabha.js'), 'utf8');
  assert.match(src, /mapReference\.getStateIndex\(slug\)/, 'the PC must come from the bundled map');
  // A segment the map does not carry is reported BY NAME and left empty. A
  // guessed PC silently groups a seat under the wrong parliamentary seat,
  // which is worse than an empty filter.
  assert.match(src, /unmatched\.push\(seg\.name\); continue;/);
  assert.match(src, /not in the map, left empty/);
  assert.match(src, /--dry-run/);
});

test('B10: the stamping script touches ONLY lok_sabha', () => {
  // Segments are written back whole, villages and operator vocabulary included.
  // Any other field assigned here would overwrite hand-entered data.
  const src = fs.readFileSync(path.join(SRC, 'scripts', 'backfill-segment-lok-sabha.js'), 'utf8');
  for (const f of ['mandals', 'keywords', 'villages', 'aliases', 'district']) {
    assert.ok(!new RegExp(`seg\.${f} =`).test(src), `the script must not write seg.${f}`);
  }
  assert.match(src, /seg\.lok_sabha = pc;/);
  // Both caches built from location_config, or a filled field does nothing
  // until a TTL happens to expire.
  assert.match(src, /invalidateTenantLocationCache\(t\.id\)/);
  assert.match(src, /invalidateTenantGeo\(t\.id\)/);
});

/* ── C. operator vocabulary survives a rebuild ──────────────────────────────── */

test('C1: both location_config rebuild paths carry the vocabulary over', () => {
  const src = read('controllers/superAdminController.js');
  assert.match(src, /const carryOverSegmentVocabulary =/);
  // The seat re-pick AND the statewide rebuild. Either one missing it deletes
  // hand-typed mandals with no error and no trace. Two CALLS: the arrow-function
  // declaration above carries no '(' after the name, so it is not counted here.
  assert.equal((src.match(/carryOverSegmentVocabulary\(/g) || []).length, 2,
    'called from both the seat re-pick and the statewide rebuild');
});

test('C2: only the map-less fields are carried; map-derived ones are rebuilt', () => {
  const src = read('controllers/superAdminController.js');
  const i = src.indexOf('const carryOverSegmentVocabulary');
  const fn = src.slice(i, src.indexOf('const eventController'));
  assert.match(fn, /seg\.mandals = old\.mandals/);
  assert.match(fn, /seg\.keywords = old\.keywords/);
  // Carrying a stale villages/aliases/lok_sabha list forward would pin the
  // tenant to the map data it was first onboarded with.
  for (const f of ['villages', 'aliases', 'lok_sabha', 'district']) {
    assert.ok(!new RegExp(`seg\\.${f} = old\\.`).test(fn), `${f} is map-derived and must be rebuilt`);
  }
});

test('C3: the vocabulary writer invalidates BOTH caches it feeds', () => {
  // The classifier caches its built index and the geo service caches its seat
  // list. Skipping either leaves a saved keyword doing nothing until a TTL
  // happens to expire, which reads as "the save did not work".
  const src = read('controllers/superAdminController.js');
  const i = src.indexOf('updateSegmentVocabulary:');
  const fn = src.slice(i, src.indexOf('listSegmentVocabulary:'));
  assert.match(fn, /invalidateTenantLocationCache\(tenantId\)/);
  assert.match(fn, /invalidateTenantGeo\(tenantId\)/);
  assert.match(fn, /markModified\('location_config\.assembly_segments'\)/);
});

test('C4: the writer refuses a seat that is not in the tenant\'s own config', () => {
  const src = read('controllers/superAdminController.js');
  const i = src.indexOf('updateSegmentVocabulary:');
  const fn = src.slice(i, src.indexOf('listSegmentVocabulary:'));
  assert.match(fn, /is not an assembly segment in this tenant/);
  assert.match(fn, /Keywords must be at least 3 characters/);
});

test('C5: the superadmin proxy allows state tenants, not only political', () => {
  // A whole-state tenant has the most assembly segments of anybody, so refusing
  // it would lock the feature out of exactly the tenants that need it.
  const p = path.join(__dirname, '..', '..', '..', '..', 'superadmin', 'backend', 'src');
  const src = fs.readFileSync(path.join(p, 'controllers', 'superAdminController.js'), 'utf8');
  const i = src.indexOf('listSegmentVocabulary:');
  const both = src.slice(i, src.indexOf('getTenantDefaultPrompts:'));
  assert.equal((both.match(/\['political', 'state'\]\.includes\(type\)/g) || []).length, 2,
    'both the read and the write must accept political AND state');
});

/* ── D. alerts get placed ───────────────────────────────────────────────────── */

test('D1: Alert carries detected_location, in Content\'s exact shape', () => {
  const src = read('models/Alert.js');
  const i = src.indexOf('detected_location: {');
  assert.ok(i > 0, 'Alert must have a detected_location block');
  // A fixed window, not indexOf('},'): the first '},' in this block closes the
  // nested `{ type: Boolean, default: false }`, so that cut keeps one field.
  const block = src.slice(i, i + 420);
  for (const f of ['location_found', 'district', 'city', 'state', 'constituency', 'keyword_matched']) {
    assert.match(block, new RegExp(`${f}:`), `Alert.detected_location is missing ${f}`);
  }
  // NOT the wider NewsArticle shape: Content does not persist confidence/source,
  // so those fields would be permanently empty here and read as "no confidence"
  // rather than "not recorded".
  assert.ok(!/confidence:/.test(block), 'confidence is not persisted by Content — do not mirror it');
  assert.match(src, /alertSchema\.index\(\{ 'detected_location\.constituency': 1 \}\)/);
});

test('D2: every alert producer copies the location from its Content row', () => {
  const sites = [
    ['services/monitorService.js', 3],
    ['services/velocityAlertService.js', 2],
    ['controllers/alertController.js', 1],
    // The YouTube channel sync raises no alert of its own any more: it runs the
    // monitor's scanSourceOnce(), whose alert sites are counted above.
    ['routes/youtube.routes.js', 0],
  ];
  for (const [file, n] of sites) {
    const src = read(file);
    const hits = (src.match(/detected_location: (content|newContent|contentRecord)[?.]/g) || []).length;
    assert.equal(hits, n, `${file} should copy detected_location at ${n} alert site(s), found ${hits}`);
  }
});

test('D3: alerts COPY the location and never re-run the classifier', () => {
  // Re-matching would spend a second translation to answer a question already
  // answered, and any drift between the two runs would put an alert in a
  // different constituency from the very post it is about.
  for (const f of ['services/velocityAlertService.js', 'controllers/alertController.js']) {
    const src = read(f);
    assert.ok(!/detectContentLocation|detectConstituencyFromText/.test(src),
      `${f} must not classify location itself — it copies from Content`);
  }
});

test('D4: the backfill is a content_id join — no LLM, no API, no matcher', () => {
  const src = fs.readFileSync(path.join(SRC, 'scripts', 'backfill-alert-detected-location.js'), 'utf8');
  // Identifiers only. A bare /translat/i also matches the script's own comment
  // explaining why it does NOT translate — a test that reads its own prose as
  // evidence passes or fails on how the code is described, not on what it does.
  assert.ok(!/require\(['"]axios/.test(src), 'the backfill must make no HTTP call');
  for (const id of ['llmService', 'detectConstituencyFromText', 'translationService', 'detectContentLocation']) {
    assert.ok(!new RegExp(`\b${id}\b`).test(src), `the backfill must not use ${id}`);
  }
  assert.match(src, /content_id \|\| a\.content_ref_id/);
});

test('D5: the backfill refuses to copy an UNPLACED location', () => {
  // Writing location_found:false onto the alert would be indistinguishable from
  // this script having placed it, and the next run could not tell an alert it
  // had already considered from one it had not.
  const src = fs.readFileSync(path.join(SRC, 'scripts', 'backfill-alert-detected-location.js'), 'utf8');
  assert.match(src, /if \(!loc\.constituency\) \{ sourceUnplaced\+\+; continue; \}/);
});

test('D6: the backfill finds rows whose subdocument exists but is empty', () => {
  // A producer with no Content location in hand writes the schema defaults — an
  // object with an empty constituency. Querying { $exists: false } on the
  // subdocument walks straight past every one of those.
  const src = fs.readFileSync(path.join(SRC, 'scripts', 'backfill-alert-detected-location.js'), 'utf8');
  const i = src.indexOf('const PENDING = {');
  const pending = src.slice(i, src.indexOf('};', i));
  assert.match(pending, /'detected_location\.constituency': \{ \$exists: false \}/);
  assert.match(pending, /'detected_location\.constituency': ''/);
  assert.match(pending, /'detected_location\.constituency': null/);
});

test('D7: the backfill sweeps every tenant database with ownership guards', () => {
  const src = fs.readFileSync(path.join(SRC, 'scripts', 'backfill-alert-detected-location.js'), 'utf8');
  assert.match(src, /OWNED_TYPES\.includes\(t\.type\)/, 'must refuse an unowned tenant type');
  assert.match(src, /dbName\.startsWith\(prefix\)/, 'must refuse a database outside the prefix');
  assert.match(src, /--dry-run/, 'must support a dry run');
});

test('D8: the unscoped YouTube alert write was given its tenant', () => {
  // Alert.tenant_id is `required: true` and this call never set it, so every
  // alert this route tried to raise failed validation silently.
  // That inline alert write is gone: the sync now runs the monitor's scanSourceOnce(),
  // which writes alerts with the source's tenant.
  const src = read('routes/youtube.routes.js');
  assert.ok(!src.includes('await Alert.create({'), 'the sync must not write alerts inline again');
  assert.match(src, /scanSourceOnce\(source\)/);
});

test('D9: leader popularity still unions all three collections on the same field', () => {
  // The reason Alert.detected_location exists. If this arm is ever dropped the
  // field becomes dead weight and the test above stops meaning anything.
  const src = read('controllers/leaderPopularityController.js');
  for (const m of ['Grievance', 'Alert', 'NewsArticle']) {
    assert.match(src, new RegExp(`require\\('\\.\\./models/${m}'\\)`), `${m} must still be unioned`);
  }
  assert.ok((src.match(/'detected_location\.constituency': \{ \$nin: \[null, ''\] \}/g) || []).length >= 3,
    'all three arms must match on detected_location.constituency');
});
