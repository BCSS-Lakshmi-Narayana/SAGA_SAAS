/**
 * The signal / taxonomy layer (tracker T4.5).
 *
 * In the clone, campaign hashtags, agenda themes and the news watchlist were
 * module-scope constants naming one state's parties and schemes. The mechanism
 * is reusable; the content is not. These cases exist to prove the split held:
 * the SAME hashtag must read as an attack on us for one tenant and a gift for
 * the other, purely from each tenant's own camp table.
 *
 * Built on the two-tenant fixture, so one tenant's real config cannot turn them
 * red.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { buildEngine } = require('../../src/services/stance/engineBuilder');
const { extractHashtags, segmentHashtags, MAX_HASHTAGS } = require('../../src/utils/hashtags');
const {
  readSignals, findStanceHashtags, findAgendaThemes, groupIntoIssues, isWatchedSource,
} = require('../../src/services/signals/signalLayer');
const { KARNATAKA_INC, KARNATAKA_BJP } = require('./fixtures/rosters');

/* The SAME signal rows, handed to both tenants. Only the camps differ. */
const SIGNALS = {
  stance_hashtags: [
    { tag: '#ATMSarkara', target: 'inc', direction: 'attack', note: 'corruption framing' },
    { tag: '#BJPFailed', target: 'bjp', direction: 'attack' },
    { tag: '#ThanksCM', target: 'inc', direction: 'support' },
  ],
  agenda_themes: [
    { key: 'potholes', label: 'Road condition', pattern: 'pothole|ಗುಂಡಿ', issue: 'roads', owner: 'PWD' },
    { key: 'power_cut', label: 'Power cuts', pattern: 'power\\s*cut|load\\s*shedding', issue: 'power' },
  ],
  news_watchlist: ['deccanherald.com', 'The Hindu'],
};

const withSignals = (base, extra = {}) => buildEngine({
  ...base,
  config: { ...base.config, ...SIGNALS, ...extra },
});

const incEngine = withSignals(KARNATAKA_INC);   // INC is the client's camp
const bjpEngine = withSignals(KARNATAKA_BJP);   // BJP is the client's camp

test('hashtag extraction keeps what a post actually wrote', async (t) => {
  await t.test('tags are found, case preserved, duplicates folded case-insensitively', () => {
    const tags = extractHashtags('Big day #ATMSarkara and again #atmsarkara plus #ThanksCM');
    // '#' is stripped; case is preserved because segmentation needs it.
    assert.deepEqual(tags, ['ATMSarkara', 'ThanksCM']);
  });

  await t.test('an Indic tag survives whole — combining marks are part of the word', () => {
    const tags = extractHashtags('ರಸ್ತೆ ಗುಂಡಿ #ಕರ್ನಾಟಕ ಸಮಸ್ಯೆ');
    assert.deepEqual(tags, ['ಕರ್ನಾಟಕ']);
  });

  await t.test('a tag flood is capped, so one post cannot dominate a rollup', () => {
    const text = Array.from({ length: MAX_HASHTAGS + 10 }, (_, i) => `#tag${i}`).join(' ');
    assert.equal(extractHashtags(text).length, MAX_HASHTAGS);
  });

  await t.test('segmentation makes a tag matchable against the roster', () => {
    assert.equal(segmentHashtags('#KarnatakaRejectsBJP'), 'Karnataka Rejects BJP');
    assert.equal(segmentHashtags('#stop_the_tax now'), 'stop the tax');
  });

  await t.test('a tag with nothing to segment returns nothing rather than noise', () => {
    assert.equal(segmentHashtags('no tags here'), '');
  });
});

test('THE POINT: one hashtag, two tenants, opposite effect', async (t) => {
  await t.test('an attack on INC is anti_client where INC is the ally', () => {
    const [hit] = findStanceHashtags('#ATMSarkara again today', incEngine);
    assert.equal(hit.effect, 'anti_client');
  });

  await t.test('…and pro_client where INC is the opposition', () => {
    const [hit] = findStanceHashtags('#ATMSarkara again today', bjpEngine);
    assert.equal(hit.effect, 'pro_client');
  });

  await t.test('support for the ally reads pro_client, and inverts too', () => {
    assert.equal(findStanceHashtags('#ThanksCM', incEngine)[0].effect, 'pro_client');
    assert.equal(findStanceHashtags('#ThanksCM', bjpEngine)[0].effect, 'anti_client');
  });

  await t.test('a tenant with no stance_hashtags configured gets none, not a default table', () => {
    const bare = buildEngine(KARNATAKA_INC);
    assert.deepEqual(findStanceHashtags('#ATMSarkara #BJPFailed', bare), []);
  });
});

