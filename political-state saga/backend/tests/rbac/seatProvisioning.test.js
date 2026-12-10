/**
 * seatProvisioning.test.js — a provisioned seat login is scoped, and honestly scoped.
 *
 * WHY THIS EXISTS
 * ───────────────
 * Every failure mode of this feature is SILENT. That is the whole reason it is worth
 * tests at all:
 *
 *   · A seat name the location tagger never writes produces a login that signs in
 *     perfectly and sees an empty product. Nobody can tell that from "no data yet".
 *   · An admin-role seat login reports "scoped to Pulivendula" and can in fact read the
 *     whole tenant, because clearScopeIfAdmin wipes the scope after it is set.
 *   · A second click produces a second account for the same person, and no screen says
 *     which of the two is the live one.
 *
 * None of those throw. Section D additionally pins the WIRING, because a provisioning
 * endpoint nobody routed is dead code that reads as a delivered feature.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'src');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');
const stub = (rel, exports) => {
  const p = path.join(SRC, ...rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};

/* ── stubs ──────────────────────────────────────────────────────────────────────────
 * The service's dependencies are the two models, roleService and tenantGeoService.
 * Each is replaced so the rules can be exercised with no DB and no request.
 */

let ENTITIES = [];
let USERS = [];
let GEO = { constituencies: [], stateName: 'Andhra Pradesh', constituencyLevel: 'assembly' };
let ADMIN_ROLES = new Set(['admin']);

const lean = (rows) => ({ lean: async () => rows, sort: () => ({ lean: async () => rows }) });

stub(['models', 'PoliticalEntity.js'], {
  find: (filter) => {
    // Honour the filter the service actually sends, so a test can prove the
    // tenant/type/active narrowing is really applied rather than assumed.
    const rows = ENTITIES.filter((e) => (
      (filter.tenant_id === undefined || e.tenant_id === filter.tenant_id)
      && (filter.type === undefined || e.type === filter.type)
      && (filter.active === undefined || e.active === filter.active)
    ));
    return lean(rows);
  },
});

stub(['models', 'User.js'], {
  find: (filter) => lean(USERS.filter((u) => filter.tenant_id === undefined || u.tenant_id === filter.tenant_id)),
});

stub(['services', 'roleService.js'], {
  isAdminRole: async (_tenantId, slug) => ADMIN_ROLES.has(slug),
  OFFICER: 'level-1',
  ADMIN: 'admin',
});

stub(['services', 'tenantGeoService.js'], { resolveTenantGeo: async () => GEO });

const svc = require('../../src/services/seatProvisioningService');

const req = (tenantId = 't1') => ({ tenantId, user: { id: 'admin-1' } });
/** Mirrors utils/tenantFilter.withTenant, which the service uses for real. */
const reset = () => {
  ENTITIES = [];
  USERS = [];
  GEO = { constituencies: [], stateName: 'Andhra Pradesh', constituencyLevel: 'assembly' };
  ADMIN_ROLES = new Set(['admin']);
};

/* ════════════════════════════════════════════════════════════════════════════════════
   A · seat classification: which roster rows can hold a login at all
   ══════════════════════════════════════════════════════════════════════════════════ */

test('A. seatKindOf reads a free-text role without demanding an enum', async (t) => {
  await t.test('A1 the plain forms', () => {
    assert.equal(svc.seatKindOf({ role: 'MLA' }), 'mla');
    assert.equal(svc.seatKindOf({ role: 'MP' }), 'mp');
    assert.equal(svc.seatKindOf({ role: 'mla' }), 'mla');
  });

  await t.test('A2 the written-out and decorated forms a human actually types', () => {
    assert.equal(svc.seatKindOf({ role: 'Member of Parliament' }), 'mp');
    assert.equal(svc.seatKindOf({ role: 'Sitting MLA, Pulivendula' }), 'mla');
    assert.equal(svc.seatKindOf({ role: 'MP (Lok Sabha)' }), 'mp');
    assert.equal(svc.seatKindOf({ role: 'Member of Legislative Assembly' }), 'mla');
  });

  await t.test('A3 a word boundary, so a role is not matched inside another word', () => {
    // The bug this avoids: /mp/ matches "Campaign Manager" and "Employment
    // Minister", handing a login a parliamentary scope it never had.
    assert.equal(svc.seatKindOf({ role: 'Campaign Manager' }), null);
    assert.equal(svc.seatKindOf({ role: 'Employment Minister' }), null);
    assert.equal(svc.seatKindOf({ role: 'Party President' }), null);
  });

  await t.test('A4 a row with no role text falls back to what it does carry', () => {
    assert.equal(svc.seatKindOf({ role: null, constituency: 'Tirupati' }), 'mla');
    assert.equal(svc.seatKindOf({ role: '', scope: 'national' }), 'mp');
    assert.equal(svc.seatKindOf({ role: null }), null);
    assert.equal(svc.seatKindOf({}), null);
    assert.equal(svc.seatKindOf(null), null);
  });

  await t.test('A5 role text wins over a constituency', () => {
    // An MP row may still record a home AC. It must not become an MLA seat,
    // because an MP login covers several segments, not that one.
    assert.equal(svc.seatKindOf({ role: 'MP', constituency: 'Rajampet' }), 'mp');
  });
});

