/**
 * Delivery progress for an awarded assignment.
 *
 * Shared by the influencer's own workspace (pages/influencer/Assignments.jsx) and
 * the super admin's campaign detail view (pages/influencers/Campaigns.jsx) so the
 * two never disagree about how far along a piece of work is.
 */

// The API stores assignment status as Assigned | InProgress | Completed; the UI
// spells the middle one with a space, so everything that reads a status goes
// through here (badges, filters, stats and the stage/progress derivations).
export const statusLabel = (status) => (status === 'InProgress' ? 'In Progress' : status || 'Assigned');

// Amount actually agreed for the assignment: the admin can settle at a different
// number than the bid, so finalAmount wins, then the winning bid, then the
// campaign's fixed payout.
export const contractAmount = (a) =>
  Number(a?.finalAmount) || Number(a?.bid?.amount) || Number(a?.campaign?.fixedAmount) || 0;

export const formatDate = (isoString) => {
  if (!isoString) return '—';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};

// How many posts the assignment owes. The campaign states it explicitly when the
// admin set one; otherwise it's one post per requested platform. Mirrors
// backend/src/services/deliverables.js — keep the two in step.
export const expectedDeliverables = (a) => {
  const stated = Number(a?.campaign?.deliverablesCount) || 0;
  if (stated > 0) return stated;
  return Math.max(1, (a?.campaign?.platforms || []).length);
};

/**
 * Progress an assignment has actually made, from the deliverables logged against
 * it — the API status only moves Assigned → InProgress → Completed, so a bar
 * derived from status alone sticks at one value no matter how much work lands.
 *
 *   nothing submitted        →  10%  (assigned, not started)
 *   part-way                 →  10% + 80% × submitted/expected
 *   everything submitted     →  90%  (waiting on the campaign team to close it)
 *   admin marks Completed    → 100%
 */
export const assignmentProgress = (a, submitted) => {
  const expected = expectedDeliverables(a);
  const done = statusLabel(a.status) === 'Completed';
  const ratio = Math.min(1, submitted / expected);
  const pct = done ? 100 : Math.round(10 + 80 * ratio);

  const stage = done
    ? (a.paymentStatus === 'paid' ? 'Completed & paid' : 'Completed — payout pending')
    : submitted === 0
      ? 'Awaiting first deliverable'
      : ratio < 1
        ? `Content in progress (${submitted} of ${expected})`
        : 'All deliverables submitted — awaiting sign-off';

  const barColor = pct === 100 ? '#22C55E' : ratio >= 1 ? '#3B82F6' : '#F97316';

  return { expected, submitted, pct, stage, barColor };
};
