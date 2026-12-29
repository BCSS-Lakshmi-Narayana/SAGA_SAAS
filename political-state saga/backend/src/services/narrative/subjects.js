/**
 * subjects — what the posts of a period are about, found from the posts.
 *
 * No list of schemes, issues or places exists here. The names that many posts share become the
 * subjects ("Jal Jeevan Mission"), each post counting once under its strongest one. The other posts
 * are filed under the standard subjects of heads.js; what fits none is general praise or criticism. The word lists below are plain English words that never name a subject on their own;
 * the client's own names come from its roster (client.plainWords).
 */
const fs = require('fs');
const path = require('path');
const { words, escapeRx } = require('./client');
const { headOf } = require('./heads');

const STOP = new Set(`a an the and or but nor so yet of in on at to for from by with without about into over under after before during between against through as is are was were be been being am do does did done have has had will would can could may might must shall should not no yes this that these those there here it its he him his she her they them their we us our you your i me my who whom whose which what when where why how all any both each few more most other some such only own same than too very just also even ever never now then again once out up down off if because while until per via vs etc says said say saying told tell tells asks asked ask calls called call claims claimed claim states stated new old good great best better big huge strong many much several one two three four five six seven eight nine ten first second last next day days today tomorrow yesterday year years month months week weeks time times ago soon still already always often since like being get gets got getting give gives gave given giving take takes took taken taking make makes made making go goes went going come comes came coming see sees saw seen seeing look looks know knows need needs want wants keep keeps let lets put puts show shows showed shown use used uses using way ways thing things lot really well back every everyone anyone someone nobody people person man men mr mrs ms dr sri shri smt garu ji sir madam brother anna annayya`.split(/\s+/));
/** Report English: true of any post for or against anybody, so never a subject by itself. */
const GENERIC = new Set(`support supports supported supporter supporters supporting praise praises praised praising criticise criticises criticised criticize criticizes criticized criticism critic critics attack attacks attacked attacking mock mocks mocked question questions questioned blame blames blamed accuse accuses accused allegation allegations comment comments remark remarks statement statements speech speeches speak speaks spoke speaking press conference interview reaction response reply news video videos live post posts photo photos image page channel media update updates latest breaking exclusive highlight highlights watch share public leader leaders leadership party parties politics political politician government govt state chief minister ministers deputy cm dcm pm mla mlas mp mps mlc president secretary member members worker workers activist activists cadre fan fans follower followers official officials office department constituency district area region meeting meetings meet meets met event events programme program programs programmes visit visits visited visiting attend attends attended participate participated part gathering work works worked working service services development develop developed developing progress issue issues problem problems matter matters action actions plan plans planned decision role effort efforts change changes changed bring brings brought rule power vote votes voter voters voting win wins won victory defeat election elections poll polls campaign alliance coalition opposition assembly parliament welfare scheme schemes project projects family families friend friends life love respect thank thanks thanked wish wishes wished congratulate congratulates congratulated congratulations welcome welcomes welcomed greeting greetings birthday honour honor proud pride hope hopes happy inspire inspiring vision commitment committed dedication dedicated promise promises promised future society country nation nationwide india indian world real true truth clear full high low number total various different important special general local presence popularity popular celebrate celebrates celebrated celebration describe describes mention mentions mentioned discuss discusses discussed discussion express expresses expressed regarding including towards toward along behind lead leads led leading help helps helped helping stand stands stood standing join joins joined joining continue continues become becomes became believe believes feel feels think thinks seem seems amid among across senior former current people's behaviour attitude politically strength powerful impact quality appreciation gratitude admiration governance administration administrative review reviews removal growth expansion village villages case cases head conference duty duties order orders ordered result results direct directs directed control rural urban local body bodies win winning active activity activities complete completed completion start started starting new launch launched launches inaugurate inaugurated organise organised organized misuse initiate initiated initiates initiative initiatives inauguration approach showcase showcased showcases highlight emphasis emphasized emphasizes propose proposed announce announced announces announcement prime accusation accusations accuse city town mandal taluk tehsil nagar block conclave comparison compare compared central centre national urge urges urged request requests requested address addressed addresses resolve resolved resolves solve solved solves solution solutions improve improved improvement improvements focus focused transform transforms transformed transformation concern concerns claim incident incidents involvement transparency strategy management performance prediction recognition representation responsibility responsibilities crore crores lakh lakhs rs rupees percent`.split(/\s+/));

/** A state's name says where, not what: the words of every state with a bundled map. */
const STATES = (() => { try { return fs.readdirSync(path.join(__dirname, '../../data/maps/states')).flatMap((f) => f.replace(/\..*$/, '').split('-')).filter((w) => w.length > 2 && w !== 'and'); } catch { return []; } })();

