/**
 * displayGate — hide a record until the pipeline has scored it.
 *
 * Two things here are worth more than the rest:
 *
 *   · SECTION C — per-tenant state. The clone held `startAt` and the alert cache in
 *     module-level singletons. In this saga that would gate every tenant against
 *     whichever tenant's database opened first, and would serve one tenant's
 *     hidden-id list to another. That second one is a cross-tenant leak, not just a
 *     wrong answer, so it is tested directly.
 *
 *   · SECTION B — fail open. A hidden record is indistinguishable from a record that
 *     does not exist, so every unknown must resolve to "show it".
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { runWithTenant } = require('../../src/config/tenantContext');

// The gate reads env at require() time, so load it with enforcement on.
process.env.HIDE_UNANALYSED_POSTS = 'true';
process.env.REQUIRE_TOPIC_FOR_DISPLAY = 'true';
delete process.env.ANALYSIS_GATE_START_AT;
delete process.env.ANALYSIS_PENDING_WINDOW_HOURS;

const gate = require('../../src/config/displayGate');
const { grievanceGate, newsGate, alertGate, applyGate, _reset, _setStartAt } = gate;

const LINE = new Date('2026-12-01T00:00:00.000Z');

/** Run `fn` as tenant `id`, with a fake connection carrying a stub db. */
const asTenant = (id, fn, db = null) =>
  runWithTenant({ tenant: { id }, tenantId: id, connection: { db } }, fn);

test('A. the shape of a gate fragment', async (t) => {
  t.beforeEach(() => { _reset(); });

  await t.test('A1 a resolved line produces an $or with scored / pre-line / no-date', () => {
    _setStartAt('t1', LINE);
    const frag = asTenant('t1', () => grievanceGate());
    assert.ok(frag, 'a resolved line must produce a fragment');
    assert.ok(Array.isArray(frag.$or), 'the fragment is an $or of passing conditions');

    const [scored, preLine, noDate] = frag.$or;
    assert.ok(Array.isArray(scored.$and), 'first branch is the fully-scored test');
    assert.deepEqual(preLine, { detected_date: { $lt: LINE } }, 'records before the line are history');
    assert.deepEqual(noDate, { detected_date: null }, 'no timestamp means never withhold');
  });

  await t.test('A2 the scored test mirrors the read order in labels.js', () => {
    _setStartAt('t1', LINE);
    const frag = asTenant('t1', () => grievanceGate());
    const json = JSON.stringify(frag);
    // labels.js getGrievanceStance reads: analysis.stance || analysis.political_stance,
    // with client_sentiment as the inferred fallback. A card is displayable exactly
    // when that can produce a label, so the filter must name those same three.
    for (const field of ['analysis.stance', 'analysis.political_stance', 'analysis.client_sentiment']) {
      assert.ok(json.includes(field), `the gate must consider ${field}`);
    }
    assert.ok(json.includes('analysis.analyzed_at'), 'completion is marked by analyzed_at');
  });

  await t.test('A3 DRIFT GUARD: labels.js still reads the fields this gate filters on', () => {
    // If the read order changes and this gate is not updated, cards would be hidden
    // that the UI can label, or released that it cannot. Fails loudly on drift.
    const fs = require('node:fs');
    const labels = fs.readFileSync(
      require.resolve('../../src/services/stance/labels.js'), 'utf8');
    assert.match(labels, /a\.stance\s*\|\|\s*a\.political_stance/,
      'labels.js getGrievanceStance read order changed — update displayGate.grievanceGate');
    assert.match(labels, /client_sentiment/,
      'labels.js no longer uses client_sentiment — update displayGate');
  });

  await t.test('A4 the news gate ages on scraped_at, not the publish date', () => {
    _setStartAt('t1', LINE);
    const frag = asTenant('t1', () => newsGate());
    const json = JSON.stringify(frag);
    assert.ok(json.includes('scraped_at'), 'aged on when WE received it');
    assert.ok(!json.includes('published_date'),
      'a backdated article is not "pending" — ageing on publish date would release it unscored');
  });

  await t.test('A5 REQUIRE_TOPIC adds the taxonomy condition', () => {
    _setStartAt('t1', LINE);
    const frag = asTenant('t1', () => grievanceGate());
    assert.ok(JSON.stringify(frag).includes('analysis.topic_taxonomy_version'));
  });

  await t.test('A5b the news gate never requires a topic (news stores none)', () => {
    _setStartAt('t1', LINE);
    const frag = asTenant('t1', () => newsGate());
    assert.ok(!JSON.stringify(frag).includes('topic_taxonomy_version'),
      'a scored article must not stay hidden for want of a field the news writer never sets');
  });

  await t.test('A6 applyGate merges without clobbering a caller filter', () => {
    const filter = { tenant_id: 't1', $and: [{ status: 'active' }] };
    const merged = applyGate(filter, { $or: [{ a: 1 }] });
    assert.equal(merged.tenant_id, 't1', 'caller fields survive');
    assert.equal(merged.$and.length, 2, 'the existing $and is preserved, not replaced');
    assert.deepEqual(merged.$and[0], { status: 'active' });
  });

  await t.test('A7 applyGate with a null gate returns the filter untouched', () => {
    const filter = { tenant_id: 't1' };
    assert.equal(applyGate(filter, null), filter);
  });
});

