/**
 * The stance roster is the single source of leaders. Candidates (the rows on Overview's
 * "Statewide MLA Sentiment", the MLA pages, booth data) are derived from it here:
 * every active person holding an assembly seat becomes one Candidate, matched by
 * roster key, else by seat. Runs after every roster write.
 *
 * Only roster-owned fields are written (name, party, position, aliases, seat, active).
 * Photos, monitoring, voter and booth data on a Candidate are never touched. A seat
 * holder removed from the roster is deactivated, not deleted, so that data survives.
 */
const Tenant = require('../models/Tenant');
const PoliticalEntity = require('../models/PoliticalEntity');
const Candidate = require('../models/Candidate');
const { seatKindOf, SEAT_MLA } = require('./seatProvisioningService');
const { buildConstituency } = require('../controllers/candidateController');

// "Former minister; MLA" is an MLA today: only current offices decide the position.
const currentRole = (role) => String(role || '').replace(/(former|ex-)[^;,]*/gi, '');

const positionOf = (entity) => {
  const role = currentRole(entity.role);
  if (/chief\s*minister/i.test(role) && !/deputy/i.test(role)) return 'cm';
  if (/minister/i.test(role)) return 'minister';
  return 'mla';
};

/**
 * Pure: the Candidates the roster implies. One per seat; when two people claim a seat the
 * higher-priority one wins and the other is reported, never silently dropped.
 */
const planFromRoster = (entities) => {
  const bySeat = new Map();
  const conflicts = [];
  for (const e of entities) {
    if (e.type !== 'person' || e.active === false || !e.constituency) continue;
    if (seatKindOf(e) !== SEAT_MLA) continue; // MPs hold a PC, not an assembly seat
    const position = positionOf(e);
    const seatKey = position === 'cm' ? '__cm__' : e.constituency;
    const prev = bySeat.get(seatKey);
    if (prev) {
      const [keep, drop] = (e.priority || 0) > (prev.priority || 0) ? [e, prev] : [prev, e];
      conflicts.push(`${e.constituency}: ${keep.key} kept, ${drop.key} not made a candidate`);
      if (keep === prev) continue;
    }
    bySeat.set(seatKey, { ...e, position });
  }
  const plan = [...bySeat.values()].map((e) => ({
    roster_key: e.key,
    name: e.canonical,
    party_name: String(e.party || '').toUpperCase(),
    position: e.position,
    aliases: [...new Set([e.canonical, ...(e.aliases || [])])],
    level: e.position === 'cm' ? 'state' : 'ac',
    seat: e.constituency,
  }));
  return { plan, conflicts };
};

const sameList = (a = [], b = []) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Bring this tenant's Candidates in line with its roster. Must run inside the tenant's
 * context (runWithTenant / the super-admin route param), like every tenant model call.
 */
const syncCandidatesFromRoster = async (tenantId) => {
  const tenant = await Tenant.findOne({ id: tenantId })
    .select('type location_config.state_slug state_config.state_slug').lean();
  if (!tenant || tenant.type !== 'state') return { skipped: 'not a state tenant' };
  const slug = tenant.location_config?.state_slug || tenant.state_config?.state_slug;
  if (!slug) return { skipped: 'tenant has no state slug' };

  const entities = await PoliticalEntity.find(
    { tenant_id: tenantId, type: 'person' },
    { key: 1, canonical: 1, type: 1, party: 1, role: 1, constituency: 1, scope: 1, aliases: 1, priority: 1, active: 1 },
  ).lean();
  const { plan, conflicts } = planFromRoster(entities);

  const existing = await Candidate.find(
    { tenant_id: tenantId },
    { id: 1, roster_key: 1, name: 1, party_name: 1, position: 1, aliases: 1, is_active: 1,
      'constituency.constituency_level': 1, 'constituency.selected_constituency': 1, 'constituency.home_constituency': 1 },
  ).lean();
  const byRosterKey = new Map(existing.filter((c) => c.roster_key).map((c) => [c.roster_key, c]));
  const seatOf = (c) => (c.constituency?.constituency_level === 'state' ? '__cm__' : c.constituency?.selected_constituency);
  const bySeat = new Map(existing.filter((c) => !c.roster_key).map((c) => [seatOf(c), c]));

  const ops = [];
  const inserts = [];
  const skipped = [];
  const planned = new Set();

  for (const p of plan) {
    planned.add(p.roster_key);
    const cur = byRosterKey.get(p.roster_key) || bySeat.get(p.level === 'state' ? '__cm__' : p.seat);
    const seatChanged = !cur
      || cur.constituency?.constituency_level !== p.level
      || (p.level === 'state' ? cur.constituency?.home_constituency !== p.seat : cur.constituency?.selected_constituency !== p.seat);
    const doc = seatChanged ? buildConstituency(slug, p.level, p.seat, p.seat) : null;
    if (seatChanged && !doc) { skipped.push(`${p.roster_key}: seat "${p.seat}" not in the ${slug} map`); continue; }

    const fields = { roster_key: p.roster_key, name: p.name, party_name: p.party_name, position: p.position, aliases: p.aliases, is_active: true };
    if (!cur) {
      inserts.push({ ...fields, tenant_id: tenantId, result: 'won', constituency: doc, created_by: 'roster-sync' });
      continue;
    }
    const unchanged = !seatChanged && cur.roster_key === p.roster_key && cur.name === p.name
      && cur.party_name === p.party_name && cur.position === p.position && cur.is_active !== false
      && sameList(cur.aliases, p.aliases);
    if (unchanged) continue;
    ops.push({ updateOne: { filter: { id: cur.id }, update: { $set: { ...fields, ...(doc ? { constituency: doc } : {}), updated_at: new Date() } } } });
  }

  // Seat holders that left the roster: deactivate, keep their data.
  for (const c of existing) {
    if (c.roster_key && !planned.has(c.roster_key) && c.is_active !== false) {
      ops.push({ updateOne: { filter: { id: c.id }, update: { $set: { is_active: false, updated_at: new Date() } } } });
    }
  }

  if (inserts.length) await Candidate.insertMany(inserts, { ordered: false });
  if (ops.length) await Candidate.bulkWrite(ops, { ordered: false });

  const deactivated = ops.filter((o) => o.updateOne.update.$set.is_active === false).length;
  return { created: inserts.length, updated: ops.length - deactivated, deactivated, skipped, conflicts };
};

module.exports = { syncCandidatesFromRoster, planFromRoster, positionOf };
