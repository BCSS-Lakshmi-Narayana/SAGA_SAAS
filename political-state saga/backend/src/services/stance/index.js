/**
 * The target-aware stance pipeline, multi-tenant.
 *
 * The one import rule: get the engine from `getEngine()` inside a tenant context and pass
 * it down. Never import a roster at module scope — that is the single line that made the
 * Karnataka clone un-tenantable, and every file here is shaped to make it unnecessary.
 *
 *   const { getEngine, analyze, writeVerdict } = require('../services/stance');
 *
 *   await runWithTenant(context, async () => {
 *     const engine   = await getEngine();                  // throws with no tenant
 *     const analysis = analyze(engine, stage3Output, ctx);  // pure, deterministic
 *     await writeVerdict({ analysis, grievanceId, contentId });
 *   });
 *
 * Docs: docs/05-STANCE-PIPELINE-MULTITENANCY.md
 */

const { getEngine, getEngineFor, invalidate, stats } = require('./tenantEngineContext');
const { buildEngine } = require('./engineBuilder');
const { analyze } = require('./stancePipeline');
const stanceEngine = require('./stanceEngine');
const entityResolver = require('./entityResolver');
const confidenceGate = require('./confidenceGate');
const stage3Input = require('./stage3Input');
const aliasIndex = require('./aliasIndex');
const labels = require('./labels');
const mirror = require('./mirror');
const { validateRoster } = require('./rosterValidator');

module.exports = {
  // the socket
  getEngine,
  getEngineFor,
  invalidateEngine: invalidate,
  engineStats: stats,
  buildEngine,

  // the pipeline
  analyze,
  buildStage3Input: stage3Input.buildStage3Input,

  // writes — mirror.writeVerdict is the ONLY permitted stance writer (tracker D2)
  writeVerdict: mirror.writeVerdict,
  auditMirror: mirror.auditMirror,

  // display — labels.js is the ONLY definition of supportive/opposing/neutral
  resolveStance: labels.resolveStance,
  getGrievanceStance: labels.getGrievanceStance,
  getContentStance: labels.getContentStance,
  getAlertStance: labels.getAlertStance,
  tallyByLabel: labels.tallyByLabel,

  // onboarding
  validateRoster,

  // the stages, for tests and for callers that need one piece
  stanceEngine,
  entityResolver,
  confidenceGate,
  stage3Input,
  aliasIndex,
  labels,
  mirror,
};
