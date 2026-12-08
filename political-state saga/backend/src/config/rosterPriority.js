/**
 * rosterPriority.js — the priority ladder for a tenant's political roster.
 *
 * Decides which entity is treated as THE target when one post names several: a post
 * attacking "the CM and the local MLA" is scored on the CM. Ported from the clone's
 * PRIORITY enum in config/politicalEntities.js, as numbers rather than symbols so a tenant
 * can slot a leader between rungs without a code change.
 *
 * WHY THIS IS NOT ON THE MODEL
 * ────────────────────────────
 * models/PoliticalEntity.js exports a tenantModel PROXY. Assigning `module.exports.X = …`
 * to that proxy invokes its `set` trap, which resolves the model against the tenant
 * currently in AsyncLocalStorage — and a model file is required at startup, outside any
 * tenant context, so in per-tenant mode (the live mode) that assignment THROWS:
 *
 *   [tenantModel] "PoliticalEntity" was used outside a tenant context.
 *
 * Constants that travel with a tenant-scoped model therefore live in their own module.
 * models/Tenant.js can attach OWNED_TYPES to its export only because Tenant is a plain
 * mongoose model in the platform database, not a proxy.
 */

const PRIORITY = {
  CHIEF_MINISTER: 100,
  DEPUTY_CHIEF_MINISTER: 90,
  PARTY_CHIEF: 85,
  CABINET_MINISTER: 80,
  STATE_PRESIDENT: 75,
  OPPOSITION_LEADER: 70,
  MP: 60,
  PARTY: 50,
  MLA: 40,
  INSTITUTION: 30,
  SCHEME: 20,
  OTHER: 10,
};

/** Highest-priority rungs: a roster with none of these filled is not usable. */
const LEADERSHIP_FLOOR = PRIORITY.OPPOSITION_LEADER;

module.exports = { PRIORITY, LEADERSHIP_FLOOR };
