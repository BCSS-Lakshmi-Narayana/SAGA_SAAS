/**
 * StanceBadge.jsx — the one badge that shows "is this good or bad for the client".
 *
 * WHY THIS IS A SHARED COMPONENT
 * ──────────────────────────────
 * Three surfaces show the same verdict: mentions, alerts and web articles. Before this
 * file they each drew it themselves, and they disagreed:
 *
 *   • GrievanceCard  read `analysis.stance` through lib/sentiment.js  — correct
 *   • AlertCards     derived the words from `risk_level`, so a low-risk alert read
 *                    "POSITIVE" and a high-risk one read "NEGATIVE". Risk is not a
 *                    client verdict: an attack on the opposition is high-risk content
 *                    and GOOD news for the client. It also meant an alert that never
 *                    ran the political pipeline was painted green.
 *   • RssNewsCard    read `analysis.sentiment`, the pre-stance tone field, which cannot
 *                    tell "negative about the client" from "negative about the
 *                    opposition".
 *
 * So the same post could show three different verdicts depending on which screen you
 * were on. Everything now routes through lib/sentiment.js (RULE 1) and renders here.
 *
 * THE DISTINCTION THIS BADGE EXISTS TO PRESERVE
 *   `sentiment`        — the tone of the TEXT
 *   `client_sentiment` — whether it is good or bad FOR THIS CLIENT
 * Neither is derivable from the other. This badge shows the second one.
 *
 * NOT-YET-JUDGED IS NOT GOOD NEWS (RULE 2)
 * A record with no stored stance comes back `inferred`. It renders dimmed and italic
 * with "(not analysed)", never as a confident verdict — an unanalysed post is the one
 * you most need to look at, so it must not look settled.
 */

import React from 'react';
import { Shield, AlertCircle } from 'lucide-react';
import { cn } from '../lib/utils';
import {
  stanceSourceText, stanceClasses, sentimentBadgeClass, sentimentLabel,
} from '../lib/sentiment';

/**
 * The risk badge that used to masquerade as a sentiment badge.
 *
 * It now says what it actually measures. `risk_level` is about how much attention a post
 * demands (volume, virality, keyword hits) — a separate axis from whether the post helps
 * or hurts the client, which is what StanceBadge shows. Both appear on an alert card
 * because an operator needs both, and conflating them was the original bug.
 *
 * An alert with no risk level renders nothing rather than defaulting to "low", because a
 * missing level is unknown, not safe.
 */
/*
 * Alert.risk_level is enum ['low','medium','high'] — there is NO 'critical' level for
 * alerts, so no such label is rendered. (Grievance.analysis.risk_level and
 * Content.risk_level do allow 'critical'; if this badge is ever reused for those, add
 * the row — an unlisted level renders nothing at all, see below.)
 */
const RISK_STYLES = {
  high: 'bg-red-600 text-white',
  medium: 'bg-amber-500 text-black',
  low: 'bg-emerald-500 text-white',
};

export const RiskBadge = ({ level, className }) => {
  const key = String(level || '').toLowerCase();
  const style = RISK_STYLES[key];
  if (!style) return null;
  return (
    <span
      className={cn(
        'px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider shadow-sm',
        style,
        className,
      )}
      title={`risk level: ${key} — how much attention this needs, not whether it helps or hurts you`}
    >
      {`${key} risk`}
    </span>
  );
};


/* ══════════════════════════════════════════════════════════════════════════════════════
 * The label vocabulary, ported from the Karnataka app.
 *
 * Two different labels, and the rule for which one shows:
 *
 *   STANCE   supportive / opposing / neutral / unrelated   — who the post helps
 *   SENTIMENT  Positive / Negative / Neutral               — the tone of the text
 *
 * ONE VERDICT BADGE. The stance shows when the pipeline actually stored one; the raw
 * sentiment shows otherwise. They are never rendered together, because the stance chip's
 * colour already carries a tone, so showing both restated the same thing in two
 * vocabularies — and when they disagreed (negative tone, supportive stance) two badges
 * side by side read as a contradiction rather than as the useful fact it is.
 *
 * The tooltips carry what the badge cannot: a sentiment badge says explicitly that it is
 * the text's tone and NOT a client verdict, so a plain "Positive" on an unjudged post
 * cannot be misread as good news.
 * ══════════════════════════════════════════════════════════════════════════════════════ */

/** The stance chip: uppercase label, bordered, keyed by tone. */
export const StanceChip = ({ verdict, source, className }) => {
  if (!verdict) return null;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide border',
        verdict.cls || stanceClasses(verdict.tone),
        className,
      )}
      title={[
        `stance: ${verdict.stance}`,
        verdict.indirect && 'helps the client by opposing their rival',
        source && `source: ${stanceSourceText(source)}`,
      ].filter(Boolean).join(' · ')}
    >
      <Shield className="h-2.5 w-2.5" />
      {verdict.label}
      {verdict.indirect && <span className="opacity-70 normal-case">(indirect)</span>}
    </span>
  );
};

/**
 * The raw-sentiment badge: solid, uppercase. Rendered only as the fallback when no
 * stance was stored. `sentiment` of null renders nothing rather than asserting a tone.
 */
export const SentimentChip = ({ sentiment, className }) => {
  if (!sentiment) return null;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider shadow-sm',
        sentimentBadgeClass(sentiment),
        className,
      )}
      title={`${sentimentLabel(sentiment)} tone — this is how the text reads, NOT whether it helps or hurts you. No client verdict has been stored for this record yet.`}
    >
      {sentimentLabel(sentiment)}
    </span>
  );
};

/** The pipeline was not confident enough to publish its verdict. */
export const ReviewChip = ({ className }) => (
  <span
    className={cn(
      'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide border bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800',
      className,
    )}
    title="The pipeline was not confident enough to publish this verdict — a human should confirm it."
  >
    <AlertCircle className="h-2.5 w-2.5" />review
  </span>
);

/**
 * THE verdict badge. Use this on cards rather than picking a chip yourself, so all three
 * surfaces apply the same rule.
 *
 * @param {object}   props.verdict    resolved stance (getAlertStance / getNewsStance / ...)
 * @param {string?}  props.sentiment  raw tone, the fallback when no stance was stored
 * @param {string?}  props.source     analysis.stance_source, for the tooltip
 * @param {boolean?} props.review     render the review chip alongside
 */
export const VerdictBadge = ({ verdict, sentiment, source, review = false, className }) => {
  const hasStance = Boolean(verdict && !verdict.inferred);
  return (
    <>
      {hasStance
        ? <StanceChip verdict={verdict} source={source} className={className} />
        : <SentimentChip sentiment={sentiment} className={className} />}
      {review && <ReviewChip />}
    </>
  );
};

export default VerdictBadge;
