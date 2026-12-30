/** The filters behind the links of the app: days, public issues, and the rows of the Intelligence Brief. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startOfIndiaDay, endOfIndiaDay } = require('../../src/utils/indiaDay');
const { ISSUE_CATEGORIES, classifyIssues, issuePattern } = require('../../src/services/mlaReferenceService');
const { applyBriefEvidence, briefDays } = require('../../src/services/brief/briefEvidence');

test('a day is an Indian day, whatever clock the server runs on', () => {
  assert.equal(startOfIndiaDay('2026-12-24').toISOString(), '2026-12-23T18:30:00.000Z');
  assert.equal(endOfIndiaDay('2026-12-24').toISOString(), '2026-12-24T18:29:59.999Z');
  // A browser in India sends the midnight of the chosen day as a moment.
  assert.equal(startOfIndiaDay('2026-12-23T18:30:00.000Z').toISOString(), '2026-12-23T18:30:00.000Z');
  assert.equal(endOfIndiaDay('2026-12-24T18:29:59.999Z').toISOString(), '2026-12-24T18:29:59.999Z');
  for (const bad of ['', null, undefined, 'soon']) assert.equal(startOfIndiaDay(bad), null);
});

test('the list of a public issue finds the same posts its count did', () => {
  const posts = ['Water tanker did not come', 'Potholes on the ROAD', 'నీరు రావడం లేదు', 'Happy birthday', ''];
  for (const issue of ISSUE_CATEGORIES) {
    for (const text of posts) assert.equal(issuePattern(issue).test(text), classifyIssues(text).includes(issue), `${issue}: ${text}`);
  }
  assert.equal(issuePattern('constructor'), null);
});

test('without a brief in the address a list is left alone', async () => {
  const query = { tenant_id: 't' };
  assert.equal(await applyBriefEvidence({ query: {} }, query, 'mentions'), query);
  assert.deepEqual(query, { tenant_id: 't' });
  assert.equal(briefDays({ brief: '30' }), 30);
  for (const v of ['0', '-3', 'x', undefined]) assert.equal(briefDays({ brief: v }), null);
});
