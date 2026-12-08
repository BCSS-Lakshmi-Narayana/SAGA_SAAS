/**
 * Test rosters — two tenants, THE SAME PEOPLE, OPPOSITE CAMPS.
 *
 * This fixture is the whole point of the port expressed as data. `KARNATAKA_INC` and
 * `KARNATAKA_BJP` list identical entities with identical aliases; only `alignment` and the
 * party-code sets differ. Any test that feeds one text through both engines and gets the
 * same verdict has found a leak.
 *
 * In the clone this fixture could not exist: the roster was a module-scope require, so one
 * process had exactly one set of camps.
 */

const { PRIORITY } = require('../../../src/config/rosterPriority');

/**
 * The shared cast. `alignment` is applied per tenant below, so the aliases, handles,
 * constituencies and priorities are provably identical between the two rosters.
 */
const CAST = [
  {
    key: 'dk-shivakumar',
    canonical: 'D. K. Shivakumar',
    type: 'person',
    priority: PRIORITY.CHIEF_MINISTER,
    party: 'inc',
    role: 'Chief Minister',
    constituency: 'Kanakapura',
    district: 'Ramanagara',
    aliases: ['DKS', 'DK Shivakumar', 'D K Shivakumar', 'Karnataka CM', 'ಡಿಕೆ ಶಿವಕುಮಾರ್', 'ಡಿಕೆಎಸ್'],
    handles: [{ platform: 'x', handle: '@DKShivakumar', status: 'verified', evidence: 'blue tick + official site' }],
  },
  {
    key: 'siddaramaiah',
    canonical: 'Siddaramaiah',
    type: 'person',
    priority: PRIORITY.PARTY_CHIEF,
    party: 'inc',
    role: 'Former Chief Minister',
    constituency: 'Varuna',
    aliases: ['Siddu', 'ಸಿದ್ದರಾಮಯ್ಯ'],
    handles: [{ platform: 'x', handle: '@siddaramaiah', status: 'verified', evidence: 'blue tick' }],
  },
  {
    key: 'inc',
    canonical: 'Indian National Congress',
    type: 'party',
    priority: PRIORITY.PARTY,
    party: 'inc',
    aliases: ['INC', 'Congress', 'KPCC', 'ಕಾಂಗ್ರೆಸ್'],
    handles: [{ platform: 'x', handle: '@INCKarnataka', status: 'verified', evidence: 'official handle' }],
  },
  {
    key: 'r-ashoka',
    canonical: 'R. Ashoka',
    type: 'person',
    priority: PRIORITY.OPPOSITION_LEADER,
    party: 'bjp',
    role: 'Leader of the Opposition',
    constituency: 'Padmanabhanagar',
    aliases: ['Ashoka', 'ಆರ್. ಅಶೋಕ್'],
    handles: [{ platform: 'x', handle: '@RAshokaBJP', status: 'verified', evidence: 'blue tick' }],
  },
  {
    key: 'bjp',
    canonical: 'Bharatiya Janata Party',
    type: 'party',
    priority: PRIORITY.PARTY,
    party: 'bjp',
    aliases: ['BJP', 'ಬಿಜೆಪಿ'],
    handles: [{ platform: 'x', handle: '@BJP4Karnataka', status: 'verified', evidence: 'official handle' }],
  },
  {
    key: 'hd-kumaraswamy',
    canonical: 'H. D. Kumaraswamy',
    type: 'person',
    priority: PRIORITY.MP,
    party: 'jds',
    aliases: ['HDK', 'Kumaraswamy', 'ಎಚ್‌ಡಿಕೆ'],
    handles: [],
  },
  {
    key: 'ka-police',
    canonical: 'Karnataka Police',
    type: 'institution',
    priority: PRIORITY.INSTITUTION,
    aliases: ['state police', 'ರಾಜ್ಯ ಪೊಲೀಸ್'],
    // Institutions are neutral for EVERY tenant — attacking the police is neither pro nor
    // anti. This is the one alignment that does NOT flip between the two rosters.
    fixedAlignment: 'neutral',
    handles: [],
  },
  {
    key: 'election-commission',
    canonical: 'Election Commission of India',
    type: 'institution',
    priority: PRIORITY.INSTITUTION,
    aliases: ['ECI', 'Election Commission'],
    fixedAlignment: 'neutral',
    handles: [],
  },
  {
    key: 'scheme-gruha-lakshmi',
    canonical: 'Gruha Lakshmi',
    type: 'scheme',
    priority: PRIORITY.SCHEME,
    party: 'inc',
    aliases: ['Griha Lakshmi', 'ಗೃಹ ಲಕ್ಷ್ಮಿ'],
    handles: [],
  },
  {
    key: 'state_government',
    canonical: 'Government of Karnataka',
    type: 'institution',
    priority: PRIORITY.INSTITUTION,
    party: 'inc',
    aliases: ['Karnataka government', 'state govt'],
    handles: [],
  },
];

