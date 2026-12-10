/**
 * seatProvisioningService — turn a roster seat into a scoped login.
 *
 * "Provision an MLA or MP login in one click" (tracker T2.8). The one click is the
 * point: an admin creating a constituency login by hand has to get the full name,
 * the seat spelling, the role and five scope toggles all right, and the one that
 * matters — `allowed_constituencies` — has to be spelled exactly as the location
 * tagger writes it or the new user sees nothing and nobody can tell why.
 *
 * So the seat is not typed, it is CHOSEN from the tenant's own roster, and the
 * scope is derived from the chosen row.
 *
 * ── WHERE THE SEAT NAME COMES FROM ──────────────────────────────────────────
 * `PoliticalEntity.constituency` for an MLA. That is the same vocabulary as
 * `location_config.assembly_segments` and therefore the same as
 * `detected_location.constituency`, which is what `allowed_constituencies` is
 * matched against. Deriving it from the roster is what makes the scope correct
 * by construction rather than by the admin's spelling.
 *
 * An MP seat has no single AC — a parliamentary seat is several of them — and the
 * Lok Sabha tier that would map one to the other is decision D4, still open. So
 * an MP login takes the ACs the admin picks, validated against the tenant's own
 * geography. No PC→AC mapping is invented here.
 *
 * ── TENANT RULE ─────────────────────────────────────────────────────────────
 * Every read and write is scoped with `withTenant(req)`, which fails closed. The
 * roster is per-tenant data: the same person can be an ally in one tenant and the
 * opposition in the next, so a seat list assembled without the tenant filter
 * would offer one tenant's leaders as another tenant's logins.
 *
 * ── WHAT THIS DELIBERATELY DOES NOT NARROW ──────────────────────────────────
 * Only the constituency scope is set. Profiles, keywords, candidates and widgets
 * are left open, because `User`'s scope fields all default to "everything" on
 * purpose: turning a scope on must never be the thing that silently takes data
 * away. A provisioned user who should also be narrowed to certain profiles gets
 * that from Access Management, deliberately, by a human.
 */

const crypto = require('crypto');
const PoliticalEntity = require('../models/PoliticalEntity');
const User = require('../models/User');
const { withTenant } = require('../utils/tenantFilter');
const roleService = require('../services/roleService');
const { resolveTenantGeo } = require('./tenantGeoService');

/** Seat kinds a login can be provisioned for. */
const SEAT_MLA = 'mla';
const SEAT_MP = 'mp';

/**
 * Does this roster row's role read as a parliamentary seat?
 *
 * `role` is free text — it is a human's description ('MLA', 'Member of Parliament',
 * 'MP, Vijayawada', 'Sitting MLA'), not an enum — so this matches on word
 * boundaries rather than equality. `scope: 'national'` is accepted as a second
 * signal because a roster imported from election results sets that.
 */
const seatKindOf = (entity) => {
  const role = String(entity?.role || '').toLowerCase();
  if (/\bmp\b/.test(role) || /member\s+of\s+parliament/.test(role) || /\blok\s*sabha\b/.test(role)) {
    return SEAT_MP;
  }
  if (/\bmla\b/.test(role) || /legislative\s+assembly/.test(role)) return SEAT_MLA;
  // No usable role text: a row carrying an AC is an assembly seat, otherwise
  // treat a national-scope row as parliamentary. Anything else is neither.
  if (entity?.constituency) return SEAT_MLA;
  if (entity?.scope === 'national') return SEAT_MP;
  return null;
};

/**
 * Seats on this tenant's roster that a login could be provisioned for.
 *
 * Only `type: 'person'` and `active: true` rows: a party or a scheme cannot hold a
 * login, and a deactivated row is history. Each seat reports whether a login
 * already exists, so the UI can show it as taken rather than letting an admin
 * create a second account for the same person and then wonder which one works.
 */
