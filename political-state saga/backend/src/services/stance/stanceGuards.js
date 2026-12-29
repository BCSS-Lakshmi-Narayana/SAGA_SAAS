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
 *                   • a greeting, birthday wish or tribute (no attack)      → unrelated
 *                   • a post criticising BOTH camps ("all parties are same") → neutral
 */

const { classify } = require('../brief/voiceRegistry');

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
  // Courtesy (greeting, birthday, tribute) takes no side, whoever it is for: unrelated.
  // An attack, or a jab at the opposition, inside one keeps its verdict.
  if ((sided || s === 'neutral') && ctx && ctx.ceremonial && tone !== 'negative'
      && s !== 'anti_client' && s !== 'pro_client_indirect') {
    return { stance: 'unrelated', why: 'courtesy post (greeting or tribute): unrelated' };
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

/**
 * The attack check's correction, or null. Only an explicit "no attack" downgrades an
 * anti_client verdict; no answer keeps it (a missed check must not hide a real attack).
 */
const attackCheckCorrection = (stance, check) => {
  if (stance !== 'anti_client' || !check || check.attacks !== false) return null;
  return { stance: 'neutral', why: 'attack check: the text does not attack the target (neutral, needs review)' };
};

/**
 * Signals that an anti_client verdict is doubtful, before any alert is raised from it:
 *   • the model's own Stage 4 stance said the post HELPS the client (pro_*), and only the
 *     matrix turned it into an attack — the two readings contradict each other;
 *   • the author's handle carries the client's party name or code — a supporter's
 *     post that reads as an attack is far more often a rebuttal of critics.
 * Neither inverts the verdict: it becomes neutral + needs_review. Null when not doubtful.
 */
const doubtfulAttack = (engine, { stance, stage4Stance, authorHandle }) => {
  if (stance !== 'anti_client') return null;
  if (/^pro_client/.test(String(stage4Stance || ''))) {
    return { stance: 'neutral', why: `conflict: the model read it as ${stage4Stance}, the matrix as anti_client (neutral, needs review)` };
  }
  const handle = String(authorHandle || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const tokens = (engine && engine.clientHandleTokens) || [];
  if (handle && tokens.some((tk) => handle.includes(tk))) {
    return { stance: 'neutral', why: `supporter handle @${authorHandle} (neutral, needs review)` };
  }
  return null;
};

/**
 * True when the post was published by a rostered RIVAL's own account.
 *
 * The attack check answers for a post read alone, and a rival's attack is often put as a question
 * ("don't you see this, @leader?") or as a quote of its spokesman, which read alone sound harmless.
 * From a rival's account there is no such doubt, so its anti_client verdict is not second-guessed.
 */
const isRivalAccount = (engine, { handle, name } = {}) => (
  !!engine && !!(handle || name) && classify(engine, handle, name).voice === 'opposition'
);

module.exports = { isRivalAccount, crossCheckTone, applyGuards, attackCheckCorrection, doubtfulAttack, reasoningNames, keysFor };
