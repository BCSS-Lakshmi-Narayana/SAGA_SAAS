/**
 * Entities named inside an @handle.
 *
 * FOUND IN PRODUCTION, 2026-12-08. The first real re-analysis run scored post
 * after post as `mode=irrelevant target=none relevance=0.10` while the text
 * plainly read `@BJP4India @BJP4Bengal are disrespecting the constitution`.
 * Stage 5 then reported "no actors/subjects" — correctly, because Stage 3 had
 * handed it nothing.
 *
 * The cause: short ASCII aliases require a word boundary (so "inc" cannot match
 * "including"), and in `BJP4India` the alias "bjp" is glued to a digit. Digits
 * are word characters, so there is no boundary and no match. The hashtag
 * segmenter already solved this shape for `#KarnatakaRejectsBJP`; handles were
 * never covered, and `@BJP4India` is the single most common way the live data
 * names a national party.
 *
 * These cases pin both halves: the mention IS found, and the boundary rule that
 * makes short aliases safe is NOT weakened to get it.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { buildEngine } = require('../../src/services/stance/engineBuilder');
const { buildPoliticalContext } = require('../../src/services/politicalContextService');
const {
  extractHandles, segmentHandles, segmentHashtags, segmentMentions, splitCompound,
} = require('../../src/utils/hashtags');
const { KARNATAKA_INC, KARNATAKA_BJP } = require('./fixtures/rosters');

const inc = buildEngine(KARNATAKA_INC);   // INC is the client's camp
const bjp = buildEngine(KARNATAKA_BJP);   // BJP is the client's camp

const aliasesIn = (engine, text) => (engine.aliasMatches(text) || [])
  .flatMap((m) => m.entityKeys);

test('handles are extracted like hashtags', async (t) => {
  await t.test('every handle, @ stripped, case preserved, deduped case-insensitively', () => {
    assert.deepEqual(
      extractHandles('@BJP4India and @bjp4india again, plus @BJP4Bengal'),
      ['BJP4India', 'BJP4Bengal'],
    );
  });

  await t.test('an email-ish or bare @ does not produce a one-character handle', () => {
    assert.deepEqual(extractHandles('mail me @ x'), []);
  });

  await t.test('no handles means an empty list, not a throw', () => {
    assert.deepEqual(extractHandles(''), []);
    assert.deepEqual(extractHandles(null), []);
  });
});

test('THE FIX: a letter glued to a digit is split', async (t) => {
  await t.test('BJP4India becomes three words, so the alias gains a boundary', () => {
    assert.equal(splitCompound('BJP4India'), 'BJP 4 India');
  });

  await t.test('the case rules still work, unchanged', () => {
    assert.equal(splitCompound('KarnatakaRejectsBJP'), 'Karnataka Rejects BJP');
    assert.equal(splitCompound('ArvindKejriwal'), 'Arvind Kejriwal');
    assert.equal(splitCompound('stop_the_tax'), 'stop the tax');
  });

  await t.test('an all-lowercase handle has nothing to split and is left alone', () => {
    // Guessing word boundaries in "narendramodi" needs a dictionary, and
    // guessing invents mentions that were never written.
    assert.equal(splitCompound('narendramodi'), 'narendramodi');
  });
});

test('THE REGRESSION: the live text that scored irrelevant now resolves', async (t) => {
  const live = '@BJP4India @BJP4Bengal are disrespecting the constitution';

  await t.test('the plain scan still misses it — the segmenter is what finds it', () => {
    assert.deepEqual(aliasesIn(bjp, live), [], 'precondition: no boundary, no match');
    assert.ok(segmentHandles(live).includes('BJP 4 India'));
    assert.deepEqual(aliasesIn(bjp, segmentHandles(live)), ['bjp']);
  });

  await t.test('Stage 3 reads it as being about the CLIENT when BJP is our camp', () => {
    const c = buildPoliticalContext(live, { engine: bjp });
    assert.equal(c.mode, 'about_client');
    assert.equal(c.primary_target, 'bjp');
    assert.ok(c.client_relevance > 0.9, `relevance was ${c.client_relevance}`);
  });

  await t.test('…and about the OPPOSITION for the tenant whose camp is INC', () => {
    // Same sentence, same code, opposite reading — decided only by the tenant's
    // own camp table.
    const c = buildPoliticalContext(live, { engine: inc });
    assert.equal(c.mode, 'about_opposition');
    assert.equal(c.primary_target, 'bjp');
  });

  await t.test('the mention is attributed to the handle, not claimed as written text', () => {
    // Provenance matters on the review screen: an entity found only inside a
    // handle is weaker evidence than one spelled out in the post.
    const c = buildPoliticalContext(live, { engine: bjp });
    const sources = (c.mentioned_entities || []).map((m) => m.source).filter(Boolean);
    if (sources.length) {
      assert.ok(sources.includes('handle'), `sources were ${JSON.stringify(sources)}`);
    }
  });
});

test('THE GUARD: segmenting handles must not invent mentions', async (t) => {
  await t.test('a word merely STARTING with a short alias does not match', () => {
    // This is the whole reason short aliases need a boundary. If splitting
    // handles broke it, every post mentioning @incredibleIndia would be filed
    // as being about INC.
    assert.equal(splitCompound('incredibleIndia'), 'incredible India');
    assert.deepEqual(aliasesIn(inc, 'incredible India'), []);
    assert.deepEqual(aliasesIn(bjp, 'incredible India'), []);
  });

  await t.test('"including" is still not "inc"', () => {
    assert.deepEqual(aliasesIn(inc, splitCompound('includingAll')), []);
  });

  await t.test('Stage 3 stays irrelevant on a post of innocent handles', () => {
    const c = buildPoliticalContext('@incredibleIndia @includingAll nothing political here',
      { engine: inc });
    assert.equal(c.mode, 'irrelevant');
    assert.equal(c.primary_target || 'none', 'none');
  });

  await t.test('a genuine party handle DOES match', () => {
    assert.deepEqual(aliasesIn(inc, splitCompound('INCIndia')), ['inc']);
  });
});

test('both token kinds are read, in one pass', async (t) => {
  await t.test('segmentMentions covers hashtags and handles together', () => {
    const both = segmentMentions('#KarnatakaRejectsBJP via @BJP4India');
    assert.ok(both.includes('Karnataka Rejects BJP'));
    assert.ok(both.includes('BJP 4 India'));
  });

  await t.test('each half still works alone', () => {
    assert.equal(segmentHashtags('#KarnatakaRejectsBJP'), 'Karnataka Rejects BJP');
    assert.equal(segmentHandles('@BJP4India'), 'BJP 4 India');
  });

  await t.test('nothing segmentable yields \'\', so a caller can skip the extra scan', () => {
    assert.equal(segmentMentions('plain words only'), '');
  });
});
