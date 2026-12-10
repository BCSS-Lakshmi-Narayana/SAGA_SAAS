/**
 * lexiconMatch — boundary-aware token matching, and its one consumer.
 *
 * Two opposite failure modes matter here, and a test that only checks one is
 * worthless:
 *
 *   · TOO LOOSE — "modi" matching "modification", "road" matching "abroad".
 *     That is the bug this module exists to fix, and section A pins it.
 *   · TOO TIGHT — a boundary applied to Telugu/Kannada/Devanagari, where case
 *     suffixes attach directly to the word, would reject the normal written
 *     form and silently stop matching every non-Latin keyword. Section B pins
 *     that the Indic path stays a substring match.
 *
 * Section D pins the WIRING, because an unwired matcher is dead code: the
 * module can be perfect and change nothing. It asserts keywordGate imports it,
 * applies it to the post body, and does NOT apply it to the author handle.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { tokenOccurs, tokensIn } = require('../../src/utils/lexiconMatch');
const keywordGate = require('../../src/utils/keywordGate');

const SRC = path.join(__dirname, '..', '..', 'src');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');

const TELUGU_ROAD = 'రోడ్డు';
const TELUGU_INFLECTED = 'రోడ్డుమీద';
const KANNADA_ROAD = 'ರಸ್ತೆ';
const KANNADA_INFLECTED = 'ರಸ್ತೆಯಲ್ಲಿ';

test('A. Latin tokens match on word boundaries only', async (t) => {
  await t.test('A1 the exact word matches', () => {
    assert.equal(tokenOccurs('the road is broken', 'road'), true);
  });

  await t.test('A2 a token inside a longer word does NOT match', () => {
    assert.equal(tokenOccurs('he went abroad last year', 'road'), false);
    assert.equal(tokenOccurs('a modification was filed', 'modi'), false);
    assert.equal(tokenOccurs('reported an incident', 'inc'), false);
    assert.equal(tokenOccurs('suspension of service', 'pension'), false);
    assert.equal(tokenOccurs('the hospitality sector', 'hospital'), false);
  });

  await t.test('A3 plain inflections match', () => {
    assert.equal(tokenOccurs('the roads are bad', 'road'), true);
    assert.equal(tokenOccurs('buses were blocked', 'bus'), true);
    assert.equal(tokenOccurs('they protested outside', 'protest'), true);
    assert.equal(tokenOccurs('flooding in the village', 'flood'), true);
  });

  await t.test('A4 punctuation and line edges are boundaries', () => {
    assert.equal(tokenOccurs('road.', 'road'), true);
    assert.equal(tokenOccurs('"road"', 'road'), true);
    assert.equal(tokenOccurs('fix-the-road', 'road'), true);
    assert.equal(tokenOccurs('road', 'road'), true);
  });

  await t.test('A5 a digit adjacent to the token is NOT a boundary', () => {
    // "road2" / "2road" are identifiers, not the word.
    assert.equal(tokenOccurs('see road2 for details', 'road'), false);
    assert.equal(tokenOccurs('see 4road for details', 'road'), false);
  });

  await t.test('A6 multi-word phrases keep their boundaries', () => {
    assert.equal(tokenOccurs('severe water shortage here', 'water shortage'), true);
    assert.equal(tokenOccurs('no water shortages reported', 'water shortage'), true);
    assert.equal(tokenOccurs('groundwater shortage', 'water shortage'), false);
  });

  await t.test('A7 regex metacharacters in a token are literal, not a pattern', () => {
    // A keyword is tenant configuration. If it compiled as a pattern, a keyword
    // like "c++" would either throw or match far too much.
    assert.doesNotThrow(() => tokenOccurs('we discussed c++ today', 'c++'));
    assert.equal(tokenOccurs('the (draft) bill', '(draft)'), true);
    assert.equal(tokenOccurs('anything at all', '.*'), false);
  });
});

test('B. Indic tokens stay substring matches', async (t) => {
  await t.test('B1 Telugu matches when a case suffix is attached', () => {
    assert.equal(tokenOccurs(`${TELUGU_INFLECTED} గుంతలు`, TELUGU_ROAD), true);
  });

  await t.test('B2 Kannada matches when a case suffix is attached', () => {
    assert.equal(tokenOccurs(`${KANNADA_INFLECTED} ಸಮಸ್ಯೆ`, KANNADA_ROAD), true);
  });

  await t.test('B3 Devanagari matches when a case suffix is attached', () => {
    assert.equal(tokenOccurs('रस्त्यावर खड्डे', 'रस्त'), true);
  });

  await t.test('B4 an absent Indic token still does not match', () => {
    assert.equal(tokenOccurs('నీటి సమస్య', TELUGU_ROAD), false);
  });
});

test('C. inputs that should never throw or match', async (t) => {
  await t.test('C1 empty / missing values return false', () => {
    assert.equal(tokenOccurs('some text', ''), false);
    assert.equal(tokenOccurs('some text', null), false);
    assert.equal(tokenOccurs('some text', undefined), false);
    assert.equal(tokenOccurs('', 'road'), false);
    assert.equal(tokenOccurs(null, 'road'), false);
    assert.equal(tokenOccurs(undefined, 'road'), false);
  });

  await t.test('C2 a non-string haystack returns false rather than coercing', () => {
    assert.equal(tokenOccurs(12345, 'road'), false);
    assert.equal(tokenOccurs({}, 'road'), false);
  });

  await t.test('C3 the token is lower-cased for the caller', () => {
    assert.equal(tokenOccurs('the road is broken', 'ROAD'), true);
    assert.equal(tokenOccurs('the road is broken', 'Road'), true);
  });

  await t.test('C4 the HAYSTACK is not lower-cased — the caller owns that', () => {
    // Documented contract: lowerText is expected lower-cased already, because a
    // caller tests many tokens against one body and should not pay per token.
    assert.equal(tokenOccurs('The ROAD is broken', 'road'), false);
    assert.equal(tokenOccurs('The ROAD is broken'.toLowerCase(), 'road'), true);
  });

  await t.test('C5 repeated calls on the same token stay correct (regex cache)', () => {
    // The cached RegExp carries no /g flag, so lastIndex cannot drift between calls.
    for (let i = 0; i < 5; i += 1) {
      assert.equal(tokenOccurs('the road is broken', 'road'), true);
      assert.equal(tokenOccurs('he went abroad', 'road'), false);
    }
  });
});

test('C6. tokensIn lower-cases once and returns the matching subset', async (t) => {
  await t.test('returns only the tokens present', () => {
    assert.deepEqual(
      tokensIn('The ROAD near the Hospital is flooded', ['road', 'hospital', 'pension']),
      ['road', 'hospital'],
    );
  });

  await t.test('keeps the caller order, not the text order', () => {
    assert.deepEqual(tokensIn('hospital road', ['road', 'hospital']), ['road', 'hospital']);
  });

  await t.test('boundaries apply through tokensIn too', () => {
    assert.deepEqual(tokensIn('he went abroad to a hospitality event', ['road', 'hospital']), []);
  });

  await t.test('bad inputs return an empty list', () => {
    assert.deepEqual(tokensIn('', ['road']), []);
    assert.deepEqual(tokensIn(null, ['road']), []);
    assert.deepEqual(tokensIn('road', null), []);
    assert.deepEqual(tokensIn('road', 'road'), []);
  });
});

test('D. the matcher is actually wired into keywordGate', async (t) => {
  const gateSrc = read('utils/keywordGate.js');

  await t.test('D1 keywordGate imports lexiconMatch', () => {
    // Pinned as an IMPORT, not just a call: a call to an unimported name passes
    // `node --check` and loads fine, then throws a ReferenceError the first time
    // a post is gated — i.e. in production, not in CI.
    assert.match(gateSrc, /require\('\.\/lexiconMatch'\)/,
      'keywordGate must require utils/lexiconMatch');
    assert.match(gateSrc, /tokenOccurs/,
      'keywordGate must use tokenOccurs');
  });

  await t.test('D2 the post body is matched on boundaries', () => {
    assert.equal(keywordGate.phraseMatches('a modification was filed', 'modi'), false);
    assert.equal(keywordGate.phraseMatches('PM Modi arrived today', 'modi'), true);
    assert.equal(keywordGate.phraseMatches('the roads are terrible', 'road'), true);
    assert.equal(keywordGate.phraseMatches('he moved abroad', 'road'), false);
  });

  await t.test('D3 the author HANDLE stays a substring match', () => {
    // Handles concatenate words with no separator. A boundary here would reject
    // every real handle, which is the opposite of what the test is for.
    assert.equal(keywordGate.handleMatches('NaraLokesh', 'lokesh'), true);
    assert.equal(keywordGate.handleMatches('BJP4Telangana', 'telangana'), true);
    assert.equal(keywordGate.handleMatches('', 'lokesh'), false);
    assert.equal(keywordGate.handleMatches(null, 'lokesh'), false);
  });

  await t.test('D4 evaluateKeywordGate uses handleMatches for the handle', () => {
    assert.match(
      gateSrc,
      /phraseMatches\(text, keywordPhrase\)\s*\|\|\s*handleMatches\(handle, keywordPhrase\)/,
      'the handle must go through handleMatches, not phraseMatches',
    );
  });

  await t.test('D5 keywordTokenMatches: boundaries in prose, substring in the handle', () => {
    assert.equal(keywordGate.keywordTokenMatches('a modification was filed', '', 'modi scheme'),
      false, 'a prose substring must not count');
    assert.equal(keywordGate.keywordTokenMatches('the modi scheme', '', 'modi scheme'),
      true, 'a real prose token must count');
    assert.equal(keywordGate.keywordTokenMatches('', 'NaraLokeshFans', 'lokesh updates'),
      true, 'a handle substring must still count');
  });

  await t.test('D6 a Telugu keyword still matches its inflected form through the gate', () => {
    assert.equal(keywordGate.phraseMatches(`${TELUGU_INFLECTED} గుంతలు`, TELUGU_ROAD), true);
  });

  await t.test('D7 the gate still runs in SHADOW mode by default', () => {
    // This is what makes the change above safe to ship: it moves the shadow
    // verdict, not what the live monitors keep. If this default ever flips, the
    // matcher change becomes a live ingestion change and needs its own decision.
    const svc = read('services/grievanceService.js');
    assert.match(
      svc,
      /INGESTION_GATE_MODE\s*=\s*String\(process\.env\.INGESTION_GATE_MODE\s*\|\|\s*'shadow'\)/,
      'INGESTION_GATE_MODE must still default to shadow',
    );
  });
});