/* ════════════════════════════════════════════════════════════════════════════════════
   B · the seat list is per tenant and tells the truth about what is taken
   ══════════════════════════════════════════════════════════════════════════════════ */

test('B. listProvisionableSeats', async (t) => {
  await t.test('B1 only persons, only active, only seat-holders', async () => {
    reset();
    ENTITIES = [
      { tenant_id: 't1', key: 'a', canonical: 'A', type: 'person', active: true, role: 'MLA', constituency: 'Seat A' },
      { tenant_id: 't1', key: 'b', canonical: 'YSRCP', type: 'party', active: true, role: 'MLA' },
      { tenant_id: 't1', key: 'c', canonical: 'C', type: 'person', active: false, role: 'MLA' },
      { tenant_id: 't1', key: 'd', canonical: 'D', type: 'person', active: true, role: 'Spokesperson' },
    ];
    const seats = await svc.listProvisionableSeats(req());
    assert.deepEqual(seats.map((s) => s.entity_key), ['a'],
      'a party, an inactive row and a non-seat role are all excluded');
  });

  await t.test('B2 CROSS-TENANT: another tenant\'s roster is never offered', async () => {
    reset();
    ENTITIES = [
      { tenant_id: 't1', key: 'ours', canonical: 'Ours', type: 'person', active: true, role: 'MLA', constituency: 'S1' },
      { tenant_id: 't2', key: 'theirs', canonical: 'Theirs', type: 'person', active: true, role: 'MLA', constituency: 'S2' },
    ];
    const seats = await svc.listProvisionableSeats(req('t1'));
    assert.deepEqual(seats.map((s) => s.entity_key), ['ours']);
    // The same person is an ally in one tenant and the opposition in the next, so
    // offering another tenant's roster is not a cosmetic leak.
    assert.ok(!seats.some((s) => s.entity_key === 'theirs'));
  });

  await t.test('B3 an existing login is reported, so a second one is not created by accident', async () => {
    reset();
    ENTITIES = [{ tenant_id: 't1', key: 'a', canonical: 'A', type: 'person', active: true, role: 'MLA', constituency: 'S1' }];
    USERS = [{ tenant_id: 't1', id: 'u1', email: 'a@x.com', full_name: 'A', provisioned_from_entity_key: 'a' }];
    const [seat] = await svc.listProvisionableSeats(req());
    assert.equal(seat.existing_login.email, 'a@x.com');
  });

  await t.test('B4 a hand-made account is not mistaken for a provisioned one', async () => {
    reset();
    ENTITIES = [{ tenant_id: 't1', key: 'a', canonical: 'A', type: 'person', active: true, role: 'MLA', constituency: 'S1' }];
    USERS = [{ tenant_id: 't1', id: 'u1', email: 'a@x.com', provisioned_from_entity_key: null }];
    const [seat] = await svc.listProvisionableSeats(req());
    assert.equal(seat.existing_login, null,
      'only provisioned_from_entity_key marks a seat as taken');
  });

  await t.test('B5 an unchecked roster row is flagged rather than silently trusted', async () => {
    reset();
    ENTITIES = [{ tenant_id: 't1', key: 'a', canonical: 'A', type: 'person', active: true, role: 'MLA', constituency: 'S1', derived: true }];
    const [seat] = await svc.listProvisionableSeats(req());
    assert.equal(seat.derived, true);
  });
});

/* ════════════════════════════════════════════════════════════════════════════════════
   C · the scope. Every case here fails silently in production if it regresses.
   ══════════════════════════════════════════════════════════════════════════════════ */

