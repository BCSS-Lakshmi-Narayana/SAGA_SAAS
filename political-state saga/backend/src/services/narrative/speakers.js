/**
 * speakers — who is speaking: party | partner | rival | media | public.
 *
 * The roster decides first (services/brief/voiceRegistry). Most rosters hold few handles, so an
 * account the roster does not know is placed by its own name: a party's name or code from the
 * roster ("Babu Paluru JSP", "BJP Telangana"), or a word that news outlets everywhere use.
 * Everyone else is the public.
 */
const { classify } = require('../brief/voiceRegistry');
const { escapeRx } = require('./client');

const NEWS = /news|\bpress\b|times|express|\w*tv\b|\w*tv\d?$|\btv ?\d|media|chronicle|\blive\b|samachar|journal|patrika|bulletin|today|channel|radio|\bpost\b|\bdaily\b|digital|\bani\b|\bpti\b|\bians\b|hindu(stan)?\b|న్యూస్|వార్త|మీడియా|టీవీ|न्यूज़|न्यूज|समाचार|टीवी|मीडिया|ನ್ಯೂಸ್|ಸುದ್ದಿ|ಟಿವಿ|செய்தி|நியூஸ்|വാർത്ത|ന്യൂസ്|নিউজ|সংবাদ|સમાચાર|ન્યૂઝ|ਨਿਊਜ਼|ਖ਼?ਬਰ|ନ୍ୟୁଜ/i;

const memo = new WeakMap();
/** A test for one side's party names in an account name: whole words, or a code at either end of a handle. */
const nameTest = (names) => {
  if (!names.length) return () => false;
  const long = names.filter((n) => n.replace(/[^\p{L}\p{M}\p{N}]/gu, '').length >= 5); const short = names.filter((n) => /^[a-z]{3,5}$/i.test(n));
  const joined = long.map((n) => n.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, ''));
  const rx = short.length ? new RegExp(`(?:^|[^a-z])(?:${short.map(escapeRx).join('|')})(?![a-z])|(?:${short.map(escapeRx).join('|')})[\\d_]*$`, 'i') : null;
  const test = (handle, name) => {
    const flat = `${handle} ${name}`.toLowerCase().replace(/[^\p{L}\p{M}\p{N} ]/gu, ''); const tight = flat.replace(/ /g, '');
    return joined.some((n) => tight.includes(n)) || (!!rx && (rx.test(String(handle || '')) || rx.test(String(name || ''))));
  };
  /** "JanaSena Gudivada" is an office or a page; "Ram JSP" is a person who supports it. */
  test.page = (name) => { const t = String(name || '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, ''); return [...joined, ...short.map((s) => s.toLowerCase())].some((n) => t.startsWith(n)); };
  return test;
};

const rivalLeaders = (engine) => (engine.entityList || []).filter((e) => e.type === 'person' && e.alignment === 'opposition').flatMap((e) => [e.canonical, ...(e.aliases || [])]).filter((n) => /^\S{2,} \S{4,}/.test(String(n || '')));

/** { speaker, named }: `named` is false for private people, whose names a report does not print. */
const speakerOf = (engine, client, { kind, handle, name }) => {
  if (kind === 'news') return { speaker: 'media', named: true };
  // A page that carries a rival leader's full name ("… Times") speaks for that side, whatever it calls itself.
  if (!memo.has(client)) memo.set(client, { party: nameTest(client.ownPartyNames), rival: nameTest([...client.rivalPartyNames, ...rivalLeaders(engine)]), partner: nameTest(client.partnerNames) });
  const { voice, entity } = classify(engine, handle, name);
  if (voice === 'ours') { const e = engine.entities[entity]; return { speaker: e && !client.isOwn(e) ? 'partner' : 'party', named: true }; }
  if (voice === 'opposition') return { speaker: 'rival', named: true };
  if (voice === 'news') return { speaker: 'media', named: true };
  for (const [speaker, test] of Object.entries(memo.get(client))) if (test(handle, name)) return { speaker, named: test.page(name) };
  return NEWS.test(`${name || ''} ${String(handle || '').replace(/[_\d]+/g, ' ')}`) ? { speaker: 'media', named: true } : { speaker: 'public', named: false };
};

module.exports = { speakerOf, nameTest };
