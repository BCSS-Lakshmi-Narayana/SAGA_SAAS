/**
 * stanceGuards — the JSP clone's Stage 4 post-processing, ported. Pure: engine + data in,
 * a correction (or null) out. Each rule came from a 100-post hand audit in the clone.
 *
 *   crossCheckTone  The model often pairs the target from one clause with the tone from
 *                   another ("X gave a brilliant speech and exposed the government" →
 *                   target X, tone negative). It also lists who is PRAISED and who is
 *                   CRITICISED; that simpler extraction wins when it contradicts the tone.
 *
 *   applyGuards     Three shapes the matrix alone gets wrong:
 *                   • no state context at all (another state's post)        → unrelated
 *                   • a tribute/condolence praising an opposition figure    → neutral
 *                   • a post criticising BOTH camps ("all parties are same") → neutral
 */

/** Entity keys a free-text name resolves to in this tenant's roster. */
const keysFor = (engine, name) => {
  const text = String((name && name.text) || name || '').trim();
  if (!engine || !text || typeof engine.aliasMatches !== 'function') return [];
  const keys = new Set();
  for (const m of engine.aliasMatches(text) || []) for (const k of (m.entityKeys || [])) keys.add(k);
  if (!keys.size && engine.resolveEntityKey) {
    const k = engine.resolveEntityKey(text);
    if (k) keys.add(k);
  }
  return [...keys];
};

/** "criticizes Jagan, while praising the coalition government" → names per list. */
const REASONING_VERBS = {
  praised: /\b(?:prais(?:es|ing|ed)?|support(?:s|ing|ed)?|credit(?:s|ing|ed)?|appreciat(?:es|ing|ed)|thank(?:s|ing|ed)?|applaud(?:s|ing|ed)?)\s+(?:the\s+)?/gi,
  criticised: /\b(?:critici[sz](?:es|ing|ed)?|attack(?:s|ing|ed)?|mock(?:s|ing|ed)?|blam(?:es|ing|ed)|condemn(?:s|ing|ed)?|slam(?:s|ming|med)?)\s+(?:the\s+)?/gi,
};
const reasoningNames = (reasoning, field) => {
  const text = String(reasoning || '');
  const verbs = REASONING_VERBS[field];
  if (!text || !verbs) return [];
  const out = [];
  verbs.lastIndex = 0;
  let m;
  while ((m = verbs.exec(text)) !== null) {
    const phrase = text.slice(m.index + m[0].length).split(/[,.;:!?]|\s(?:and|while|but|for|as|who|which|by)\s/)[0].trim();
    if (/^[A-Z@ऀ-ॿఀ-౿]/.test(phrase) && phrase.length >= 3 && phrase.length <= 60) out.push(phrase);
  }
  return out;
};

const listOf = (v) => (Array.isArray(v) ? v : [])
  .map((x) => (typeof x === 'string' ? x : (x && x.text) || ''))
  .filter(Boolean);

/** The tone to feed the matrix, corrected by the praised/criticised lists. */
const crossCheckTone = (engine, { targetName, tone, praised, criticised, reasoning }) => {
  if (!tone || !targetName) return tone;
  const target = new Set(keysFor(engine, targetName));
  if (!target.size) return tone;
  const hits = (field, names) => [...listOf(names), ...reasoningNames(reasoning, field)]
    .some((n) => keysFor(engine, n).some((k) => target.has(k)));
  const isPraised = hits('praised', praised);
  const isCriticised = hits('criticised', criticised);
  if (isPraised && !isCriticised && tone === 'negative') return 'positive';
  if (isCriticised && !isPraised && tone === 'positive') return 'negative';
  return tone;
};

const PARTNER_NEUTRAL_RX = /coalition (partner|government)|client-run department/;

/**
 * A correction for the final verdict, or null. `rationale` is the matrix's own rationale,
 * so a junior-partner neutral can be told apart from an ordinary one.
 */
const applyGuards = (engine, { stance, rationale, ctx, criticised, tone, generic }) => {
  const s = String(stance || '');
  const sided = /^(pro|anti)_client/.test(s);
  const partnerNeutral = s === 'neutral' && PARTNER_NEUTRAL_RX.test(String(rationale || ''));

  if ((sided || partnerNeutral) && ctx && ctx.has_state_signal === false) {
    return { stance: 'unrelated', why: 'no state context: unrelated' };
  }
  if (sided && ctx && ctx.ceremonial && s.startsWith('anti_client') && (tone === 'positive' || generic === 'positive')) {
    return { stance: 'neutral', why: 'ceremonial tribute to an opposition figure: neutral' };
  }
  if (sided) {
    const sides = new Set();
    for (const n of listOf(criticised)) {
      for (const k of keysFor(engine, n)) {
        const a = engine && engine.entities && engine.entities[k] && engine.entities[k].alignment;
        if (a === 'ally' || a === 'opposition') sides.add(a);
      }
    }
    if (sides.has('ally') && sides.has('opposition')) return { stance: 'neutral', why: 'criticises both camps: neutral' };
  }
  return null;
};

module.exports = { crossCheckTone, applyGuards, reasoningNames, keysFor };
