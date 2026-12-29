/**
 * voiceRegistry — who is speaking, per tenant.
 *
 * The test that matters here is the two-tenant one: the SAME handle must classify as
 * `ours` for the tenant whose ally it is and `opposition` for the tenant whose rival it
 * is. The clone could not pass that test at all — its voice sets were a module-scope
 * constant built from one client's JSON files — so this suite replaces it rather than
 * porting it.
 *
 * No DB, no LLM, no network, no clock.
 *     node --test tests/brief/voiceRegistry.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildEngine } = require('../../src/services/stance/engineBuilder');
const { KARNATAKA_INC, KARNATAKA_BJP } = require('../stance/fixtures/rosters');
const {
  classify, classifierFor, registryStats, buildTables, normHandle, normName,
  GOVERNMENT_HANDLE_RX, VOICES,
} = require('../../src/services/brief/voiceRegistry');

const inc = buildEngine(KARNATAKA_INC);
const bjp = buildEngine(KARNATAKA_BJP);

/* ════════════════════════════════════════════════════════════════════════════════════
 * A. THE ISOLATION TEST — the reason this module exists
 * ════════════════════════════════════════════════════════════════════════════════════ */

test('the same handle is OUR voice for one tenant and OPPOSITION for the other', () => {
  // @INCKarnataka is the Congress party handle.
  assert.equal(classify(inc, '@INCKarnataka').voice, 'ours',
    'for the INC tenant, the INC handle is our own publicity');
  assert.equal(classify(bjp, '@INCKarnataka').voice, 'opposition',
    'for the BJP tenant, the same handle is the opposition');
});

test('and symmetrically for the other party handle', () => {
  assert.equal(classify(inc, '@BJP4Karnataka').voice, 'opposition');
  assert.equal(classify(bjp, '@BJP4Karnataka').voice, 'ours');
});

test('a leader handle follows the same flip', () => {
  // Siddaramaiah (INC) and R Ashoka (BJP).
  assert.equal(classify(inc, '@siddaramaiah').voice, 'ours');
  assert.equal(classify(bjp, '@siddaramaiah').voice, 'opposition');
  assert.equal(classify(inc, '@RAshokaBJP').voice, 'opposition');
  assert.equal(classify(bjp, '@RAshokaBJP').voice, 'ours');
});

test('classifying without an engine throws rather than defaulting', () => {
  // A default would put every author in one bucket for every tenant — the exact failure
  // this module was written to remove. It must be louder than a wrong answer.
  assert.throws(() => classify(null, '@siddaramaiah'), /without a tenant engine/);
  assert.throws(() => classify(undefined, '@anyone'), /without a tenant engine/);
});

/* ════════════════════════════════════════════════════════════════════════════════════
 * B. THE ORGANIC BUCKET — what headline sentiment is allowed to count
 * ════════════════════════════════════════════════════════════════════════════════════ */

test('an ordinary citizen is organic, which is what sentiment counts', () => {
  const r = classify(inc, '@ramesh_blr_1987', 'Ramesh');
  assert.equal(r.voice, 'organic');
  assert.equal(r.entity, null);
  assert.equal(r.matched, null);
});

test('an author with no handle and no name is organic, not ours', () => {
  // RULE 2's shape, applied here: an unknown author must never land in a bucket that
  // EXCLUDES it from sentiment, because that silently shrinks the public.
  assert.equal(classify(inc, '', '').voice, 'organic');
  assert.equal(classify(inc, null, null).voice, 'organic');
  assert.equal(classify(inc, undefined).voice, 'organic');
});

test('every voice returned is one of the four declared voices', () => {
  const samples = [
    ['@INCKarnataka'], ['@BJP4Karnataka'], ['@siddaramaiah'],
    ['@ramesh_blr'], [''], ['@bengaluru_dpr'], [null, 'Some Channel'],
  ];
  for (const [h, n] of samples) {
    assert.ok(VOICES.includes(classify(inc, h, n).voice), `${h} returned an undeclared voice`);
  }
});

/* ════════════════════════════════════════════════════════════════════════════════════
 * C. HANDLE AND NAME NORMALISATION
 * ════════════════════════════════════════════════════════════════════════════════════ */

test('a handle matches regardless of @, case and surrounding space', () => {
  for (const variant of ['@siddaramaiah', 'siddaramaiah', '@SIDDARAMAIAH', ' @Siddaramaiah ', '@@siddaramaiah']) {
    assert.equal(classify(inc, variant).voice, 'ours', `${JSON.stringify(variant)} should resolve`);
  }
});

test('normHandle strips @ and lowercases but keeps underscores', () => {
  // Underscores are part of a handle. Stripping them, as the display-name normaliser
  // does, would make '@inc_karnataka' and '@inckarnataka' the same key.
  assert.equal(normHandle('@INC_Karnataka'), 'inc_karnataka');
  assert.equal(normHandle('  @a_b  '), 'a_b');
  assert.equal(normHandle(null), '');
});

