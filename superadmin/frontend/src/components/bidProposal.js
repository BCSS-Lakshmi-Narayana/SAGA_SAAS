/**
 * The four parts of a creator's proposal, and how to read them off a bid.
 *
 * They are stored as their own fields (`note` = pitch, plus timeline / portfolio /
 * similarCampaigns). Bids written before that change packed all four into `note` as
 *
 *   Proposal Pitch: …
 *   Expected Timeline: …
 *   Portfolio Links: …
 *   Similar Campaigns: …
 *
 * and were unpacked with a per-label regex — which silently dropped everything after
 * the first line of a multi-line pitch, and mis-assigned fields whenever a pitch
 * happened to contain one of the label strings. Old bids still have to open with
 * their values in the right boxes, so the unpacking lives here, used only as a
 * fallback and never as the write format.
 */

// The labels the old packed format used, in the order it wrote them.
const LEGACY_LABELS = [
  ['pitch', 'Proposal Pitch'],
  ['timeline', 'Expected Timeline'],
  ['portfolio', 'Portfolio Links'],
  ['similarCampaigns', 'Similar Campaigns'],
];

// The old writer substituted this for an empty field; it is not a real answer.
const LEGACY_EMPTY = 'N/A';

const EMPTY = { pitch: '', timeline: '', portfolio: '', similarCampaigns: '' };

const clean = (v) => {
  const s = String(v == null ? '' : v).trim();
  return s === LEGACY_EMPTY ? '' : s;
};

/**
 * True when `note` looks like the old packed format rather than a plain pitch.
 * Requires a label at the very start of a line, so a pitch that merely mentions
 * "Expected Timeline:" mid-sentence is not mistaken for a packed note.
 */
const isLegacyPacked = (note) =>
  typeof note === 'string' && /^Proposal Pitch:/m.test(note) && /^Expected Timeline:/m.test(note);

/**
 * Split a packed legacy note back into its four parts.
 *
 * Splits on label positions rather than matching each label with `.*`, so a value
 * that ran over several lines comes back whole instead of truncated at its first
 * newline.
 */
export const unpackLegacyNote = (note) => {
  if (!isLegacyPacked(note)) return null;

  // Where each label starts, in the order they appear in the text.
  const marks = [];
  LEGACY_LABELS.forEach(([key, label]) => {
    const m = new RegExp(`^${label}:`, 'm').exec(note);
    if (m) marks.push({ key, start: m.index, valueAt: m.index + m[0].length });
  });
  marks.sort((a, b) => a.start - b.start);

  const out = { ...EMPTY };
  marks.forEach((mark, i) => {
    const end = i + 1 < marks.length ? marks[i + 1].start : note.length;
    out[mark.key] = clean(note.slice(mark.valueAt, end));
  });
  return out;
};

/**
 * The proposal as it should be shown, from either storage format.
 *
 * A bid with any structured field set is read straight; otherwise the note is
 * unpacked if it is packed, and treated as a plain pitch if it is not.
 */
export const readProposal = (bid) => {
  if (!bid) return { ...EMPTY };

  const structured = {
    pitch: clean(bid.note),
    timeline: clean(bid.timeline),
    portfolio: clean(bid.portfolio),
    similarCampaigns: clean(bid.similarCampaigns),
  };
  if (structured.timeline || structured.portfolio || structured.similarCampaigns) {
    return structured;
  }

  const legacy = unpackLegacyNote(bid.note);
  return legacy || structured;
};

/**
 * Everything except the pitch, as label/value pairs, with blanks dropped — the shape
 * both the admin bid list and the creator's own bid detail render.
 */
export const proposalDetails = (bid) => {
  const p = readProposal(bid);
  return [
    ['Expected timeline', p.timeline],
    ['Portfolio', p.portfolio],
    ['Similar collaborations', p.similarCampaigns],
  ].filter(([, v]) => v);
};
