/**
 * How many posts a campaign expects from each awarded creator.
 *
 * The campaign carries an explicit `deliverablesCount` when the admin set one.
 * Older campaigns (and any created before the field existed) leave it at 0, so
 * the fallback is one post per requested platform — never fewer than one, or a
 * campaign with no platforms listed would expect nothing and read as complete
 * before any work landed.
 *
 * The frontend mirrors this in components/assignmentProgress.js.
 */
const expectedDeliverables = (campaign) => {
  const stated = Number(campaign?.deliverablesCount) || 0;
  if (stated > 0) return stated;
  return Math.max(1, (campaign?.platforms || []).length);
};

module.exports = { expectedDeliverables };
