/**
 * clientProfile + party prompts: a state-party tenant reaches the model as the PARTY and
 * its leaders, with the roster's camps — not "the monitored politician".
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { buildEngine } = require('../../src/services/stance/engineBuilder');
const { buildClientContext } = require('../../src/services/clientProfile');
const { buildClientBlocks } = require('../../src/services/promptTemplateService');
const { buildSentimentSection } = require('../../src/services/llmService');
const { buildPrompt } = require('../../src/services/politicalSentimentService');
const { KARNATAKA_INC, KARNATAKA_BJP } = require('./fixtures/rosters');

const engineOf = (f) => buildEngine({ tenantId: f.tenantId, config: f.config, entities: f.entities });

// A state-party tenant as onboarding stores it: party in state_config, no politician name.
const stateTenant = (f, extra = {}) => ({
  id: f.tenantId,
  type: 'state',
  political_config: {
    ally_party_codes: f.config.ally_party_codes,
    opposition_party_codes: f.config.opposition_party_codes,
    client_in_power: f.config.client_in_power,
  },
  state_config: { party_name: f.config.party_name, state: f.config.state },
  location_config: { region_name: 'Karnataka', assembly_segments: [{ name: 'Seat A' }, { name: 'Seat B' }] },
  ...extra,
});

test('state-party profile comes from the roster', () => {
  const tc = buildClientContext(stateTenant(KARNATAKA_INC), engineOf(KARNATAKA_INC));
  assert.equal(tc.client_is_party, true);
  assert.equal(tc.party_name, 'Indian National Congress', 'party read from state_config');
  assert.equal(tc.client_party_code, 'INC');
  assert.ok(tc.client_leader, 'leader = roster primary target');
  assert.deepEqual(tc.allies, ['SKP'], 'own party is not repeated as an ally');
  assert.deepEqual(tc.opposition, ['BJP', 'JDS', 'AAP', 'BSP']);
  assert.equal(tc.client_in_power, true);
  assert.equal(tc.constituency, '');
  assert.deepEqual(tc.assembly_segments, [], 'no seat list in a statewide prompt');
  assert.ok(!tc.key_leaders.includes(tc.client_leader));
});

test('the same post framing flips with the tenant', () => {
  const bjp = buildClientContext(stateTenant(KARNATAKA_BJP), engineOf(KARNATAKA_BJP));
  assert.equal(bjp.client_party_code, 'BJP');
  assert.ok(bjp.opposition.includes('INC'));
  assert.equal(bjp.client_in_power, false);
});

test('without a loaded roster the camps still come from the roster config', () => {
  const tc = buildClientContext(stateTenant(KARNATAKA_INC), null);
  assert.equal(tc.client_party_code, 'INC');
  assert.deepEqual(tc.opposition, ['BJP', 'JDS', 'AAP', 'BSP']);
});

test('Super Admin AI config still overrides the derived camps', () => {
  const tc = buildClientContext(stateTenant(KARNATAKA_INC, { ai_config: { allies: ['X'], opposition: ['Y'] } }), engineOf(KARNATAKA_INC));
  assert.deepEqual(tc.allies, ['X']);
  assert.deepEqual(tc.opposition, ['Y']);
});

test('a politician tenant keeps the person-centred profile', () => {
  const tc = buildClientContext({
    id: 't', type: 'political',
    political_config: { politician_name: 'A Leader', party_name: 'P', constituency: 'Seat A' },
    location_config: { assembly_segments: [{ name: 'Seat A' }] },
  }, null);
  assert.equal(tc.client_is_party, false);
  assert.equal(tc.politician_name, 'A Leader');
  assert.equal(tc.constituency, 'Seat A');
  assert.match(buildClientBlocks(tc).clientIdentity, /the office of A Leader/);
});

test('party prompts name the party, its leaders, and the rule for unnamed chiefs', () => {
  const tc = buildClientContext(stateTenant(KARNATAKA_INC), engineOf(KARNATAKA_INC));
  const { clientName, clientIdentity, politicalMap } = buildClientBlocks(tc);
  assert.equal(clientName, 'Indian National Congress (INC)');
  assert.match(clientIdentity, /the party Indian National Congress \(INC\) and its leaders, led by /);
  assert.match(clientIdentity, /ANY leader, MLA or office-bearer/);
  assert.match(politicalMap, /ALLY camp:\s+INC \(client party\), SKP — the alliance is in GOVERNMENT in Karnataka/);
  assert.match(politicalMap, /OPPOSITION camp: BJP, JDS, AAP, BSP/);
  assert.doesNotMatch(clientIdentity + politicalMap, /monitored politician/);

  const passA = buildSentimentSection(tc);
  assert.match(passA, /its leaders or its MLAs/);
  assert.doesNotMatch(passA, /monitored politician/);

  const stage4 = buildPrompt('some post', { mentioned_entities: [], language_hints: {}, mode: 'x', client_relevance: 0 }, tc);
  assert.match(stage4, /Your single client is\s+the party Indian National Congress \(INC\) and its leaders/);
});

test('an out-of-power party is told its alliance is in opposition', () => {
  const tc = buildClientContext(stateTenant(KARNATAKA_BJP), engineOf(KARNATAKA_BJP));
  assert.match(buildClientBlocks(tc).politicalMap, /the alliance is in OPPOSITION/);
});