test('B. it fails OPEN on every unknown', async (t) => {
  t.beforeEach(() => { _reset(); });

  await t.test('B1 no line resolved => no gate (shows everything)', () => {
    const frag = asTenant('never-inited', () => grievanceGate());
    assert.equal(frag, null, 'withholding on a line we have not loaded would be guessing');
  });

  await t.test('B2 news gate likewise', () => {
    assert.equal(asTenant('never-inited', () => newsGate()), null);
  });

  await t.test('B3 alert gate likewise', async () => {
    assert.equal(await asTenant('never-inited', () => alertGate()), null);
  });

  await t.test('B4 a failed alert lookup shows all alerts rather than hiding them', async () => {
    _setStartAt('t1', LINE);
    const explodingDb = {
      collection() { throw new Error('connection lost'); },
    };
    const frag = await asTenant('t1', () => alertGate(), explodingDb);
    assert.equal(frag, null, 'a lookup failure must never hide alerts');
  });

  await t.test('B5 initDisplayGate never throws, even with no database', async () => {
    const result = await asTenant('t-nodb', () => gate.initDisplayGate());
    assert.equal(result, null);
  });

  await t.test('B6 a tenant with no line is unaffected by another tenant having one', () => {
    _setStartAt('has-line', LINE);
    assert.ok(asTenant('has-line', () => grievanceGate()), 'the configured tenant is gated');
    assert.equal(asTenant('no-line', () => grievanceGate()), null,
      'a tenant with no line of its own must not inherit one');
  });
});

