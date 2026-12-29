/**
 * Which party is the client's own — with the REAL engine builder, for each way a tenant can be set up.
 *     node --test tests/brief/ourParty.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ourPartyEntity, partyTagTest } = require('../../src/services/brief/ourParty');
const builder = require('../../src/services/stance/engineBuilder');

const build = builder.buildEngine || builder.buildStanceEngine || builder;
const person = (extra = {}) => ({ key: 'leader', canonical: 'Asha Kestrel', type: 'person', alignment: 'ally', party: 'apx', is_primary_target: true, aliases: [], handles: [], active: true, ...extra });
const party = (key, canonical, code, alignment, extra = {}) => ({ key, canonical, type: 'party', alignment, party: code, aliases: [], handles: [], active: true, ...extra });
const PARTNER = party('ppf', 'Partner Front', 'ppf', 'ally'); const OURS = party('alpha-state', 'Alpha Party', 'apx', 'ally'); const RIVAL = party('bpx', 'Beta Party', 'bpx', 'opposition');
const pick = (entities, config = {}) => ourPartyEntity(build({ tenantId: 't', entities, config }))?.canonical || null;

test('a party tenant with allies: its own code decides, whatever the order', () => {
  assert.equal(pick([PARTNER, RIVAL, OURS, person()], { client_party_code: 'APX' }), 'Alpha Party');
  assert.equal(pick([OURS, PARTNER, person()], { client_party_code: 'ppf' }), 'Partner Front');
});
test('no code in the settings: the leader\'s own party', () => { assert.equal(pick([PARTNER, OURS, RIVAL, person()]), 'Alpha Party'); });
test('no code anywhere: the only ally party, and nothing when there are two', () => {
  assert.equal(pick([RIVAL, OURS, person({ party: null })]), 'Alpha Party');
  assert.equal(pick([PARTNER, OURS, person({ party: null })]), null);
});
test('a rival is never ours, even with the same code, and an empty roster gives none', () => {
  assert.equal(pick([RIVAL, person({ party: 'bpx' })], { client_party_code: 'bpx' }), null);
  assert.equal(ourPartyEntity({ entityList: [] }), null); assert.equal(ourPartyEntity(null), null);
});
test('a tag that starts with the party code names the party; the same letters elsewhere do not', () => {
  const t = partyTagTest(OURS);
  for (const x of ['thanks @APX4State', '#APX wins', '@APX']) assert.equal(t(x), true, x);
  for (const x of ['the apx of it', '@apxfan', '@APXLOVER', 'mail@APXY', '']) assert.equal(t(x), false, x);
  assert.equal(partyTagTest({ party: null })('@null'), false); assert.equal(partyTagTest({ party: 'cpi(m)' })('@CPI(M)'), false);
});
