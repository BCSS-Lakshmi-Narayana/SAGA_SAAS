/**
 * stage3Input — original + translation, under a token budget.
 *
 * Ships OFF by default, so the first test is that enabling nothing changes nothing.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const s3 = require('../../src/services/stance/stage3Input');

const withFlag = (value, fn) => {
  const prev = process.env.STAGE3_INCLUDE_ORIGINAL;
  process.env.STAGE3_INCLUDE_ORIGINAL = value;
  try { return fn(); } finally {
    if (prev === undefined) delete process.env.STAGE3_INCLUDE_ORIGINAL;
    else process.env.STAGE3_INCLUDE_ORIGINAL = prev;
  }
};

test('OFF by default — returns exactly what the caller already passed', () => {
  withFlag('false', () => {
    assert.equal(s3.buildStage3Input({ original: 'ಮೂಲ ಪಠ್ಯ', english: 'original text' }), 'original text');
    assert.equal(s3.isEnabled(), false);
  });
});

test('ON — the original comes FIRST and is labelled authoritative', () => {
  withFlag('true', () => {
    const out = s3.buildStage3Input({ original: 'ಮೂಲ', english: 'source' });
    assert.match(out, /^ORIGINAL TEXT \(authoritative/);
    assert.ok(out.indexOf('ಮೂಲ') < out.indexOf('source'),
      'the other order makes the model treat the English as the text');
    assert.match(out, /ENGLISH TRANSLATION \(machine-generated/);
  });
});

test('no translation, or an identical one, means nothing to add', () => {
  withFlag('true', () => {
    assert.equal(s3.buildStage3Input({ original: 'only this', english: '' }), 'only this');
    assert.equal(s3.buildStage3Input({ original: 'same', english: 'same' }), 'same');
    assert.equal(s3.buildStage3Input({ original: ' same ', english: 'same' }), 'same', 'whitespace does not count as different');
  });
});

test('the token estimator charges non-Latin scripts ~2 tokens/char', () => {
  // A character count cannot police this budget: Kannada runs ~7x the Latin rate.
  const kn = s3.estimateTokens('ಊಸಲು ಲೆಕ್ಕ');
  const en = s3.estimateTokens('counted bars');
  assert.ok(kn > en * 2, `kn=${kn} en=${en}`);
  assert.equal(s3.estimateTokens(''), 0);
  assert.equal(s3.estimateTokens(null), 0);
});

test('whitespace is charged at the LATIN rate', () => {
  // Newlines are plentiful; charging them as non-Latin would truncate long posts for nothing.
  const packed = s3.estimateTokens('abc');
  const spaced = s3.estimateTokens('a\n\n\nbc');
  assert.ok(spaced - packed <= 2, `newlines cost too much: ${packed} -> ${spaced}`);
});

test('over budget → falls back to translation-only rather than overflowing', () => {
  // Ollama does not error on overflow: it silently drops the HEAD of the prompt, which is
  // the instruction block. A truncated prompt is a wrong verdict that looks normal.
  const prev = process.env.STAGE3_INPUT_TOKEN_BUDGET;
  process.env.STAGE3_INPUT_TOKEN_BUDGET = '10';
  try {
    withFlag('true', () => {
      const out = s3.buildStage3Input({ original: 'ಬಹಳ ಉದ್ದವಾದ ಕನ್ನಡ ಪಠ್ಯ ಇಲ್ಲಿದೆ', english: 'a very long english translation here' });
      assert.equal(out, 'a very long english translation here');
      assert.equal(out.includes('ORIGINAL TEXT'), false);
    });
  } finally {
    if (prev === undefined) delete process.env.STAGE3_INPUT_TOKEN_BUDGET;
    else process.env.STAGE3_INPUT_TOKEN_BUDGET = prev;
  }
});

test('the flag is read at CALL time, not at module load', () => {
  // So it can be flipped by an env var and a restart, and by tests, without a redeploy.
  withFlag('false', () => assert.equal(s3.isEnabled(), false));
  withFlag('true', () => assert.equal(s3.isEnabled(), true));
});
