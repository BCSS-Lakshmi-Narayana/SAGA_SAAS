/**
 * narrativeBriefService — data for the Narrative Brief: "positive and negative instances" of the
 * tenant in scope, for any period, from the posts and headlines in the app.
 *
 *   positive = stance pro_client   (direct support or praise)
 *   negative = stance anti_client  (direct criticism)
 * Criticism of a rival is neither, so it is not counted here.
 *
 * Every number is a count of the tenant's own rows, so it can be checked in the app. Who the client
 * is comes from the tenant's settings and roster (client.js); what a post says from postReader.js;
 * the subjects from the posts themselves (subjects.js). Page layout: utils/narrativeBriefHtml.js.
 */
const { getTenantId, getTenantContext } = require('../../config/tenantContext');
const { withTenantId } = require('../../utils/tenantFilter');
const { getEngine } = require('../stance/tenantEngineContext');
const { detectScriptLanguage, labelFor, resolveTenantLanguages } = require('../tenantLanguageService');
const { stateDistrictPaths } = require('../../utils/stateMapPaths');
const { describeClient, words, escapeRx } = require('./client');
const { readPosts, cleanPost, squash, NON_LATIN, DIRECT } = require('./postReader');
const { findSubjects, stem, GENERIC_STEMS } = require('./subjects');
const { ANSWERED } = require('./heads');
const { speakerOf } = require('./speakers');
const { placeFinder } = require('./places');
const { claimOf, isClean } = require('./claims');
const { makeWriter, titleFits, keysOf } = require('./writer');

const MAX_POS = 10; const MAX_NEG = 8;
const MAX_DAYS = 400; const MIN_ITEMS = 5;
const DAY = 86400000;
const PLATFORM = { x: 'X', twitter: 'X', facebook: 'Facebook', instagram: 'Instagram', youtube: 'YouTube', whatsapp: 'WhatsApp' };

const num = (v) => Number(v) || 0;
const istDay = (d) => new Date(new Date(d).getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const countBy = (list, f) => { const m = new Map(); for (const x of list) { const k = f(x); if (k != null) m.set(k, (m.get(k) || 0) + 1); } return m; };
const top = (map) => [...map.entries()].sort((a, b) => b[1] - a[1] || (String(a[0]) < String(b[0]) ? -1 : 1));
const badRequest = (message) => Object.assign(new Error(message), { status: 400 });
const pool = async (list, size, work) => { const q = [...list]; await Promise.all(Array.from({ length: Math.min(size, q.length) }, async () => { while (q.length) await work(q.shift()); })); };

const parsePeriod = (from, to) => {
  const rx = /^\d{4}-\d{2}-\d{2}$/;
  if (!rx.test(String(from)) || !rx.test(String(to))) throw badRequest('Choose a start date and an end date.');
  // Report days are India days.
  const start = new Date(`${from}T00:00:00.000+05:30`); const end = new Date(`${to}T23:59:59.999+05:30`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || istDay(start) !== from || istDay(end) !== to) throw badRequest('That date does not exist.');
  if (end < start) throw badRequest('The end date must be on or after the start date.');
  const days = Math.round((end - start) / DAY);
  if (days > MAX_DAYS) throw badRequest(`Choose a period of up to ${MAX_DAYS} days.`);
  return { start, end, days };
};

/* ── load ─────────────────────────────────────────────────────────────── */
const load = async (tenantId, { start, end }) => {
  const Grievance = require('../../models/Grievance'); const Content = require('../../models/Content'); const NewsArticle = require('../../models/NewsArticle');
  const when = { $gte: start, $lte: end };
  const [mentions, posts, news] = await Promise.all([
    Grievance.find(withTenantId(tenantId, { post_date: when, is_active: { $ne: false } }))
      .select('id post_date platform tweet_url engagement posted_by.handle posted_by.display_name content.text content.full_text analysis.stance analysis.topic +narrative_reading').lean(),
    Content.find(withTenantId(tenantId, { published_at: when }))
      .select('id published_at platform content_url engagement author author_handle text topic political.stance +narrative_reading').lean(),
    NewsArticle.find(withTenantId(tenantId, { published_date: when }))
      .select('published_date source_name source_domain source_url title title_english summary summary_english analysis.stance +narrative_reading').lean(),
  ]);
  return { Grievance, Content, NewsArticle, mentions, posts, news };
};

const cleanUrl = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : '');
const cleanName = (s) => squash(String(s || '').normalize('NFKC').replace(/\p{Extended_Pictographic}|\uFE0F|\u200D|[\u{1F1E6}-\u{1F1FF}]/gu, ' ')).replace(/^@+/, '');
/** A search feed is not an outlet: Google News puts the paper's name at the end of the headline. */
const outletName = (n) => {
  const s = cleanName(n.source_name); if (s && !/google news|keyword|\brss\b|\bfeed\b/i.test(s)) return s.replace(/^www\./i, '');
  const tail = String(n.title || '').match(/\s[-–|]\s([^-–|]{3,40})$/)?.[1]; const site = String(n.source_domain || '').replace(/^www\./i, '');
  return cleanName(tail) || (/google/i.test(site) ? '' : site) || 'News site';
};

