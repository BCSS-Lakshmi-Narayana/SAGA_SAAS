/**
 * rosterCandidateSync.planFromRoster — which roster rows become Candidates (the Overview
 * leader list). The roster is the single source, so a wrong rule here shows the wrong
 * people on the board or hides a sitting MLA.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { planFromRoster, positionOf } = require('../../src/services/rosterCandidateSync');

const person = (key, extra) => ({ key, canonical: key, type: 'person', party: 'tdp', active: true, ...extra });

test('assembly seat holders become candidates; MPs, parties and seatless people do not', () => {
  const { plan } = planFromRoster([
    person('mla-a', { role: 'MLA', constituency: 'Tenali' }),
    person('derived-b', { role: 'MLA', constituency: 'Kuppam', derived: true }),
    person('mp-c', { role: 'MP, Guntur (Lok Sabha)', constituency: 'GUNTUR' }),
    person('former-d', { role: 'Former Ponnur MLA (YSRCP)' }),
    person('inactive-e', { role: 'MLA', constituency: 'Undi', active: false }),
    { key: 'jsp', canonical: 'Jana Sena Party', type: 'party', party: 'jsp', constituency: 'Pithapuram' },
  ]);
  assert.deepEqual(plan.map((p) => p.roster_key).sort(), ['derived-b', 'mla-a']);
});

test('position comes from current offices only', () => {
  assert.equal(positionOf({ role: 'Chief Minister (since 12 Jun 2024); TDP National President' }), 'cm');
  assert.equal(positionOf({ role: 'Deputy Chief Minister; JSP founder-president' }), 'minister');
  assert.equal(positionOf({ role: 'Cabinet Minister' }), 'minister');
  assert.equal(positionOf({ role: 'MLA; former minister; YSRCP strongman' }), 'mla');
  assert.equal(positionOf({ role: 'MLA' }), 'mla');
});

test('the CM is statewide and keeps the home seat; party code is upper-cased; name is an alias', () => {
  const { plan } = planFromRoster([
    person('cbn', { canonical: 'N. Chandrababu Naidu', role: 'Chief Minister', constituency: 'Kuppam', aliases: ['CBN'] }),
  ]);
  assert.equal(plan[0].level, 'state');
  assert.equal(plan[0].seat, 'Kuppam');
  assert.equal(plan[0].party_name, 'TDP');
  assert.deepEqual(plan[0].aliases, ['N. Chandrababu Naidu', 'CBN']);
});

test('two people on one seat: the higher priority wins and the clash is reported', () => {
  const { plan, conflicts } = planFromRoster([
    person('incharge', { role: 'MLA', constituency: 'Pithapuram', priority: 40 }),
    person('pk', { role: 'Deputy Chief Minister; MLA', constituency: 'Pithapuram', priority: 95 }),
  ]);
  assert.deepEqual(plan.map((p) => p.roster_key), ['pk']);
  assert.equal(conflicts.length, 1);
});
