/**
 * romanised — Telugu, Hindi and the like typed in English letters ("kanapadithe aagipothadu").
 *
 * The translator leaves such a post as it is, and a model that has to guess can turn praise into
 * criticism. So its words are first put into their own script (Google's keyboard service, the same
 * provider as the translator, no key), in the language the tenant monitors, and then translated.
 * English words, capitals and numbers inside the post stay as they are.
 */
const { words } = require('./client');
const { STOP, GENERIC_STEMS, stem } = require('./subjects');

/** Languages the keyboard service writes from English letters. */
const SUPPORTED = new Set(['te', 'hi', 'kn', 'ta', 'ml', 'mr', 'gu', 'bn', 'pa', 'or', 'ur', 'ne', 'si', 'sa']);
/** English words that end the way Indian words do. */
const ENGLISH_VOWEL = new Set('media data area video also into onto idea agenda via photo radio menu criteria era drama extra camera visa pizza auto audio studio ratio zero hero metro taxi alibi you thou guru yoga'.split(' '));
const isEnglishWord = (w) => STOP.has(w) || GENERIC_STEMS.has(stem(w)) || ENGLISH_VOWEL.has(w);

/**
 * Whether the post is really in an Indian language. Its words end in a, i, u or o, which ordinary
 * English words hardly do; names are capitalised and do not count.
 */
const looksRomanised = (text) => {
  const t = String(text || '');
  if (/[^\u0000-\u024F\u2000-\u2BFF\s]/.test(t.replace(/\p{Extended_Pictographic}|\uFE0F|\u200D/gu, ''))) return false; // has a script of its own
  const plain = (t.match(/(?<![\p{L}@#])[a-z]{2,}(?![\p{L}])/gu) || []); const unknown = plain.filter((w) => !isEnglishWord(w)); const native = unknown.filter((w) => /[aiuo]$/.test(w));
  if (!native.length) return false;
  const all = words(t).filter((w) => /^[a-z]{2,}$/.test(w)).length;
  return (native.length >= 2 && native.length / plain.length >= 0.2) || (all < 14 && native.length / unknown.length >= 0.25 && native.length / plain.length >= 0.2);
};

const fetchScript = async (list, lang) => {
  const url = `https://inputtools.google.com/request?num=1&ie=utf-8&oe=utf-8&itc=${lang}-t-i0-und&text=${encodeURIComponent(list.join(' '))}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(6000) }); const j = await res.json();
  if (j?.[0] !== 'SUCCESS' || !Array.isArray(j[1])) throw new Error('no answer from the keyboard service');
  return pairs(j[1]);
};

/** The service answers a group of words as one phrase; word n of the answer is word n of the question. */
const pairs = (rows) => {
  const map = new Map();
  for (const [from, out] of rows) {
    const a = String(from || '').trim().split(/\s+/); const b = String(out?.[0] || '').trim().split(/\s+/);
    if (a.length === b.length) a.forEach((w, i) => { if (b[i] && b[i] !== w) map.set(w, b[i]); });
  }
  return map;
};

/** The post with its Indian words in their own script, or '' when that could not be done. */
const toScript = async (text, lang, ask = fetchScript) => {
  if (!SUPPORTED.has(lang)) return '';
  const parts = String(text || '').slice(0, 600).split(/(\s+)/); const want = [];
  const core = (p) => (p.match(/[A-Za-z]{2,}/) || [])[0];
  for (const p of parts) { const w = core(p); if (w && !/^[A-Z]+$/.test(w) && !/\d/.test(p) && !isEnglishWord(w.toLowerCase())) want.push(w); }
  if (!want.length) return '';
  const list = [...new Set(want)]; const map = new Map();
  for (let i = 0; i < list.length; i += 12) for (const [k, v] of await ask(list.slice(i, i + 12), lang)) if (v) map.set(k, v);
  return map.size ? parts.map((p) => { const w = core(p); return w && map.has(w) && !/\d/.test(p) ? p.replace(w, map.get(w)) : p; }).join('') : '';
};

module.exports = { looksRomanised, toScript, pairs, SUPPORTED };
