const test = require('node:test');
const assert = require('node:assert');
const scrub = require('../../src/middleware/scrubServerErrors');

const run = (env, status, body) => {
  const prev = process.env.NODE_ENV; process.env.NODE_ENV = env;
  let sent;
  const res = { statusCode: status, json: (b) => { sent = b; return b; } };
  const origError = console.error; console.error = () => {};
  try { scrub({ method: 'GET', originalUrl: '/x' }, res, () => {}); res.json(body); } finally {
    console.error = origError; process.env.NODE_ENV = prev;
  }
  return sent;
};

test('production 5xx: raw error text and stack are removed, message kept', () => {
  assert.deepStrictEqual(run('production', 500, { message: 'Failed to fetch', error: 'Cast to ObjectId failed', stack: 'at x' }), { message: 'Failed to fetch' });
});

test('production 5xx with only an error string gets a generic message', () => {
  assert.deepStrictEqual(run('production', 502, { error: 'ECONNREFUSED 10.0.0.5:8501' }), { message: 'Something went wrong. Please try again.' });
});

test('4xx bodies and non-production are untouched', () => {
  assert.deepStrictEqual(run('production', 400, { error: 'tweetId required' }), { error: 'tweetId required' });
  assert.deepStrictEqual(run('development', 500, { error: 'detail' }), { error: 'detail' });
});