test('C. every piece of state is per-tenant', async (t) => {
  t.beforeEach(() => { _reset(); });

  await t.test('C1 two tenants gate against their OWN lines', () => {
    const lineA = new Date('2026-01-01T00:00:00.000Z');
    const lineB = new Date('2026-06-01T00:00:00.000Z');
    _setStartAt('tenant-a', lineA);
    _setStartAt('tenant-b', lineB);

    const a = asTenant('tenant-a', () => grievanceGate());
    const b = asTenant('tenant-b', () => grievanceGate());

    assert.deepEqual(a.$or[1], { detected_date: { $lt: lineA } });
    assert.deepEqual(b.$or[1], { detected_date: { $lt: lineB } });
    assert.notDeepEqual(a.$or[1], b.$or[1],
      'a shared line would gate one tenant against the other tenant history');
  });

  await t.test('C2 CROSS-TENANT LEAK: one tenant never receives another hidden-id list', async () => {
    _setStartAt('tenant-a', LINE);
    _setStartAt('tenant-b', LINE);

    // Tenant A has one unscored alert; tenant B has none.
    const dbFor = (alerts) => ({
      collection: (name) => ({
        find: () => ({
          project: () => ({ toArray: async () => (name === 'alerts' ? alerts : []) }),
        }),
      }),
    });

    const aFrag = await asTenant(
      'tenant-a',
      () => alertGate(),
      dbFor([{ id: 'A-SECRET-1', content_id: null }]),
    );
    const bFrag = await asTenant('tenant-b', () => alertGate(), dbFor([]));

    assert.deepEqual(aFrag, { id: { $nin: ['A-SECRET-1'] } }, 'A hides its own unscored alert');
    assert.equal(bFrag, null, 'B must not be handed A\'s id list');
    assert.ok(!JSON.stringify(bFrag).includes('A-SECRET-1'),
      'a shared cache here would leak one tenant ids into another query');
  });

  await t.test('C3 the alert cache is keyed by tenant, so a hit cannot cross over', async () => {
    _setStartAt('tenant-a', LINE);
    _setStartAt('tenant-b', LINE);

    let aCalls = 0;
    const dbA = {
      collection: () => ({
        find: () => ({ project: () => ({ toArray: async () => { aCalls += 1; return [{ id: 'A1', content_id: null }]; } }) }),
      }),
    };
    const dbB = {
      collection: () => ({ find: () => ({ project: () => ({ toArray: async () => [] }) }) }),
    };

    await asTenant('tenant-a', () => alertGate(), dbA);
    const cachedA = await asTenant('tenant-a', () => alertGate(), dbA);
    assert.equal(aCalls, 1, 'the second call for the same tenant is served from cache');
    assert.deepEqual(cachedA, { id: { $nin: ['A1'] } });

    const bFrag = await asTenant('tenant-b', () => alertGate(), dbB);
    assert.equal(bFrag, null, 'tenant B gets its own answer, not the cached one');
  });

  await t.test('C4 an alert carrying its own stance is not hidden', async () => {
    _setStartAt('t1', LINE);
    const db = {
      collection: (name) => ({
        find: () => ({
          project: () => ({
            toArray: async () => (name === 'alerts'
              ? [{ id: 'scored', content_id: 'c1', political: { stance: 'opposing' } }]
              : []),
          }),
        }),
      }),
    };
    assert.equal(await asTenant('t1', () => alertGate(), db), null,
      'no join needed when the alert already has a verdict');
  });

  await t.test('C5 an alert scored only via its linked Analysis is NOT hidden', async () => {
    _setStartAt('t1', LINE);
    const db = {
      collection: (name) => ({
        find: () => ({
          project: () => ({
            toArray: async () => (name === 'alerts'
              ? [{ id: 'joined', content_id: 'c1' }]
              : [{ content_id: 'c1', llm_analysis: { stance: 'supportive' } }]),
          }),
        }),
      }),
    };
    assert.equal(await asTenant('t1', () => alertGate(), db), null,
      'the card will render a stance from the Analysis row, so it must not be withheld');
  });

  await t.test('C6 an alert with no verdict anywhere IS hidden', async () => {
    _setStartAt('t1', LINE);
    const db = {
      collection: (name) => ({
        find: () => ({
          project: () => ({
            toArray: async () => (name === 'alerts'
              ? [{ id: 'blank', content_id: 'c9' }]
              : []),
          }),
        }),
      }),
    };
    assert.deepEqual(await asTenant('t1', () => alertGate(), db), { id: { $nin: ['blank'] } });
  });
});

