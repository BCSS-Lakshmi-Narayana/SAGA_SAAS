/**
 * Narrative Brief — the rules that keep it true, without a database or a model.
 *     node --test tests/narrative/narrative.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { describeClient } = require('../../src/services/narrative/client');
const P = require('../../src/services/narrative/postReader');
const { findSubjects } = require('../../src/services/narrative/subjects');
const { speakerOf } = require('../../src/services/narrative/speakers');
const { placeFinder } = require('../../src/services/narrative/places');
const { claimOf, isClean } = require('../../src/services/narrative/claims');
const { checkTitle } = require('../../src/services/narrative/writer');
const { parsePeriod, bucketsOf } = require('../../src/services/narrative/narrativeBriefService');
const { buildNarrativeBriefHtml, logoData, iconFor } = require('../../src/utils/narrativeBriefHtml');
const { startJob, findJob } = require('../../src/services/narrative/jobs');

const entity = (key, canonical, type, alignment, party, extra = {}) => ({ key, canonical, type, alignment, party, aliases: [], handles: [], ...extra });
const engineOf = (list, primary, code) => ({ entityList: list, entities: Object.fromEntries(list.map((e) => [e.key, e])), primaryTargetKey: primary, clientPartyCode: code, stateName: 'Karnataka', stateAliases: [], clientInPower: false });
const LIST = [
  entity('kestrel', 'Asha Kestrel', 'person', 'ally', 'apx', { constituency: 'Hassan', aliases: ['Hassan MLA', 'ಆಶಾ'], handles: [{ handle: 'ashakestrel' }] }),
  entity('apx', 'Alpha Party', 'party', 'ally', 'apx', { aliases: ['APX'] }),
  entity('gamma', 'Gamma Front', 'party', 'ally', 'gfx', { aliases: ['GFX'] }),
  entity('beta', 'Beta Party', 'party', 'opposition', 'bpx', { aliases: ['BPX'] }),
  entity('rook', 'Hassan Rook', 'person', 'opposition', 'bpx'),
];
const engine = engineOf(LIST, 'kestrel', 'apx');
const TENANT = { type: 'state', name: 'alpha', branding: { app_name: 'Alpha Watch', primary_color: '#FFD400' }, location_config: { state_slug: 'karnataka' } };
const client = describeClient(engine, TENANT);
/** The smallest data the pages can be drawn from. */
const sample = (o = {}) => ({ client: { name: 'Alpha Party', short: 'APX', state: 'Karnataka', app: 'Alpha', logo: '' }, period: { from: '2026-12-01', to: '2026-12-01', days: 1 }, totals: { posts: 2, headlines: 0, languages: ['English'], supporting: 2, criticising: 0, positive_items: 2, positive_accounts: 2, positive_interactions: 1, negative_items: 0, negative_rival_share: 0, support_share: { public: 100 } }, positive: [], negative: [], voices: [{ key: 'public', pos: 2, neg: 0 }], trend: { size: 1, rows: [{ from: '2026-12-01', pos: 2, neg: 0 }], to: '2026-12-01' }, platforms: [{ name: 'X', pos: 2, neg: 0 }], leaders: [], outlets: { kind: 'posts', rows: [] }, districts: null, figures: [], ...o });

test('the client comes from the tenant and its roster', () => {
  assert.equal(client.short, 'APX'); assert.equal(client.full, 'Alpha Party'); assert.deepEqual(client.partnerCodes, ['GFX']); assert.deepEqual(client.rivalCodes, ['BPX']);
  const one = describeClient(engine, { ...TENANT, type: 'political', political_config: { politician_name: 'Asha Kestrel' } });
  assert.equal(one.isPerson, true); assert.equal(one.short, 'Asha Kestrel');
  assert.equal(describeClient(engine, { ...TENANT, branding: { app_name: 'apx' } }).app, 'APX');
});