test('C. resolveSeatScope', async (t) => {
  const MLA = { canonical: 'Jagan', constituency: 'Pulivendula' };

  await t.test('C1 an MLA is scoped to its own seat, taken from the roster', async () => {
    reset();
    GEO.constituencies = [{ name: 'Pulivendula', district: 'YSR' }];
    const out = await svc.resolveSeatScope({ tenantId: 't1', entity: MLA, seatKind: 'mla' });
    assert.deepEqual(out.scope, { allow_all_constituencies: false, allowed_constituencies: ['Pulivendula'] });
  });

  await t.test('C2 a seat the geography does not know is REFUSED, not accepted', async () => {
    reset();
    GEO.constituencies = [{ name: 'Pulivendula', district: 'YSR' }];
    const out = await svc.resolveSeatScope({
      tenantId: 't1', entity: { canonical: 'X', constituency: 'Pulivendhula' }, seatKind: 'mla',
    });
    // Accepting it would create a login that signs in and sees nothing at all —
    // indistinguishable from "the monitors have not run yet".
    assert.ok(!out.scope, 'no scope is returned');
    assert.match(out.error, /not in this tenant's configured geography/);
    assert.match(out.error, /would see nothing/);
  });

  await t.test('C3 with no geography configured the seat is accepted as spelled', async () => {
    reset();
    GEO.constituencies = [];
    const out = await svc.resolveSeatScope({ tenantId: 't1', entity: MLA, seatKind: 'mla' });
    // Nothing to check against. Refusing here would block provisioning entirely
    // for a tenant mid-onboarding, which is worse than an unverified spelling.
    assert.deepEqual(out.scope.allowed_constituencies, ['Pulivendula']);
  });

  await t.test('C4 an MLA row with no constituency is refused with a fixable message', async () => {
    reset();
    const out = await svc.resolveSeatScope({ tenantId: 't1', entity: { canonical: 'X' }, seatKind: 'mla' });
    assert.ok(!out.scope);
    assert.match(out.error, /no constituency on the roster/);
  });

  await t.test('C5 an MP needs picked segments — none are invented', async () => {
    reset();
    GEO.constituencies = [{ name: 'S1' }, { name: 'S2' }];
    const empty = await svc.resolveSeatScope({ tenantId: 't1', entity: { canonical: 'MP' }, seatKind: 'mp' });
    assert.ok(!empty.scope);
    assert.match(empty.error, /Pick the assembly segments/);

    const picked = await svc.resolveSeatScope({
      tenantId: 't1', entity: { canonical: 'MP' }, seatKind: 'mp', requestedConstituencies: ['S1', 'S2'],
    });
    assert.deepEqual(picked.scope.allowed_constituencies, ['S1', 'S2']);
  });

  await t.test('C6 an MP\'s picked segments are validated too', async () => {
    reset();
    GEO.constituencies = [{ name: 'S1' }];
    const out = await svc.resolveSeatScope({
      tenantId: 't1', entity: { canonical: 'MP' }, seatKind: 'mp', requestedConstituencies: ['S1', 'Nowhere'],
    });
    assert.ok(!out.scope);
    assert.match(out.error, /Nowhere/);
  });

  await t.test('C7 duplicates and blanks in the picked list are cleaned, not stored', async () => {
    reset();
    GEO.constituencies = [{ name: 'S1' }, { name: 'S2' }];
    const out = await svc.resolveSeatScope({
      tenantId: 't1', entity: { canonical: 'MP' }, seatKind: 'mp',
      requestedConstituencies: ['S1', 'S1', ' S2 ', '', null],
    });
    assert.deepEqual(out.scope.allowed_constituencies, ['S1', 'S2']);
  });

  await t.test('C8 the scope narrows ONLY constituencies', async () => {
    reset();
    GEO.constituencies = [{ name: 'Pulivendula' }];
    const out = await svc.resolveSeatScope({ tenantId: 't1', entity: MLA, seatKind: 'mla' });
    // User's other scopes default to "everything" deliberately: turning a scope on
    // must never be what silently takes data away. Provisioning must not quietly
    // narrow profiles, keywords, candidates or widgets as a side effect.
    assert.deepEqual(Object.keys(out.scope).sort(), ['allow_all_constituencies', 'allowed_constituencies']);
  });
});

/* ════════════════════════════════════════════════════════════════════════════════════
   D · an admin seat login is a lie, so it is refused
   ══════════════════════════════════════════════════════════════════════════════════ */

test('D. assertNonAdminRole', async (t) => {
  await t.test('D1 an admin role is refused', async () => {
    reset();
    const err = await svc.assertNonAdminRole('t1', 'admin');
    assert.match(err, /cannot hold an administrator role/);
  });

  await t.test('D2 a tenant\'s OWN admin-based role is refused too', async () => {
    reset();
    // The guard asks roleService, not `slug === 'admin'`: a tenant may name its
    // admin-based role anything, and comparing literals would wave it through.
    ADMIN_ROLES = new Set(['admin', 'state-head']);
    assert.ok(await svc.assertNonAdminRole('t1', 'state-head'));
  });

  await t.test('D3 an officer role passes', async () => {
    reset();
    assert.equal(await svc.assertNonAdminRole('t1', 'level-1'), null);
  });
});

/* ════════════════════════════════════════════════════════════════════════════════════
   E · the generated password
   ══════════════════════════════════════════════════════════════════════════════════ */

test('E. generatePassword', async (t) => {
  await t.test('E1 long, random and distinct every call', () => {
    const seen = new Set();
    for (let i = 0; i < 200; i += 1) {
      const p = svc.generatePassword();
      assert.ok(p.length >= 20, `too short: ${p.length}`);
      seen.add(p);
    }
    assert.equal(seen.size, 200, 'no repeats across 200 calls');
  });

  await t.test('E2 url-safe, so copying it out of the UI cannot mangle it', () => {
    assert.match(svc.generatePassword(), /^[A-Za-z0-9_-]+$/);
  });

  await t.test('E3 nothing in it derives from a name or a seat', () => {
    // A password containing the seat name would be guessable from the roster,
    // which is public information.
    const p = svc.generatePassword().toLowerCase();
    for (const word of ['jagan', 'pulivendula', 'ysrcp', 'saga', 'mla']) {
      assert.ok(!p.includes(word), `password leaked "${word}"`);
    }
  });
});

/* ════════════════════════════════════════════════════════════════════════════════════
   F · wiring. An unrouted endpoint is dead code that reads as a shipped feature.
   ══════════════════════════════════════════════════════════════════════════════════ */

test('F. the endpoints are wired and guarded', async (t) => {
  const routes = read('routes/rbacRoutes.js');
  const ctrl = read('controllers/rbacController.js');

  await t.test('F1 both handlers are exported and routed', () => {
    assert.match(ctrl, /^\s*getProvisionableSeats,$/m);
    assert.match(ctrl, /^\s*provisionSeatLogin,$/m);
    assert.match(routes, /router\.get\('\/provisionable-seats'/);
    assert.match(routes, /router\.post\('\/users\/provision'/);
  });

  await t.test('F2 the controller IMPORTS the service', () => {
    // Pinned as an import, not just a call: a call to an unimported name passes
    // `node --check` and loads fine, then throws a ReferenceError the first time
    // an admin clicks Provision — in production, not in CI.
    assert.match(ctrl, /require\('\.\.\/services\/seatProvisioningService'\)/);
  });

  await t.test('F3 both routes carry the SAME guard chain as every other user route', () => {
    for (const line of routes.split('\n')) {
      if (!/provisionable-seats|users\/provision/.test(line)) continue;
      assert.match(line, /authorize\('admin'\)/, `missing authorize: ${line.trim()}`);
      assert.match(line, /loadUserPermissions/, `missing loadUserPermissions: ${line.trim()}`);
      assert.match(line, /requireAnyPageAccess\(\['\/access-management'\]\)/,
        `missing page guard: ${line.trim()}`);
    }
  });

  await t.test('F4 provisioning is bound to the CALLER\'S tenant, never a body tenant_id', () => {
    const fn = ctrl.slice(ctrl.indexOf('const provisionSeatLogin'), ctrl.indexOf('// Shared guard for activate'));
    assert.match(fn, /tenant_id: req\.tenantId/);
    assert.ok(!/tenant_id:\s*(req\.body|body)/.test(fn), 'a body tenant_id must never be honoured');
    assert.match(fn, /withTenant\(req\)/, 'the roster lookup must be tenant-scoped');
  });

  await t.test('F5 the generated password never reaches the history log', () => {
    const fn = ctrl.slice(ctrl.indexOf('const provisionSeatLogin'), ctrl.indexOf('// Shared guard for activate'));
    const hist = fn.slice(fn.indexOf('logHistory'), fn.indexOf('res.status(201)'));
    assert.ok(!/password/i.test(hist),
      'history is readable by every admin — a password in `changes` would be stored in the clear');
  });

  await t.test('F6 a duplicate provision is refused rather than creating a second account', () => {
    const fn = ctrl.slice(ctrl.indexOf('const provisionSeatLogin'), ctrl.indexOf('// Shared guard for activate'));
    assert.match(fn, /provisioned_from_entity_key: entity\.key/);
    assert.match(fn, /409/, 'a seat that already has a login must conflict, not silently duplicate');
  });

  await t.test('F7 the new user gets their ROLE\'S default pages, not a bespoke set', () => {
    const fn = ctrl.slice(ctrl.indexOf('const provisionSeatLogin'), ctrl.indexOf('// Shared guard for activate'));
    assert.match(fn, /applyRoleDefaultPermissions\(req, user\)/,
      'a second notion of "what a constituency user may open" would drift from the role');
  });

  await t.test('F8 the model records which seat a login came from', () => {
    assert.match(read('models/User.js'), /provisioned_from_entity_key/);
  });
});