test('D. the gate is actually applied at every list endpoint', async (t) => {
  const fs = require('node:fs');
  const read = (p) => fs.readFileSync(require.resolve(p), 'utf8');

  await t.test('D1 all three controllers import it', () => {
    for (const [file, fn] of [
      ['../../src/controllers/grievanceController.js', 'grievanceGate'],
      ['../../src/controllers/newsController.js', 'newsGate'],
      ['../../src/controllers/alertController.js', 'alertGate'],
    ]) {
      const src = read(file);
      assert.match(src, /require\('\.\.\/config\/displayGate'\)/, `${file} must import the gate`);
      assert.ok(src.includes(fn), `${file} must use ${fn}`);
    }
  });

  await t.test('D2 the grievance gate precedes every consumer of findQuery', () => {
    // Gating the list but not the counts would leave the pill counts describing a
    // larger set than the list shows.
    const src = read('../../src/controllers/grievanceController.js');
    const gateAt = src.indexOf('applyGate(findQuery, grievanceGate())');
    assert.ok(gateAt > 0, 'the gate must be applied to findQuery');
    for (const consumer of [
      'const stanceFacetQuery = { ...findQuery }',
      'Grievance.find(findQuery)',
      'Grievance.countDocuments(findQuery)',
      '$match: findQuery',
    ]) {
      const at = src.indexOf(consumer);
      assert.ok(at > gateAt, `the gate must be applied before: ${consumer}`);
    }
  });

  await t.test('D3 the news gate precedes the facet bases and the list', () => {
    const src = read('../../src/controllers/newsController.js');
    const gateAt = src.indexOf('applyGate(filter, newsGate())');
    assert.ok(gateAt > 0);
    for (const consumer of [
      'const sentimentBase = { ...filter }',
      'const stanceBase = { ...filter }',
      'NewsArticle.find(filter)',
      'NewsArticle.countDocuments(filter)',
    ]) {
      assert.ok(src.indexOf(consumer) > gateAt, `the gate must precede: ${consumer}`);
    }
  });

  await t.test('D4 the alert gate precedes BOTH the search pipeline and the plain find', () => {
    const src = read('../../src/controllers/alertController.js');
    const gateAt = src.indexOf('applyGate(query, await alertGate())');
    assert.ok(gateAt > 0, 'the alert gate must be awaited and applied');
    for (const consumer of [
      '$match: { ...query }',
      'Alert.countDocuments(query)',
      'Alert.find(query)',
    ]) {
      assert.ok(src.indexOf(consumer) > gateAt, `the gate must precede: ${consumer}`);
    }
  });

  await t.test('D5 boot resolves the line for every tenant, not once globally', () => {
    const src = read('../../src/index.js');
    assert.match(src, /initDisplayGate/, 'boot must resolve the gate line');
    const at = src.indexOf('initDisplayGate');
    const window = src.slice(Math.max(0, at - 900), at + 400);
    assert.match(window, /forEachTenant/,
      'the line is per tenant — resolving it once globally would gate every tenant against one history');
  });
});

test('E. the kill switch and the env overrides', async (t) => {
  await t.test('E1 HIDE_UNANALYSED_POSTS=false disables every gate', () => {
    const path = require.resolve('../../src/config/displayGate.js');
    delete require.cache[path];
    process.env.HIDE_UNANALYSED_POSTS = 'false';
    const off = require('../../src/config/displayGate.js');
    off._setStartAt('t1', LINE);
    assert.equal(asTenant('t1', () => off.grievanceGate()), null);
    assert.equal(asTenant('t1', () => off.newsGate()), null);

    // restore for any later file in the run
    delete require.cache[path];
    process.env.HIDE_UNANALYSED_POSTS = 'true';
  });

  await t.test('E2 the gate defaults to ON when the env var is unset', () => {
    const path = require.resolve('../../src/config/displayGate.js');
    delete require.cache[path];
    delete process.env.HIDE_UNANALYSED_POSTS;
    const on = require('../../src/config/displayGate.js');
    assert.equal(on._config.ENABLED, true, 'hiding unscored records is the default');
    delete require.cache[path];
    process.env.HIDE_UNANALYSED_POSTS = 'true';
  });

  await t.test('E3 ANALYSIS_PENDING_WINDOW_HOURS adds an age-out branch', () => {
    const path = require.resolve('../../src/config/displayGate.js');
    delete require.cache[path];
    process.env.ANALYSIS_PENDING_WINDOW_HOURS = '6';
    const windowed = require('../../src/config/displayGate.js');
    windowed._setStartAt('t1', LINE);
    const frag = asTenant('t1', () => windowed.grievanceGate());
    assert.equal(frag.$or.length, 4, 'scored / pre-line / no-date / aged-out');

    delete require.cache[path];
    delete process.env.ANALYSIS_PENDING_WINDOW_HOURS;
  });

  await t.test('E4 the default is NO age-out', () => {
    const path = require.resolve('../../src/config/displayGate.js');
    delete require.cache[path];
    delete process.env.ANALYSIS_PENDING_WINDOW_HOURS;
    const plain = require('../../src/config/displayGate.js');
    assert.equal(plain._config.WINDOW_HOURS, 0,
      'a pending record waits as long as it takes — that is the whole rule');
    plain._setStartAt('t1', LINE);
    assert.equal(asTenant('t1', () => plain.grievanceGate()).$or.length, 3);
    delete require.cache[path];
  });
});