test('agenda themes are tenant data, and bad patterns fail alone', async (t) => {
  await t.test('a configured theme matches and carries its label, issue and owner', () => {
    const hits = findAgendaThemes('the pothole on the main road is back', incEngine);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].key, 'potholes');
    assert.equal(hits[0].label, 'Road condition');
    assert.equal(hits[0].issue, 'roads');
    assert.equal(hits[0].owner, 'PWD');
  });

  await t.test('the native-script alternate in the same pattern matches too', () => {
    const hits = findAgendaThemes('ರಸ್ತೆಯಲ್ಲಿ ಗುಂಡಿ ಬಿದ್ದಿದೆ', incEngine);
    assert.equal(hits[0] && hits[0].key, 'potholes');
  });

  await t.test('themes group into issues so a brief can count by issue, not by regex', () => {
    const hits = findAgendaThemes('pothole everywhere and a power cut every evening', incEngine);
    const issues = groupIntoIssues(hits);
    assert.deepEqual(issues.map((i) => i.issue).sort(), ['power', 'roads']);
  });

  await t.test('a dangerous or oversized pattern is dropped individually', () => {
    const engine = withSignals(KARNATAKA_INC, {
      agenda_themes: [
        { key: 'ok', label: 'Fine', pattern: 'water\\s*tank', issue: 'water' },
        // catastrophic backtracking — a tenant can type this into a settings form
        { key: 'bad_backtrack', label: 'Bad', pattern: '(a+)+b', issue: 'x' },
        { key: 'bad_long', label: 'Long', pattern: 'a'.repeat(500), issue: 'x' },
        { key: 'bad_syntax', label: 'Broken', pattern: '([unclosed', issue: 'x' },
      ],
    });
    const hits = findAgendaThemes('the water tank is empty', engine);
    assert.deepEqual(hits.map((h) => h.key), ['ok'], 'the good theme still matches');
  });

  await t.test('a global flag cannot leak lastIndex between two posts', () => {
    const engine = withSignals(KARNATAKA_INC, {
      agenda_themes: [{ key: 'g', label: 'G', pattern: 'pothole', flags: 'gi', issue: 'roads' }],
    });
    assert.equal(findAgendaThemes('pothole', engine).length, 1);
    assert.equal(findAgendaThemes('pothole', engine).length, 1, 'second post matches as well as the first');
  });
});

test('the news watchlist is the tenant list, matched loosely', async (t) => {
  await t.test('a configured domain matches however the source is spelled', () => {
    assert.equal(isWatchedSource('Deccan Herald (deccanherald.com)', incEngine), true);
    assert.equal(isWatchedSource('the hindu', incEngine), true);
  });

  await t.test('anything not on the list is not watched', () => {
    assert.equal(isWatchedSource('randomblog.example', incEngine), false);
  });

  await t.test('no watchlist configured means nothing is watched', () => {
    assert.equal(isWatchedSource('deccanherald.com', buildEngine(KARNATAKA_INC)), false);
  });
});

test('readSignals is advisory and self-describing', async (t) => {
  const text = 'Terrible #ATMSarkara — pothole on every road in Karnataka';

  await t.test('it reports the tags, the segments, the stance effect and the themes', () => {
    const s = readSignals(text, { engine: incEngine, source: 'deccanherald.com' });
    assert.deepEqual(s.hashtags, ['ATMSarkara']);
    assert.equal(s.stance_hashtags[0].effect, 'anti_client');
    assert.equal(s.agenda_themes[0].key, 'potholes');
    assert.equal(s.watched_source, true);
    assert.equal(s.advisory, true, 'signals never override the matrix verdict');
  });

  await t.test('the same text read for the other tenant inverts the effect', () => {
    const s = readSignals(text, { engine: bjpEngine, source: 'deccanherald.com' });
    assert.equal(s.stance_hashtags[0].effect, 'pro_client');
  });

  await t.test('no engine means empty signals, not a throw', () => {
    const s = readSignals(text, {});
    assert.deepEqual(s.hashtags, ['ATMSarkara']);
    assert.deepEqual(s.stance_hashtags, []);
    assert.deepEqual(s.agenda_themes, []);
  });
});
