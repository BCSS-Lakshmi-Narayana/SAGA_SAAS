/**
 * narrativeBriefController — the Narrative Brief PDF of the tenant in scope, for a chosen period.
 * Data: services/narrative/narrativeBriefService. Pages: utils/narrativeBriefHtml.
 */
const { buildNarrativeBrief, parsePeriod } = require('../services/narrative/narrativeBriefService');
const { buildNarrativeBriefHtml } = require('../utils/narrativeBriefHtml');
const { startJob, findJob } = require('../services/narrative/jobs');
const { htmlToPdf, sendPdf } = require('./briefPdfController');

const NOT_FOUND = 'This report is no longer available. Please export it again.';
const view = (j) => ({ id: j.id, state: j.state, stage: j.stage, done: j.done, total: j.total, message: j.message, review: j.result?.review });

/** @route POST /api/brief/narrative  { from, to } as YYYY-MM-DD, India days */
const startNarrativeBrief = (req, res) => {
  const { from, to } = req.body || {};
  try { parsePeriod(from, to); } catch (err) { return res.status(400).json({ message: err.message }); }
  const job = startJob({
    tenantId: req.tenantId,
    key: `${from}_${to}`,
    work: async (onStage) => {
      const data = await buildNarrativeBrief({ from, to, onStage });
      onStage({ stage: 'drawing' });
      const pdf = await htmlToPdf(buildNarrativeBriefHtml(data), { layout: 'brief', fit: true });
      return { pdf, review: data.review, filename: `${data.client.short}-Narrative-Brief_${from}${from === to ? '' : `_to_${to}`}` };
    },
  });
  return res.status(202).json(view(job));
};

/** @route GET /api/brief/narrative/:id */
const getNarrativeBrief = (req, res) => {
  const job = findJob(req.tenantId, req.params.id);
  return job ? res.json(view(job)) : res.status(404).json({ message: NOT_FOUND });
};

/** @route GET /api/brief/narrative/:id/pdf */
const downloadNarrativeBrief = (req, res) => {
  const job = findJob(req.tenantId, req.params.id);
  if (!job) return res.status(404).json({ message: NOT_FOUND });
  if (job.state !== 'done') return res.status(409).json({ message: job.message || 'The report is not ready yet.' });
  return sendPdf(res, job.result.pdf, job.result.filename);
};

module.exports = { startNarrativeBrief, getNarrativeBrief, downloadNarrativeBrief };
