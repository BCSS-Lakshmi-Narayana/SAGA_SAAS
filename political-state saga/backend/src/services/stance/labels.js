/**
 * labels.js — the ONE place a stored stance becomes the word a human reads.
 *
 * supportive / opposing / neutral / unrelated is NOT a stored value. It is a display
 * mapping over `analysis.stance`, and this file is the only definition of it on the backend
 * (reports, exports, PDFs). The frontend has a mirror of it in src/lib/sentiment.js and the
 * two must agree — a divergence shows up as a report that disagrees with the screen it was
 * generated from.
 *
 * PORTED FROM: clone frontend/src/lib/sentiment.js, with MT's vocabulary (tracker D1).
 *
 * ═══ THE TWO RULES, BOTH WRITTEN AFTER REAL BUGS ═════════════════════════════════════
 *
 * RULE 1 — ONE READ ORDER, EVERYWHERE.
 *   Three components once derived one record's verdict three different ways, so a single
 *   alert could display three verdicts at once depending on which card you looked at. Every
 *   consumer must call this module. Do not re-derive a label at a call site.
 *
 * RULE 2 — A MISSING VALUE IS NOT GOOD NEWS.
 *   Alerts that never ran the political pipeline (velocity spikes, new_post, captured
 *   stories) carry no stance at all. The old code fell through to the `else` arm and painted
 *   them green "POSITIVE" — actively misleading, because an unanalysed post is the one you
 *   most need to look at. Unknown resolves to `neutral`, and carries `inferred: true` so the
 *   UI can show it differently.
 * ═════════════════════════════════════════════════════════════════════════════════════
 */

/** The three tones the UI colours by. `unrelated` is a label, not a tone. */
const SENTIMENTS = ['positive', 'neutral', 'negative'];

/**
 * Normalise anything that has ever been written into a sentiment field in either app.
 * 'moderate' is the retired name of 'neutral' (tracker D1b); 'high'/'medium'/'low' leaked in
 * from a risk-level field being read as a sentiment.
 */
const normalizeSentiment = (raw) => {
  const v = String(raw || '').toLowerCase().trim();
  if (v === 'negative' || v === 'high' || v === 'medium') return 'negative';
  if (v === 'positive' || v === 'low') return 'positive';
  if (v === 'neutral' || v === 'moderate') return 'neutral';
  return null;
};

/**
 * Client-relative sentiment → PERSON-relative sentiment.
 *
 * Every stored sentiment answers "is this good or bad FOR THE CLIENT" — THE ONE RULE. A post
 * attacking an opposition leader is therefore stored `positive`. Displayed as-is under that
 * leader's own name it reads as "positive for them", which inverts the meaning of every
 * opposition row on a per-person screen (leader popularity).
 *
 * The flip applies ONLY to `alignment: 'opposition'`. An ally's client-relative sentiment is
 * already person-relative, and `neutral`, `unrelated` and unknown have no side to flip. An
 * off-roster name has no alignment, so it is left alone rather than guessed at.
 *
 * Lives here, not at the call site, because RULE 1 is that one record yields one verdict
 * however many screens read it — and a flip applied twice is a flip undone. It is its own
 * inverse, so the same function turns a person-relative filter back into the stored value.
 */
const alignToPerson = (sentiment, alignment) => {
  const s = normalizeSentiment(sentiment);
  if (!s || s === 'neutral' || alignment !== 'opposition') return s;
  return s === 'positive' ? 'negative' : 'positive';
};

/**
 * MT's vocabulary (tracker D1). The clone's `pro_target` family is accepted too, because
 * ported rows and any data written before the rename still carry it — dropping those would
 * silently relabel history as `neutral`.
 */
const STANCE_LABELS = {
  // ── MT, canonical ──
  pro_client: { label: 'supportive', tone: 'positive' },
  pro_client_indirect: { label: 'supportive', tone: 'positive' },
  anti_client: { label: 'opposing', tone: 'negative' },
  anti_client_indirect: { label: 'opposing', tone: 'negative' },
  neutral: { label: 'neutral', tone: 'neutral' },
  unrelated: { label: 'unrelated', tone: 'neutral' },

  // ── clone vocabulary, read-only compatibility ──
  pro_target: { label: 'supportive', tone: 'positive' },
  pro_target_indirect: { label: 'supportive', tone: 'positive' },
  anti_target: { label: 'opposing', tone: 'negative' },
  anti_target_indirect: { label: 'opposing', tone: 'negative' },
};

/**
 * The four display labels, as named constants.
 *
 * Call sites compare against these rather than against string literals. A literal
 * `label === 'supportive'` scattered through controllers is the shape RULE D exists to
 * stop: rename a label here and every such comparison silently stops matching, so a
 * figure quietly becomes zero instead of failing loudly.
 */
