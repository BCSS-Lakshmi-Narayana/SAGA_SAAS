/**
 * writer — a card's title, and which of the period's lines explain it and are worth repeating. One
 * short question per subject to the tenant's own model.
 *
 * The model never writes a message: rewording turned "ordered to complete" into "completed". It
 * answers with line numbers, and with a title that must be made of the lines' own words. Without an
 * answer the caller keeps the title found from the posts and picks the lines itself.
 */
const { chatJson } = require('../llmGateway');
const { squash, digitsOf } = require('./postReader');
const { stem, STOP, GENERIC_STEMS } = require('./subjects');
const { words } = require('./client');

const keysOf = (s) => new Set(words(s).filter((w) => !STOP.has(w) && w.length > 2).map(stem));

/** A title is kept when its words are the posts' words. */
const checkTitle = (title, lines, client) => {
  const t = squash(title).replace(/^["'“”]+|["'“”.]+$/g, ''); const n = t.split(' ').length; const text = lines.join(' ');
  if (n < 2 || n > 8 || t.length > 46 || /[^\x20-\x7E₹’‘–]/.test(t) || digitsOf(t).some((d) => !digitsOf(text).includes(d))) return '';
  const own = [...keysOf(t)].filter((w) => !GENERIC_STEMS.has(w) && !client.plainWords.has(w));
  if (!own.length || !own.some((w) => keysOf(text).has(w))) return '';
  if (/\b(support|praise|criticism|critici[sz]ed?|allegations?) (for|of|against|by)\b/i.test(t) && own.length < 2) return '';
  return `${t[0].toUpperCase()}${t.slice(1)}`;
};
const titlePrompt = (client, side, lines) => `These lines are from posts and headlines that ${side === 'pos' ? 'support' : 'criticise'} ${client.short}${client.state ? ` (${client.state}, India)` : ''}. They were grouped because they are about the same subject.
"title": the subject in 3 to 6 words, the way a report heading names it. Use the lines' own names and words. Do not write ${client.short}'s name. Do not write "support", "praise" or "criticism".
"best": the numbers of the 3 lines that explain the subject best.${side === 'pos' ? `
"message": the number of the one line with the clearest good fact for ${client.isPerson ? `${client.short}'s team` : 'the party'} to repeat in public.` : ''}
Use only what the lines say. Answer only with JSON: {"title":"","best":[1]${side === 'pos' ? ',"message":1' : ''}}

${lines.map((l, i) => `${i + 1}. ${l}`).join('\n')}`;

/** A title has to fit the group, not one of its posts: its own words are in enough of the lines. */
const titleFits = (title, tokens, lines, client) => {
  const own = [...keysOf(title)].filter((w) => !GENERIC_STEMS.has(w) && !client.plainWords.has(w));
  if (own.some((w) => tokens.includes(w))) return true;
  return lines.length > 0 && lines.filter((l) => { const L = keysOf(l); return own.some((w) => L.has(w)); }).length / lines.length >= 0.4;
};

/** Ask through the tenant's queue; any failure is "no answer". */
const makeWriter = ({ client, tenantId, until = Infinity, deps = {} }) => {
  const ask = deps.chatJson || chatJson; let failures = 0;
  const question = async (prompt, maxTokens) => {
    if (failures >= 2 || Date.now() > until) return null;
    try { const r = await ask({ prompt, temperature: 0, maxTokens, tenantId, priority: 'live', timeoutMs: 60000 }); if (r) failures = 0; else failures += 1; return r; } catch { failures += 1; return null; }
  };
  return {
    describe: async (side, lines) => {
      const r = await question(titlePrompt(client, side, lines), 140); if (!r) return null;
      const best = (Array.isArray(r.best) ? r.best : []).map(Number).filter((n) => n >= 1 && n <= lines.length);
      return { title: checkTitle(r.title, lines, client), best: [...new Set(best)], message: side === 'pos' && Number(r.message) >= 1 && Number(r.message) <= lines.length ? Number(r.message) : 0 };
    },
  };
};

module.exports = { makeWriter, checkTitle, titleFits, keysOf };
