/**
 * mirror.js — the ONLY writer of stance fields.
 *
 * TRACKER D2: `Grievance.analysis` is the master record for stance; four fields are
 * mirrored onto `Content.political` so the campaign engine's covering index
 * (`Content.js` → { tenant_id, published_at, topic, 'political.stance' }) and every query
 * built on it keep working unchanged.
 *
 * ═══ THE SINGLE-WRITER RULE ══════════════════════════════════════════════════════════
 * Nothing outside this file may write `Content.political.stance`, `.beneficiary`,
 * `.client_sentiment` or `.relevance_score`.
 *
 * Two copies of one verdict can drift, and when they do a tenant's "supportive %" depends
 * on which screen you open — risk R23 in the tracker. There is no error, no log line and
 * no failing test to tell you it happened; the two numbers are each individually plausible.
 * Routing every write through one function is the only thing that prevents it.
 *
 * `npm run check:stance-writers` (scripts/check-stance-writers.js) greps for violations and
 * is meant to run in CI.
 * ═════════════════════════════════════════════════════════════════════════════════════
 *
 * MANUAL OVERRIDES ARE NEVER OVERWRITTEN. A re-score sweep that stamps over a reviewed post
 * silently discards a human's correction and puts the post back in the queue — which looks
 * exactly like the reviewer never did the work.
 */

const { getTenantId } = require('../../config/tenantContext');

/** The four fields that travel to the mirror. Deliberately short — see the rule above. */
const MIRROR_FIELDS = ['stance', 'beneficiary', 'client_sentiment', 'relevance_score'];

/**
 * Shape the master payload for `Grievance.analysis`.
 *
 * Strips the private display keys the pipeline attaches (`_label`, `_tone`): they are
 * derived from `stance` and storing them would create a second source of truth for the
 * label, which is exactly what labels.js RULE 1 forbids.
 */
const buildMasterPayload = (analysis, { analyzedAt } = {}) => {
  const out = {};
  for (const [k, v] of Object.entries(analysis || {})) {
    if (k.startsWith('_')) continue;
    out[k] = v;
  }
  out.analyzed_at = analyzedAt || out.analyzed_at || new Date();
  return out;
};

/** Shape the mirror payload for `Content.political` — the four fields and nothing else. */
const buildMirrorPayload = (analysis) => {
  const out = {};
  for (const f of MIRROR_FIELDS) {
    if (analysis && analysis[f] !== undefined) out[f] = analysis[f];
  }
  return out;
};

/** `$set` keys for the mirror, dotted so sibling `political.*` fields are preserved. */
const buildMirrorSet = (analysis) => {
  const payload = buildMirrorPayload(analysis);
  const set = {};
  for (const [k, v] of Object.entries(payload)) set[`political.${k}`] = v;
  if (Object.keys(set).length) set['political.classified_at'] = new Date();
  return set;
};

/**
 * Write a verdict: master first, mirror second.
 *
 * @param {object}  args
 * @param {object}  args.analysis         stancePipeline.analyze output
 * @param {string}  args.grievanceId      the master record's `id`
 * @param {string}  [args.contentId]      the Content row to mirror onto, if there is one
 * @param {boolean} [args.force=false]    write even over a manual_override (re-review only)
 * @returns {Promise<{master:boolean, mirror:boolean, skipped:string|null}>}
 */
/**
 * Copy the stance about to be replaced into `stance_previous`, once.
 *
 * Done as an aggregation-pipeline update so it is ATOMIC: a read-then-write
 * here would race a concurrent writer and could archive a value that is no
 * longer the one being replaced. The only expression is a field path, so no
 * caller value is ever interpreted as one.
 *
 * The `OR` covers null AND missing because the schema default is null —
 * `exists: false` alone would miss every document created since the field was
 * declared, which is most of them.
 *
 * Written once and never overwritten: the FIRST stance is the one worth
 * keeping. A second sweep archiving its own output would quietly destroy the
 * original, which is the thing this exists to protect.
 */
const preservePriorStance = async (Model, filter, prefix) => {
  await Model.updateOne(
    {
      ...filter,
      [`${prefix}.stance`]: { $exists: true, $nin: [null, ''] },
      $or: [
        { [`${prefix}.stance_previous`]: null },
        { [`${prefix}.stance_previous`]: { $exists: false } },
      ],
    },
    [{ $set: { [`${prefix}.stance_previous`]: `$${prefix}.stance` } }],
  );
};