/** A derived back-bench MLA — name only, no aliases (tracker D10's realistic shape). */
const DERIVED_MLA = {
  key: 'mla-chikpet',
  canonical: 'Uday B. Garudachar',
  type: 'person',
  priority: PRIORITY.MLA,
  party: 'bjp',
  constituency: 'Chickpet',
  aliases: [],
  handles: [],
  derived: true,
  source: 'election_results',
};

/**
 * Build a roster by declaring which party codes are the ally camp. Everything else about
 * the entities is identical, which is what makes the isolation test meaningful.
 */
const buildRoster = ({ allyParties, primary, secondary, extra = [] }) => {
  const allies = new Set(allyParties);
  return [...CAST, ...extra].map((e) => ({
    ...e,
    alignment: e.fixedAlignment || (e.party && allies.has(e.party) ? 'ally' : 'opposition'),
    is_primary_target: e.key === primary,
    is_secondary_target: e.key === secondary,
    active: true,
    derived: !!e.derived,
  }));
};

/** Tenant A — the Congress government of Karnataka (the clone's actual client). */
const KARNATAKA_INC = {
  tenantId: 'tenant-ka-inc',
  config: {
    state: 'Karnataka',
    state_name_native: 'ಕರ್ನಾಟಕ',
    party_name: 'Indian National Congress',
    ally_party_codes: ['INC', 'SKP'],
    opposition_party_codes: ['BJP', 'JDS', 'AAP', 'BSP'],
    independent_ally_regex: '^(inc|india|upa|congress)',
    client_in_power: true,
    alias_min_length: 3,
    short_alias_max_length: 4,
  },
  entities: buildRoster({
    allyParties: ['inc'],
    primary: 'dk-shivakumar',
    secondary: 'siddaramaiah',
    extra: [DERIVED_MLA],
  }),
};

/**
 * Tenant B — a BJP client in the same state. Every camp is inverted, and because the BJP is
 * NOT in office here, `client_in_power: false` flips who an unnamed civic complaint blames.
 */
const KARNATAKA_BJP = {
  tenantId: 'tenant-ka-bjp',
  config: {
    state: 'Karnataka',
    state_name_native: 'ಕರ್ನಾಟಕ',
    party_name: 'Bharatiya Janata Party',
    ally_party_codes: ['BJP'],
    opposition_party_codes: ['INC', 'JDS', 'AAP', 'BSP'],
    independent_ally_regex: '^(nda|bjp)',
    client_in_power: false,
    alias_min_length: 3,
    short_alias_max_length: 4,
  },
  entities: buildRoster({
    allyParties: ['bjp'],
    primary: 'r-ashoka',
    secondary: 'bjp',
    extra: [DERIVED_MLA],
  }),
};

module.exports = { CAST, DERIVED_MLA, buildRoster, KARNATAKA_INC, KARNATAKA_BJP };