test('normName strips punctuation and verification marks', () => {
  assert.equal(normName('Siddaramaiah Official ✓'), 'siddaramaiahofficial');
  assert.equal(normName('siddaramaiah_official'), 'siddaramaiahofficial');
  assert.equal(normName('D. K. Shivakumar'), 'dkshivakumar');
});

test('normName keeps Indic characters so a native-script channel name still matches', () => {
  // Dropping these would make every Kannada or Telugu channel title normalise to '' and
  // collide with each other — far worse than not matching at all.
  assert.notEqual(normName('ಸಿದ್ದರಾಮಯ್ಯ'), '');
  assert.notEqual(normName('వైఎస్ఆర్'), '');
  assert.notEqual(normName('ಸಿದ್ದರಾಮಯ್ಯ'), normName('వైఎస్ఆర్'));
});

test('a display name resolves when the handle is absent', () => {
  // A YouTube comment or Facebook post often carries only an author title.
  const r = classify(inc, null, 'Siddaramaiah');
  assert.equal(r.voice, 'ours');
  assert.equal(r.matched, 'display_name');
});

test('the handle wins when handle and display name disagree', () => {
  // An impersonator can set any display name; the handle is the identity.
  const r = classify(inc, '@ramesh_blr_1987', 'Siddaramaiah');
  assert.equal(r.voice, 'organic', 'a fake display name must not borrow a leader voice');
  assert.equal(r.matched, null);
});

/* ════════════════════════════════════════════════════════════════════════════════════
 * D. THE GOVERNMENT-HANDLE FALLBACK — and why it depends on holding office
 * ════════════════════════════════════════════════════════════════════════════════════ */

test('an unrostered government handle is OURS only when the client holds office', () => {
  assert.equal(inc.clientInPower, true, 'fixture precondition: INC tenant governs');

  const governing = classify(inc, '@bengaluru_dpr');
  assert.equal(governing.voice, 'ours');
  assert.equal(governing.matched, 'government_handle_pattern');

  // Same handle, a tenant that does NOT hold office: this is somebody else's
  // administration, so it is press — never our own publicity.
  const outOfPower = buildEngine({
    ...KARNATAKA_BJP,
    config: { ...KARNATAKA_BJP.config, client_in_power: false },
  });
  assert.equal(outOfPower.clientInPower, false);
  assert.equal(classify(outOfPower, '@bengaluru_dpr').voice, 'news');
});

test('the government pattern is anchored at the end, so it does not over-match', () => {
  // 'dprreview' is a media account, not a department.
  assert.equal(GOVERNMENT_HANDLE_RX.test('dprreview'), false);
  assert.equal(GOVERNMENT_HANDLE_RX.test('cmotivation'), false);
  assert.equal(GOVERNMENT_HANDLE_RX.test('governmentwatch'), false);
  // And it does match a real one.
  assert.equal(GOVERNMENT_HANDLE_RX.test('bengaluru_dpr'), true);
  assert.equal(GOVERNMENT_HANDLE_RX.test('mysuru_collector'), true);
});

test('a rostered handle is never reached by the government fallback', () => {
  // The roster is the authority; the pattern is a last resort. If a rostered opposition
  // account happened to end in 'govt', the pattern must not relabel it as ours.
  const r = classify(inc, '@BJP4Karnataka');
  assert.equal(r.voice, 'opposition');
  assert.equal(r.matched, 'handle');
});

/* ════════════════════════════════════════════════════════════════════════════════════
 * E. ENTITY ATTRIBUTION — so a post can be credited to the leader who posted it
 * ════════════════════════════════════════════════════════════════════════════════════ */

test('a rostered author carries its roster key, so no second lookup is needed', () => {
  const r = classify(inc, '@siddaramaiah');
  assert.ok(r.entity, 'a rostered author must report which entity it is');
  assert.ok(inc.entities[r.entity], 'the reported key must exist on the roster');
  assert.equal(inc.entities[r.entity].alignment, 'ally');
});

/* ════════════════════════════════════════════════════════════════════════════════════
 * F. MEMOISATION AND STATS
 * ════════════════════════════════════════════════════════════════════════════════════ */

test('classifierFor returns a synchronous classifier bound to one engine', () => {
  const voiceOf = classifierFor(inc);
  assert.equal(typeof voiceOf, 'function');
  assert.equal(voiceOf('@INCKarnataka').voice, 'ours');
  assert.equal(voiceOf('@BJP4Karnataka').voice, 'opposition');
  // Bound to INC, so it must not drift to the other tenant's answer on repeat calls.
  assert.equal(voiceOf('@INCKarnataka').voice, 'ours');
});

