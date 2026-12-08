/**
 * rosterImport — the three onboarding entry paths all normalise through here.
 *
 * The load-bearing test is the LAST group: an alignment is never guessed from a party name,
 * because the same party sits in opposite camps in different states.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { prepare, parseCsv, slugify, splitList, parseHandles } = require('../../src/services/stance/rosterImport');
const { validateRoster } = require('../../src/services/stance/rosterValidator');
const { PRIORITY } = require('../../src/config/rosterPriority');

const CFG = {
  ally_party_codes: ['YSRCP'],
  opposition_party_codes: ['TDP', 'JSP', 'BJP'],
  independent_ally_regex: '^(ysrcp|ysr)',
};
const run = (text, format, config = CFG) => prepare({ text, format, tenantId: 't1', config });

/* ═══ CSV parsing ═══════════════════════════════════════════════════════════════ */

test('parseCsv handles quoted fields with embedded commas', () => {
  const rows = parseCsv('name,role\n"Reddy, Jagan Mohan",CM\n');
  assert.equal(rows[0].name, 'Reddy, Jagan Mohan');
  assert.equal(rows[0].role, 'CM');
});

test('parseCsv handles doubled quotes and embedded newlines', () => {
  const rows = parseCsv('name,note\n"The ""Boss""","line1\nline2"\n');
  assert.equal(rows[0].name, 'The "Boss"');
  assert.equal(rows[0].note, 'line1\nline2');
});

test('parseCsv strips the BOM Excel writes', () => {
  const rows = parseCsv('\uFEFFname\nJagan\n');
  assert.equal(rows[0].name, 'Jagan', 'a BOM on the first header makes that column unreadable');
});

test('parseCsv normalises headers and skips blank lines', () => {
  const rows = parseCsv('Full Name,PARTY\n\nJagan,YSRCP\n\n');
  assert.equal(rows.length, 1);
  assert.deepEqual(Object.keys(rows[0]), ['full_name', 'party']);
});

test('parseCsv preserves native script', () => {
  const rows = parseCsv('name,aliases\nJagan,"వైఎస్ జగన్|జగన్"\n');
  assert.equal(rows[0].aliases, 'వైఎస్ జగన్|జగన్');
});

/* ═══ helpers ═══════════════════════════════════════════════════════════════════ */

test('slugify produces stable keys', () => {
  assert.equal(slugify('Y. S. Jagan Mohan Reddy'), 'y-s-jagan-mohan-reddy');
  assert.equal(slugify("D'Souza, A."), 'dsouza-a');
  assert.equal(slugify('  --Trim--  '), 'trim');
});

test('splitList prefers | over , because names contain commas', () => {
  assert.deepEqual(splitList('a|b,c'), ['a', 'b,c']);
  assert.deepEqual(splitList('a,b'), ['a', 'b']);
  assert.deepEqual(splitList('a;b'), ['a', 'b']);
  assert.deepEqual(splitList(['x', 'y']), ['x', 'y']);
  assert.deepEqual(splitList(''), []);
});

test('parseHandles defaults to unverified without evidence', () => {
  // "Empty is better than guessed - a wrong handle mis-attributes every post from it."
  const [h] = parseHandles('@ysjagan');
  assert.equal(h.status, 'unverified');
  assert.equal(h.platform, 'x');

  const [withEv] = parseHandles([{ platform: 'x', handle: '@a', evidence: 'blue tick' }]);
  assert.equal(withEv.status, 'verified', 'evidence supplied => verified');

  assert.equal(parseHandles('instagram:@abc')[0].platform, 'instagram');
});

/* ═══ column aliases ═══════════════════════════════════════════════════════════ */

test('a party desk\'s own headers work without renaming', () => {
  const r = run('leader_name,party_code,designation,seat,nicknames\nJagan,YSRCP,Chief Minister,Pulivendula,"YSJ"\n', 'csv');
  assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
  assert.equal(r.rows[0].canonical, 'Jagan');
  assert.equal(r.rows[0].party, 'ysrcp');
  assert.equal(r.rows[0].constituency, 'Pulivendula');
  assert.deepEqual(r.rows[0].aliases, ['YSJ']);
});

/* ═══ priority inference ═══════════════════════════════════════════════════════ */