const listProvisionableSeats = async (req) => {
  const [entities, users] = await Promise.all([
    PoliticalEntity.find(
      { ...withTenant(req), type: 'person', active: true },
      { key: 1, canonical: 1, role: 1, party: 1, constituency: 1, district: 1, scope: 1, alignment: 1, derived: 1 },
    ).sort({ canonical: 1 }).lean(),
    User.find(withTenant(req), { id: 1, email: 1, full_name: 1, provisioned_from_entity_key: 1 }).lean(),
  ]);

  const takenByKey = new Map();
  for (const u of users) {
    if (u.provisioned_from_entity_key) takenByKey.set(u.provisioned_from_entity_key, u);
  }

  const seats = [];
  for (const e of entities) {
    const kind = seatKindOf(e);
    if (!kind) continue;
    const existing = takenByKey.get(e.key) || null;
    seats.push({
      entity_key: e.key,
      label: e.canonical,
      seat_kind: kind,
      role: e.role || null,
      party: e.party || null,
      constituency: e.constituency || null,
      district: e.district || null,
      alignment: e.alignment,
      // A row generated from election results has not been checked by anyone.
      // The UI shows those differently; provisioning is still allowed.
      derived: !!e.derived,
      group: e.district || (kind === SEAT_MP ? 'Parliamentary seats' : 'Unassigned district'),
      existing_login: existing
        ? { id: existing.id, email: existing.email, full_name: existing.full_name }
        : null,
    });
  }
  return seats;
};

/**
 * A password nobody has to invent.
 *
 * base64url of 18 random bytes — 144 bits, no ambiguous-character substitution
 * that would weaken it, and nothing derived from the person's name or seat. It is
 * returned to the caller EXACTLY ONCE, in the provisioning response, and is never
 * logged: `logHistory` records that a login was created, not what its password is.
 */
const generatePassword = () => crypto.randomBytes(18).toString('base64url');

/**
 * Work out the data scope for a seat.
 *
 * Returns `{ scope }` on success or `{ error }` with a message fit to show an
 * admin. Validation lives here rather than in the controller so the rules are
 * testable without a request.
 */
const resolveSeatScope = async ({ tenantId, entity, seatKind, requestedConstituencies = [] }) => {
  const geo = await resolveTenantGeo(tenantId);
  const known = new Set((geo.constituencies || []).map((c) => c.name));

  if (seatKind === SEAT_MLA) {
    const seat = entity.constituency;
    if (!seat) {
      return {
        error: `${entity.canonical} has no constituency on the roster, so there is no seat to scope a login to. `
          + 'Set the constituency on the roster entry first, or provision this login as an MP and pick its seats.',
      };
    }
    /**
     * A seat the tenant's geography does not know is REFUSED, not silently
     * accepted. `allowed_constituencies` is matched against
     * detected_location.constituency, so an unknown spelling produces a login
     * that can see nothing — and that failure is invisible: the user logs in
     * fine and every screen is simply empty.
     */
    if (known.size && !known.has(seat)) {
      return {
        error: `The roster spells this seat "${seat}", which is not in this tenant's configured geography. `
          + 'A login scoped to a seat the location tagger never writes would see nothing at all. '
          + 'Fix the spelling on the roster entry or in location_config so the two agree.',
      };
    }
    return { scope: { allow_all_constituencies: false, allowed_constituencies: [seat] } };
  }

  // MP: the admin picks the ACs. No PC→AC mapping is invented (decision D4).
  const picked = [...new Set((requestedConstituencies || []).map((c) => String(c || '').trim()).filter(Boolean))];
  if (!picked.length) {
    return {
      error: 'An MP login covers several assembly segments, and the parliamentary-to-assembly mapping is not '
        + 'configured in this product. Pick the assembly segments this login should cover.',
    };
  }
  if (known.size) {
    const unknown = picked.filter((c) => !known.has(c));
    if (unknown.length) {
      return {
        error: `These seats are not in this tenant's configured geography: ${unknown.join(', ')}. `
          + 'A login scoped to a seat the location tagger never writes would see nothing at all.',
      };
    }
  }
  return { scope: { allow_all_constituencies: false, allowed_constituencies: picked } };
};

/**
 * May this role be given to a provisioned seat login?
 *
 * An admin-based role may NOT. The whole purpose of a seat login is that it is
 * scoped to a seat, and `clearScopeIfAdmin` wipes every scope on an admin — so
 * provisioning an admin would hand back a cheerful "login created, scoped to
 * Pulivendula" for an account that can actually see the entire tenant. Refusing
 * is the only honest answer; an admin account is created from the normal form,
 * where nobody is told it is scoped.
 */
const assertNonAdminRole = async (tenantId, role) => {
  if (await roleService.isAdminRole(tenantId, role)) {
    return 'A seat login cannot hold an administrator role: an administrator sees the whole tenant, '
      + 'so the seat scope would be discarded. Create the account from the normal user form instead.';
  }
  return null;
};

module.exports = {
  SEAT_MLA,
  SEAT_MP,
  seatKindOf,
  listProvisionableSeats,
  generatePassword,
  resolveSeatScope,
  assertNonAdminRole,
};
