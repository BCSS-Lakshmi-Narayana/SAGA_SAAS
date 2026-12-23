const Settings = require('../models/Settings');
const { createAuditLog } = require('../services/auditService');
const { logHistory } = require('../services/historyLogService');
const { hasAnyRole } = require('../utils/authIdentity');
const tenantContextService = require('../services/pipeline/tenantContextService');
const { previewLocationClassification, testOllama } = require('../services/settingsDiagnosticsService');

// @desc    Get settings
// @route   GET /api/settings
// @access  Private
const getSettings = async (req, res) => {
  try {
    let settings = await Settings.findOne({ tenant_id: req.tenantId });

    if (!settings) {
      settings = await Settings.create({ tenant_id: req.tenantId });
    }

    // Ensure UI-facing fields are present even for older docs
    const doc = settings.toObject();
    if (doc.risk_threshold_high === undefined) doc.risk_threshold_high = doc.high_risk_threshold ?? 70;
    if (doc.risk_threshold_medium === undefined) doc.risk_threshold_medium = doc.medium_risk_threshold ?? 40;
    if (doc.monitoring_interval_minutes === undefined) doc.monitoring_interval_minutes = 5;

    res.status(200).json(doc);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Update settings
// @route   PUT /api/settings
// @access  Private (Admin/Analyst only)
const updateSettings = async (req, res) => {
  try {
    if (!hasAnyRole(req.user.role, ['superadmin', 'analyst', 'admin', 'tenant_admin'])) {
      return res.status(403).json({ message: 'Insufficient permissions' });
    }

    const updateDoc = { ...req.body, updated_at: new Date() };

    // Never let the request body reassign identity / tenant ownership. The doc is
    // always located by req.tenantId; tenant_id/id/_id must not be overwritten
    // (defense-in-depth — matters for the super-admin delegated update path too).
    delete updateDoc.tenant_id;
    delete updateDoc._id;
    delete updateDoc.id;

    // Normalize threshold field names (UI uses risk_threshold_*; backend uses *_risk_threshold)
    if (updateDoc.risk_threshold_high !== undefined) {
      updateDoc.high_risk_threshold = updateDoc.risk_threshold_high;
    }
    if (updateDoc.risk_threshold_medium !== undefined) {
      updateDoc.medium_risk_threshold = updateDoc.risk_threshold_medium;
    }

    // Also keep UI fields aligned if backend fields are provided
    if (updateDoc.high_risk_threshold !== undefined && updateDoc.risk_threshold_high === undefined) {
      updateDoc.risk_threshold_high = updateDoc.high_risk_threshold;
    }
    if (updateDoc.medium_risk_threshold !== undefined && updateDoc.risk_threshold_medium === undefined) {
      updateDoc.risk_threshold_medium = updateDoc.medium_risk_threshold;
    }

    const settings = await Settings.findOneAndUpdate(
      { tenant_id: req.tenantId },
      updateDoc,
      { new: true, upsert: true }
    );

    await createAuditLog(req.user, 'update', 'settings', req.tenantId, updateDoc);
    logHistory(req, { module: 'settings', action: 'update', recordId: settings.id, recordLabel: 'Configuration', changes: updateDoc });

    // Drop the cached tenant context so the monitoring pipeline picks up the new
    // settings (frequencies / thresholds / on-off switches) on its next tick
    // instead of waiting out the context cache TTL.
    tenantContextService.invalidate(req.tenantId);

    res.status(200).json(settings);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/* ─── CONFIGURATION DIAGNOSTICS (tracker T3.1) ────────────────────────────────
 * Both are READ-ONLY probes. Neither writes configuration, so neither can be the
 * cause of the problem it is run to investigate.
 */

// @desc    Run the tenant's own location classifier over sample text
// @route   POST /api/settings/classify-location
// @access  Private (same /settings page access as the rest of this router)
const classifyLocationPreview = async (req, res) => {
  try {
    // The tenant comes from the request, never the body: previewing another
    // tenant's geography would be both a leak and a misleading answer.
    const out = await previewLocationClassification(req.tenantId, req.body?.text);
    res.status(out.ok ? 200 : 400).json(out);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Check the local model server: reachable, model installed, in VRAM
// @route   POST /api/settings/test-ollama
// @access  Private
const testOllamaConnectivity = async (req, res) => {
  try {
    /**
     * Generation is opt-in and ONLY for an admin. The GPU is shared with the
     * police saga, so an inference probe any user could trigger is a way to
     * starve real analysis from a settings screen.
     */
    const wantsGenerate = req.body?.generate === true || req.query?.generate === '1';
    const generate = wantsGenerate && hasAnyRole(req.user?.role, ['superadmin', 'admin', 'analyst']);
    const out = await testOllama({ generate });
    if (wantsGenerate && !generate) {
      out.checks.push({
        level: 'warn',
        message: 'Generation was not run: it uses the shared GPU, so only an administrator may trigger it.',
      });
    }
    res.status(200).json(out);
  } catch (error) {
    // Should be unreachable — testOllama never throws — but a diagnostic that
    // 500s tells the operator nothing about the thing they are diagnosing.
    res.status(500).json({ message: error.message });
  }
};

module.exports = {
  getSettings,
  updateSettings,
  classifyLocationPreview,
  testOllamaConnectivity
};