const writeVerdict = async ({ analysis, grievanceId, contentId, force = false }) => {
  const tenantId = getTenantId();
  if (!tenantId) {
    throw new Error('[mirror] writeVerdict called outside a tenant context — it would write '
      + 'one tenant\'s verdict into another tenant\'s database.');
  }
  if (!analysis) throw new Error('[mirror] writeVerdict requires an analysis payload');

  const Grievance = require('../../models/Grievance');
  const Content = require('../../models/Content');

  const master = buildMasterPayload(analysis);
  const set = {};
  for (const [k, v] of Object.entries(master)) set[`analysis.${k}`] = v;

  // The filter is the guard. Doing it as a condition rather than a read-then-write means a
  // concurrent reviewer cannot slip in between the check and the update.
  const filter = { id: grievanceId, tenant_id: tenantId };
  if (!force) filter['analysis.manual_override'] = { $ne: true };

  // Before the overwrite, not after — otherwise there is nothing left to copy.
  await preservePriorStance(Grievance, filter, 'analysis');

  const masterResult = await Grievance.updateOne(filter, { $set: set });
  const masterWritten = (masterResult.modifiedCount || 0) > 0 || (masterResult.matchedCount || 0) > 0;

  if (!masterWritten) {
    // Either the row is gone or a human has corrected it. Do NOT mirror: the mirror would
    // then disagree with the master, which is the one state this module exists to prevent.
    return { master: false, mirror: false, skipped: 'manual_override_or_missing' };
  }

  let mirrorWritten = false;
  if (contentId) {
    const mirrorSet = buildMirrorSet(analysis);
    if (Object.keys(mirrorSet).length) {
      const r = await Content.updateOne(
        { content_id: contentId, tenant_id: tenantId },
        { $set: mirrorSet },
      );
      mirrorWritten = (r.matchedCount || 0) > 0;
    }
  }

  return { master: true, mirror: mirrorWritten, skipped: null };
};

/**
 * Does the mirror agree with the master? Used by the acceptance test and by a periodic
 * consistency check — see §7.1 of docs/05-STANCE-PIPELINE-MULTITENANCY.md.
 *
 * @returns {{checked:number, mismatched:Array}}
 */
const auditMirror = async ({ limit = 500 } = {}) => {
  const tenantId = getTenantId();
  if (!tenantId) throw new Error('[mirror] auditMirror called outside a tenant context');

  const Grievance = require('../../models/Grievance');
  const Content = require('../../models/Content');

  const rows = await Grievance.find({
    tenant_id: tenantId,
    'analysis.stance': { $exists: true, $ne: null },
    content_id: { $exists: true, $ne: null },
  })
    .select('id content_id analysis.stance analysis.beneficiary analysis.client_sentiment')
    .limit(limit)
    .lean();

  const mismatched = [];
  for (const g of rows) {
    const c = await Content.findOne({ content_id: g.content_id, tenant_id: tenantId })
      .select('political.stance political.beneficiary political.client_sentiment')
      .lean();
    if (!c) continue;
    const p = c.political || {};
    const a = g.analysis || {};
    if (p.stance !== a.stance || p.beneficiary !== a.beneficiary || p.client_sentiment !== a.client_sentiment) {
      mismatched.push({
        grievanceId: g.id,
        contentId: g.content_id,
        master: { stance: a.stance, beneficiary: a.beneficiary, client_sentiment: a.client_sentiment },
        mirror: { stance: p.stance, beneficiary: p.beneficiary, client_sentiment: p.client_sentiment },
      });
    }
  }

  return { checked: rows.length, mismatched };
};

/**
 * Write a verdict onto an Alert.
 *
 * Lives here, not in the sweep that calls it, for two reasons. The CI guard
 * (`check:stance-writers` RULE A) matches the string `'political.stance'` in
 * ANY file, so writing it from a script would either trip the guard or require
 * widening the allow-list — and a guard with a growing allow-list stops being
 * one. And the rule at the top of this file is "one writer for stance fields";
 * Alert is a third place a stance can live, so it belongs under the same rule
 * rather than beside it.
 *
 * `manual_override` is honoured the same way: as a filter condition, not a
 * read-then-write, so a reviewer cannot be overwritten by a sweep that checked
 * a moment earlier.
 */
const writeAlertVerdict = async ({ analysis, alertId, force = false }) => {
  const tenantId = getTenantId();
  if (!tenantId) {
    throw new Error('[mirror] writeAlertVerdict called outside a tenant context — it would '
      + "write one tenant's verdict into another tenant's database.");
  }
  if (!analysis) throw new Error('[mirror] writeAlertVerdict requires an analysis payload');
  if (!alertId) throw new Error('[mirror] writeAlertVerdict requires an alertId');

  const Alert = require('../../models/Alert');

  const payload = buildMasterPayload(analysis);
  const set = {};
  for (const [k, v] of Object.entries(payload)) set[`political.${k}`] = v;

  // Resumability, same convention as Content.political: a sweep can be stopped
  // and restarted without redoing work.
  set['political.classified_at'] = new Date();

  const filter = { id: alertId, tenant_id: tenantId };
  if (!force) filter['political.manual_override'] = { $ne: true };

  await preservePriorStance(Alert, filter, 'political');

  const result = await Alert.updateOne(filter, { $set: set });
  const written = (result.modifiedCount || 0) > 0 || (result.matchedCount || 0) > 0;
  return { written, skipped: written ? null : 'manual_override_or_missing' };
};

module.exports = {
  MIRROR_FIELDS,
  writeAlertVerdict,
  preservePriorStance,
  buildMasterPayload,
  buildMirrorPayload,
  buildMirrorSet,
  writeVerdict,
  auditMirror,
};