const LABELS = {
  SUPPORTIVE: 'supportive',
  OPPOSING: 'opposing',
  NEUTRAL: 'neutral',
  UNRELATED: 'unrelated',
};

/**
 * The labels that mean somebody actually took a side.
 *
 * Used for every "took a side" denominator. Neutral and unrelated are excluded because
 * the brief reports support against opposition — a swing in the neutral pile must not
 * move a net score.
 */
const SIDED_LABELS = [LABELS.SUPPORTIVE, LABELS.OPPOSING];
const isSided = (label) => SIDED_LABELS.includes(label);

/** True when the stance says the post helps the client only by hurting the opposition. */
const isIndirect = (stance) => /_indirect$/.test(String(stance || ''));

/**
 * Resolve a stored stance to a label.
 *
 * @param {string} rawStance
 * @param {string} [fallbackSentiment] client_sentiment, used ONLY to describe a record that
 *                                     has no stance — the result is marked `inferred`.
 * @returns {{label, tone, stance, inferred, indirect}}
 */
const resolveStance = (rawStance, fallbackSentiment) => {
  const stance = String(rawStance || '').toLowerCase().trim();
  const known = STANCE_LABELS[stance];
  if (known) {
    return { ...known, stance, inferred: false, indirect: isIndirect(stance) };
  }

  // No stance stored. Describe it from the client sentiment if there is one, and SAY that
  // it is inferred — never present it as a verdict the pipeline reached.
  const tone = normalizeSentiment(fallbackSentiment);
  if (tone === 'positive') return { label: 'supportive', tone, stance: null, inferred: true, indirect: false };
  if (tone === 'negative') return { label: 'opposing', tone, stance: null, inferred: true, indirect: false };

  // RULE 2: unknown is neutral, never positive.
  return { label: 'neutral', tone: 'neutral', stance: null, inferred: true, indirect: false };
};

/**
 * THE read order for a Grievance. Fixed, and shared by every consumer (RULE 1).
 *
 * `analysis.stance` first; `client_sentiment` only as the inferred fallback. NOTE the
 * omission: `generic_sentiment` is never consulted. It is the tone of the text, not of the
 * post's effect on the client, and reading it here is precisely THE ONE RULE being broken.
 */
const getGrievanceStance = (grievance) => {
  const a = (grievance && grievance.analysis) || {};
  return resolveStance(a.stance || a.political_stance, a.client_sentiment);
};

/** THE read order for a Content row (the Content.political mirror). */
const getContentStance = (content) => {
  const p = (content && content.political) || {};
  return resolveStance(p.stance, p.client_sentiment);
};

/**
 * THE read order for an Alert. Alerts come from several producers, only some of which run
 * the political pipeline — this is the path RULE 2 exists for.
 */
const getAlertStance = (alert) => {
  const a = (alert && alert.analysis) || {};
  return resolveStance(
    a.stance || alert?.political?.stance,
    a.client_sentiment || alert?.political?.client_sentiment,
  );
};

/**
 * THE read order for a NewsArticle.
 *
 * Same shape as a Grievance (`analysis.stance` + `analysis.client_sentiment`), but given
 * its own function on purpose: a reader looking at news should not have to know that news
 * happens to share Grievance's layout, and if the two ever diverge this is the one line
 * that changes. Mirrors frontend `lib/sentiment.js` getNewsStance, which already exists —
 * this is the backend half, added so reports and the brief do not re-derive a news label
 * at a call site (RULE 1).
 *
 * The stored default for news `stance` is `''`, not null; resolveStance treats both as
 * "no stance", so an un-analysed article is marked `inferred` rather than shown as a
 * confident neutral (RULE 2).
 */
const getNewsStance = (article) => {
  const a = (article && article.analysis) || {};
  return resolveStance(a.stance, a.client_sentiment);
};

/** Counts by label, for rollups. Unanalysed records land in `neutral`, never `positive`. */
const tallyByLabel = (records = [], reader = getGrievanceStance) => {
  const out = { supportive: 0, opposing: 0, neutral: 0, unrelated: 0, inferred: 0 };
  for (const r of records) {
    const { label, inferred } = reader(r);
    if (out[label] === undefined) out[label] = 0;
    out[label] += 1;
    if (inferred) out.inferred += 1;
  }
  return out;
};

module.exports = {
  SENTIMENTS,
  STANCE_LABELS,
  LABELS,
  SIDED_LABELS,
  isSided,
  normalizeSentiment,
  alignToPerson,
  resolveStance,
  isIndirect,
  getGrievanceStance,
  getContentStance,
  getAlertStance,
  getNewsStance,
  tallyByLabel,
};