test('priority is inferred from the role text, so a sheet need not carry numbers', () => {
  const r = run('name,party,role\n'
    + 'A,YSRCP,Chief Minister\n'
    + 'B,YSRCP,Deputy Chief Minister\n'
    + 'C,YSRCP,Cabinet Minister for Roads\n'
    + 'D,TDP,Leader of the Opposition\n'
    + 'E,TDP,MP\n'
    + 'F,TDP,MLA\n', 'csv');
  const p = Object.fromEntries(r.rows.map((x) => [x.canonical, x.priority]));
  assert.equal(p.A, PRIORITY.CHIEF_MINISTER);
  assert.equal(p.B, PRIORITY.DEPUTY_CHIEF_MINISTER);
  assert.equal(p.C, PRIORITY.CABINET_MINISTER);
  assert.equal(p.D, PRIORITY.OPPOSITION_LEADER);
  assert.equal(p.E, PRIORITY.MP);
  assert.equal(p.F, PRIORITY.MLA);
  assert.ok(p.A > p.B && p.B > p.C && p.C > p.E && p.E > p.F, 'the ladder must be ordered');
  // Regression: "Deputy Chief Minister" contains "Chief Minister", so with the broad
  // pattern first every Deputy CM was ranked as the CM.
  assert.notEqual(p.B, PRIORITY.CHIEF_MINISTER, 'Deputy CM must not match the CM pattern');
});

test('an explicit priority overrides the role inference', () => {
  const r = run('name,party,role,priority\nA,YSRCP,MLA,95\n', 'csv');
  assert.equal(r.rows[0].priority, 95);
});

test('types get sensible priority defaults', () => {
  const r = run('name,type,party\nP,party,YSRCP\nI,institution,\nS,scheme,YSRCP\n', 'csv');
  const p = Object.fromEntries(r.rows.map((x) => [x.canonical, x.priority]));
  assert.equal(p.P, PRIORITY.PARTY);
  assert.equal(p.I, PRIORITY.INSTITUTION);
  assert.equal(p.S, PRIORITY.SCHEME);
});

/* ═══ ALIGNMENT — the load-bearing group ══════════════════════════════════════ */

test('alignment comes from THIS tenant\'s camp lists', () => {
  const r = run('name,party\nA,YSRCP\nB,TDP\n', 'csv');
  assert.equal(r.rows.find((x) => x.canonical === 'A').alignment, 'ally');
  assert.equal(r.rows.find((x) => x.canonical === 'B').alignment, 'opposition');
});

test('THE SAME FILE under INVERTED camp lists produces inverted alignments', () => {
  // This is the whole reason alignment is never inferred from a party name.
  const csv = 'name,party\nA,YSRCP\nB,TDP\n';
  const flipped = { ally_party_codes: ['TDP'], opposition_party_codes: ['YSRCP'] };
  const a = run(csv, 'csv', CFG);
  const b = run(csv, 'csv', flipped);
  assert.equal(a.rows.find((x) => x.canonical === 'A').alignment, 'ally');
  assert.equal(b.rows.find((x) => x.canonical === 'A').alignment, 'opposition');
});

test('an UNCLASSIFIED party is an ERROR, never a guess', () => {
  const r = run('name,party\nMystery,XYZ\n', 'csv');
  assert.equal(r.rows.length, 0, 'an unplaceable row must not be writable');
  assert.equal(r.rejected.length, 1);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /cannot determine a camp/);
  assert.match(r.errors[0], /NEVER inferred/, 'the message must say why, or someone will "fix" it with a default');
});

