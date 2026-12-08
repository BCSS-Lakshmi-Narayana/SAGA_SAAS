/**
 * aliasIndex — the matcher. Every case here is a real mislabelling the rules prevent, so a
 * failure means that bug is back, not that a threshold needs nudging.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { buildAliasIndex, findAliasMatches, aliasOccursIn, isNonLatinAlias } = require('../../src/services/stance/aliasIndex');

const ENTS = [
  { key: 'dk', canonical: 'D. K. Shivakumar', aliases: ['DKS', 'DK Shivakumar', 'ಡಿಕೆ', 'ಡಿಕೆ ಶಿವಕುಮಾರ್'], priority: 100 },
  { key: 'inc', canonical: 'Indian National Congress', aliases: ['INC', 'Congress', 'ಕಾಂಗ್ರೆಸ್'], priority: 50 },
  { key: 'aap-party', canonical: 'Aam Aadmi Party', aliases: ['AAP'], priority: 50 },
  { key: 'siddu', canonical: 'Siddaramaiah', aliases: ['Siddu'], priority: 85 },
  // A shared surname across two entities — the ambiguity case.
  { key: 'baghel-a', canonical: 'Bhupesh Baghel', aliases: ['Baghel'], priority: 70 },
  { key: 'baghel-b', canonical: 'Vijay Baghel', aliases: ['Baghel'], priority: 40 },
];

const idx = buildAliasIndex(ENTS, { aliasMinLength: 3 });
const match = (text) => findAliasMatches(idx.aliasCandidates, text).map((m) => m.alias);
const firstKey = (text) => {
  const [m] = findAliasMatches(idx.aliasCandidates, text);
  return m ? m.entityKeys[0] : null;
};

test('the canonical name is indexed as an alias automatically', () => {
  assert.equal(firstKey('statement by D. K. Shivakumar today'), 'dk');
});

test('longest alias wins — this is what makes a full name beat a bare surname', () => {
  const ms = findAliasMatches(idx.aliasCandidates, 'ಡಿಕೆ ಶಿವಕುಮಾರ್ ಹೇಳಿಕೆ');
  assert.equal(ms[0].alias, 'ಡಿಕೆ ಶಿವಕುಮಾರ್');
  assert.ok(ms[0].length > ms[ms.length - 1].length);
});

test('SHORT ASCII aliases need a word boundary', async (t) => {
  await t.test('"inc" does not match inside "incident"', () => {
    assert.equal(match('police incident report').includes('inc'), false);
  });
  await t.test('"inc" does not match inside "increase" or "including"', () => {
    assert.equal(match('a sharp increase including fees').includes('inc'), false);
  });
  await t.test('"inc" DOES match as its own word', () => {
    assert.ok(match('INC won the seat').includes('inc'));
  });
});

test('blocked contexts: a company suffix is not a political party', async (t) => {
  await t.test('"Apple Inc." does not name the Congress', () => {
    assert.equal(match('Apple Inc. filed a case').includes('inc'), false);
  });
  await t.test('but a blocked context does not hide a real mention elsewhere in the post', () => {
    // The blocker blanks the phrase, it does not abandon the alias.
    assert.ok(match('Apple Inc. sued, and INC responded').includes('inc'));
  });
});

test('case-sensitive aliases: Hindi "aap" (= you) is not the party', async (t) => {
  await t.test('lowercase "aap ka" is not AAP', () => {
    assert.equal(match('aap ka naam kya hai').includes('aap'), false);
  });
  await t.test('uppercase AAP is the party', () => {
    assert.ok(match('AAP announced candidates').includes('aap'));
  });
});

test('INDIC aliases must START a word, but may take a case suffix', async (t) => {
  await t.test('"ಡಿಕೆ" does NOT match inside ಬೇಡಿಕೆ ("demand")', () => {
    assert.equal(match('ರೈತರ ಬೇಡಿಕೆ ಇದೆ').includes('ಡಿಕೆ'), false);
  });
  await t.test('"ಡಿಕೆ" DOES match at the start of a word', () => {
    assert.ok(match('ಡಿಕೆ ಅವರು ಹೇಳಿದರು').includes('ಡಿಕೆ'));
  });
  await t.test('a Kannada case suffix on the name still matches (end is left open)', () => {
    assert.ok(match('ಕಾಂಗ್ರೆಸ್‌ನ ನಾಯಕರು').includes('ಕಾಂಗ್ರೆಸ್'));
  });
  await t.test('isNonLatinAlias classifies scripts correctly', () => {
    assert.equal(isNonLatinAlias('ಡಿಕೆ'), true);
    assert.equal(isNonLatinAlias('DKS'), false);
  });
});

test('a shared alias keeps every claimant, ordered by priority, and is flagged ambiguous', () => {
  const [m] = findAliasMatches(idx.aliasCandidates, 'Baghel responded');
  assert.equal(m.ambiguous, true);
  assert.deepEqual(m.entityKeys, ['baghel-a', 'baghel-b'], 'higher priority first');
});

test('an unambiguous alias is not flagged', () => {
  const [m] = findAliasMatches(idx.aliasCandidates, 'Siddu spoke');
  assert.equal(m.ambiguous, false);
});

test('aliases below the minimum length are dropped and reported', () => {
  const small = buildAliasIndex([{ key: 'x', canonical: 'X Party', aliases: ['x', 'XP'], priority: 1 }], { aliasMinLength: 3 });
  assert.equal(small.droppedAliases.length, 2, 'both "x" and "XP" are too short');
  assert.equal(Object.keys(small.aliasCandidates).includes('x'), false);
  // The canonical name survives.
  assert.ok(Object.keys(small.aliasCandidates).includes('x party'));
});

test('a blocked-context regex is not left stateful between calls', () => {
  // A shared /g regex carries lastIndex; reusing it made the SECOND identical call behave
  // differently from the first. Both must agree.
  const a = match('Apple Inc. filed');
  const b = match('Apple Inc. filed');
  assert.deepEqual(a, b);
});

test('empty and junk input is safe', () => {
  assert.deepEqual(findAliasMatches(idx.aliasCandidates, ''), []);
  assert.deepEqual(findAliasMatches(idx.aliasCandidates, null), []);
  assert.deepEqual(findAliasMatches(null, 'INC'), []);
  assert.deepEqual(buildAliasIndex(null).aliasCandidates, {});
  assert.deepEqual(buildAliasIndex([{ canonical: 'no key' }]).aliasCandidates, {}, 'rows without a key are skipped');
});

test('aliasOccursIn is case-insensitive on the lowercased haystack', () => {
  assert.equal(aliasOccursIn('congress leaders met', 'congress'), true);
  assert.equal(aliasOccursIn('nothing here', 'congress'), false);
});
