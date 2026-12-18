/**
 * clientProfile — who the client is, as every analysis prompt sees it.
 *
 * ONE builder for every path (mentions, source posts, news, the Super Admin prompt
 * preview). Before this there were three, all reading political_config only — so a
 * state-party tenant, which keeps its party in state_config and has no politician
 * name, reached the model as "the monitored politician" with no party and no camps.
 *
 * Built from the tenant record and its stance ROSTER (the single source):
 *   • state-party tenant  → the client is the PARTY and its leaders: led by the roster's
 *                           primary target, key leaders from the roster, camps from the
 *                           roster camp codes, client_in_power from the roster config.
 *   • politician tenant   → the person, as before.
 * Anything set in ai_config (Super Admin → Prompts) still wins over the derived values.
 */
const KEY_LEADERS_MAX = 8;

const upper = (s) => String(s || '').trim().toUpperCase();
const list = (v) => (Array.isArray(v) ? v.filter(Boolean) : []);

/** Roster facts the prompt needs. Engine when loaded, else the config the roster was built from. */
const rosterFacts = (engine, pc = {}) => {
  const ents = engine && engine.entities ? Object.values(engine.entities) : [];
  const primary = engine && engine.primaryTargetKey ? engine.entities[engine.primaryTargetKey] : null;
  const allyCodes = engine ? [...engine.allyPartyCodes] : list(pc.ally_party_codes).map(upper);
  const oppositionCodes = engine ? [...engine.oppositionPartyCodes] : list(pc.opposition_party_codes).map(upper);
  const partyCode = upper(pc.client_party_code) || (engine && engine.clientPartyCode)
    || upper(primary && primary.party) || allyCodes[0] || '';
  const keyLeaders = ents
    // Curated people of the client's own party; the derived MLA rows are too many to list.
    .filter((e) => e.type === 'person' && !e.derived && upper(e.party) === partyCode && e.key !== (primary && primary.key))
    .sort((a, b) => b.priority - a.priority)
    .slice(0, KEY_LEADERS_MAX)
    .map((e) => e.canonical);
  return {
    leader: primary ? primary.canonical : '',
    leaderAliases: primary ? primary.aliases.slice(0, 6) : [],
    partyCode,
    keyLeaders,
    allyCodes,
    oppositionCodes,
    clientInPower: engine ? engine.clientInPower : pc.client_in_power !== false,
  };
};

/**
 * The AI context for one tenant. Pure: give it the tenant record and (optionally) its
 * roster engine. Field names are the ones every prompt builder already reads.
 */
const buildClientContext = (tenant, engine = null) => {
  const pc = (tenant && tenant.political_config) || {};
  const sc = (tenant && tenant.state_config) || {};
  const ac = (tenant && tenant.ai_config) || {};
  const loc = (tenant && tenant.location_config) || {};
  const isParty = tenant && tenant.type === 'state';
  const r = rosterFacts(engine, pc);

  const partyName = pc.party_name || sc.party_name || r.partyCode || '';
  const partyCode = r.partyCode || upper(partyName);
  const ownParty = [partyCode, upper(partyName)];

  return {
    client_is_party: !!isParty,
    client_party_code: partyCode,
    client_leader: r.leader || pc.politician_name || '',
    key_leaders: r.keyLeaders,
    client_in_power: r.clientInPower,

    politician_name: pc.politician_name || r.leader || '',
    politician_aliases: list(pc.politician_aliases).length ? pc.politician_aliases : r.leaderAliases,
    party_name: partyName,
    party_aliases: list(pc.party_aliases).length ? pc.party_aliases : list(sc.party_aliases),
    // A state party covers every seat: no single constituency, and listing all
    // assembly segments would put ~175 names into every prompt.
    constituency: isParty ? '' : (pc.constituency || loc.region_name || ''),
    state: pc.state || sc.state || loc.state_name || '',
    assembly_segments: isParty ? [] : list(loc.assembly_segments).map((s) => s.name).filter(Boolean),

    allies: list(ac.allies).length ? ac.allies : r.allyCodes.filter((c) => !ownParty.includes(c)),
    opposition: list(ac.opposition).length ? ac.opposition
      : (list(pc.opposition).length ? pc.opposition : r.oppositionCodes),

    model: ac.model || process.env.OLLAMA_MODEL || 'gpt-4',
    temperature: ac.temperature,
    system_prompt: ac.system_prompt || '',
    // Junior-partner rule and state reading notes (political_config, set by the roster file).
    partner_stance: pc.partner_stance === 'neutral' ? 'neutral' : 'client',
    client_departments: list(pc.client_departments),
    prompt_context: pc.prompt_context || '',

    sentiment_context: ac.sentiment_context || pc.ai_context || sc.ai_context || '',
    classification_prompt: ac.classification_prompt || '',
    sentiment_prompt: ac.sentiment_prompt || '',
    analysis_focus_areas: list(ac.analysis_focus_areas),
  };
};

/**
 * Load the tenant (by id or record) and its roster engine, then build. The engine needs
 * a tenant scope; outside one (e.g. a Super Admin call) it falls back to the roster
 * config, which still carries the camps and client_in_power. Null if no tenant.
 */
const loadClientContext = async (tenantOrId) => {
  let tenant = tenantOrId;
  if (!tenant || typeof tenant !== 'object') {
    if (!tenantOrId) return null;
    const Tenant = require('../models/Tenant');
    tenant = await Tenant.findOne({ id: tenantOrId })
      .select('id type political_config state_config ai_config location_config.region_name location_config.state_name location_config.assembly_segments.name')
      .lean();
    if (!tenant) return null;
  }
  let engine = null;
  try {
    // Only inside THIS tenant's scope: outside it the roster read could hit the wrong
    // database and cache an empty engine for the tenant's stance scoring.
    const { getTenantId } = require('../config/tenantContext');
    if (getTenantId() !== tenant.id) throw new Error('not in tenant scope');
    engine = await require('./stance/tenantEngineContext').getEngineFor(tenant.id);
    if (!engine || !engine.stats || !engine.stats.entities) engine = null;
  } catch (_) { engine = null; }
  return buildClientContext(tenant, engine);
};

/** Drop every cached copy, so a roster or config save reaches the next prompt. */
const invalidateClientContext = (tenantId) => {
  try { require('./pipeline/tenantContextService').invalidate(tenantId); } catch (_) { /* non-fatal */ }
  try { require('./grievanceService').invalidateTenantLocationCache(tenantId); } catch (_) { /* non-fatal */ }
};

module.exports = { buildClientContext, loadClientContext, invalidateClientContext, rosterFacts, KEY_LEADERS_MAX };
