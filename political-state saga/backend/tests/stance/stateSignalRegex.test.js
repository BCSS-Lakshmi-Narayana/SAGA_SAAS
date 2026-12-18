/**
 * stateSignalRegex.test.js — seat names with brackets compile and match.
 *
 * Andhra Pradesh reserved seats are named "Palakonda (ST)", "Parvathipuram (SC)".
 * The term builder escaped "(" and then replaced punctuation, leaving a stray
 * backslash; every post of the tenant failed analysis on "Invalid regular expression".
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { compile } = require('../../src/utils/stateSignal');

const AP = {
  stateName: 'Andhra Pradesh',
  acNames: ['Palakonda (ST)', 'Kurupam (ST)', 'Parvathipuram (SC)', 'Pithapuram', 'Kakinada City', 'Dr. B.R. Ambedkar Konaseema'],
  acList: [{ district: 'Parvathipuram Manyam' }],
};

test('seat names with brackets and dots compile', () => {
  assert.doesNotThrow(() => compile({ stateName: 'Andhra Pradesh' }, AP));
});

test('a bracketed seat matches with or without its suffix punctuation', () => {
  const { placeRx } = compile({ stateName: 'Andhra Pradesh' }, AP);
  assert.ok(placeRx.test('Roads in Palakonda (ST) are broken'));
  assert.ok(placeRx.test('palakonda st mandal'));
  assert.ok(placeRx.test('Visit to Dr B R Ambedkar Konaseema today'));
  assert.ok(placeRx.test('Pithapuram MLA'));
});

test('no false hit inside a longer word', () => {
  const { placeRx } = compile({ stateName: 'Andhra Pradesh' }, AP);
  assert.ok(!placeRx.test('pithapuramxyz'));
});

test('the state name still matches', () => {
  const { stateRx } = compile({ stateName: 'Andhra Pradesh' }, AP);
  assert.ok(stateRx.test('Andhra-Pradesh government'));
});
