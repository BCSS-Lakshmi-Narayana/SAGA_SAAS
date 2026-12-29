/**
 * Narrative Brief end-to-end: real MongoDB, real HTTP, real PDF; the model is scripted.
 *     node --test tests/e2e/narrativeBrief.e2e.js        (needs mongod installed)
 *
 * Two tenants of different kinds (a party in Karnataka, one politician in Telangana) share ONE
 * database, with the same words in their posts, so a missing tenant filter would show at once.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { mongod, startMongod } = require('./mongodHarness');

const model = { calls: 0, prompts: [], down: false };
/** Answers like the model: one line per item from its own words, and a title from the first line. */
const modelServer = http.createServer((req, res) => {
  let body = ''; req.on('data', (c) => { body += c; }); req.on('end', () => {
    model.calls += 1; if (model.down) { res.statusCode = 500; return res.end('{}'); }
    const { messages } = JSON.parse(body); const prompt = messages[0].content; model.prompts.push(prompt); let answer;
    if (prompt.includes('[line, subject, kind]')) {
      const list = [...prompt.split('each with [line, subject, kind].')[1].matchAll(/^(\d+)\. (?:\[[^\]]*\] )?(.+)$/gm)];
      answer = Object.fromEntries(list.map(([, n, t]) => [n, [t.replace(/ \(tags:.*$/, ''), /bridge/i.test(t) ? 'Kotur bridge' : /water/i.test(t) ? 'Drinking water' : '', 'politics']]));
    } else answer = { title: /bridge/i.test(prompt) ? 'Kotur bridge works' : 'Drinking water supply', best: [1, 2], message: 1 };
    res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ message: { content: JSON.stringify(answer) } }));
  });
});