test('one design for every tenant: the company logo on each page, no tenant colour', () => {
  assert.equal(client.theme, undefined);
  const html = buildNarrativeBriefHtml(sample({ client: { name: 'Alpha Party', short: 'APX', state: 'Karnataka', app: 'Alpha', logo: '' } }));
  const pages = (html.match(/<section/g) || []).length; const logos = (html.match(/<img src="data:image\/png;base64,/g) || []).length;
  assert.equal(logos, pages); assert.ok(html.includes('#0e2646') && html.includes('#f16a20')); assert.ok(!/ffd400/i.test(html));
});

test('a post counts only when it names the client, in any script or as a tag', () => {
  for (const t of ['Asha Kestrel opened a school', 'ಆಶಾ ಬಂದರು', '#APX wins', 'thanks @ashakestrel', 'AlphaParty rally']) assert.equal(client.names(t), true, t);
  for (const t of ['Beta Party opened a school', 'the apex court', 'Hassan is a town', '']) assert.equal(client.names(t), false, t);
});

test('a line that does not hold up against the post is refused', () => {
  const src = 'Minister ordered the Kotur bridge to be completed by June, 12 villages';
  assert.ok(P.checkLine('The minister ordered the Kotur bridge for 12 villages', src));
  assert.equal(P.checkLine('The minister gave 500 crore for the Kotur bridge', src), '', 'number');
  assert.equal(P.checkLine('The minister opened the Belur hospital in Kotur town', src), '', 'name');
  assert.equal(P.checkLine('The post says the bridge is ready', src), '', 'filler');
  assert.equal(P.checkLine('ಸೇತುವೆ is ready for the villages', src), '', 'script');
});

test('another language in English letters is recognised as not English', () => {
  assert.equal(P.isEnglish('Papam ra Ali Okati padaganey Em analeka Navvuthunnadu Awards tesukunnaka Andhariki Champa'), false);
  assert.equal(P.isEnglish('Party wins 14 wards in Hassan'), true);
});

const items = (n, line, subject, extra = {}) => Array.from({ length: n }, (_, i) => ({ id: `${subject}${i}${line.length}`, handle: `h${subject}${i}`, name: '', line: `${line} ${'abcdefgh'[i]}.`, reading: { subject, kind: 'politics', english: line, ...extra } }));
/* ── reading: nothing may be left out, whatever the model does ───────────────────────── */
const post = (i, extra = {}) => ({ _id: i, side: i % 2 ? 'neg' : 'pos', text: `Alpha Party opened school number ${i} in Hassan for the village`, by: '', eng: i, ...extra });
const many = (n) => Array.from({ length: n }, (_, i) => post(i));
const numbers = (prompt) => [...prompt.split('each with [line, subject, kind].')[1].matchAll(/^(\d+)\. (.+)$/gm)].map(([, n, t]) => [n, t]);
const full = (prompt) => Object.fromEntries(numbers(prompt).map(([n, t]) => [n, [t, 'New schools', 'politics']]));
const read = async (list, ask, o = {}) => { const saved = new Map(); const r = await P.readPosts(list, { client, tenantId: 't', ...o, deps: { chatJson: ask, translate: o.translate, save: async (x, v) => { saved.set(x._id, v); } } }); return { r, saved }; };

test('items the model leaves out are asked again until every post is read', async () => {
  let calls = 0; const list = many(40);
  const { r, saved } = await read(list, async ({ prompt }) => { calls += 1; const a = full(prompt); const keys = Object.keys(a); if (keys.length > 1) for (const k of keys.filter((_, i) => i % 3 === 0)) delete a[k]; return a; });
  assert.equal(r.read, 40); assert.equal(r.plain, 0); assert.equal(saved.size, 40); assert.ok(calls < 60);
  for (const x of list) { assert.equal(x.reading.by, 'model'); assert.ok(x.reading.line.includes(`number ${x._id} `), 'each post keeps its own line'); }
});
test('several batches are asked at once, never more than allowed', async () => {
  let now = 0; let most = 0;
  await read(many(60), async ({ prompt }) => { now += 1; most = Math.max(most, now); await new Promise((r) => { setTimeout(r, 5); }); now -= 1; return full(prompt); });
  assert.ok(most >= 2 && most <= require('../../src/services/pipeline/ollamaQueue').MAX, `at once: ${most}`);
  most = 0; await read(many(60), async ({ prompt }) => { now += 1; most = Math.max(most, now); await new Promise((r) => { setTimeout(r, 5); }); now -= 1; return full(prompt); }, { priority: 'bulk' });
  assert.ok(most <= 2, 'background work stays small');
});
test('an answer that does not hold up is refused, and the post keeps its own words', async () => {
  const list = many(4); const { r, saved } = await read(list, async ({ prompt }) => Object.fromEntries(numbers(prompt).map(([n]) => [n, ['Minister Zorro gave 900 crore to Atlantis city yesterday', 'x', 'politics']])));
  assert.equal(r.read, 0); assert.equal(r.modelDown, false); for (const x of list) { assert.equal(x.reading.by, 'text'); assert.match(x.reading.line, /opened school number/); }
  assert.equal(saved.size, 4, 'settled: the same question would get the same answer');
});
test('a model that stops half way: what was read is kept, the rest is not marked as read', async () => {
  let calls = 0; const list = many(60);
  const { r, saved } = await read(list, async ({ prompt }) => { calls += 1; if (calls > 3) throw new Error('down'); return full(prompt); });
  assert.equal(r.modelDown, true); assert.ok(r.read >= 6 && r.read < 60); assert.equal(saved.size, r.read); assert.ok(list.every((x) => x.reading.line)); assert.ok(calls < 20, 'it does not keep knocking');
});
test('out of time: every post still has a line, and the report can say how many were not read', async () => {
  const { r, saved } = await read(many(10), async ({ prompt }) => full(prompt), { until: Date.now() - 1 });
  assert.equal(r.late, 10); assert.equal(r.read, 0); assert.equal(saved.size, 0);
});
test('a failed translation is tried once more, and each wording is translated once', async () => {
  const seen = {}; const list = [post(0, { text: 'ಆಲ್ಫಾ ಪಕ್ಷ ಶಾಲೆ ತೆರೆಯಿತು ಹಾಸನ ಗ್ರಾಮ' }), post(2, { text: 'ಆಲ್ಫಾ ಪಕ್ಷ ಶಾಲೆ ತೆರೆಯಿತು ಹಾಸನ ಗ್ರಾಮ' })];
  const { r } = await read(list, async ({ prompt }) => full(prompt), { translate: async (t) => { seen[t] = (seen[t] || 0) + 1; if (seen[t] === 1) throw new Error('busy'); return 'Alpha Party opened a school in Hassan for the village'; } });
  assert.deepEqual(Object.values(seen), [2]); assert.equal(r.read, 1); assert.equal(list[1].reading.line, list[0].reading.line);
});
test('a reading made by an older version is made again', async () => {
  const list = [post(0)]; await read(list, async ({ prompt }) => full(prompt)); const saved = list[0].reading; let calls = 0; const ask = async ({ prompt }) => { calls += 1; return full(prompt); };
  await read([post(0, { saved })], ask); assert.equal(calls, 0); await read([post(0, { saved: { ...saved, v: saved.v - 1 } })], ask); assert.equal(calls, 1);
  await read([post(0, { saved, side: 'neg' })], ask); assert.equal(calls, 2, 'the label changed'); await read([post(0, { saved, text: 'Alpha Party closed school number 7 in Hassan for the village' })], ask); assert.equal(calls, 3, 'the text changed');
});
test('a post leaves the subjects as personal or film only when its text shows it', () => {
  assert.equal(P.kindOf('personal', 'He was arrested for entering the office'), 'politics'); assert.equal(P.kindOf('personal', 'Birthday wishes to the leader'), 'personal');
  assert.equal(P.kindOf('film', 'New bridge opened'), 'politics'); assert.equal(P.kindOf('film', 'The trailer is out'), 'film'); assert.equal(P.kindOf('nonsense', 'x'), 'politics');
});
test('answers are understood in both shapes, and junk is nothing', () => {
  assert.equal(P.rowsOf({ 1: ['a', 'b', 'cheer'] }).get(1).kind, 'cheer'); assert.equal(P.rowsOf({ items: [{ n: 2, line: 'x' }] }).get(2).line, 'x'); for (const j of [null, 'x', {}, { a: 1 }, { 1: null }]) assert.equal(P.rowsOf(j).size, 0);
});

test('an Indian language in English letters is put into its script and translated; the model never guesses at it', async () => {
  const { looksRomanised, toScript } = require('../../src/services/narrative/romanised');
  for (const t of ['Petition kanapadithe aagipothadu', 'Modi ji ne desh ke liye bahut kaam kiya hai', 'Janasena vallu kooda Vip Darshans ki vellocha']) assert.equal(looksRomanised(t), true, t);
  for (const t of ['Party wins 14 wards in Hassan', 'Show cause notice to Kakinada MP', 'What if she never entered politics? New day in the state', '', 'ಆಲ್ಫಾ ಪಕ್ಷ']) assert.equal(looksRomanised(t), false, t);
  const asked = []; const out = await toScript('CM says kanapadithe 12 works aagipothadu', 'te', async (l) => { asked.push(...l); return new Map(l.map((w) => [w, `<${w}>`])); });
  assert.deepEqual(asked, ['kanapadithe', 'aagipothadu'], 'English words, capitals and numbers are left alone'); assert.equal(out, 'CM says <kanapadithe> 12 works <aagipothadu>'); assert.equal(await toScript('x y', 'en'), '');
  const { pairs } = require('../../src/services/narrative/romanised'); assert.deepEqual([...pairs([['ki vellocha', ['కి వెళ్ళొచ్చా']], ['a b', ['one']]])], [['ki', 'కి'], ['vellocha', 'వెళ్ళొచ్చా']], 'word by word, and nothing when the counts differ');
  const list = [post(0, { text: 'Alpha Party petition kanapadithe aagipothadu ante' })]; let shown = '';
  const o = { chatJson: async ({ prompt }) => { shown = prompt; return full(prompt); }, translate: async (t) => (t === 'SCRIPT' ? 'Alpha Party stops when it sees a petition' : t), toScript: async () => 'SCRIPT', language: 'te', save: async () => {} };
  await P.readPosts(list, { client, tenantId: 't', deps: o }); assert.match(shown, /stops when it sees a petition/); assert.equal(list[0].reading.by, 'model');
  const lost = [post(0, { text: 'Alpha Party petition kanapadithe aagipothadu ante' })]; const r = await P.readPosts(lost, { client, tenantId: 't', deps: { ...o, toScript: async () => { throw new Error('down'); } } });
  assert.equal(r.read, 0); assert.equal(lost[0].reading.line, '', 'an unreadable post is counted but never quoted');
});
test('a private person is never named in a line, also not by an older reading', async () => {
  const text = 'Alpha Party opened a school in Hassan for the village'; const mk = (o) => post(0, { text, hide: 'Madhava Swamy', ...o });
  const bad = [mk()]; await read(bad, async ({ prompt }) => { assert.ok(!prompt.includes('Madhava')); return { 1: ['Madhava Swamy says Alpha Party opened a school in Hassan', 'School', 'politics'] }; }); assert.equal(bad[0].reading.by, 'text'); assert.ok(!bad[0].reading.line.includes('Madhava'));
  const first = [mk({ hide: '' })]; await read(first, async ({ prompt }) => full(prompt)); let calls = 0; const again = [mk({ saved: { ...first[0].reading, line: 'Madhava praised Alpha Party for a school in Hassan.' } })];
  await read(again, async ({ prompt }) => { calls += 1; return full(prompt); }); assert.equal(calls, 1); assert.ok(!again[0].reading.line.includes('Madhava'));
});

test('subjects are what the posts share, never the client, a common word or a shared surname', () => {
  const list = [...items(4, 'Alpha Party opened the Jal Seva plant in Hassan', 'Jal Seva plant'), ...items(3, 'Alpha Party supports development', 'development'), ...items(3, 'Asha Kestrel is a great leader', 'leadership', { kind: 'cheer' })];
  const g = findSubjects(list, { client, floor: 2, side: 'pos' });
  assert.match(g[0].title, /jal seva plant/i); assert.equal(g[0].list.length, 4);
  // The others go under a standard subject when they fit one; praise with no subject comes last.
  assert.deepEqual(g.slice(1).map((x) => [x.key, !!x.filler, x.list.length]), [['lead', false, 3], ['general', true, 3]]);
});
test('posts that say the same thing in different words share a standard subject, on both sides', () => {
  const say = (lines, o) => lines.map((l, i) => ({ ...items(1, l, '')[0], id: `s${i}${l.length}`, handle: `h${i}`, name: `N${i}`, ...o }));
  const pos = say(['More than 30 people joined the party in Hassan', 'A former councillor took the party scarf with 100 followers', 'New members were welcomed at the office', 'Drinking water reached 40 villages of the hills', 'Work began on the water grid for rural homes', 'Officials told to finish safe water connections by June']);
  assert.deepEqual(findSubjects(pos, { client, floor: 3, side: 'pos' }).map((x) => [x.head, x.list.length]).sort(), [['joining', 3], ['water', 3]]);
  const neg = say(['Workers say the ticket money was collected in a job scam', 'A leader took 5 lakh for a job promise', 'Crores were laundered through a small company', 'Dissent grows over candidate selection', 'The MP got a show cause notice', 'Two groups fought inside the party office over the committee']);
  const g = findSubjects(neg, { client, floor: 3, side: 'neg' }); assert.deepEqual(g.map((x) => [x.head, x.list.length]).sort(), [['inside', 3], ['money', 3]]); assert.ok(g.every((x) => x.ask && x.icon));
});
test('a person outside the roster and a lone place are not subjects', () => {
  const list = [...items(5, 'CM Vikram Holla prefers Asha Kestrel to the others', 'Vikram Holla'), ...items(4, 'Alpha Party met in Kotur again', 'Kotur')];
  assert.ok(findSubjects(list, { client, floor: 3, side: 'pos' }).every((x) => !/holla|kotur/i.test(x.title)));
});
test('one account repeating itself is not a subject', () => {
  const list = items(5, 'Alpha Party opened the Jal Seva plant', 'Jal Seva plant').map((x) => ({ ...x, handle: 'same' }));
  assert.equal(findSubjects(list, { client, floor: 2, side: 'pos' }).filter((x) => !x.filler).length, 0);
});

test('who is speaking: roster first, then the account name; private people are not named', () => {
  const who = (handle, name, kind = 'post') => speakerOf(engine, client, { kind, handle, name });
  assert.deepEqual(who('ashakestrel', 'Asha'), { speaker: 'party', named: true });
  assert.deepEqual(who('x1', 'Alpha Party Hassan'), { speaker: 'party', named: true });
  assert.deepEqual(who('ravi_apx', 'Ravi Kumar APX'), { speaker: 'party', named: false });
  assert.equal(who('x2', 'Beta Party').speaker, 'rival'); assert.equal(who('x3', 'GFX Karnataka').speaker, 'partner');
  assert.equal(who('x4', 'Janata News Kannada').speaker, 'media'); assert.deepEqual(who('x5', 'Suresh'), { speaker: 'public', named: false });
  assert.equal(who('', 'Any', 'news').speaker, 'media');
  const voice = (name, handle = '') => speakerOf(engine, client, { kind: 'post', name, handle }).speaker;
  for (const n of ['NTV Kannada', 'SumanTV.com', '99TV Kannada']) assert.equal(voice(n), 'media', n);
  assert.equal(voice('Hassan Rook Times'), 'rival'); assert.equal(voice('Harsha', 'harshaAPX1995'), 'party'); assert.equal(voice('Ravi Kumar'), 'public');
});

test('a district is shown only when the post names a place in it; a name in a person is not a place', () => {
  const at = placeFinder(client);
  assert.deepEqual(at('A bridge in Hassan and a road in Mysuru'), ['hassan', 'mysuru']);
  assert.deepEqual(at('Hassan Rook spoke today'), []); assert.deepEqual(at('no place at all'), []);
  assert.deepEqual(placeFinder({ stateSlug: '', leaderNames: [] })('Hassan'), []);
  // Present-day districts, and one named after a person only when the text says so.
  const ap = placeFinder({ stateSlug: 'andhra-pradesh', leaderNames: [] }); assert.deepEqual(ap('Roads in Pithapuram'), ['kakinada']); assert.deepEqual(ap('Dharani Krishna spoke'), []); assert.deepEqual(ap('Krishna district offices'), ['krishna']);
});

test('a message is a quote, never about a rival or a failure', () => {
  assert.equal(claimOf('The minister says the state needs one plan for jobs.', client), 'The state needs one plan for jobs');
  assert.equal(claimOf('She demands job security for the youth', client), null, 'a wish is not a statement');
  assert.equal(claimOf('She says Beta Party has a plan for the jobs', client), null);
  assert.equal(isClean('The scheme failed', client), false);
});
test('a title must be made of the lines\' own words', () => {
  const lines = ['The Kotur bridge opened with 12 villages connected'];
  assert.equal(checkTitle('Kotur bridge opening', lines, client), 'Kotur bridge opening');
  assert.equal(checkTitle('Belur hospital inquiry', lines, client), ''); assert.equal(checkTitle('Kotur bridge for 40 villages', lines, client), ''); assert.equal(checkTitle('Alpha Party support', lines, client), '');
});

test('a title that fits one post only is not the title of the group', () => {
  const { titleFits } = require('../../src/services/narrative/writer'); const lines = ['Many joined in Kotur', 'Leaders met in Kotur', 'She wants job security for youth in Kotur', 'Kotur rally'];
  assert.equal(titleFits('Job security for youth', ['kotur'], lines, client), false); assert.equal(titleFits('Party grows in Kotur', ['kotur'], lines, client), true);
});

test('period: India days, real dates, at most 400 days; every day lands in one bar', () => {
  const p = parsePeriod('2026-12-01', '2026-12-21'); assert.equal(p.days, 21); assert.equal(p.start.toISOString(), '2026-11-30T18:30:00.000Z');
  for (const [a, b] of [['', ''], ['2026-02-30', '2026-03-01'], ['2026-12-02', '2026-12-01'], ['2025-01-01', '2026-12-01'], [undefined, null], [{ $gt: '' }, '2026-12-01']]) assert.throws(() => parsePeriod(a, b), (e) => e.status === 400);
  const b = bucketsOf('2026-12-01', '2026-12-21', 21, [{ day: '2026-12-01' }, { day: '2026-12-21' }], [{ day: '2026-12-10' }]); assert.equal(b.rows.reduce((s, r) => s + r.pos, 0), 2); assert.equal(b.rows.reduce((s, r) => s + r.neg, 0), 1);
});

test('only an uploaded picture can become the logo', () => {
  for (const u of ['/uploads/../../.env', '/uploads/branding/../../../.env', 'https://evil.test/x.png', '/uploads/none.png', '/uploads/x.svg', '', null]) assert.equal(logoData(u), '', String(u));
});
test('icons follow whole words', () => { assert.equal(iconFor('People support the scheme', 'pos') === 'bridge', false); assert.equal(iconFor('Something else', 'neg'), 'alert'); });

test('every number of subjects can be printed, and nothing prints as undefined', () => {
  const inst = (side, n) => ({ key: `${side}${n}`, side, code: `${side === 'pos' ? 'P' : 'N'}${n}`, title: `Job scam ${n}`, short: `job scam ${n}`, items: 2, posts: 2, headlines: 0, accounts: 2, interactions: 1, speakers: { public: 2 }, span: { from: '2026-12-01', to: '2026-12-01' }, peak: null, focus: null, public_n: 2, about: 'About', examples: [], message: 'M', message_kind: 'message', how: 'From one post.', turn: 'T', reply: 'R', avoid: 'A', source: { url: '' } });
  for (const [p, n] of [[0, 1], [1, 0], [5, 3], [12, 8], [15, 13]]) {
    const html = buildNarrativeBriefHtml({ client: { name: 'Alpha Party', short: 'APX', state: 'Karnataka', app: 'Alpha', logo: '' }, period: { from: '2026-12-01', to: '2026-12-01', days: 1 }, totals: { posts: 2, headlines: 0, languages: ['English'], supporting: 2, criticising: 2, positive_items: 2, positive_accounts: 2, positive_interactions: 1, negative_items: 2, negative_rival_share: 0, support_share: { public: 100 } }, positive: Array.from({ length: p }, (_, i) => inst('pos', i + 1)), negative: Array.from({ length: n }, (_, i) => inst('neg', i + 1)), voices: [{ key: 'public', pos: 2, neg: 2 }], trend: { size: 1, rows: [{ from: '2026-12-01', pos: 2, neg: 2 }], to: '2026-12-01' }, platforms: [{ name: 'X', pos: 2, neg: 2 }], leaders: [], outlets: { kind: 'posts', rows: [] }, districts: null, figures: [] });
    const text = html.replace(/<style>[\s\S]*?<\/style>|<[^>]+>/g, ' '); assert.ok(!/undefined|NaN|\[object|\bnull\b/.test(text), `${p}/${n}`);
  }
});

test('text from posts cannot become markup', () => {
  const evil = '<script>x</script>'; const inst = { key: 'a', side: 'pos', code: 'P1', title: evil, short: evil, items: 2, posts: 2, headlines: 0, accounts: 2, interactions: 1, speakers: { public: 2 }, span: { from: '2026-12-01', to: '2026-12-01' }, peak: null, focus: null, public_n: 2, about: evil, examples: [{ day: '2026-12-01', who: evil, text: evil, url: 'https://x.test/"onclick="1', eng: 1 }], message: evil, message_kind: 'message', how: evil, source: { url: '' } };
  const html = buildNarrativeBriefHtml({ client: { name: evil, short: evil, state: evil, app: evil, logo: '' }, period: { from: '2026-12-01', to: '2026-12-01', days: 1 }, totals: { posts: 2, headlines: 0, languages: ['English'], supporting: 2, criticising: 0, positive_items: 2, positive_accounts: 2, positive_interactions: 1, negative_items: 0, negative_rival_share: 0, support_share: { public: 100 } }, positive: [inst], negative: [], voices: [{ key: 'public', pos: 2, neg: 0 }], trend: { size: 1, rows: [{ from: '2026-12-01', pos: 2, neg: 0 }], to: '2026-12-01' }, platforms: [{ name: 'X', pos: 2, neg: 0 }], leaders: [], outlets: { kind: 'posts', rows: [] }, districts: null, figures: [] });
  assert.ok(!html.includes('<script>')); assert.ok(!html.includes('"onclick="'));
});

test('a job is found only by its own tenant, and the same request joins it', async () => {
  let go; const work = () => new Promise((r) => { go = r; });
  const a = startJob({ tenantId: 't1', key: 'k', work }); assert.equal(startJob({ tenantId: 't1', key: 'k', work }).id, a.id); assert.notEqual(startJob({ tenantId: 't2', key: 'k', work: async () => 1 }).id, a.id);
  assert.equal(findJob('t2', a.id), null); assert.equal(findJob(undefined, a.id), null); go({ ok: 1 }); await new Promise((r) => { setTimeout(r, 10); }); assert.equal(findJob('t1', a.id).state, 'done');
});

test('no client, party, leader or state is written in the narrative code', () => {
  const dir = path.join(__dirname, '../../src/services/narrative'); const files = [...fs.readdirSync(dir).map((f) => path.join(dir, f)), path.join(__dirname, '../../src/utils/narrativeBriefHtml.js'), path.join(__dirname, '../../src/controllers/narrativeBriefController.js')];
  for (const f of files) { const code = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '').replace(/\\[bs]/g, ' '); assert.ok(!/\b(bjp|congress|jana ?sena|jsp|ysrcp|tdp|brs|aap|akali|punjab|telangana|andhra|modi|pawan|jagan)\b/i.test(code), path.basename(f)); }
});
