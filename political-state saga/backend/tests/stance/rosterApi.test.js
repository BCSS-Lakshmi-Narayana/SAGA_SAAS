/**
 * Super Admin roster endpoints (tracker M1.21).
 *
 * The browser is now a writer, which is a new threat to the one invariant this subsystem
 * rests on: alignment is NEVER inferred, only derived from THIS tenant's camp lists. /preview
 * hands rows to the browser, the user edits them, /commit takes them back — so by the time
 * they return they are untrusted input. Most of these cases are about that.
 *
 * The database is stubbed; the parsing, the gate and the controller logic are real.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

/* ─── stub the models before the controller is required ─────────────────────────────── */

const stub = (rel, exports) => {
  const p = require.resolve(rel);
  require.cache[p] = {
    id: p, filename: p, path: path.dirname(p), loaded: true, exports, children: [], paths: [],
  };
};

const CONFIG = {
  party_name: 'Indian National Congress',
  state: 'Karnataka',
  ally_party_codes: ['INC'],
  opposition_party_codes: ['BJP', 'JDS'],
  client_in_power: true,
  alias_min_length: 3,
  short_alias_max_length: 4,
};

/** Mutable test state. */
let stored = [];          // the tenant's "politicalentities"
let tenantSet = null;     // the last $set applied to the Tenant doc
let writes = [];          // every PoliticalEntity.updateOne call
let invalidated = [];
let synced = [];          // every roster -> candidates sync

const chainLean = (value) => ({ lean: async () => value });

stub('../../src/models/Tenant', {
  findOne: async () => null, // unused: the controller reads req.superAdminTenant
  updateOne: async (_filter, update) => { tenantSet = update.$set; return { acknowledged: true }; },
});

const PoliticalEntityStub = {
  find: () => chainLean(stored.filter((e) => e.active !== false)),
  // The controller writes rows in one bulkWrite; replay each op through updateOne.
  bulkWrite: async (ops) => {
    for (const op of ops) await PoliticalEntityStub.updateOne(op.updateOne.filter, op.updateOne.update);
    return { acknowledged: true };
  },
  updateOne: async (filter, update) => {
    writes.push({ filter, update });
    const key = filter.key;
    const row = { ...(update.$set || {}) };
    const i = stored.findIndex((e) => e.key === key);
    if (i >= 0) stored[i] = { ...stored[i], ...row };
    else stored.push({ ...row, active: row.active !== false });
    return { acknowledged: true, upsertedCount: i >= 0 ? 0 : 1 };
  },
  updateMany: async (filter, update) => {
    const keep = new Set((filter.key && filter.key.$nin) || []);
    let n = 0;
    for (const e of stored) {
      if (!keep.has(e.key) && e.active !== false) { Object.assign(e, update.$set); n += 1; }
    }
    return { modifiedCount: n };
  },
};
stub('../../src/models/PoliticalEntity', PoliticalEntityStub);

stub('../../src/services/stance/tenantEngineContext', {
  invalidate: (id) => invalidated.push(id),
});

stub('../../src/services/rosterCandidateSync', {
  syncCandidatesFromRoster: async (id) => { synced.push(id); return { created: 0, updated: 0, deactivated: 0 }; },
});

const ctrl = require('../../src/controllers/superAdminRosterController');

/* ─── harness ───────────────────────────────────────────────────────────────────────── */

const TENANT = {
  id: 'tenant-ka-inc',
  slug: 'ka-inc',
  political_config: CONFIG,
  onboarding: { roster_set: false },
};