const stem = (w) => { const t = w.replace(/['’]s?$/, '').replace(/(\p{L}{4,})\d+$/u, '$1'); return t.length > 4 && /[^s]ies$/.test(t) ? `${t.slice(0, -3)}y` : t.length > 4 && /(sh|ch|x|ss)es$/.test(t) ? t.slice(0, -2) : t.length > 3 && /[^su]s$/.test(t) ? t.slice(0, -1) : t; };
const GENERIC_STEMS = new Set([...GENERIC].map(stem));

/** Runs of neighbouring words that may form a name; a stop word, a client word or punctuation ends a run. */
const runsOf = (text, plain) => {
  const runs = [];
  for (const piece of String(text || '').split(/[.,;:!?()[\]"“”/|–—]+|\s-\s/)) {
    let run = []; let at = -1; // the first word of a sentence is capitalised whatever it is
    for (const raw of piece.split(/\s+/)) {
      const surface = raw.replace(/^[^\p{L}\p{N}₹]+|[^\p{L}\p{N}]+$/gu, '').replace(/['’]s$/, '');
      at += 1;
      const parts = surface.includes('-') ? surface.split('-') : [surface];
      for (const part of parts) {
        const low = part.toLowerCase();
        if (!low || low.length < 2 || STOP.has(low) || plain.has(low) || /^\d+$/.test(low)) { if (run.length) runs.push(run); run = []; } else { if (!run.length) run.at = at; run.push({ k: stem(low), s: part }); }
      }
    }
    if (run.length) runs.push(run);
  }
  return runs;
};

const accountOf = (x) => String(x.handle || x.name || x.id).toLowerCase();
const distinct = (list, f) => new Set(list.map(f)).size;

/** Every phrase of one to three words in an item, with how it was written. */
const phrasesOf = (x, plain) => {
  const out = new Map();
  const add = (runs, where) => {
    for (const run of runs) for (let i = 0; i < run.length; i += 1) for (let n = 1; n <= 3 && i + n <= run.length; n += 1) {
      const part = run.slice(i, i + n); const generic = part.filter((p) => GENERIC_STEMS.has(p.k)).length;
      // A phrase needs a word of its own, and may not hang on a general word at the start.
      if (generic === n || (n > 1 && part.some((p, j) => j > 0 && p.k === part[j - 1].k))) continue;
      const key = part.map((p) => p.k).join(' '); const e = out.get(key) || { n, surface: part.map((p) => p.s).join(' '), subject: false, line: false };
      if (where === 'subject') e.subject = true; else if (where === 'line') { e.line = true; if (i > 0 || run.at > 0) e.named = e.named || part.every((p) => /^\p{Lu}/u.test(p.s)); e.surface = part.map((p) => p.s).join(' '); }
      out.set(key, e);
    }
  };
  add(runsOf(x.reading.subject, plain), 'subject'); add(runsOf(x.line, plain), 'line');
  // The full wording helps only for names of two words and more; single words are too common in it.
  for (const run of runsOf(`${x.reading.english || ''} . ${x.title || ''}`, plain)) for (let i = 0; i < run.length; i += 1) for (let n = 2; n <= 3 && i + n <= run.length; n += 1) {
    const part = run.slice(i, i + n); if (part.every((p) => GENERIC_STEMS.has(p.k))) continue;
    const key = part.map((p) => p.k).join(' '); if (!out.has(key)) out.set(key, { n, surface: part.map((p) => p.s).join(' '), subject: false, line: false });
  }
  return out;
};

const titleFrom = (surfaces, list) => {
  const best = [...surfaces.entries()].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0][0];
  // "cause notices" is always "show cause notices" in the posts: keep the word that comes with it.
  const before = new Map(); const rx = new RegExp(`(?<![\\p{L}])(\\p{L}{3,})[ -]${escapeRx(best).replace(/ /g, '[ -]')}(?!\\p{L})`, 'iu');
  for (const x of list) { const w = `${x.line} ${x.reading.subject}`.match(rx)?.[1].toLowerCase(); if (w && !/^(the|and|for|from|with|over|about|after|new|his|her|their|issued?|issues)$/.test(w)) before.set(w, (before.get(w) || 0) + 1); }
  const [w, n] = [...before.entries()].sort((a, b) => b[1] - a[1])[0] || []; let t = best.includes(' ') && n / list.length >= 0.6 ? `${w} ${best}` : best;
  // "Jal Seva" is always the "Jal Seva plant": keep the thing it is.
  const next = new Map(); const rx2 = new RegExp(`(?<![\\p{L}])${escapeRx(best).replace(/ /g, '[ -]')} (\\p{L}{4,})(?!\\p{L})`, 'iu');
  for (const x of list) { const y = `${x.line} ${x.reading.subject}`.match(rx2)?.[1].toLowerCase(); if (y && !STOP.has(y)) next.set(y, (next.get(y) || 0) + 1); }
  const [z, k] = [...next.entries()].sort((a, b) => b[1] - a[1])[0] || []; if (k / list.length >= 0.6) t = `${t} ${z}`;
  return t[0].toUpperCase() + t.slice(1);
};

/** One word says little ("Scam"): the readings' own phrase that holds it and fits the group best. */
const phraseFor = (key, list, plain) => {
  const count = new Map(); for (const x of list) for (const w of new Set(words(`${x.line} ${x.reading.subject}`).map(stem))) count.set(w, (count.get(w) || 0) + 1);
  let best = null;
  for (const x of list) {
    const s = String(x.reading.subject || '').trim(); const w = words(s); if (w.length < 2 || w.length > 6 || !w.map(stem).includes(key)) continue;
    const own = [...new Set(w.filter((y) => !STOP.has(y) && !plain.has(y)).map(stem))]; if (own.length < 2) continue;
    const score = own.reduce((t, y) => t + (count.get(y) || 0), 0) / own.length - Math.abs(own.length - 3) * 0.2;
    if (!best || score > best.score) best = { s, score };
  }
  return best ? best.s[0].toUpperCase() + best.s.slice(1) : '';
};

/** "CM X", "actor X", "X praised …": somebody outside the roster, not a subject. */
const isSomebody = (surfaces, list) => {
  const name = `(?:${surfaces.map((x) => escapeRx(x)).join('|')})`; const rx = new RegExp(`(?:\\b(?:CM|Chief Minister|Minister|MP|MLA|MLC|Shri|Sri|Smt|Mr|Mrs|Ms|Dr|leader|actor|director|journalist|advocate|analyst)\\.? (?:\\w+ )?${name}|${name}(?: \\w+)? (?:prais|prefer|choos|chose|says|said|criticis|wish|congratulat|ask|play|act))`, 'i');
  return list.filter((x) => rx.test(x.line)).length / list.length >= 0.4;
};

/**
 * @param {Array} items one side's items: { id, line, reading, title, handle, name }
 * @param {object} o { client, floor, side }
 * @returns {Array} [{ key, title, tokens, person, filler, head, icon, list }] strongest first
 */
const findSubjects = (items, { client, floor, side }) => {
  const plain = new Set([...client.plainWords, ...STATES]); const people = new Set(client.leaderNames.flatMap(words).map(stem));
  const ownNames = (client.ownPeople || []).map((e) => words(e.canonical).map(stem)); const isOwnPerson = (key) => ownNames.some((n) => key.split(' ').every((w) => n.includes(w)));
  const others = client.leaderNames.filter((n) => !(client.ownPeople || []).some((e) => e.canonical === n)).filter((n) => n.length >= 5);
  const otherRx = others.length ? new RegExp(`(?<![A-Za-z])(?:${others.map(escapeRx).join('|')})(?![A-Za-z])`, 'i') : /(?!)/;
  const usable = items.filter((x) => !['film', 'personal'].includes(x.reading.kind));
  const phrases = new Map(usable.map((x) => [x.id, phrasesOf(x, plain)]));
  // "Panchayati" and "Panchayat" are one word when both are in use.
  const vocab = new Set([...phrases.values()].flatMap((m) => [...m.keys()].filter((k) => !k.includes(' '))));
  const same = (w) => (w.length >= 8 ? [w.slice(0, -1), w.slice(0, -2)].find((s) => s.length >= 7 && vocab.has(s)) || w : w);
  for (const [id, m] of phrases) phrases.set(id, new Map([...m].map(([k, v]) => [k.split(' ').map(same).join(' '), v])));
  const phraseOnly = (x) => ['thin', 'cheer'].includes(x.reading.kind);
  const shared = (w) => client.leaderNames.filter((n) => words(n).map(stem).includes(w)).length > 1;
  const says = (x) => !phraseOnly(x);
  let left = usable.filter(says);
  const groups = [];
  // An outlet is who said it, not what it is about.
  const outlets = new Set(items.filter((x) => x.speaker === 'media').flatMap((x) => [x.name, x.handle]).map((n) => words(n).map(stem).join(' ')).filter(Boolean));

  while (groups.length < 24) {
    const table = new Map();
    for (const x of left) for (const [key, p] of phrases.get(x.id)) { const e = table.get(key) || { n: p.n, list: [], subject: 0, read: 0, named: 0, surfaces: new Map() }; e.list.push(x); if (p.subject) e.subject += 1; if (p.subject || p.line) e.read += 1; if (p.named) e.named += 1; e.surfaces.set(p.surface, (e.surfaces.get(p.surface) || 0) + 1); table.set(key, e); }
    let best = null;
    for (const [key, e] of table) {
      if (outlets.has(key) || e.list.length < floor || distinct(e.list, accountOf) < 2 || distinct(e.list, (x) => x.line.toLowerCase()) < 2) continue;
      // It has to be what the posts are about, not a word that happens to be in them.
      // An ordinary word ("youth") needs far more of that than a name ("Uppada") or a phrase.
      // A leader's name is a subject only when the posts are about that person, and a surname that several leaders share never is.
      const person = key.split(' ').every((w) => people.has(w) || GENERIC_STEMS.has(w)); if (person && (!isOwnPerson(key) || e.subject / e.list.length < 0.5 || (e.n === 1 && shared(key)))) continue;
      const about = e.subject / e.list.length; const named = e.named / e.list.length >= 0.5;
      // Only a name makes a subject of its own; an ordinary phrase ("cause notices") is what the standard subjects are for.
      if (!named || e.read / e.list.length < 0.5) continue;
      // One word is a place, a film or a surname more often than a subject, so it has to stand out; and never where a standard subject holds it.
      if (e.list.length < (e.n === 1 ? Math.max(floor + 2, items.length * 0.04) : floor + 1) || (e.n === 1 && headOf({ reading: { subject: `about ${key} here` } }, side))) continue;
      if (!isOwnPerson(key) && isSomebody([...e.surfaces.keys()], e.list)) continue;
      const score = e.list.length * (1 + 0.45 * (e.n - 1)) * (0.75 + 0.5 * about);
      if (!best || score > best.score || (score === best.score && key < best.key)) best = { key, score, ...e };
    }
    if (!best) break;
    const taken = new Set(best.list.map((x) => x.id));
    groups.push({ key: best.key, tokens: best.key.split(' '), title: (best.n === 1 && phraseFor(best.key, best.list, plain)) || titleFrom(best.surfaces, best.list), list: best.list });
    left = left.filter((x) => !taken.has(x.id));
  }

  // "Panchayat funds" and "panchayat roads" are one conversation; two people who share a name are not.
  for (let i = 0; i < groups.length; i += 1) for (let j = groups.length - 1; j > i; j -= 1) {
    const own = (g) => g.tokens.filter((t) => !GENERIC_STEMS.has(t) && !people.has(t));
    if (own(groups[i]).some((t) => own(groups[j]).includes(t))) { groups[i].list.push(...groups[j].list); groups.splice(j, 1); }
  }
  for (const g of groups) g.person = g.tokens.every((t) => people.has(t) || GENERIC_STEMS.has(t));

  // A slogan or a short cheer that names one of the subjects belongs to it.
  let rest = [...left, ...usable.filter(phraseOnly)];
  for (const g of groups) if (!g.person) { const mine = rest.filter((x) => phrases.get(x.id).has(g.key)); g.list.push(...mine); const gone = new Set(mine); rest = rest.filter((x) => !gone.has(x)); }

  /** Named with an office, or known from the roster, and not one of the client's own. */
  const otherLeader = (t) => otherRx.test(t) || [...t.matchAll(/\b(?:CM|Chief Minister|Minister|Governor|President) (?:Mr\.? |Shri |Sri )?([A-Z][\w.]+(?: [A-Z]\w+)+)/g)].some((m) => !ownNames.some((n) => words(m[1]).map(stem).filter((w) => n.includes(w)).length >= Math.min(2, n.length)));
  // The other posts by their standard subject; one with too few posts stays with the general ones.
  const enough = (list) => list.length >= floor && distinct(list, accountOf) >= 2;
  const heads = new Map();
  for (const x of rest) { const h = headOf(x, side, { otherLeader }); if (h) { const e = heads.get(h.key) || { h, list: [] }; e.list.push(x); heads.set(h.key, e); } }
  for (const { h, list } of heads.values()) if (enough(list)) { groups.push({ key: h.key, tokens: [], title: h[side], head: h.key, icon: h.icon, ask: h.ask, list }); const gone = new Set(list); rest = rest.filter((x) => !gone.has(x)); }
  if (enough(rest)) groups.push({ key: 'general', tokens: [], filler: true, title: side === 'pos' ? `Direct praise for ${client.short}` : `Other criticism of ${client.short}`, list: rest });
  return groups.sort((a, b) => !!a.filler - !!b.filler || b.list.length - a.list.length || (a.key < b.key ? -1 : 1));
};

module.exports = { findSubjects, stem, STOP, GENERIC_STEMS };