test('two classifiers over two engines do not share tables', () => {
  const a = classifierFor(inc);
  const b = classifierFor(bjp);
  // Interleaved on purpose: a shared module-level cache would make the second call
  // overwrite the first tenant's answer, which is the clone's exact bug.
  assert.equal(a('@INCKarnataka').voice, 'ours');
  assert.equal(b('@INCKarnataka').voice, 'opposition');
  assert.equal(a('@INCKarnataka').voice, 'ours');
  assert.equal(b('@INCKarnataka').voice, 'opposition');
});

test('registryStats reports coverage and whether voice separation is usable', () => {
  const s = registryStats(inc);
  assert.ok(s.handles > 0, 'the fixture roster has handles');
  assert.equal(typeof s.usable, 'boolean');
  assert.equal(s.client_in_power, true);
  assert.ok(s.entities_with_handles.ours >= 1);
  assert.ok(s.entities_with_handles.opposition >= 1);
});

test('a roster with no handles reports itself unusable rather than silently guessing', () => {
  // This is the blind spot the brief must SAY it has. Without handles it cannot separate
  // the client's own publicity from public opinion, so a sentiment figure built on it
  // silently includes the comms team.
  const bare = buildEngine({
    tenantId: 'bare',
    config: KARNATAKA_INC.config,
    entities: (KARNATAKA_INC.entities || []).map((e) => ({ ...e, handles: [] })),
  });
  const s = registryStats(bare);
  assert.equal(s.handles, 0);
  assert.equal(s.usable, false);
  // And every author then reads as organic, which is honest: we genuinely cannot tell.
  assert.equal(classify(bare, '@siddaramaiah').voice, 'organic');
});

test('buildTables keys by handle and by name without crashing on sparse rows', () => {
  const t = buildTables({
    entityList: [
      { key: 'a', canonical: 'A', alignment: 'ally', handles: [{ handle: '@a' }], aliases: [] },
      { key: 'b', canonical: 'B', alignment: 'opposition' },               // no handles/aliases
      { key: 'c', canonical: 'C', alignment: 'neutral', handles: [null, ''], aliases: [null] },
      { key: 'd', canonical: 'D', alignment: null, handles: [{ handle: '@d' }] }, // no alignment
    ],
    clientInPower: true,
  });
  assert.equal(t.byHandle.get('a').voice, 'ours');
  assert.equal(t.byName.get('b').voice, 'opposition');
  assert.equal(t.byName.get('c').voice, 'news');
  // An entity with no alignment is not placed at all, so its handle stays organic.
  assert.equal(t.byHandle.has('d'), false);
});

test('an alias shorter than 4 characters is not indexed', () => {
  // Short aliases match everything. 'DKS' at 3 characters would claim any display name
  // containing it, so the floor is deliberate.
  const t = buildTables({
    entityList: [{
      key: 'x', canonical: 'Somebody Longname', alignment: 'ally',
      handles: [], aliases: ['DKS', 'Shivakumar'],
    }],
    clientInPower: true,
  });
  assert.equal(t.byName.has('dks'), false, 'a 3-character alias must be dropped');
  assert.equal(t.byName.get('shivakumar').voice, 'ours');
});

/* ── accounts a roster really carries, and platforms that give no account name ────────── */
{
  const { classify: cls, registryStats: stats } = require('../../src/services/brief/voiceRegistry');
  const roster = () => ({
    clientInPower: false,
    entityList: [
      { key: 'p', canonical: 'Alpha Party', alignment: 'ally', type: 'party', handles: [], aliases: ['@AlphaParty', '@61500000000001', 'APX', 'not @an account'] },
      { key: 'r', canonical: 'Beta Party', alignment: 'opposition', type: 'party', handles: [{ handle: 'betaparty' }], aliases: [] },
    ],
  });

  test('an alias written "@name" is an account of that entity, on any platform', () => {
    const e = roster();
    assert.equal(cls(e, 'alphaparty', 'Anything').voice, 'ours');
    assert.equal(cls(e, '61500000000001', 'Anything').voice, 'ours');
    assert.equal(cls(e, 'betaparty', '').voice, 'opposition');
    assert.equal(cls(e, 'apx', 'x').voice, 'organic', 'a plain alias is a name, not an account');
    assert.equal(stats(e).handles, 3);
  });

  test('a page title or channel id is not an account name, so the title decides', () => {
    const e = roster();
    assert.equal(cls(e, 'Alpha Party', 'Alpha Party').voice, 'ours', 'Facebook repeats the title');
    assert.equal(cls(e, 'UCrkeVlqtCGUP2kZ-we0PWZQ', 'Alpha Party').voice, 'ours', 'YouTube gives a channel id');
    assert.equal(cls(e, 'Alpha Party Fans', 'Alpha Party Fans').voice, 'organic', 'a longer title is somebody else');
  });

  test('a real account name still beats a borrowed display name', () => {
    assert.equal(cls(roster(), 'random_person', 'Alpha Party').voice, 'organic');
  });
}
