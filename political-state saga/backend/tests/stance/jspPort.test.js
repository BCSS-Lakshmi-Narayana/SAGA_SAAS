/**
 * The JSP clone's stance refinements, ported as per-tenant config (political_config):
 *   partner_stance 'neutral'  junior-partner rule — TDP/BJP/the coalition govt score neutral
 *   client_departments        an unnamed complaint about a client-run department is the client's
 *   prompt_context            state reading notes in the Stage 4 prompt
 * plus the shared Stage 3 lexicon/guards. Same fixture with the rule OFF must behave as before.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { PRIORITY } = require('../../src/config/rosterPriority');
const { buildEngine } = require('../../src/services/stance/engineBuilder');
const { compute, civicVerdict, isCoalitionPartner } = require('../../src/services/stance/stanceEngine');
const { crossCheckTone, applyGuards, reasoningNames } = require('../../src/services/stance/stanceGuards');
const {
  buildPoliticalContext, containsCivicSignal, detectLanguageHints,
} = require('../../src/services/politicalContextService');
const { buildClientContext } = require('../../src/services/clientProfile');
const { buildClientBlocks } = require('../../src/services/promptTemplateService');
const { buildSentimentSection } = require('../../src/services/llmService');

const P = (key, canonical, party, priority, aliases = [], extra = {}) => ({
  key, canonical, type: 'person', party, priority, aliases, handles: [], active: true, derived: false, ...extra,
});
const ENTITIES = [
  P('pawan-kalyan', 'Pawan Kalyan', 'jsp', PRIORITY.DEPUTY_CHIEF_MINISTER, ['PK', 'Pawan', 'పవన్ కళ్యాణ్'], { is_primary_target: true }),
  P('nadendla-manohar', 'Nadendla Manohar', 'jsp', PRIORITY.CABINET_MINISTER, ['Nadendla']),
  P('n-chandrababu-naidu', 'N. Chandrababu Naidu', 'tdp', PRIORITY.CHIEF_MINISTER, ['Chandrababu', 'CBN', 'Naidu']),
  P('nara-lokesh', 'Nara Lokesh', 'tdp', PRIORITY.CABINET_MINISTER, ['Lokesh']),
  P('ys-jagan', 'Y. S. Jagan Mohan Reddy', 'ysrcp', PRIORITY.OPPOSITION_LEADER, ['Jagan', 'YS Jagan', 'జగన్']),
  { key: 'jsp', canonical: 'Jana Sena Party', type: 'party', party: 'jsp', priority: PRIORITY.PARTY, aliases: ['Janasena', 'Jana Sena', 'JSP'], handles: [], active: true },
  { key: 'tdp', canonical: 'Telugu Desam Party', type: 'party', party: 'tdp', priority: PRIORITY.PARTY, aliases: ['TDP'], handles: [], active: true },
  { key: 'ysrcp', canonical: 'YSR Congress Party', type: 'party', party: 'ysrcp', priority: PRIORITY.PARTY, aliases: ['YSRCP'], handles: [], active: true },
].map((e) => ({ ...e, alignment: ['jsp', 'tdp', 'bjp'].includes(e.party) ? 'ally' : 'opposition' }));

const DEPARTMENTS = [
  { minister: 'Pawan Kalyan', department: 'Panchayat Raj', tokens: ['panchayat raj', 'gram panchayat', 'upadhi hami', 'ఉపాధి హామీ'] },
  { minister: 'Nadendla Manohar', department: 'Food & Civil Supplies', tokens: ['ration rice', 'ration shop', 'రేషన్'] },
];
const CONFIG = {
  state: 'Andhra Pradesh',
  party_name: 'Jana Sena Party',
  ally_party_codes: ['JSP', 'TDP', 'BJP'],
  opposition_party_codes: ['YSRCP', 'INC'],
  client_in_power: true,
  alias_min_length: 3,
  short_alias_max_length: 4,
};
const ruleOn = buildEngine({
  tenantId: 'tenant-ap-jsp',
  config: { ...CONFIG, client_party_code: 'JSP', partner_stance: 'neutral', client_departments: DEPARTMENTS },
  entities: ENTITIES,
});
const ruleOff = buildEngine({ tenantId: 'tenant-ap-jsp-off', config: CONFIG, entities: ENTITIES });

const actor = (n) => ({ text: n, canonical: n, confidence: 0.9 });
const ctxOf = (engine, text, opts = {}) => buildPoliticalContext(text, { engine, ...opts });

test('civic lexicon (DEF-12)', async (t) => {
  await t.test('English service failures and romanised Telugu fire', () => {
    assert.ok(containsCivicSignal('no drinking water in our village for 10 days'));
    assert.ok(containsCivicSignal('roads anni gunthalu, current ledu'));
  });
  await t.test('word boundaries: "administration" is not "ration"', () => {
    assert.equal(containsCivicSignal('the administration announced a meeting'), false);
  });
  await t.test('an accident is not a grievance unless officials are blamed', () => {
    assert.equal(containsCivicSignal('bus accident on the highway, road blocked'), false);
  });
  await t.test('state terms from data/civic/<state>.json', () => {
    const ctx = ctxOf(ruleOn, 'Talliki Vandanam money still not credited');
    assert.equal(ctx.has_civic_signal, true);
  });
});

test('client-run department detection', () => {
  assert.equal(ctxOf(ruleOn, 'ration shop closed for a week').client_department.minister, 'Nadendla Manohar');
  assert.equal(ctxOf(ruleOn, 'ఉపాధి హామీ పనుల డబ్బులు రాలేదు').client_department.minister, 'Pawan Kalyan');
  assert.equal(ctxOf(ruleOn, 'no electricity since morning').client_department, null);
  assert.equal(ctxOf(ruleOff, 'ration shop closed for a week').client_department, null, 'no departments configured');
});

test('language hints: Telugu roman', () => {
  const h = detectLanguageHints('meeru em chesaru ra, emi ledu, cheppandi');
  assert.equal(h.has_telugu_roman, true);
});

test('junior-partner rule', async (t) => {
  await t.test('flags', () => {
    assert.equal(ruleOn.partnersNeutral, true);
    assert.equal(ruleOn.clientPartyCode, 'JSP');
    assert.equal(isCoalitionPartner(ruleOn, actor('N. Chandrababu Naidu')), true);
    assert.equal(isCoalitionPartner(ruleOn, actor('Pawan Kalyan')), false);
    assert.equal(isCoalitionPartner(ruleOff, actor('N. Chandrababu Naidu')), false);
  });
  await t.test('attack on a partner: neutral when on, anti_client when off', () => {
    const input = { resolvedActors: [actor('N. Chandrababu Naidu')], resolvedTarget: actor('N. Chandrababu Naidu'), generic_sentiment: 'negative', ctx: { mode: 'about_target', mentioned_entities: [] } };
    assert.equal(compute(ruleOn, input).stance, 'neutral');
    assert.match(compute(ruleOn, input).rationale, /coalition partner/);
    assert.equal(compute(ruleOff, input).stance, 'anti_client');
  });
  await t.test('attack on the client party still counts', () => {
    const input = { resolvedActors: [actor('Pawan Kalyan')], resolvedTarget: actor('Pawan Kalyan'), generic_sentiment: 'negative', ctx: { mode: 'about_target', mentioned_entities: [] } };
    assert.equal(compute(ruleOn, input).stance, 'anti_client');
  });
  await t.test('opposition side unchanged', () => {
    const input = { resolvedActors: [actor('Y. S. Jagan Mohan Reddy')], resolvedTarget: actor('Y. S. Jagan Mohan Reddy'), generic_sentiment: 'negative', ctx: { mode: 'about_target', mentioned_entities: [] } };
    assert.equal(compute(ruleOn, input).stance, 'pro_client_indirect');
  });
});

test('civicVerdict', async (t) => {
  await t.test('unnamed complaint: neutral when on, anti_client when off', () => {
    assert.equal(civicVerdict(ruleOn, 'negative', {}).stance, 'neutral');
    assert.equal(civicVerdict(ruleOff, 'negative', {}).stance, 'anti_client');
  });
  await t.test('complaint about a client-run department lands on its minister', () => {
    const v = civicVerdict(ruleOn, 'negative', { client_department: { minister: 'Nadendla Manohar', department: 'Food & Civil Supplies' } });
    assert.equal(v.stance, 'anti_client');
    assert.equal(v.attack_target, 'Nadendla Manohar');
  });
});

test('crossCheckTone', async (t) => {
  await t.test('praised list overrides a mismatched negative', () => {
    assert.equal(crossCheckTone(ruleOn, { targetName: 'Jagan', tone: 'negative', praised: ['Jagan'], criticised: ['the government'] }), 'positive');
  });
  await t.test('agreeing lists leave the tone alone', () => {
    assert.equal(crossCheckTone(ruleOn, { targetName: 'Jagan', tone: 'negative', praised: [], criticised: ['Jagan'] }), 'negative');
  });
  await t.test('names in the reasoning count', () => {
    assert.deepEqual(reasoningNames('The post criticizes Jagan, while praising the coalition', 'criticised'), ['Jagan']);
    assert.equal(crossCheckTone(ruleOn, { targetName: 'Jagan', tone: 'positive', reasoning: 'It criticizes Jagan for the debt' }), 'negative');
  });
});

test('applyGuards', async (t) => {
  await t.test('no state context → unrelated', () => {
    const g = applyGuards(ruleOn, { stance: 'anti_client', rationale: '', ctx: { has_state_signal: false } });
    assert.equal(g.stance, 'unrelated');
  });
  await t.test('tribute or greeting → unrelated, whoever it is for', () => {
    for (const stance of ['anti_client_indirect', 'pro_client', 'neutral']) {
      const g = applyGuards(ruleOn, { stance, rationale: '', ctx: { ceremonial: true, has_state_signal: true }, tone: 'positive' });
      assert.equal(g.stance, 'unrelated', stance);
    }
  });
  await t.test('an attack or a jab inside a greeting keeps its verdict', () => {
    const ctx = { ceremonial: true, has_state_signal: true };
    assert.equal(applyGuards(ruleOn, { stance: 'anti_client', rationale: '', ctx, tone: 'negative' }), null);
    assert.equal(applyGuards(ruleOn, { stance: 'pro_client_indirect', rationale: '', ctx, tone: 'negative' }), null);
  });
  await t.test('criticises both camps → neutral', () => {
    const g = applyGuards(ruleOn, { stance: 'anti_client', rationale: '', ctx: { has_state_signal: true }, criticised: ['Pawan Kalyan', 'Jagan'] });
    assert.equal(g.stance, 'neutral');
  });
  await t.test('an ordinary verdict is left alone', () => {
    assert.equal(applyGuards(ruleOn, { stance: 'anti_client', rationale: '', ctx: { has_state_signal: true }, criticised: ['Pawan Kalyan'] }), null);
  });
  await t.test('no sources → no signal check (null, not false)', () => {
    assert.equal(applyGuards(ruleOn, { stance: 'anti_client', rationale: '', ctx: { has_state_signal: null } }), null);
  });
});

test('prompts carry the rule only when it is on', () => {
  const tenant = (pc) => ({
    id: 'tenant-ap-jsp', type: 'state',
    political_config: { ...CONFIG, ...pc },
    state_config: { party_name: 'Jana Sena Party', state: 'Andhra Pradesh' },
  });
  const on = buildClientContext(tenant({ client_party_code: 'JSP', partner_stance: 'neutral', client_departments: DEPARTMENTS, prompt_context: '── AP context ──' }), ruleOn);
  const off = buildClientContext(tenant({}), ruleOff);
  assert.equal(on.client_party_code, 'JSP');
  const mapOn = buildClientBlocks(on).politicalMap;
  assert.match(mapOn, /NOT the client/);
  assert.match(mapOn, /Food & Civil Supplies \(Nadendla Manohar\)/);
  assert.match(mapOn, /── AP context ──/);
  assert.doesNotMatch(buildClientBlocks(off).politicalMap, /NOT the client/);
  assert.match(buildSentimentSection(on), /THE CLIENT IS Jana Sena Party \(JSP\) ONLY/);
  assert.doesNotMatch(buildSentimentSection(off), /ONLY\./);
});
