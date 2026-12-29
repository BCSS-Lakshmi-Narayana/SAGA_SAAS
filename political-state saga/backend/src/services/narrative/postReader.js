/**
 * postReader — what a post says, in one English line, and what it is about.
 *
 * The analysis pipeline stores a verdict (supports / criticises the client) and a safety note; it
 * does not store what the post SAYS. The Narrative Brief needs that, so each post that takes a
 * side is read once: translated when it is not in English, then the tenant's own model writes the
 * line and names the subject. The reading is kept on the post (`narrative_reading`), so a post is
 * never read twice and a second report is fast.
 *
 * The model never decides a number or a side here. Its line is checked against the post (no figure
 * that is not in the text, no other script, no filler); a line that fails is replaced by the
 * post's own first sentence. With no model available the report is still made from those sentences.
 */
const crypto = require('crypto');
const translationService = require('../translationService');
const { chatJson } = require('../llmGateway');
const ollamaQueue = require('../pipeline/ollamaQueue');
const { resolveTenantLanguages } = require('../tenantLanguageService');
const { looksRomanised, toScript, SUPPORTED } = require('./romanised');
const { words } = require('./client');
const { withTenantId } = require('../../utils/tenantFilter');

/** The two verdicts the brief counts: said about the client itself, not about a rival. */
const DIRECT = ['pro_client', 'anti_client'];
const VERSION = 4; // raise it when the prompt changes, so old readings are made again
const isCurrent = (saved) => !!saved && saved.v === VERSION;
const BATCH = 6;
/** Batches asked at once: as many as this app may send to the model, fewer for work nobody waits for. */
const PARALLEL = Math.max(1, Number(process.env.NARRATIVE_READ_PARALLEL) || ollamaQueue.MAX);
const parallelFor = (priority) => (priority === 'bulk' ? Math.min(2, PARALLEL) : PARALLEL);
const TEXT_LIMIT = 420;
const NON_LATIN = /[\u0600-\u06FF\u0750-\u077F\u0900-\u0DFF\u1C50-\u1C7F]/;
const FOREIGN = /[\u0600-\u06FF\u0750-\u077F\u0900-\u0DFF\u1C50-\u1C7F\u0E00-\u0E7F\u3000-\u9FFF\uAC00-\uD7AF\u0400-\u04FF]/;