/** A minimal express-ish res that records what the handler answered. */
const mkRes = () => {
  const res = { statusCode: 200, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
};

const call = async (handler, { body = {}, params = {}, query = {} } = {}) => {
  const res = mkRes();
  await handler({ superAdminTenant: TENANT, body, params, query }, res);
  return res;
};

/** A valid minimum roster: one primary target plus its party. */
const CORE = [
  { canonical: 'D. K. Shivakumar', type: 'person', party: 'INC', role: 'Chief Minister',
    aliases: ['DKS', 'ಡಿಕೆ ಶಿವಕುಮಾರ್'], is_primary_target: true },
  { canonical: 'Indian National Congress', type: 'party', party: 'INC',
    aliases: ['INC', 'Congress'], is_secondary_target: true },
];

const reset = () => {
  stored = [];
  tenantSet = null;
  writes = [];
  invalidated = [];
  synced = [];
  TENANT.onboarding = { roster_set: false };
};

/* ─── tests ─────────────────────────────────────────────────────────────────────────── */

test('preview parses and gates without writing anything', async (t) => {
  await t.test('a JSON template is parsed and the config patch surfaced', async () => {
    reset();
    const text = JSON.stringify({ political_config: { client_in_power: false }, entities: CORE });
    const res = await call(ctrl.previewRoster, { body: { text, format: 'json' } });

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.rows.length, 2);
    assert.equal(res.body.configPatch.client_in_power, false);
    assert.equal(res.body.gate.ok, true);
    assert.equal(writes.length, 0, 'preview must not write');
    assert.equal(tenantSet, null, 'preview must not touch the tenant');
  });

  await t.test('CSV is parsed and alignment comes from the camp lists', async () => {
    reset();
    const csv = 'name,type,party,role,aliases\n'
      + '"B. S. Yediyurappa",person,BJP,Former Chief Minister,"BSY"\n';
    const res = await call(ctrl.previewRoster, { body: { text: csv, format: 'csv' } });
    assert.equal(res.body.rows[0].alignment, 'opposition', 'BJP is opposition for THIS tenant');
    assert.equal(res.body.configPatch, null, 'CSV carries no config patch');
  });

  await t.test('a bad format and empty text are rejected', async () => {
    reset();
    assert.equal((await call(ctrl.previewRoster, { body: { text: 'x', format: 'xml' } })).statusCode, 400);
    assert.equal((await call(ctrl.previewRoster, { body: { text: '  ', format: 'csv' } })).statusCode, 400);
  });

  await t.test('the gate judges the PROJECTED roster, not the upload', async () => {
    reset();
    // Seed a valid core, then preview a CSV of backbenchers with no primary target.
    await call(ctrl.commitRoster, { body: { rows: CORE, mode: 'merge' } });
    const csv = 'name,type,party,role\n"Some MLA",person,BJP,MLA\n';
    const res = await call(ctrl.previewRoster, { body: { text: csv, format: 'csv' } });
    assert.equal(res.body.gate.ok, true,
      'validating the upload alone would fail for want of a primary target');
    assert.equal(res.body.existingCount, 2);
  });
});