const normalise = ({ Grievance, Content, NewsArticle, mentions, posts, news }, engine, client) => {
  const items = []; const seen = new Set();
  const add = (x) => {
    // The same post can arrive both as a mention and from a monitored profile.
    const u = x.url.replace(/[?#].*$/, '').replace(/\/+$/, '').replace(/^https?:\/\/(www\.|m\.)?(twitter|x)\.com/i, 'x').toLowerCase();
    const k = u && !/watch$|permalink\.php$|story\.php$/.test(u) ? u : `${x.kind}:${x.id}`;
    if (seen.has(k)) return;
    seen.add(k);
    Object.assign(x, speakerOf(engine, client, x));
    items.push(x);
  };
  for (const g of mentions) {
    const a = g.analysis || {}; const e = g.engagement || {};
    add({ id: `m${g._id}`, _id: g._id, store: Grievance, saved: g.narrative_reading, kind: 'post', day: istDay(g.post_date), platform: PLATFORM[g.platform] || 'Social', url: cleanUrl(g.tweet_url),
      handle: g.posted_by?.handle || '', name: cleanName(g.posted_by?.display_name), text: squash(g.content?.full_text || g.content?.text), stance: a.stance, topic: a.topic || '', eng: num(e.likes) + num(e.retweets) + num(e.replies) });
  }
  for (const c of posts) {
    const e = c.engagement || {};
    add({ id: `c${c._id}`, _id: c._id, store: Content, saved: c.narrative_reading, kind: 'post', day: istDay(c.published_at), platform: PLATFORM[c.platform] || 'Social', url: cleanUrl(c.content_url),
      handle: c.author_handle || '', name: cleanName(c.author), text: squash(c.text), stance: c.political?.stance, topic: c.topic || '', eng: num(e.likes) + num(e.retweets) + num(e.comments ?? e.replies) });
  }
  for (const n of news) {
    const outlet = outletName(n); const title = squash(n.title_english || n.title).replace(/\s[-–|]\s[^-–|]{3,40}$/, '');
    add({ id: `n${n._id}`, _id: n._id, store: NewsArticle, saved: n.narrative_reading, kind: 'news', day: istDay(n.published_date), platform: 'News', url: cleanUrl(n.source_url),
      handle: outlet, name: outlet, title: NON_LATIN.test(title) ? '' : title, text: squash(`${n.title}. ${n.summary || ''}`), stance: n.analysis?.stance, topic: '', eng: 0 });
  }
  // An outlet known by its handle on one platform is the same outlet under the same name on another.
  const outlets = new Set(items.filter((x) => x.kind === 'post' && x.speaker === 'media' && x.name.length >= 5).map((x) => x.name.toLowerCase()));
  for (const x of items) if (x.speaker === 'public' && outlets.has(x.name.toLowerCase())) { x.speaker = 'media'; x.named = true; }
  // Rows without a verdict are still waiting for analysis; "unrelated" is not about the client. A direct
  // verdict on a post that never names the client is an old or wrong one, and is not evidence.
  const wrong = new Set(items.filter((x) => DIRECT.includes(x.stance) && !client.names(`${x.text} ${x.title || ''}`)));
  return { items: items.filter((x) => x.stance && x.stance !== 'unrelated' && !wrong.has(x)), waiting: items.filter((x) => !x.stance).length, unnamed: wrong.size };
};

/* ── wording ──────────────────────────────────────────────────────────── */
/** Likes, shares and comments; a repost carries the original's figures, so the same wording counts once per platform. */
const interactionsOf = (list) => {
  const m = new Map();
  for (const x of list) {
    if (x.kind === 'news' || !x.eng) continue;
    const k = `${x.platform}|${cleanPost(x.text).toLowerCase().slice(0, 80) || x.id}`;
    m.set(k, Math.max(m.get(k) || 0, x.eng));
  }
  return [...m.values()].reduce((a, b) => a + b, 0);
};
const accountOf = (x) => String(x.handle || x.name || x.id).toLowerCase();

const nameOf = (x) => {
  if (!x.named) return ''; // private people are not named; their post is linked
  const nm = (x.name || cleanName(x.handle)).replace(/\s*[|।].*$/, '').trim();
  if (!nm || /^\d+$|^UC[\w-]{20}/.test(nm) || NON_LATIN.test(nm)) return '';
  return nm.length > 30 ? `${nm.slice(0, 29).trim()}…` : nm;
};
const whoLabel = (x) => { const n = nameOf(x); return x.kind === 'news' ? n || 'News site' : n ? `${x.platform}, ${n}` : x.speaker === 'party' && !x.named ? `${x.platform}, supporter` : `${x.platform} ${x.speaker === 'public' || !x.named ? 'post' : 'page'}`; };
const cut = (t, max) => (t.length <= max ? t : `${t.slice(0, max - 3).replace(/\s+\S*$/, '')}…`);
const exampleText = (x) => cut((x.kind === 'news' && x.title && x.title.length <= 95 ? x.title : x.line).replace(/\.$/, ''), 112);
const longWords = (s) => new Set(words(s).filter((w) => w.length > 3));
const overlap = (a, b) => { const A = longWords(a); const B = longWords(b); let n = 0; for (const w of A) if (B.has(w)) n += 1; return n / Math.max(1, Math.min(A.size, B.size)); };

/** Words a client report should not carry, even as a rival's quote. */
const COARSE = /abus|slur|crude|joker|clown|poison|traitor|slave|\bdogs?\b|thug|idiot|shameless|\brape|sexual|obscene|uneducated|\bsins?\b|killers?\b|bastard|prostitut|castrat/i;
const shortDay = (d) => `${Number(d.slice(8, 10))} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(d.slice(5, 7)) - 1]}`;
const commas = (n) => Number(n).toLocaleString('en-IN');

/** The person, place or event the items name most, beyond the title. */
const focusOf = (list, title, client) => {
  const names = new Map(); const known = new Set([...client.plainWords, ...words(title)]);
  const DULL = /^(the|he|she|they|it|minister|chief|deputy|prime|president|government|party|state|district|leader|member|assembly|parliament|mla|mp|mlc|cm|dcm|pm|sarpanch|garu|india|indian|court|high|supreme|january|february|march|april|may|june|july|august|september|october|november|december|monday|tuesday|wednesday|thursday|friday|saturday|sunday|reddy|kumar|singh|rao)$/i;
  for (const x of list) {
    const here = new Set();
    for (const m of `${x.line} ${x.title || ''}`.matchAll(/(?<=[a-z,;:’'”")] )[A-Z][a-zA-Z’'-]{2,}(?: [A-Z][a-zA-Z’'-]{2,}){0,2}/g)) {
      const w = m[0].replace(/['’]s?$/, '').split(' ').map((y) => y.replace(/['’]s?$/, ''));
      while (w.length && (DULL.test(w[w.length - 1]) || known.has(w[w.length - 1].toLowerCase())) && w.length > 0) w.pop();
      while (w.length && (DULL.test(w[0]) || known.has(w[0].toLowerCase()))) w.shift();
      if (w.length) here.add(w.join(' '));
    }
    for (const n of here) names.set(n, (names.get(n) || 0) + 1);
  }
  let best = null;
  for (const [name] of names) { const rx = new RegExp(`(?<![A-Za-z])${escapeRx(name)}(?![A-Za-z])`); const n = list.filter((x) => rx.test(`${x.line} ${x.title || ''}`)).length; if (!best || n > best.n || (n === best.n && name.length > best.name.length)) best = { name, n }; }
  return best && best.n >= 3 && best.n / list.length >= 0.15 ? best : null;
};

/* ── one card ─────────────────────────────────────────────────────────── */
/** How well a line speaks for its group: what most of the group says, seen by many, from a known voice. */
const typicalIn = (list) => {
  const freq = countBy(list.flatMap((x) => [...longWords(x.line)]), (w) => w);
  return (x) => { const w = [...longWords(x.line)]; return w.length ? w.reduce((s, y) => s + (freq.get(y) || 0), 0) / w.length / list.length : 0; };
};
/** A line fit to print: a full sentence about the client's side that says what its side of the report says. */
const ODD = /\b(by|to|for|with|of) (someone|somebody|something|an? (anonymous|unknown))\b|according to (someone|critics)|someone or something|\bslogan\b|hashtag|\bfans?\b|\bavatar\b|\bsongs?\b|\bhair\b|shaved|divorce|mental|the question implies|\bis (questioned|referred to|associated|considered|described)\b|is believed|\bshould be purged|wrote about|\breel\b|\bedits?\b|spotted (at|alongside)|love for\b|\bdanc|\bpaytm|can never match|\bcompar|is seen as|religious concept|are the (farmers|people)|wins? the race|trending|\bwhip\b|vegetables/i;
const AGAINST = /critici[sz]|insult|loafer|blam|suffer|\bjail|abus|disgrac|venom|\bnot solved|has not|lack of|\bscam|trivial|against hindu|\barrest|filing cases|\bfails?\b|missed|ignor/i;
const isSound = (x, client) => { const t = String(x.line || ''); const n = t.split(' ').length; return n >= 7 && !ODD.test(t) && !/(Mr|Mrs|Dr|Smt|Sri)\.$|\?$/.test(t) && (x.side === 'neg' || !AGAINST.test(t)) && x.speaker !== (x.side === 'pos' ? 'rival' : 'party') && (x.speaker === 'party' || client.names(`${t} ${x.title || ''}`)); };
const solid = (x) => (x.sound === false ? -2.5 : 0) + (x.reading?.by === 'model' ? 0.8 : 0) - (/\bmention(s|ed)?\b|\bis (mocked|praised|criticised|criticized)\b/i.test(x.line) ? 0.8 : 0) - (['thin', 'cheer', 'personal', 'film'].includes(x.reading?.kind) ? 1.5 : 0);

const pickExamples = (list, used, side, said = []) => {
  const typical = typicalIn(list);
  const score = (x) => Math.log10(1 + x.eng) + typical(x) * 2 + solid(x) + (x.kind === 'news' ? 1.6 : 0) + (x.speaker === 'media' ? 0.4 : 0) - (exampleText(x).endsWith('…') ? 1 : 0) - (COARSE.test(x.line) ? 4 : 0);
  const out = []; const by = new Set(); const sound = list.filter((y) => y.sound); const ranked = (sound.length >= 2 ? sound : list).filter((y) => y.line && y.url && !used.has(y.id) && !said.some((o) => overlap(o, y.line) > 0.7)).map((y) => [score(y), y]).sort((a, b) => b[0] - a[0]).map((p) => p[1]);
  for (const strict of [true, false]) for (const x of ranked) {
    if (out.length >= 3) break;
    if (out.includes(x) || by.has(accountOf(x)) || out.some((o) => overlap(o.line, x.line) > (strict ? 0.55 : 0.75))) continue;
    if (strict && out.length && out.filter((o) => o.kind === x.kind && o.speaker === x.speaker).length >= 2) continue;
    out.push(x); by.add(accountOf(x)); used.add(x.id);
  }
  // The card holds about nine lines of examples.
  const lines = (x) => Math.ceil((whoLabel(x).length + 9 + exampleText(x).length) / (side === 'pos' ? 47 : 39));
  while (out.length > 1 && out.reduce((s, x) => s + lines(x), 0) > 9) { const long = out.reduce((a, x) => (lines(x) > lines(a) ? x : a)); used.delete(long.id); out.splice(out.indexOf(long), 1); }
  return out.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
};

/** Two or three of the posts' own sentences; `best` are the ones the writer chose. */
const describe = (list, best, side, client) => {
  const typical = typicalIn(list); const max = side === 'pos' ? 225 : 200;
  const fits = list.filter((x) => x.line && x.line.length >= 35 && x.line.length <= 170 && !/…$/.test(x.line) && !COARSE.test(x.line));
  const usable = fits.some((x) => x.sound) ? fits.filter((x) => x.sound) : fits;
  const score = (x) => (best.includes(x) ? 3 - best.indexOf(x) * 0.3 : 0) + typical(x) * 4 + Math.log10(1 + x.eng) * 0.25 + solid(x);
  // On a small subject most of the lines are needed as examples.
  const room = Math.max(1, Math.min(3, new Set(usable.map((x) => x.line.toLowerCase())).size - 2));
  const out = []; let len = 0;
  for (const x of usable.map((y) => [score(y), y]).sort((a, b) => b[0] - a[0]).map((p) => p[1])) {
    if (out.length >= room) break;
    const s = x.line;
    if (len + s.length > max || out.some((o) => overlap(o, s) > 0.5)) continue;
    out.push(s); len += s.length + 1;
  }
  if (out.length) return out;
  // Few posts: say who raises it instead.
  const [voice, n] = top(countBy(list, (x) => x.speaker))[0];
  const who = { party: client.isPerson ? `${client.short}'s own side` : 'the party', partner: 'partner parties', rival: 'rival parties', media: 'news accounts', public: 'the public' }[voice];
  return [`${n === list.length ? 'All' : `${n} of the ${list.length}`} items come from ${who}.`];
};

const buildInstance = (g, side, used, client) => {
  const { list } = g; const about = describe(list, g.best || [], side, client);
  const some = pickExamples(list, used, side, about); const examples = some.length ? some : pickExamples(list, used, side);
  const days = top(countBy(list, (x) => x.day)); const span = list.map((x) => x.day).sort(); const speakers = Object.fromEntries(countBy(list, (x) => x.speaker));
  return {
    key: g.key, side, title: g.title, short: g.short, filler: !!g.filler, tokens: g.tokens, head: g.head || '', icon: g.icon || '', ask: g.ask || '',
    items: list.length, posts: list.filter((x) => x.kind === 'post').length, headlines: list.filter((x) => x.kind === 'news').length,
    accounts: new Set(list.map(accountOf)).size, interactions: interactionsOf(list), speakers, span: { from: span[0], to: span[span.length - 1] },
    peak: days.length > 2 && days[0][1] >= 3 ? { day: days[0][0], n: days[0][1] } : null, focus: focusOf(list, g.title, client), public_n: speakers.public || 0,
    about: about.join(' '),
    examples: examples.map((x) => ({ day: x.day, who: whoLabel(x), text: exampleText(x), url: x.url, eng: x.eng })),
    list, pick: g.message || null, best: g.best || [],
  };
};

/* ── advice, from the posts of the period ─────────────────────────────── */
const onPlatform = (x) => (x.platform === 'Social' ? '' : ` on ${x.platform}`);
/** Who said it, where and when. */
const sourceLine = (x) => {
  const seen = x.eng >= 5 ? ` (${commas(x.eng)} interactions)` : ''; const n = nameOf(x);
  if (x.kind === 'news') return `From ${n || 'a news site'}, ${shortDay(x.day)}.`;
  return n ? `From ${n}${onPlatform(x)}, ${shortDay(x.day)}${seen}.` : `From ${x.speaker === 'party' ? 'a supporter’s' : x.speaker === 'public' ? 'a public' : 'one'} ${x.platform} post, ${shortDay(x.day)}${seen}.`;
};
const allOf = (n) => (n === 2 ? 'Both' : `All ${n}`);
const mainPlatform = (list) => { const posts = list.filter((x) => x.kind === 'post'); const [p, n] = top(countBy(posts, (x) => x.platform))[0] || []; return p && p !== 'Social' ? { p, n, of: posts.length } : null; };

/** The clearest thing the client's side said: its own voices first, then what people saw most. */
const bestClaim = (list, taken, client, tokens = []) => {
  const rank = { party: 3, partner: 2, media: 1.5, public: 1 }; const typical = typicalIn(list); let best = null;
  for (const x of list) {
    const text = x.url && x.line && !COARSE.test(x.line) && claimOf(x.line, client); if (!text || taken.some((o) => overlap(o, text) > 0.6)) continue;
    const score = (rank[x.speaker] || 0) + typical(x) * 4 + Math.log10(1 + x.eng) * 0.4 - (text.length > 66 ? 0.7 : 0) + (/\d/.test(text) ? 2 : 0) + (tokens.some((t) => keysOf(text).has(t)) ? 1.5 : 0) - (text.length < 40 ? 1 : 0);
    if (!best || score > best.score) best = { x, text, score };
  }
  return best;
};
const politic = (x) => x.sound && ['politics', 'cheer'].includes(x.reading?.kind) && x.reading.by === 'model';
/** Supporting items worth passing on, best first. */
const shareable = (list, client, minus = () => 0) => list.filter((x) => x.url && x.line && !COARSE.test(x.line) && !['film', 'personal'].includes(x.reading?.kind))
  .map((x) => [Math.log10(1 + x.eng) + solid(x) * 1.5 + (x.speaker === 'party' ? 1 : 0) - (exampleText(x).endsWith('…') ? 1 : 0) - (isClean(x.line, client) ? 0 : 3) - minus(x), x]).sort((a, b) => b[0] - a[0]).map((p) => p[1]);

const adviseAll = (positive, negative, client, placesOf, districtName) => {
  const taken = []; const passed = new Set(); const people = new Set(client.leaderNames.flatMap(words).map(stem));
  for (const i of positive) {
    // The words are a line of the period as it was read, never reworded: the one the writer pointed at, else a claim quoted in a line.
    const ok = i.pick && i.pick.url && i.pick.line.length <= 115 && politic(i.pick) && isClean(i.pick.line, client) && !COARSE.test(i.pick.line) && !taken.some((o) => overlap(o, i.pick.line) > 0.6);
    const c = ok ? { x: i.pick, text: i.pick.line.replace(/\.$/, '') } : bestClaim(i.list.filter(politic), taken, client, i.tokens); const m = mainPlatform(i.list);
    const shown = new Set(i.examples.map((e) => e.url));
    const lead = c?.x || shareable(i.list, client, (x) => (shown.has(x.url) ? 1 : 0) + (passed.has(x.id) ? 5 : 0))[0] || i.list[0];
    passed.add(lead.id); if (c) taken.push(c.text);
    i.message = c ? c.text : exampleText(lead); i.message_kind = c ? 'message' : 'post'; i.source = { url: lead.url, day: lead.day };
    const [d, n] = top(countBy(i.list.flatMap(placesOf), (x) => x))[0] || [];
    i.how = [sourceLine(lead),
      n >= 3 && n / i.items >= 0.15 ? `Start in ${districtName(d)}, named in ${n === i.items ? `all ${n}` : `${n} of the ${i.items}`} items.`
        : m && m.of >= 3 ? `Start on ${m.p}, where ${m.n === m.of ? `all ${m.of}` : `${m.n} of the ${m.of}`} posts were made.` : ''].filter(Boolean).join(' ');
  }
  // What the client's side can say back: the messages above and the clearest supporting lines, never invented.
  const facts = positive.filter((p) => !p.filler).flatMap((p) => [{ i: p, text: p.message_kind === 'message' ? p.message : '', url: p.source.url, x: p.list.find((x) => x.url === p.source.url) },
    ...shareable(p.list, client).slice(0, 2).filter((x) => isClean(x.line, client)).map((x) => ({ i: p, text: x.line.replace(/\.$/, ''), url: x.url, x }))]).filter((f) => f.text && f.x && f.text.length <= 130);
  const lent = new Set();
  /** The supporting fact about the same thing; general criticism is answered with the strongest one. */
  const answerTo = (i) => {
    const free = facts.filter((f) => !lent.has(f.text)); if (i.filler) return free[0] || null;
    if (i.head) return ANSWERED.has(i.head) ? free.find((f) => f.i.head === i.head) || null : null;
    const about = keysOf(`${i.title} ${i.list.map((x) => x.reading?.subject || '').join(' ')}`); const own = [...about].filter((w) => !GENERIC_STEMS.has(w) && !client.plainWords.has(w) && !people.has(w));
    const hit = free.map((f) => { const K = keysOf(f.text); return [own.filter((w) => K.has(w)).length, f]; }).sort((a, b) => b[0] - a[0])[0];
    return hit && hit[0] >= 1 && i.tokens.some((t) => keysOf(hit[1].text).has(t)) ? hit[1] : null;
  };
  for (const i of negative) i.answer = answerTo(i);
  for (const i of negative) {
    const m = mainPlatform(i.list); const rival = i.speakers.rival || 0; const pub = i.speakers.public || 0;
    const where = m && m.of >= 2 ? `${m.n === m.of ? allOf(m.of) : `${m.n} of the ${m.of}`} critical posts are on ${m.p}` : `${i.items} items raise it`;
    const [who, k] = rival > pub ? ['rivals', rival] : ['the public', pub]; const by = !k ? '' : k === i.items ? `; ${who} wrote ${k === 2 ? 'both' : 'all of them'}` : `; ${who} wrote ${k} of the ${i.items} items`;
    const tail = `${where}${by}.`;
    if (i.answer && !lent.has(i.answer.text)) {
      lent.add(i.answer.text); i.turn = cut(i.answer.text, 110); i.reply = `${sourceLine(i.answer.x)} ${tail}`; i.source = { url: i.answer.url, day: i.answer.x.day }; i.pair = i.answer.i;
    } else {
      // Nothing said in the period answers it: say so, rather than offer an unrelated subject as a reply.
      const p = positive.find((o) => !o.filler);
      i.turn = i.ask || (i.filler ? 'Give one clear reply with facts' : `Give the facts on ${i.short}`);
      i.reply = `No supporting post answers this yet${p ? `, so lead with ${p.short} (${p.code}, ${p.items} items) meanwhile` : ''}. ${tail}`;
    }
    delete i.answer;
    const loud = [...i.list].sort((a, b) => b.eng - a.eng)[0];
    i.avoid = loud?.eng >= 5
      ? `Do not share ${nameOf(loud) ? `${nameOf(loud)}’s ${loud.platform} post` : `the most seen ${loud.platform} post`} of ${shortDay(loud.day)}. It already has ${commas(loud.eng)} interactions.`
      : `Do not answer the ${i.items} items one by one. They come from ${i.accounts} accounts.`;
  }
  for (const i of positive) { const critic = negative.find((n) => n.pair === i && ((n.head && n.head === i.head) || n.tokens.some((t) => i.tokens.includes(t)))); if (critic) i.how += ` Critics raise it in ${critic.items} items (${critic.code}).`; }
};

/* ── the other panels ─────────────────────────────────────────────────── */
const bucketsOf = (from, to, days, sup, crit) => {
  const size = days <= 10 ? 1 : days <= 77 ? 7 : days <= 154 ? 14 : Math.ceil(days / 11);
  const t0 = Date.parse(`${from}T00:00:00Z`); const n = Math.ceil(days / size);
  const rows = Array.from({ length: n }, (_, i) => ({ from: new Date(t0 + i * size * DAY).toISOString().slice(0, 10), pos: 0, neg: 0 }));
  const at = (d) => Math.min(n - 1, Math.max(0, Math.floor((Date.parse(`${d}T00:00:00Z`) - t0) / DAY / size)));
  for (const x of sup) rows[at(x.day)].pos += 1;
  for (const x of crit) rows[at(x.day)].neg += 1;
  return { size, rows, to };
};
const sides = (rows, k, name) => { if (!rows.has(k)) rows.set(k, { name, pos: 0, neg: 0 }); return rows.get(k); };
const byTotal = (a, b) => (b.pos + b.neg) - (a.pos + a.neg) || (a.name < b.name ? -1 : 1);

/** One test per person of the client's own side: any full name or alias from the roster. */
const nameTests = (client) => client.ownPeople.map((e) => {
  const names = [e.canonical, ...(e.aliases || [])].filter((n) => String(n || '').replace(/[^\p{L}\p{M}]/gu, '').length >= 5 && /\s|[^\x20-\x7E]/.test(String(n)) || String(n || '') === e.canonical);
  return { name: e.canonical, rx: new RegExp(`(?<![\\p{L}\\p{M}])(?:${names.map((n) => escapeRx(String(n))).join('|')})(?![\\p{L}\\p{M}])`, 'iu') };
});

/** The client's own people named in items by others; what a leader says about themself is not opinion. */
const leaderTable = (sup, crit, client) => {
  const tests = nameTests(client);
  const rows = new Map();
  for (const [list, f] of [[sup, 'pos'], [crit, 'neg']]) for (const x of list) {
    if (x.speaker === 'party') continue;
    const t = `${x.text} ${x.line} ${x.reading?.english || ''}`;
    for (const p of tests) if (p.rx.test(t)) sides(rows, p.name, p.name)[f] += 1;
  }
  return [...rows.values()].sort(byTotal).slice(0, 8);
};
const outletTable = (items) => {
  const news = items.filter((x) => x.kind === 'news' && ['pro_client', 'anti_client'].includes(x.stance)).length >= 5; const rows = new Map();
  for (const x of items.filter((y) => (news ? y.kind === 'news' : y.speaker === 'media' && nameOf(y)))) {
    const r = sides(rows, x.name.toLowerCase(), nameOf(x) || x.name); r.all = (r.all || 0) + 1; if (x.stance === 'pro_client') r.pos += 1; if (x.stance === 'anti_client') r.neg += 1;
  }
  return { kind: news ? 'headlines' : 'posts', rows: [...rows.values()].filter((r) => r.pos + r.neg > 0).sort((a, b) => byTotal(a, b) || b.all - a.all).slice(0, 8) };
};
const platformTable = (sup, crit) => { const rows = new Map(); for (const [list, f] of [[sup, 'pos'], [crit, 'neg']]) for (const x of list) sides(rows, x.platform, x.platform)[f] += 1; return [...rows.values()].sort(byTotal); };

const districtPanel = (map, sup, crit, instances, placesOf, client) => {
  if (!map) return null;
  const names = new Map(map.districts.map((d) => [d.key, d.name])); const rows = new Map(); const where = new Map();
  for (const [list, f] of [[sup, 'pos'], [crit, 'neg']]) for (const x of list) {
    const here = placesOf(x).filter((d) => names.has(d)); if (!here.length) continue;
    where.set(x.id, new Set(here)); for (const d of here) sides(rows, d, names.get(d))[f] += 1;
  }
  const per = (d, side) => instances.filter((i) => i.side === side).map((i) => ({ i, n: i.list.filter((x) => where.get(x.id)?.has(d)).length })).filter((r) => r.n > 0).sort((a, b) => b.n - a.n || b.n / b.i.items - a.n / a.i.items);
  const shown = new Set();
  /** The next step is a supporting post about that district to share; with none, the reply to use there. */
  const stepOf = (d, i) => {
    const x = shareable(sup.filter((y) => where.get(y.id)?.has(d)), client, (y) => (shown.has(y.id) ? 5 : 0)).find((y) => isClean(y.line, client));
    if (x) { shown.add(x.id); return { verb: 'Share', text: exampleText(x), url: x.url, day: x.day }; }
    return i.side === 'neg' ? { verb: `Answer ${i.code} with`, text: i.turn, url: i.source?.url || '' } : { verb: 'Share', text: `posts from ${i.code}, ${i.short}`, url: '' };
  };
  const table = [...rows.entries()].sort((a, b) => byTotal(a[1], b[1])).map(([key, r]) => ({ key, r, p: per(key, 'pos'), n: per(key, 'neg') })).filter((t) => t.p.length + t.n.length).slice(0, 8).map(({ key, r, p, n }) => {
    const codes = [...p.slice(0, 2).sort((a, b) => !!a.i.filler - !!b.i.filler), ...n.slice(0, 1)].map((o) => o.i.code);
    return { name: r.name, pos: r.pos, neg: r.neg, codes, step: stepOf(key, (r.neg > r.pos ? [...n, ...p] : [...p, ...n])[0].i) };
  });
  return { map: { width: map.width, height: map.height, districts: map.districts.map((d) => ({ paths: d.paths, cx: d.cx, cy: d.cy, label: d.name, n: (rows.get(d.key)?.pos || 0) + (rows.get(d.key)?.neg || 0) })) }, table, named: where.size };
};

/** Amounts and numbers that supporters quote, always shown with their source. */
const FIGURE = /(?:₹|Rs\.? ?)\s?\d[\d,.]*(?: (?:lakh crore|crore|lakh)s?)?|\b\d[\d,.]* (?:lakh crore|crore|lakh)s?\b|\b\d+(?:\.\d+)?(?: ?%| per ?cent\b)|\b\d[\d,]{1,}\+? (?:km|kilometres|units|houses|homes|camps|hospitals|schools|villages|families|farmers|women|youth|beneficiaries|jobs|projects|roads)\b/i;
const figuresOf = (sup, client) => {
  const out = [];
  const good = sup.filter((x) => x.url && FIGURE.test(x.line) && x.line.length <= 150 && isClean(x.line, client) && x.reading?.kind === 'politics' && x.speaker !== 'public' && x.named)
    .sort((a, b) => (/₹|Rs|crore|%|per ?cent/i.test(b.line) - /₹|Rs|crore|%|per ?cent/i.test(a.line)) || (b.kind === 'news') - (a.kind === 'news') || b.eng - a.eng);
  for (const x of good) {
    const figure = x.line.match(FIGURE)[0].replace(/[.,]$/, '').replace(/^Rs\.? ?/i, '₹').replace(/₹\s/, '₹').replace(/ crores?/i, ' cr').replace(/ per ?cent/i, '%').trim(); const n = figure.replace(/[^\d.]/g, '');
    if (out.length >= 4) break;
    if (figure.length > 16 || out.some((o) => o.n === n || overlap(o.text, x.line) > 0.5)) continue;
    out.push({ n, figure, text: x.line, who: nameOf(x) || whoLabel(x), day: x.day, url: x.url });
  }
  return out.length >= 2 ? out.map(({ n, ...r }) => r) : [];
};

/* ── the report ───────────────────────────────────────────────────────── */
/**
 * @param {object} o { from, to, onStage, readMax, readMs, deps }
 *   onStage({ stage, done, total }) reports progress; readMax / readMs limit how much is read by
 *   the model now. What is left uses the posts' own sentences and is read later in the background.
 */
const buildNarrativeBrief = async ({ from, to, onStage = () => {}, readMax = Number(process.env.NARRATIVE_READ_MAX) || 5000, readMs = 1000 * (Number(process.env.NARRATIVE_READ_SECONDS) || 1200), deps = {} }) => {
  const tenantId = getTenantId(); if (!tenantId) throw new Error('[narrative] no tenant in scope');
  const period = parsePeriod(from, to);
  onStage({ stage: 'loading' });
  const engine = await getEngine(); const client = describeClient(engine, deps.tenant || await tenantRecord());
  const { items, waiting, unnamed } = normalise(await load(tenantId, period), engine, client);
  const sup = items.filter((x) => x.stance === 'pro_client'); const crit = items.filter((x) => x.stance === 'anti_client');
  if (sup.length + crit.length < MIN_ITEMS) throw badRequest(`There are too few posts about ${client.short} in this period. Choose a longer period.`);

  const until = Date.now() + readMs;
  const sided = [...sup, ...crit]; for (const x of sided) { x.side = x.stance === 'pro_client' ? 'pos' : 'neg'; x.by = x.named ? x.name : ''; x.hide = x.named ? '' : x.name; }
  const reads = await readPosts(sided, { client, tenantId, until, max: readMax, priority: 'live', onProgress: ({ done, total }) => onStage({ stage: 'reading', done, total }), deps });
  for (const x of sided) { x.line = x.reading.line || ''; x.sound = isSound(x, client); }
  onStage({ stage: 'writing' });

  const tests = nameTests(client); const ownName = (x) => tests.find((p) => p.rx.test(`${x.text} ${x.line}`))?.name || null;
  const writer = makeWriter({ client, tenantId, until: Date.now() + 120000, deps });
  const general = { pos: 0, neg: 0 };
  const strongest = async (list, side, max) => {
    const floor = list.length >= 600 ? 6 : list.length >= 120 ? 4 : list.length >= 20 ? 3 : 2;
    const found = findSubjects(list, { client, floor, side });
    // General praise or criticism comes last, whatever its size: it is not a subject to work on.
    // Praise without a subject gets no card once there are enough subjects; the last page says how many there were.
    const real = found.filter((g) => !g.filler); const loose = found.filter((g) => g.filler); const rest = side === 'pos' && real.length >= 6 ? [] : loose;
    general[side] = [...(rest.length ? [] : loose), ...real.slice(max - rest.length)].reduce((n, g) => n + g.list.length, 0);
    let picked = [...real.slice(0, max - rest.length), ...rest];
    for (const g of rest) { // general praise is mostly for one person: say so
      const [who, n] = top(countBy(g.list, (x) => client.isPerson ? null : ownName(x)))[0] || []; if (n / g.list.length >= 0.4) g.title = g.title.replace(client.short, `${who} and ${client.short}`);
    }
    const typed = new Map(picked.map((g) => [g, [...g.list].filter((x) => x.line).sort((a, b) => solid(b) - solid(a) || b.eng - a.eng).filter((x, i, a) => a.findIndex((y) => y.line === x.line) === i).slice(0, 10)]));
    await pool(picked, 2, async (g) => {
      const lines = typed.get(g); if (lines.length < 2) return;
      const r = await writer.describe(side, lines.map((x) => x.line)); if (!r) return;
      if (r.title && !g.filler && !g.head && titleFits(r.title, g.tokens, g.list.map((x) => `${x.line} ${x.reading?.subject || ''}`), client)) g.title = r.title;
      g.best = r.best.map((n) => lines[n - 1]); g.message = r.message ? lines[r.message - 1] : null;
    });
    for (const g of picked) if (!g.filler && !g.head) g.title = sentenceCase(g.title, list);
    // Two groups the writer names alike are one subject.
    picked = picked.filter((g, i) => { const same = picked.slice(0, i).find((o) => o.title.toLowerCase() === g.title.toLowerCase()); if (same) same.list.push(...g.list); return !same; });
    const used = new Set(); const low = (t) => (/^(The|A|An)?\s?[A-Z][a-z]+(\s[a-z]+)+$/.test(t) && !NAMEY(t, list) ? t[0].toLowerCase() + t.slice(1) : t);
    return picked.sort((a, b) => !!a.filler - !!b.filler || b.list.length - a.list.length).map((g, i) => ({ ...buildInstance({ ...g, short: g.filler || g.head ? g.title[0].toLowerCase() + g.title.slice(1) : low(g.title) }, side, used, client), code: `${side === 'pos' ? 'P' : 'N'}${i + 1}` }));
  };
  const positive = await strongest(sup, 'pos', MAX_POS); const negative = await strongest(crit, 'neg', MAX_NEG);

  const find = placeFinder(client); const cache = new Map();
  const placesOf = (x) => { if (!cache.has(x.id)) cache.set(x.id, find(`${x.reading?.english || (NON_LATIN.test(x.text) ? '' : cleanPost(x.text))} . ${x.title || ''} . ${x.line || ''}`)); return cache.get(x.id); };
  const map = stateDistrictPaths(client.stateSlug, 300); const districtName = (k) => map?.districts.find((d) => d.key === k)?.name || '';
  adviseAll(positive, negative, client, placesOf, districtName);

  const union = (list) => [...new Map(list.flatMap((i) => i.list).map((x) => [x.id, x])).values()];
  const allP = union(positive); const allN = union(negative);
  const share = (list, ...sp) => (list.length ? Math.round((100 * list.filter((x) => sp.includes(x.speaker)).length) / list.length) : 0);
  const { codes } = await resolveTenantLanguages(tenantId); const langs = countBy(items, (x) => labelFor(detectScriptLanguage(x.text, codes) || (/[a-z]{4}/i.test(x.text) ? 'en' : '')) || null);
  const strip = ({ list, tokens, best, pick, pair, filler, head, ask, ...i }) => i;
  const voices = ['media', 'public', 'party', 'partner', 'rival'].map((k) => ({ key: k, pos: sup.filter((x) => x.speaker === k).length, neg: crit.filter((x) => x.speaker === k).length })).filter((v) => v.pos + v.neg);
  const who = client;

  return {
    client: { name: who.full, short: who.short, isPerson: who.isPerson, state: who.state, app: who.app, logo: who.logo, partners: who.partnerCodes },
    period: { from, to, days: period.days }, generated_at: new Date().toISOString(),
    totals: {
      posts: items.filter((x) => x.kind === 'post').length, headlines: items.filter((x) => x.kind === 'news').length,
      languages: top(langs).filter(([l, n]) => l && !/unknown/i.test(l) && n >= Math.max(1, items.length * 0.01)).slice(0, 4).map(([l]) => l),
      supporting: sup.length, criticising: crit.length, general_praise: general.pos, positive_items: allP.length, positive_accounts: new Set(allP.map(accountOf)).size, positive_interactions: interactionsOf(allP),
      negative_items: allN.length, negative_rival_share: share(allN, 'rival'), support_share: { party: share(allP, 'party'), partner: share(allP, 'partner'), public: share(allP, 'public'), media: share(allP, 'media') },
    },
    positive: positive.map(strip), negative: negative.map(strip),
    voices, trend: bucketsOf(from, to, period.days, sup, crit), platforms: platformTable(sup, crit), leaders: client.isPerson ? [] : leaderTable(sup, crit, client), outlets: outletTable(items),
    districts: districtPanel(map, sup, crit, [...positive, ...negative], placesOf, client), figures: figuresOf(sup, client),
    // For the person who exports it; not printed in the report.
    review: { sided: sided.length, waiting, unnamed, read: reads.read + reads.kept, own_words: reads.plain, late: reads.late, model_down: reads.modelDown },
  };
};

/** "Pithapuram Development" → the second word is a capital only when the posts write it as a name. */
const sentenceCase = (title, list) => title.split(' ').map((w, i) => {
  if (!i || !/^[A-Z][a-z]{3,}$/.test(w)) return w; let up = 0; let low = 0;
  for (const x of list) { if (new RegExp(`(?<=[a-z,] )${w}\\b`).test(x.line)) up += 1; if (new RegExp(`\\b${w.toLowerCase()}\\b`).test(x.line)) low += 1; }
  return low > up ? w.toLowerCase() : w;
}).join(' ');

/** True when the title's first word is a name in the posts, so it keeps its capital inside a sentence. */
const NAMEY = (title, list) => { const w = title.split(' ')[0]; const rx = new RegExp(`(?<=[a-z,] )${escapeRx(w)}(?![a-z])`); return list.some((x) => rx.test(x.line)); };

const tenantRecord = async () => { const Tenant = require('../../models/Tenant'); const t = await Tenant.findOne({ id: getTenantId() }).lean(); return t || getTenantContext()?.tenant || {}; };

module.exports = { buildNarrativeBrief, parsePeriod, normalise, bucketsOf, tenantRecord };