const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const DECOR = /\p{Extended_Pictographic}|\p{Emoji_Modifier}|\uFE0F|\u200D|[\u{1F1E6}-\u{1F1FF}]/gu;
/** "#JalJeevanMission" carries the subject as often as the sentence does. */
const tagWords = (s) => [...new Set((String(s || '').match(/#[\p{L}\p{M}\p{N}_]+/gu) || []).map((t) => squash(t.slice(1).replace(/_/g, ' ').replace(/([a-z\d])([A-Z])/g, '$1 $2'))))].slice(0, 8);
/** The words of the post, without links, tags, handles and pictures. */
const cleanPost = (s) => squash(String(s || '').normalize('NFKC').replace(/https?:\/\/\S+|www\.\S+/g, ' ').replace(/Media Count: \d+/g, ' ').replace(/(^|\s)RT @\w+:/g, ' ')
  .replace(/[@#][\p{L}\p{M}\p{N}_]+/gu, ' ').replace(DECOR, ' ').replace(/[*_~|•►▶]+/g, ' ').replace(/([.!?…=-])\1{2,}/g, '$1')).replace(/^[\s.,:;–-]+/, '');
const hashOf = (text) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);

const firstSentence = (s, max = 150) => {
  const t = cleanPost(s); const one = t.split(/(?<=[.!?।])\s/)[0]; const c = one.length >= 25 ? one : t;
  return c.length <= max ? c : `${c.slice(0, max).replace(/\s+\S*$/, '')}…`;
};

const digitsOf = (s) => (String(s || '').normalize('NFKC').replace(/(\d)[,](?=\d)/g, '$1').match(/\d+(?:\.\d+)?/g) || []);
const FILLER = /\bundefined\b|\bn\/a\b|no clear|not clear|unclear|the (post|text|author|user|tweet|speaker)\b|this (post|text|tweet)\b|a user\b|mentioned by/i;
const TITLES = /^(Chief|Minister|Deputy|Prime|President|Government|State|District|Party|Union|Member|Assembly|Parliament|India|Leader)/;
const isEnglish = (t) => !!String(t || '').trim() && !NON_LATIN.test(t) && !looksRomanised(t);
/** Remarks about the post instead of what it says. */
const REMARK = /\bis (discussed|mentioned|referenced)\b|without (providing|giving|any) (context|detail)|\bno context\b|\b(expresses|shows) (support|enthusiasm|excitement) for\b/i;
/** The model's line, or '' when it does not hold up against the post it describes. */
const checkLine = (line, source, names = '') => {
  const t = squash(line).replace(/^["'“”]+|["'“”]+$/g, '');
  const n = t.split(' ').length;
  if (n < 4 || n > 32 || FOREIGN.test(t) || FILLER.test(t) || REMARK.test(t)) return '';
  const known = new Set(digitsOf(source));
  if (digitsOf(t).some((d) => !known.has(d))) return '';
  // A name the post does not carry was made up. Spellings differ, so the first letters are compared.
  const has = `${source} ${names}`.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  if ((t.match(/(?<=\S )[A-Z][a-z]{3,}/g) || []).some((w) => !has.includes(w.slice(0, 4).toLowerCase()) && !TITLES.test(w))) return '';
  return `${t[0].toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? '' : '.'}`;
};
/** A private person's own name, as the account shows it: it may not appear in a report. */
const namesHidden = (line, hide, source) => {
  if (!hide) return false;
  const said = new Set(words(source)); const own = words(hide).filter((w) => w.length >= 4 && !said.has(w)); const has = new Set(words(line));
  return own.some((w) => has.has(w));
};
const checkSubject = (subject) => {
  const t = squash(subject).replace(/^["'“”]+|["'“”.]+$/g, '');
  return !t || t.length > 60 || t.split(' ').length > 8 || FOREIGN.test(t) || FILLER.test(t) ? '' : t;
};

const promptFor = (client, side, posts) => { const who = client.isPerson ? client.full : `the ${client.full}`; return `You read social media posts and news headlines for a report about ${who}${client.state ? ` in ${client.state}, India` : ''}.
Every item below ${side === 'pos' ? 'SUPPORTS' : 'CRITICISES'} ${who}${client.isPerson ? '' : ' or its leaders'}.
For every item write a line, a subject and a kind.
line: one complete English sentence of 10 to 22 words that tells a reader who has not seen the item what it says: who did or said what, about what, where. Keep the names of people, schemes and places, and any amount. Do not judge it and do not mention "the post".
subject: what it is about, 2 to 5 words, as a newspaper would file it: the scheme, issue, event or place. Never only a leader's name, the party's name, or one general word like "governance", "praise", "criticism", "meeting" or "development".
kind: "politics"; "cheer" for a slogan or praise with no fact in it; "film" for films, songs and fans; "personal" for a birthday, wedding, festival, greeting or condolence.
Use only what the item says. If it is unclear, keep the sentence close to its words.
Example item: Minister Rao garu inspected the new bridge at Kotur, says 12 villages will get bus service by June. Great work sir
Example answer: {"1":["Minister Rao inspected the new bridge at Kotur and said 12 villages will get a bus service by June.","Kotur bridge and bus service","politics"]}
Answer only with one JSON object. It must have all ${posts.length} item numbers, 1 to ${posts.length}, each with [line, subject, kind].

${posts.map((x, i) => `${i + 1}. ${x.by ? `[${x.by}] ` : ''}${x.english.slice(0, TEXT_LIMIT)}${x.tags.length ? ` (tags: ${x.tags.join(', ')})` : ''}`).join('\n')}`; };

/** The answer by item number. The model leaves items out now and then; those are asked again. */
const rowsOf = (answer) => {
  const out = new Map();
  if (!answer || typeof answer !== 'object') return out;
  const list = Array.isArray(answer.items) ? answer.items.map((x, i) => [x?.n ?? i + 1, x]) : Object.entries(answer);
  for (const [n, v] of list) {
    const row = Array.isArray(v) ? { line: v[0], subject: v[1], kind: v[2] } : v;
    if (Number.isInteger(Number(n)) && row && typeof row === 'object') out.set(Number(n), row);
  }
  return out;
};

/**
 * "personal" and "film" leave a post out of the subjects, so the text has to show it: the model
 * files an arrest or a food-safety review as "personal" when it names one person.
 */
const PERSONAL = /birthday|wedding|marriage|married|bride|anniversar|festival|happy|greeting|wish(es|ed)?\b|congratulat|condolence|passed away|demise|\bdeath\b|\bdied\b|tribute|\brip\b|om shanti|homage/i;
const FILM = /film|movie|cinema|song|trailer|teaser|box office|actor|actress|\bfans?\b|director|\bstar\b|music|dance|\brecords?\b|collection/i;
const kindOf = (kind, text) => (kind === 'cheer' || (kind === 'personal' && PERSONAL.test(text)) || (kind === 'film' && FILM.test(text)) || kind === 'thin' ? kind : 'politics');

const inTime = (p, ms) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error('timeout')), ms); })]).finally(() => clearTimeout(t)); };
const pool = async (list, size, work) => { const q = [...list]; await Promise.all(Array.from({ length: Math.min(size, q.length) }, async () => { while (q.length) await work(q.shift()); })); };

/**
 * Fill `x.reading` for every item: { line, subject, kind, english, by }.
 *
 * @param {Array} items  { store, _id, side: 'pos'|'neg', text, by, hide, eng, saved }  `saved` is the stored
 *   reading; `by` the name of a page or a leader; `hide` the name of a private person
 * @param {object} o     { client, tenantId, until, max, priority, onProgress }
 *   until: stop asking the model at this time (ms); max: at most this many posts are read now, the
 *   most seen first. Whatever is left uses its own first sentence and is read by the next run.
 * @returns {{ read, kept, plain, late, modelDown }} `late` were not reached before `until`
 */
const readPosts = async (items, { client, tenantId, until = Infinity, max = Infinity, priority = 'routine', onProgress = () => {}, deps = {} } = {}) => {
  const ask = deps.chatJson || chatJson; const translate = deps.translate || ((t) => translationService.translate(t, 'en'));
  const save = deps.save || ((x, reading) => x.store.updateOne(withTenantId(tenantId, { _id: x._id }), { $set: { narrative_reading: reading } }, { timestamps: false }));
  const groups = new Map(); // the same wording is read once, however many accounts posted it
  let kept = 0; const thin = [];
  for (const x of items) {
    const source = cleanPost(x.text); const tags = tagWords(x.text); const key = `${hashOf(`${source}|${tags.join('|')}`)}`;
    if (isCurrent(x.saved) && x.saved.hash === key && x.saved.side === x.side && !namesHidden(x.saved.line, x.hide, source)) { x.reading = { ...x.saved, kind: kindOf(x.saved.kind, `${x.saved.english} ${source}`) }; kept += 1; continue; }
    // A slogan or a lone name says nothing to read.
    if (source.split(' ').filter((w) => /[\p{L}\p{N}]{2,}/u.test(w)).length < 3 && tags.length < 2) { x.reading = { v: VERSION, hash: key, side: x.side, line: '', subject: '', kind: 'thin', english: NON_LATIN.test(source) ? '' : source, by: 'rule', at: new Date() }; thin.push(x); continue; }
    const g = groups.get(`${key}${x.side}`) || { key, side: x.side, source, tags, by: squash(String(x.by || '').replace(DECOR, '')).slice(0, 40), hide: '', eng: 0, list: [] };
    g.list.push(x); g.eng = Math.max(g.eng, x.eng || 0); g.hide = `${g.hide} ${x.hide || ''}`.trim(); groups.set(`${key}${x.side}`, g);
  }
  await pool(thin, 6, (x) => save(x, x.reading).catch(() => {}));
  // The most seen first; among equals the wording most accounts used.
  const todo = [...groups.values()].sort((a, b) => b.eng - a.eng || b.list.length - a.list.length);
  const total = todo.length; let done = 0; let read = 0; let modelDown = false; let failures = 0; let late = 0;
  const parallel = parallelFor(priority);
  const report = () => onProgress({ done, total });
  report();

  const finish = async (g, r) => {
    const reading = { v: VERSION, hash: g.key, side: g.side, english: g.english || '', at: new Date(), ...r };
    for (const x of g.list) x.reading = reading;
    if (r.by === 'model' || r.tried) { delete reading.tried; if (r.by === 'model') read += 1; await Promise.all(g.list.map((x) => save(x, reading).catch((e) => console.warn(`[narrative] reading not saved: ${e.message}`)))); }
    done += 1; report();
  };
  const plain = (g, tried) => finish(g, { ...(tried ? { tried } : {}), line: g.english ? firstSentence(g.english) : '', subject: '', kind: g.english ? 'politics' : 'thin', by: 'text' });

  const script = deps.toScript || toScript;
  let native = null; // the tenant's first language that is written in English letters too
  const nativeLang = async () => { if (native === null) native = deps.language || ((await resolveTenantLanguages(tenantId)).codes || []).find((l) => SUPPORTED.has(l)) || ''; return native; };
  // Started once per wording, ahead of the batch that needs it.
  const english = (g) => {
    if (g.english !== undefined) return Promise.resolve();
    if (!g.translating) g.translating = (async () => {
      let t = '';
      if (isEnglish(g.source)) t = g.source;
      else if (looksRomanised(g.source)) {
        try { const s = await script(g.source, await nativeLang()); if (s) t = cleanPost(await inTime(translate(s, 'en'), 8000)); } catch { /* not readable */ }
      } else for (let i = 0; i < 2 && !t; i += 1) { try { t = cleanPost(await inTime(translate(g.source.slice(0, 700)), 8000)); } catch { /* once more */ } }
      g.english = isEnglish(t) ? t : '';
    })();
    return g.translating;
  };

  /** Ask about one batch; returns the wordings that still have no usable line. */
  const readBatch = async (batch) => {
    await Promise.all(batch.map(english));
    if (modelDown) return batch;
    if (Date.now() >= until) { late += batch.length; return batch; }
    // Without a translation the model reads the original; it manages headlines that way.
    const posts = batch.map((g) => ({ ...g, english: g.english || g.source }));
    let rows = new Map();
    try {
      const answer = await ask({ prompt: promptFor(client, batch[0].side, posts), temperature: 0.1, maxTokens: 130 * batch.length, priority, tenantId, timeoutMs: 120000 });
      // The gateway answers null, without an error, when no provider could answer.
      if (!answer) throw new Error('no answer');
      failures = 0; rows = rowsOf(answer); for (const g of batch) g.asked = true;
    } catch (e) { failures += 1; if (failures >= 3 && !modelDown) { modelDown = true; console.warn(`[narrative] the model is not answering (${e.message}); using the posts' own words`); } }
    const missing = [];
    for (const [i, g] of batch.entries()) {
      const row = rows.get(i + 1); const line = row && (g.english || NON_LATIN.test(g.source)) && checkLine(row.line, `${g.source} ${g.english || ''} ${g.tags.join(' ')}`, `${g.by} ${client.ownNames.join(' ')} ${client.leaderNames.join(' ')} ${client.state}`);
      if (line && !namesHidden(line, g.hide, `${g.source} ${g.english}`)) await finish(g, { line, subject: checkSubject(row.subject), kind: kindOf(row.kind, `${g.english} ${g.source} ${line}`), by: 'model' });
      else missing.push(g);
    }
    return missing;
  };
  const inBatches = (list, size) => {
    const out = [];
    for (const side of ['pos', 'neg']) { const l = list.filter((g) => g.side === side); for (let i = 0; i < l.length; i += size) out.push(l.slice(i, i + size)); }
    return out.sort((a, b) => b[0].eng - a[0].eng);
  };
  const pass = async (list, size) => { const missing = []; await pool(inBatches(list, size), parallel, async (b) => { missing.push(...await readBatch(b)); }); return missing; };

  const now = todo.slice(0, max); const later = todo.slice(max);
  const ahead = pool(now, 8, english);
  // The model only invents a meaning for Indian words in English letters: without a translation it is not asked.
  const lost = []; const readable = [];
  for (const g of now) (looksRomanised(g.source) ? lost : readable).push(g);
  const first = pass(readable, BATCH);
  await pool(lost, 8, english);
  const found = lost.filter((g) => g.english); const unread = lost.filter((g) => !g.english); for (const g of unread) g.asked = true;
  let missing = [...await first, ...(found.length ? await pass(found, BATCH) : [])];
  await ahead;
  // Left out or not good enough: asked again in smaller groups, then one by one.
  for (const size of [3, 1]) { if (!missing.length || modelDown || Date.now() >= until) break; late = 0; missing = await pass(missing, size); }
  // What still has no line keeps its own first sentence. Only a post the model has seen is settled.
  await pool([...missing, ...unread, ...later], 6, async (g) => { if (Date.now() < until || !NON_LATIN.test(g.source)) await english(g); await plain(g, !!g.asked && !modelDown); });
  late += later.length;
  return { read, kept, plain: total - read, late, modelDown: modelDown || (failures > 0 && read === 0) };
};

module.exports = { readPosts, cleanPost, tagWords, firstSentence, checkLine, checkSubject, squash, digitsOf, isEnglish, NON_LATIN, VERSION, DIRECT, isCurrent, kindOf, rowsOf };