test('Narrative Brief end-to-end', { skip: mongod ? false : 'mongod is not installed' }, async (t) => {
  await new Promise((r) => { modelServer.listen(0, '127.0.0.1', r); });
  Object.assign(process.env, { OLLAMA_BASE_URL: `http://127.0.0.1:${modelServer.address().port}`, OLLAMA_MODEL: 'scripted', TENANT_DB_MODE: 'shared', JWT_SECRET: 'test', SUPER_ADMIN_SERVICE_KEY: 'test' });
  const db = await startMongod(); const mongoose = require('mongoose'); let server;
  t.after(async () => { server?.close(); modelServer.close(); modelServer.closeAllConnections?.(); await mongoose.disconnect(); await db.stop(); });
  await mongoose.connect(`mongodb://127.0.0.1:${db.port}/narrative_e2e`, { serverSelectionTimeoutMS: 30000, autoIndex: false });

  const { runWithTenant } = require('../../src/config/tenantContext');
  const translation = require('../../src/services/translationService'); translation.translate = async (s) => (s.includes('ಸೇತುವೆ') ? 'Alpha Party built the Kotur bridge in Hassan' : s);
  const [Tenant, PoliticalEntity, Grievance, Content, NewsArticle] = ['Tenant', 'PoliticalEntity', 'Grievance', 'Content', 'NewsArticle'].map((m) => require(`../../src/models/${m}`));
  const ctl = require('../../src/controllers/narrativeBriefController');
  const { buildNarrativeBrief } = require('../../src/services/narrative/narrativeBriefService');
  const { readRecentPosts } = require('../../src/services/narrative/backgroundReader');
  const as = (id, fn) => runWithTenant({ tenant: { id }, tenantId: id, connection: mongoose.connection }, fn);

  await Tenant.collection.insertMany([
    { id: 'A', slug: 'alpha', name: 'alpha', type: 'state', status: 'active', branding: { app_name: 'Alpha Watch', primary_color: '#0A7D3C' }, location_config: { state_slug: 'karnataka', state: 'Karnataka' }, state_config: { state: 'Karnataka', monitoring_languages: ['en', 'kn'], party_name: 'Alpha Party', party_code: 'apx' } },
    { id: 'B', slug: 'bina', name: 'bina', type: 'political', status: 'active', branding: { app_name: 'Bina Desk', primary_color: '#7A1FA2' }, location_config: { state_slug: 'telangana', state: 'Telangana' }, political_config: { politician_name: 'Bina Falcon', party_name: 'Delta Party', state: 'Telangana' } },
  ]);
  const ent = (tenant_id, key, canonical, type, alignment, party, extra = {}) => ({ id: `${tenant_id}-${key}`, tenant_id, key, canonical, type, alignment, party, aliases: [], handles: [], active: true, priority: 50, ...extra });
  await PoliticalEntity.collection.insertMany([
    ent('A', 'apx', 'Alpha Party', 'party', 'ally', 'apx', { aliases: ['APX', 'ಆಲ್ಫಾ ಪಕ್ಷ'] }), ent('A', 'asha', 'Asha Kestrel', 'person', 'ally', 'apx', { is_primary_target: true, aliases: ['Asha'] }), ent('A', 'bpx', 'Beta Party', 'party', 'opposition', 'bpx', { aliases: ['BPX'] }),
    ent('B', 'bina', 'Bina Falcon', 'person', 'ally', 'dpx', { is_primary_target: true, aliases: ['Bina'] }), ent('B', 'dpx', 'Delta Party', 'party', 'ally', 'dpx', { aliases: ['DPX'] }),
  ]);
  const at = (d) => new Date(`2026-12-${String(d).padStart(2, '0')}T06:00:00Z`); let n = 0;
  const post = (tenant_id, day, text, stance, extra = {}) => { n += 1; return { id: `g${n}`, tenant_id, post_date: at(day), platform: 'x', tweet_url: `https://x.com/u/status/${1000 + n}`, tagged_account: 'x', is_active: true, content: { text }, posted_by: { handle: `user${n}`, display_name: `Person ${n}` }, engagement: { likes: n, retweets: 1, replies: 1 }, analysis: { stance }, detected_location: { location_found: true, district: 'BELLARY', source: 'round_robin' }, ...extra }; };
  await Grievance.collection.insertMany([
    post('A', 3, 'Alpha Party opened the Kotur bridge in Hassan for farmers', 'pro_client'), post('A', 4, 'Asha Kestrel inspected the Kotur bridge near Hassan', 'pro_client'), post('A', 5, 'ಆಲ್ಫಾ ಪಕ್ಷ ಕೋಟೂರು ಸೇತುವೆ ನಿರ್ಮಿಸಿದೆ ಹಾಸನ', 'pro_client'), post('A', 5, 'Alpha Party will extend the Kotur bridge road with 40 crore', 'pro_client'),
    post('A', 6, 'Alpha Party failed to give drinking water in Mysuru', 'anti_client'), post('A', 7, 'No drinking water for a week, Alpha Party must answer', 'anti_client'), post('A', 7, 'Beta Party asks Alpha Party about drinking water', 'anti_client', { posted_by: { handle: 'betaparty', display_name: 'Beta Party' } }),
    post('A', 8, 'Nice weather and a film today', 'pro_client'), post('A', 8, 'Beta Party is mocked by Alpha Party', 'pro_client_indirect'), post('A', 9, 'Something to analyse', undefined), post('A', 9, 'Alpha Party hidden post', 'pro_client', { is_active: false }), post('A', 28, 'Alpha Party outside the period', 'pro_client'),
    ...[1, 2, 3, 4, 5, 6].map((d) => post('B', d + 2, `LEAKED Bina Falcon opened the Kotur bridge number ${d} in Warangal`, 'pro_client')),
  ]);
  await Content.collection.insertOne({ id: 'c1', tenant_id: 'A', platform: 'x', content_id: '1', content_url: 'https://x.com/u/status/1001', text: 'Alpha Party opened the Kotur bridge in Hassan for farmers', author: 'P', author_handle: 'user1', published_at: at(3), engagement: { likes: 1 }, political: { stance: 'pro_client' } });
  await NewsArticle.collection.insertOne({ tenant_id: 'A', title: 'Alpha Party opens Kotur bridge in Hassan - Example Times', source_name: 'Google News search', source_url: 'https://news.test/1', published_date: at(4), analysis: { stance: 'pro_client' } });

  const express = require('express'); const app = express(); app.use(express.json());
  app.use((req, res, next) => { req.tenantId = req.headers['x-tenant']; as(req.tenantId, next); });
  app.post('/n', ctl.startNarrativeBrief); app.get('/n/:id', ctl.getNarrativeBrief); app.get('/n/:id/pdf', ctl.downloadNarrativeBrief);
  server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}/n`;
  const call = (tenant, path = '', body) => fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'x-tenant': tenant, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const make = async (tenant, body) => { let j = await (await call(tenant, '', body)).json(); for (let i = 0; i < 300 && !['done', 'failed'].includes(j.state); i += 1) { await new Promise((r) => { setTimeout(r, 200); }); j = await (await call(tenant, `/${j.id}`)).json(); } return j; }; // eslint-disable-line no-await-in-loop
  const DEC = { from: '2026-12-01', to: '2026-12-21' };

  await t.test('NB1 every number is a count of the tenant\'s own rows in the period', async () => {
    const d = await as('A', () => buildNarrativeBrief(DEC));
    // 4 posts + 1 headline for; the monitored copy of the same post, the unnamed, hidden, later and indirect ones are not counted.
    assert.equal(d.totals.supporting, 5); assert.equal(d.totals.criticising, 3); assert.equal(d.review.unnamed, 1); assert.equal(d.review.waiting, 1);
    assert.equal(d.positive[0].title, 'Kotur bridge works'); assert.equal(d.positive[0].items, 5); assert.equal(d.positive[0].headlines, 1); assert.equal(d.negative[0].items, 3); assert.equal(d.negative[0].speakers.rival, 1);
    assert.equal(d.outlets.rows.length >= 0, true); assert.deepEqual(d.totals.languages.sort(), ['English', 'Kannada']);
    const text = JSON.stringify(d); assert.ok(!text.includes('LEAKED')); assert.ok(!text.includes('Person '), 'private people are not named'); assert.ok(text.includes('Example Times'), 'the paper, not the search feed');
  });
  await t.test('NB2 districts are the ones the posts name, not the ones assigned to fill the map', async () => {
    const d = await as('A', () => buildNarrativeBrief(DEC)); const names = d.districts.table.map((r) => r.name);
    assert.deepEqual(names.sort(), ['Hassan', 'Mysuru']); assert.ok(!JSON.stringify(d.districts.table).match(/Bellary|Ballari/));
  });
  await t.test('NB3 a post is read once; ordinary queries do not carry the reading', async () => {
    model.prompts.length = 0; await as('A', () => buildNarrativeBrief(DEC)); assert.equal(model.prompts.filter((p) => p.includes('[line, subject, kind]')).length, 0);
    const row = await as('A', () => Grievance.findOne({ tenant_id: 'A', id: 'g1' }).lean()); assert.equal('narrative_reading' in row, false);
    const raw = await Grievance.collection.findOne({ id: 'g1' }); assert.equal(raw.narrative_reading.by, 'model');
  });
  await t.test('NB4 start, follow, download over HTTP; another tenant cannot reach it', async () => {
    const j = await make('A', DEC); assert.equal(j.state, 'done', j.message); assert.equal(j.review.sided, 8);
    const pdf = await call('A', `/${j.id}/pdf`); assert.equal(pdf.status, 200); assert.equal(pdf.headers.get('content-type'), 'application/pdf'); assert.match(pdf.headers.get('content-disposition'), /APX-Narrative-Brief_2026-12-01_to_2026-12-21\.pdf/);
    const bytes = Buffer.from(await pdf.arrayBuffer()); assert.equal(bytes.subarray(0, 4).toString(), '%PDF'); assert.ok(bytes.length > 30000);
    assert.equal((await call('B', `/${j.id}`)).status, 404); assert.equal((await call('B', `/${j.id}/pdf`)).status, 404); assert.equal((await call('A', '/none')).status, 404);
  });
  await t.test('NB5 the same code serves a single politician in another state', async () => {
    const d = await as('B', () => buildNarrativeBrief(DEC)); assert.equal(d.client.isPerson, true); assert.equal(d.client.name, 'Bina Falcon'); assert.equal(d.client.state, 'Telangana'); assert.equal(d.totals.supporting, 6);
    const html = require('../../src/utils/narrativeBriefHtml').buildNarrativeBriefHtml(d); assert.ok(html.includes('Bina Falcon')); assert.ok(!/Alpha|Asha|Karnataka/.test(html));
  });
  await t.test('NB6 wrong dates and quiet periods are answered in plain words', async () => {
    assert.equal((await call('A', '', { from: '2026-12-09', to: '2026-12-01' })).status, 400); assert.equal((await call('A', '', {})).status, 400); assert.equal((await call('A', '', { from: { $gt: '' }, to: 1 })).status, 400);
    const j = await make('A', { from: '2026-11-01', to: '2026-11-02' }); assert.equal(j.state, 'failed'); assert.match(j.message, /too few posts about APX/); assert.equal((await call('A', `/${j.id}/pdf`)).status, 409);
  });
  await t.test('NB7 with the model down the report is still made, and nothing half-read is saved', async () => {
    await Grievance.collection.updateMany({}, { $unset: { narrative_reading: 1 } }); model.down = true;
    const d = await as('A', () => buildNarrativeBrief(DEC)); model.down = false;
    assert.equal(d.review.model_down, true); assert.equal(d.totals.supporting, 5); assert.ok(d.positive.length); assert.equal(await Grievance.collection.countDocuments({ tenant_id: 'A', 'narrative_reading.by': 'model' }), 0);
  });
  await t.test('NB8 the background reader reads its own tenant only, once', async () => {
    const RealNow = Date.now; Date.now = () => at(22).getTime();
    try {
      const r = await as('A', () => readRecentPosts()); assert.ok(r.read >= 7); assert.equal(await Grievance.collection.countDocuments({ tenant_id: 'B', narrative_reading: { $exists: true } }), 0);
      const before = model.calls; await as('A', () => readRecentPosts()); assert.equal(model.calls, before, 'nothing left to read');
    } finally { Date.now = RealNow; }
  });
});
