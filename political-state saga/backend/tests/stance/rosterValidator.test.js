/**
 * rosterValidator — the onboarding gate.
 *
 * Each ERROR here corresponds to a roster mistake that produces well-formed but WRONG
 * verdicts for every post, with nothing in the output to show it happened. That is why they
 * block `roster_set` rather than warn.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { validateRoster } = require('../../src/services/stance/rosterValidator');
const { KARNATAKA_INC, KARNATAKA_BJP } = require('./fixtures/rosters');

const codes = (list) => list.map((f) => f.code).sort();

test('the shipped fixtures pass the gate', async (t) => {
  for (const [name, fx] of [['INC', KARNATAKA_INC], ['BJP', KARNATAKA_BJP]]) {
    await t.test(`${name} roster is valid`, () => {
      const r = validateRoster({ entities: fx.entities, config: fx.config });
      assert.equal(r.ok, true, `errors: ${JSON.stringify(r.errors, null, 1)}`);
      assert.equal(r.stats.primaryTarget, fx.entities.find((e) => e.is_primary_target).key);
      assert.ok(r.stats.aliases > 20);
    });
  }
});

test('an empty roster is rejected', () => {
  const r = validateRoster({ entities: [], config: KARNATAKA_INC.config });
  assert.equal(r.ok, false);
  assert.ok(codes(r.errors).includes('roster_empty'));
});

test('exactly one primary target', async (t) => {
  const base = KARNATAKA_INC.entities.map((e) => ({ ...e, is_primary_target: false }));

  await t.test('none is an error — relevance scoring would have no subject', () => {
    const r = validateRoster({ entities: base, config: KARNATAKA_INC.config });
    assert.ok(codes(r.errors).includes('no_primary_target'));
  });

  await t.test('two is an error', () => {
    const two = base.map((e, i) => ({ ...e, is_primary_target: i < 2 }));
    const r = validateRoster({ entities: two, config: KARNATAKA_INC.config });
    assert.ok(codes(r.errors).includes('multiple_primary_targets'));
  });
});

test('an unaligned entity is an error — it never scores, so the leader looks un-discussed', () => {
  const ents = KARNATAKA_INC.entities.map((e) => (e.key === 'inc' ? { ...e, alignment: undefined } : e));
  const r = validateRoster({ entities: ents, config: KARNATAKA_INC.config });
  assert.equal(r.ok, false);
  assert.ok(codes(r.errors).includes('unaligned_entities'));
});

test('an alias shared across OPPOSITE camps is an error', () => {
  // The worst roster bug: the same word scores pro on one post and anti on the next.
  const ents = KARNATAKA_INC.entities.map((e) => (
    e.key === 'bjp' ? { ...e, aliases: [...e.aliases, 'Congress'] } : e
  ));
  const r = validateRoster({ entities: ents, config: KARNATAKA_INC.config });
  assert.equal(r.ok, false);
  const conflict = r.errors.find((f) => f.code === 'alias_spans_camps');
  assert.ok(conflict);
  assert.ok(conflict.conflicts.some((c) => c.alias === 'congress'));
});

test('an alias shared WITHIN one camp is only a warning', () => {
  const ents = KARNATAKA_INC.entities.map((e) => (
    e.key === 'siddaramaiah' ? { ...e, aliases: [...e.aliases, 'Congress'] } : e
  ));
  const r = validateRoster({ entities: ents, config: KARNATAKA_INC.config });
  assert.equal(r.ok, true, 'same-camp overlap must not block onboarding');
  assert.ok(codes(r.warnings).includes('alias_shared_same_camp'));
});

test('a duplicate key is an error — verdicts reference the key', () => {
  const ents = [...KARNATAKA_INC.entities, { ...KARNATAKA_INC.entities[0], canonical: 'Clone Row' }];
  const r = validateRoster({ entities: ents, config: KARNATAKA_INC.config });
  assert.ok(codes(r.errors).includes('duplicate_keys'));
});

test('camp configuration', async (t) => {
  await t.test('a party in both camps is an error', () => {
    const cfg = { ...KARNATAKA_INC.config, opposition_party_codes: ['BJP', 'INC'] };
    const r = validateRoster({ entities: KARNATAKA_INC.entities, config: cfg });
    assert.ok(codes(r.errors).includes('party_in_both_camps'));
  });

  await t.test('no ally codes at all is an error (the copy-another-tenant trap)', () => {
    const r = validateRoster({ entities: KARNATAKA_INC.entities, config: { ...KARNATAKA_INC.config, ally_party_codes: [] } });
    assert.ok(codes(r.errors).includes('no_ally_party_codes'));
  });

  await t.test('a row aligned against its own party\'s camp is an error', () => {
    const ents = KARNATAKA_INC.entities.map((e) => (
      e.key === 'siddaramaiah' ? { ...e, alignment: 'opposition' } : e
    ));
    const r = validateRoster({ entities: ents, config: KARNATAKA_INC.config });
    const f = r.errors.find((x) => x.code === 'alignment_contradicts_party');
    assert.ok(f, 'INC leader marked opposition in an INC-ally tenant must be caught');
    assert.ok(f.conflicts.some((c) => c.key === 'siddaramaiah'));
  });

  await t.test('an uncompilable independent regex is an error', () => {
    const r = validateRoster({ entities: KARNATAKA_INC.entities, config: { ...KARNATAKA_INC.config, independent_ally_regex: '([' } });
    assert.ok(codes(r.errors).includes('bad_independent_regex'));
  });
});

test('the same handle on two entities is an error', () => {
  const ents = KARNATAKA_INC.entities.map((e) => (
    e.key === 'bjp' ? { ...e, handles: [{ platform: 'x', handle: '@DKShivakumar', status: 'verified', evidence: 'x' }] } : e
  ));
  const r = validateRoster({ entities: ents, config: KARNATAKA_INC.config });
  assert.ok(codes(r.errors).includes('handle_claimed_twice'));
});

test('a handle marked verified with no evidence is a warning', () => {
  const ents = KARNATAKA_INC.entities.map((e) => (
    e.key === 'dk-shivakumar' ? { ...e, handles: [{ platform: 'x', handle: '@DKShivakumar', status: 'verified', evidence: '' }] } : e
  ));
  const r = validateRoster({ entities: ents, config: KARNATAKA_INC.config });
  assert.equal(r.ok, true);
  assert.ok(codes(r.warnings).includes('verified_handle_without_evidence'));
});

test('alias coverage warnings', async (t) => {
  await t.test('a curated leader with no aliases is warned about', () => {
    const ents = KARNATAKA_INC.entities.map((e) => (
      e.key === 'siddaramaiah' ? { ...e, aliases: [] } : e
    ));
    const r = validateRoster({ entities: ents, config: KARNATAKA_INC.config });
    assert.ok(codes(r.warnings).includes('curated_without_aliases'));
  });

  await t.test('DERIVED MLAs are held to a lower bar (tracker D10) but still reported', () => {
    const r = validateRoster({ entities: KARNATAKA_INC.entities, config: KARNATAKA_INC.config });
    // The fixture's derived MLA has no aliases — that must not block onboarding.
    assert.equal(r.ok, true);
    assert.ok(codes(r.warnings).includes('derived_without_aliases'));
    assert.equal(codes(r.warnings).includes('curated_without_aliases'), false);
  });

  await t.test('a target with no native-script alias is warned about', () => {
    const ents = KARNATAKA_INC.entities.map((e) => (
      e.key === 'dk-shivakumar' ? { ...e, aliases: ['DKS', 'DK Shivakumar'] } : e
    ));
    const r = validateRoster({ entities: ents, config: KARNATAKA_INC.config });
    assert.ok(codes(r.warnings).includes('target_without_native_alias'));
  });

  await t.test('too-short aliases are dropped with a warning', () => {
    const ents = [...KARNATAKA_INC.entities, {
      key: 'tiny', canonical: 'Tiny Party', alignment: 'opposition', priority: 10, aliases: ['TP'], active: true,
    }];
    const r = validateRoster({ entities: ents, config: KARNATAKA_INC.config });
    assert.ok(codes(r.warnings).includes('aliases_too_short'));
  });
});

test('inactive rows are excluded from validation and from the stats', () => {
  const ents = KARNATAKA_INC.entities.map((e) => (
    e.key === 'inc' ? { ...e, active: false, alignment: undefined } : e
  ));
  const r = validateRoster({ entities: ents, config: KARNATAKA_INC.config });
  assert.equal(r.ok, true, 'an inactive row with no alignment must not block the gate');
  assert.equal(r.stats.entities, KARNATAKA_INC.entities.length - 1);
});

test('a target alias that is only one word of their own name is warned about', () => {
  const entities = [
    { key: 'asha-kestrel', canonical: 'Asha Kestrel', type: 'person', alignment: 'ally', is_primary_target: true,
      aliases: ['Kestrel', 'ఆశా కెస్ట్రెల్', '@ashakestrel'], party: 'APX' },
    { key: 'apx', canonical: 'APX', type: 'party', alignment: 'ally', aliases: ['Alpha Party'] },
  ];
  const config = { ally_party_codes: ['APX'], opposition_party_codes: [] };
  const r = validateRoster({ entities, config });
  assert.equal(r.ok, true, 'a warning, never a block');
  const w = r.warnings.find((f) => f.code === 'target_alias_is_part_name');
  assert.ok(w, 'warned');
  assert.deepEqual(w.details ? w.details.aliases : w.aliases, ['Kestrel']);

  const clean = validateRoster({ entities: [{ ...entities[0], aliases: ['ఆశా కెస్ట్రెల్', '@ashakestrel'] }, entities[1]], config });
  assert.ok(!clean.warnings.some((f) => f.code === 'target_alias_is_part_name'));
});