test('the error message names the actual fix', () => {
  const withParty = run('name,party\nX,XYZ\n', 'csv');
  assert.match(withParty.errors[0], /add "XYZ" to this tenant's ally_party_codes/);
  const noParty = run('name\nX\n', 'csv');
  assert.match(noParty.errors[0], /type=institution/);
});

test('an explicit alignment on the row wins over the camp lists', () => {
  const r = run('name,party,alignment\nX,XYZ,opposition\n', 'csv');
  assert.equal(r.rows[0].alignment, 'opposition');
  assert.equal(r.errors.length, 0);
});

test('an invalid alignment value is rejected, not coerced', () => {
  const r = run('name,party,alignment\nX,YSRCP,friendly\n', 'csv');
  assert.match(r.errors.join(' '), /not ally\|opposition\|neutral/);
});

test('institutions default to neutral for every tenant, with a warning', () => {
  const r = run('name,type\nAP Police,institution\n', 'csv');
  assert.equal(r.rows[0].alignment, 'neutral');
  assert.equal(r.errors.length, 0);
  assert.match(r.warnings.join(' '), /defaulted to neutral/);
});

test('an independent follows the tenant\'s alliance pattern', () => {
  const r = run('name,party,alliance\nA,IND,YSRCP-backed\nB,IND,NDA\n', 'csv');
  assert.equal(r.rows.find((x) => x.canonical === 'A').alignment, 'ally');
  assert.equal(r.rows.find((x) => x.canonical === 'B').alignment, 'opposition');
});

/* ═══ structural errors ════════════════════════════════════════════════════════ */

test('a row with no name is rejected', () => {
  const r = run('name,party\n,YSRCP\n', 'csv');
  assert.equal(r.rows.length, 0);
  assert.match(r.errors.join(' '), /no name/);
});

test('a duplicate key WITHIN one file is caught before any write', () => {
  const r = run('name,party\nJagan,YSRCP\nJagan,YSRCP\n', 'csv');
  assert.match(r.errors.join(' '), /duplicate key "jagan"/);
});

test('an unknown type is an error', () => {
  const r = run('name,type,party\nX,politician,YSRCP\n', 'csv');
  assert.match(r.errors.join(' '), /not one of person\|party\|institution\|scheme/);
});

test('malformed JSON reports why, and writes nothing', () => {
  const r = run('{ not json', 'json');
  assert.equal(r.rows.length, 0);
  assert.match(r.errors[0], /not valid JSON/);
});

test('an unsupported format is refused', () => {
  const r = prepare({ text: 'x', format: 'xlsx', tenantId: 't1', config: CFG });
  assert.match(r.errors[0], /unsupported format/);
});

test('prepare requires a tenantId', () => {
  assert.throws(() => prepare({ text: '[]', format: 'json', config: CFG }), /requires a tenantId/);
});

/* ═══ JSON form ════════════════════════════════════════════════════════════════ */

test('a JSON template may carry its own political_config, applied while normalising', () => {
  // Without this, every row of a template fails "cannot determine a camp" on a fresh tenant
  // whose camp lists are still unset.
  const text = JSON.stringify({
    political_config: { ally_party_codes: ['ABC'], opposition_party_codes: ['DEF'] },
    entities: [{ canonical: 'Someone', party: 'ABC' }],
  });
  const r = prepare({ text, format: 'json', tenantId: 't1', config: {} });
  assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
  assert.equal(r.rows[0].alignment, 'ally');
  assert.deepEqual(r.config.ally_party_codes, ['ABC']);
});

test('a bare JSON array is accepted too', () => {
  const r = prepare({ text: JSON.stringify([{ canonical: 'A', party: 'YSRCP' }]), format: 'json', tenantId: 't1', config: CFG });
  assert.equal(r.rows.length, 1);
});

test('derived rows are flagged and exempt from the alias warning', () => {
  const r = run('name,party,role,derived\nBackbencher,TDP,MLA,yes\n', 'csv');
  assert.equal(r.rows[0].derived, true);
  assert.equal(r.warnings.join(' ').includes('no aliases'), false);
});

test('a curated person with no aliases IS warned about', () => {
  const r = run('name,party,role\nCurated,TDP,Minister\n', 'csv');
  assert.match(r.warnings.join(' '), /no aliases/);
});

/* ═══ the shipped examples must pass the gate ═════════════════════════════════ */

test('the shipped example files import cleanly and PASS the validation gate', async (t) => {
  const dir = path.join(__dirname, '..', '..', 'rosters');
  for (const [file, format, cfg] of [
    ['EXAMPLE-roster.json', 'json', {}],
    ['EXAMPLE-roster.csv', 'csv', { ally_party_codes: ['YSRCP'], opposition_party_codes: ['TDP', 'JSP', 'BJP', 'INC'] }],
  ]) {
    await t.test(file, () => {
      const text = fs.readFileSync(path.join(dir, file), 'utf8');
      const r = prepare({ text, format, tenantId: 't1', config: cfg });
      assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
      assert.equal(r.rejected.length, 0);
      assert.ok(r.rows.length >= 6);

      const gate = validateRoster({ entities: r.rows, config: { ...cfg, ...(r.config || {}) } });
      assert.equal(gate.ok, true, JSON.stringify(gate.errors, null, 1));
      assert.ok(gate.stats.primaryTarget, 'the example must demonstrate a primary target');
    });
  }
});

test('the JSON example documents the copy-another-tenant trap', () => {
  // The example is the first thing anyone edits. If the warning is not in it, the next
  // person to onboard a tenant will copy the camp lists from this file.
  const text = fs.readFileSync(path.join(__dirname, '..', '..', 'rosters', 'EXAMPLE-roster.json'), 'utf8');
  assert.match(text, /NEVER copy/i);
  assert.match(text, /the ally in one state and the opposition in the next/i);
});