test('commit RE-NORMALISES client rows — the browser cannot set alignment', async (t) => {
  await t.test('a forged ally alignment on an opposition party is refused, not accepted', async () => {
    reset();
    await call(ctrl.commitRoster, { body: { rows: CORE } });
    writes = [];

    // Exactly what a tampered or stale browser payload looks like.
    const forged = [{
      key: 'bjp', canonical: 'Bharatiya Janata Party', type: 'party', party: 'BJP',
      alignment: 'ally', aliases: ['BJP'],
    }];
    const res = await call(ctrl.commitRoster, { body: { rows: forged, mode: 'merge' } });

    // An explicit alignment is honoured on purpose (an independent has no party to derive
    // from), so the defence is the gate, not a silent rewrite: it refuses the contradiction
    // instead of guessing which of the two fields the user meant.
    assert.equal(res.statusCode, 422);
    assert.ok(res.body.gate.errors.some((e) => e.code === 'alignment_contradicts_party'),
      'otherwise every verdict about BJP inverts for this tenant');
    assert.equal(writes.length, 0, 'nothing reached the database');
    assert.equal(stored.find((e) => e.key === 'bjp'), undefined);
  });

  await t.test('with no forged field, alignment is derived from the camp lists alone', async () => {
    reset();
    await call(ctrl.commitRoster, { body: { rows: CORE } });
    const res = await call(ctrl.commitRoster, {
      body: {
        rows: [{ canonical: 'Bharatiya Janata Party', type: 'party', party: 'BJP', aliases: ['BJP'] }],
        mode: 'merge',
      },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(stored.find((e) => e.key === 'bharatiya-janata-party').alignment, 'opposition');
  });

  await t.test('a party in neither camp list is an error, not a default', async () => {
    reset();
    const res = await call(ctrl.commitRoster, {
      body: { rows: [{ canonical: 'Some Outfit', type: 'party', party: 'XYZ' }] },
    });
    assert.equal(res.statusCode, 400);
    assert.ok(res.body.errors.join(' ').length > 0);
    assert.equal(writes.length, 0);
  });

  await t.test('an entity with no name is rejected rather than stored blank', async () => {
    reset();
    const res = await call(ctrl.commitRoster, { body: { rows: [{ type: 'person', party: 'INC' }] } });
    assert.equal(res.statusCode, 400);
  });
});

test('roster_set is decided by the gate, never by the caller', async (t) => {
  await t.test('a passing gate sets it true', async () => {
    reset();
    const res = await call(ctrl.commitRoster, { body: { rows: CORE } });
    assert.equal(res.body.roster_set, true);
    assert.equal(tenantSet['onboarding.roster_set'], true);
    assert.ok(tenantSet['onboarding.roster_validated_at']);
  });

  await t.test('a failing gate blocks the write with 422', async () => {
    reset();
    // No primary target anywhere.
    const res = await call(ctrl.commitRoster, {
      body: { rows: [{ canonical: 'Indian National Congress', type: 'party', party: 'INC', aliases: ['INC'] }] },
    });
    assert.equal(res.statusCode, 422);
    assert.equal(res.body.gate.ok, false);
    assert.ok(res.body.gate.errors.some((e) => e.code === 'no_primary_target'));
    assert.equal(writes.length, 0, 'nothing may be written when the gate fails');
    assert.equal(tenantSet, null);
  });

  await t.test('force writes anyway but leaves roster_set FALSE', async () => {
    reset();
    const res = await call(ctrl.commitRoster, {
      body: {
        rows: [{ canonical: 'Indian National Congress', type: 'party', party: 'INC', aliases: ['INC'] }],
        force: true,
      },
    });
    assert.equal(res.statusCode, 200);
    assert.ok(writes.length > 0, 'force does write');
    assert.equal(tenantSet['onboarding.roster_set'], false,
      'but analysis stays off, because the roster is still broken');
  });

  await t.test('a previously-passing roster that now fails is switched OFF', async () => {
    reset();
    await call(ctrl.commitRoster, { body: { rows: CORE } });
    assert.equal(tenantSet['onboarding.roster_set'], true);

    // Replace with something invalid, forced.
    await call(ctrl.commitRoster, {
      body: {
        rows: [{ canonical: 'Indian National Congress', type: 'party', party: 'INC', aliases: ['INC'] }],
        mode: 'replace', force: true,
      },
    });
    assert.equal(tenantSet['onboarding.roster_set'], false,
      'it must be set false explicitly, not merely left alone');
  });
});

test('a camp change is dated, not silently overwritten', async () => {
  reset();
  await call(ctrl.commitRoster, { body: { rows: CORE } });

  // The same person, now in the opposition camp — a defection.
  const res = await call(ctrl.commitRoster, {
    body: {
      rows: [{ key: 'd-k-shivakumar', canonical: 'D. K. Shivakumar', type: 'person', party: 'BJP',
        role: 'Chief Minister', aliases: ['DKS'] }],
      force: true,
    },
  });

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.campChanges.length, 1);
  assert.deepEqual(
    { from: res.body.campChanges[0].from, to: res.body.campChanges[0].to },
    { from: 'ally', to: 'opposition' },
  );
  const row = stored.find((e) => e.key === 'd-k-shivakumar');
  assert.equal(row.alignment_previous, 'ally');
  assert.ok(row.alignment_changed_at, 'the flip must leave a trail — it rewrites every future verdict');
});

test('replace deactivates rather than deletes', async () => {
  reset();
  await call(ctrl.commitRoster, {
    body: { rows: [...CORE, { canonical: 'Old Ally', type: 'person', party: 'INC', aliases: ['Oldie'] }] },
  });
  assert.equal(stored.length, 3);

  const res = await call(ctrl.commitRoster, { body: { rows: CORE, mode: 'replace' } });
  assert.equal(res.body.deactivated, 1);
  const gone = stored.find((e) => e.key === 'old-ally');
  assert.ok(gone, 'the row still exists — stored verdicts reference its key');
  assert.equal(gone.active, false);
});

test('the engine cache is dropped after every write', async (t) => {
  await t.test('commit invalidates', async () => {
    reset();
    await call(ctrl.commitRoster, { body: { rows: CORE } });
    assert.deepEqual(invalidated, [TENANT.id],
      'without this, an edit takes up to the cache TTL to appear and reads as a no-op');
  });

  await t.test('commit syncs the candidates (the roster is their only source)', async () => {
    reset();
    const res = await call(ctrl.commitRoster, { body: { rows: CORE } });
    assert.deepEqual(synced, [TENANT.id]);
    assert.ok(res.body.candidates, 'the sync result is returned to the screen');
  });

  await t.test('a blocked commit does NOT invalidate', async () => {
    reset();
    await call(ctrl.commitRoster, { body: { rows: [{ canonical: 'X', type: 'party', party: 'INC' }] } });
    assert.deepEqual(invalidated, []);
  });
});

test('manual single-entity save', async (t) => {
  await t.test('adds one entity and derives its alignment', async () => {
    reset();
    await call(ctrl.commitRoster, { body: { rows: CORE } });
    const res = await call(ctrl.saveEntity, {
      body: { entity: { canonical: 'H. D. Kumaraswamy', type: 'person', party: 'JDS', role: 'MLA', aliases: ['HDK'] } },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.entity.alignment, 'opposition');
    assert.equal(res.body.entity.key, 'h-d-kumaraswamy');
  });

  await t.test('the :key param wins, so an edit cannot become an insert', async () => {
    reset();
    await call(ctrl.commitRoster, { body: { rows: CORE } });
    const before = stored.length;
    const res = await call(ctrl.saveEntity, {
      params: { key: 'd-k-shivakumar' },
      body: { entity: { key: 'something-else', canonical: 'D. K. Shivakumar', type: 'person',
        party: 'INC', role: 'Chief Minister', aliases: ['DKS'], is_primary_target: true } },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.entity.key, 'd-k-shivakumar');
    assert.equal(stored.length, before, 'no duplicate row was created');
  });

  await t.test('an entity that would break the roster is refused', async () => {
    reset();
    await call(ctrl.commitRoster, { body: { rows: CORE } });
    // A second primary target.
    const res = await call(ctrl.saveEntity, {
      body: { entity: { canonical: 'Siddaramaiah', type: 'person', party: 'INC',
        aliases: ['Siddu'], is_primary_target: true } },
    });
    assert.equal(res.statusCode, 422);
    assert.ok(res.body.gate.errors.some((e) => e.code === 'multiple_primary_targets'));
  });
});

test('deactivating the primary target is refused unless forced', async (t) => {
  await t.test('refused, with the reason', async () => {
    reset();
    await call(ctrl.commitRoster, { body: { rows: CORE } });
    const res = await call(ctrl.deactivateEntity, { params: { key: 'd-k-shivakumar' } });
    assert.equal(res.statusCode, 422);
    assert.ok(res.body.gate.errors.some((e) => e.code === 'no_primary_target'));
    const row = stored.find((e) => e.key === 'd-k-shivakumar');
    assert.notEqual(row.active, false, 'nothing was changed');
  });

  await t.test('forced, it goes through and roster_set drops to false', async () => {
    reset();
    await call(ctrl.commitRoster, { body: { rows: CORE } });
    const res = await call(ctrl.deactivateEntity, {
      params: { key: 'd-k-shivakumar' }, query: { force: 'true' },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.roster_set, false);
    assert.equal(stored.find((e) => e.key === 'd-k-shivakumar').active, false);
  });

  await t.test('an unknown key is a 404, not a silent success', async () => {
    reset();
    const res = await call(ctrl.deactivateEntity, { params: { key: 'nobody' } });
    assert.equal(res.statusCode, 404);
  });
});

test('a missing tenant is a 404 on every endpoint', async () => {
  const res = mkRes();
  const handlers = ['getRoster', 'previewRoster', 'commitRoster', 'saveEntity', 'deactivateEntity'];
  for (const h of handlers) {
    const r = mkRes();
    await ctrl[h]({ superAdminTenant: null, body: {}, params: {}, query: {} }, r);
    assert.equal(r.statusCode, 404, `${h} must 404 without a tenant`);
  }
  void res;
});

test('preview also re-checks rows the user edited in the browser', async (t) => {
  await t.test('edited rows are re-normalised and gated without writing', async () => {
    reset();
    await call(ctrl.commitRoster, { body: { rows: CORE } });
    writes = [];

    // What the editable table posts back: the user retyped a party.
    const edited = [{
      key: 'd-k-shivakumar', canonical: 'D. K. Shivakumar', type: 'person', party: 'JDS',
      role: 'Chief Minister', aliases: ['DKS'], is_primary_target: true,
    }];
    const res = await call(ctrl.previewRoster, { body: { rows: edited, mode: 'merge' } });

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.rows[0].alignment, 'opposition', 'alignment follows the edited party');
    assert.equal(res.body.existingCount, 2);
    assert.equal(writes.length, 0, 'a re-check must not write');
  });

  await t.test('its verdict is the one the commit will reach', async () => {
    reset();
    await call(ctrl.commitRoster, { body: { rows: CORE } });
    // Drop the primary-target flag — the gate should refuse, and then actually refuse.
    const broken = [{ key: 'd-k-shivakumar', canonical: 'D. K. Shivakumar', type: 'person',
      party: 'INC', role: 'Chief Minister', aliases: ['DKS'] }];

    const pre = await call(ctrl.previewRoster, { body: { rows: broken, mode: 'replace' } });
    assert.equal(pre.body.gate.ok, false);

    const commit = await call(ctrl.commitRoster, { body: { rows: broken, mode: 'replace' } });
    assert.equal(commit.statusCode, 422, 'preview must not be more permissive than commit');
    assert.deepEqual(
      commit.body.gate.errors.map((e) => e.code).sort(),
      pre.body.gate.errors.map((e) => e.code).sort(),
    );
  });

  await t.test('a row with an undeterminable camp is reported, not defaulted', async () => {
    reset();
    const res = await call(ctrl.previewRoster, {
      body: { rows: [{ canonical: 'Some Outfit', type: 'party', party: 'XYZ' }] },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.rows.length, 0);
    assert.equal(res.body.rejected.length, 1);
    assert.ok(res.body.rejected[0].errors.join(' ').includes('neither'));
  });

  await t.test('an empty rows array is a 400, not an empty pass', async () => {
    reset();
    const res = await call(ctrl.previewRoster, { body: { rows: [] } });
    assert.equal(res.statusCode, 400);
  });
});

test('camp lists are settable, and only the camp keys are written', async (t) => {
  await t.test('codes are upper-cased, de-duplicated and saved', async () => {
    reset();
    const res = await call(ctrl.saveCamps, {
      body: { ally_party_codes: ['inc', 'INC', ' ncp '], opposition_party_codes: 'bjp, jds' },
    });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.config.ally_party_codes, ['INC', 'NCP']);
    assert.deepEqual(res.body.config.opposition_party_codes, ['BJP', 'JDS']);
  });

  await t.test('it never writes a whole political_config object', async () => {
    reset();
    await call(ctrl.saveCamps, { body: { ally_party_codes: ['INC'], opposition_party_codes: ['BJP'] } });
    // The generic tenant-update endpoint REPLACES political_config, so a whole-object write
    // here would wipe politician_name / party_name / state / keywords / ai_context.
    assert.equal(tenantSet.political_config, undefined);
    assert.deepEqual(tenantSet['political_config.ally_party_codes'], ['INC']);
    assert.deepEqual(tenantSet['political_config.opposition_party_codes'], ['BJP']);
    assert.equal(tenantSet['political_config.client_in_power'], true);
  });

  await t.test('a code in both camps is refused', async () => {
    reset();
    const res = await call(ctrl.saveCamps, {
      body: { ally_party_codes: ['INC', 'BJP'], opposition_party_codes: ['BJP'] },
    });
    assert.equal(res.statusCode, 400);
    assert.ok(res.body.message.includes('BJP'));
    assert.equal(tenantSet, null, 'nothing was written');
  });

  await t.test('an empty ally list is refused — every row would be rejected', async () => {
    reset();
    const res = await call(ctrl.saveCamps, { body: { ally_party_codes: [], opposition_party_codes: ['BJP'] } });
    assert.equal(res.statusCode, 400);
    assert.equal(tenantSet, null);
  });

  await t.test('flipping the camps under a live roster reports the contradiction and fails closed', async () => {
    reset();
    await call(ctrl.commitRoster, { body: { rows: CORE } });
    assert.equal(tenantSet['onboarding.roster_set'], true);

    // INC is now the opposition. The stored rows still say alignment=ally.
    const res = await call(ctrl.saveCamps, {
      body: { ally_party_codes: ['BJP'], opposition_party_codes: ['INC'] },
    });

    assert.equal(res.statusCode, 200);
    assert.ok(res.body.contradictions.length > 0,
      'a silent re-derive would rewrite the meaning of every stored verdict');
    assert.equal(res.body.roster_set, false);
    assert.equal(tenantSet['onboarding.roster_set'], false, 'analysis must switch off');
  });

  await t.test('the engine cache is dropped, so the change takes effect at once', async () => {
    reset();
    await call(ctrl.saveCamps, { body: { ally_party_codes: ['INC'], opposition_party_codes: ['BJP'] } });
    assert.deepEqual(invalidated, [TENANT.id]);
  });

  await t.test('no tenant is a 404', async () => {
    const r = mkRes();
    await ctrl.saveCamps({ superAdminTenant: null, body: {}, params: {}, query: {} }, r);
    assert.equal(r.statusCode, 404);
  });
});

test('the add-entity form probes one row and gets back what the save would store', async (t) => {
  // The form shows key / camp / priority live by POSTing the in-progress row here. It reads
  // exactly two branches: rows[0] on success, rejected[0].errors on failure. Both are pinned
  // so the form can never show a camp the save does not store.
  await t.test('a resolvable row comes back with key, camp and priority', async () => {
    reset();
    const res = await call(ctrl.previewRoster, {
      body: { rows: [{ canonical: 'Siddaramaiah', type: 'person', party: 'INC', role: 'Chief Minister' }] },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.rejected.length, 0);
    const row = res.body.rows[0];
    assert.equal(row.key, 'siddaramaiah');
    assert.equal(row.alignment, 'ally');
    assert.ok(row.priority > 0, 'the role must produce a priority the form can show');
    assert.equal(writes.length, 0, 'probing must never write');
  });

  await t.test('an institution resolves to neutral with no party', async () => {
    reset();
    const res = await call(ctrl.previewRoster, {
      body: { rows: [{ canonical: 'Election Commission of India', type: 'institution' }] },
    });
    assert.equal(res.body.rows[0].alignment, 'neutral');
  });

  await t.test('an unresolvable row comes back in rejected, with the reason to display', async () => {
    reset();
    const res = await call(ctrl.previewRoster, {
      body: { rows: [{ canonical: 'Someone', type: 'person', party: 'ZZZ' }] },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.rows.length, 0, 'the form must show no camp rather than a wrong one');
    assert.equal(res.body.rejected.length, 1);
    assert.ok(res.body.rejected[0].errors.length > 0);
  });
})

test('every role the UI offers resolves to the priority it advertises', async (t) => {
  const { ROLE_OPTIONS } = require('../../src/services/stance/rosterImport');

  await t.test('each label lands on its stated rung', async () => {
    reset();
    for (const opt of ROLE_OPTIONS) {
      const res = await call(ctrl.previewRoster, {
        body: { rows: [{ canonical: `Test ${opt.label}`, type: 'person', party: 'INC', role: opt.label }] },
      });
      const row = res.body.rows[0];
      assert.ok(row, `"${opt.label}" was rejected outright`);
      assert.equal(row.priority, opt.priority,
        `"${opt.label}" advertises ${opt.priority} but resolves to ${row.priority} — a dropdown `
        + 'option the matcher does not recognise falls to OTHER and silently re-points which '
        + 'entity a post is scored on');
    }
  });

  await t.test('the narrower labels are not swallowed by the broader ones', async () => {
    // "Deputy Chief Minister" contains "Chief Minister"; "Union Minister" contains "Minister".
    const byLabel = Object.fromEntries(ROLE_OPTIONS.map((o) => [o.label, o.priority]));
    assert.ok(byLabel['Deputy Chief Minister'] < byLabel['Chief Minister']);
    assert.ok(byLabel['State President'] < byLabel['Party President']);
    assert.ok(byLabel.MLA < byLabel['Member of Parliament']);
  });

  await t.test('the roster endpoint serves the list', async () => {
    reset();
    const res = await call(ctrl.getRoster, {});
    assert.equal(res.statusCode, 200);
    assert.ok(Array.isArray(res.body.role_options) && res.body.role_options.length > 0);
    assert.ok(res.body.role_options.every((o) => o.label && Number.isFinite(o.priority)));
  });
})

test('the roster screen is offered the same seats booth rolls use', async (t) => {
  await t.test('the endpoint serves both AC and PC lists', async () => {
    reset();
    const res = await call(ctrl.getRoster, {});
    assert.equal(res.statusCode, 200);
    assert.ok(res.body.constituencies, 'the form cannot offer a dropdown without this');
    assert.ok(Array.isArray(res.body.constituencies.acs));
    assert.ok(Array.isArray(res.body.constituencies.pcs));
  });

  await t.test('unavailable map data degrades to empty lists, not a broken screen', async () => {
    // The stubbed Tenant model cannot satisfy resolveTenantSeats, which is exactly the
    // production case of a tenant with no state configured yet.
    reset();
    const res = await call(ctrl.getRoster, {});
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.constituencies.acs, []);
    assert.ok(Array.isArray(res.body.entities), 'the rest of the roster still loads');
  });

  await t.test('a constituency is free text, so an unlisted seat still saves', async () => {
    reset();
    const res = await call(ctrl.previewRoster, {
      body: { rows: [{ canonical: 'Someone', type: 'person', party: 'INC', constituency: 'Not In Any List' }] },
    });
    assert.equal(res.body.rows[0].constituency, 'Not In Any List');
  });
})
