const Keyword = require('../models/Keyword');
const { withTenant } = require('../utils/tenantFilter');
const {
  monitoringOwnershipFilter,
  canEditMonitoringInput,
  monitoringOwnershipOnCreate,
} = require('../services/userScopeService');
const { createAuditLog } = require('../services/auditService');
const { logHistory } = require('../services/historyLogService');
const { isLanguageAllowed, labelFor } = require('../services/tenantLanguageService');

// @desc    Get keywords
// @route   GET /api/keywords
// @access  Private
const getKeywords = async (req, res) => {
  try {
    const { category } = req.query;
    /**
     * Ownership (T5.4): a scoped user sees party-wide keywords, the unowned ones
     * that predate ownership, and their own. An admin sees everything. See
     * services/userScopeService.monitoringOwnershipFilter for why an unowned row
     * counts as shared rather than private.
     *
     * This narrows the MANAGEMENT list only. Collection reads keywords straight
     * from the model in grievanceService/monitorService, scoped by tenant alone,
     * so no keyword stops being monitored because of who is looking at it.
     */
    const query = { ...withTenant(req), ...(await monitoringOwnershipFilter(req)) };

    if (category) query.category = category;

    const keywords = await Keyword.find(query).limit(1000);
    res.status(200).json(keywords);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Create keyword
// @route   POST /api/keywords
// @access  Private
const createKeyword = async (req, res) => {
  try {
    // Ownership last, so a body cannot claim an owner or publish itself
    // party-wide: a scoped user's keyword is theirs, an admin's is shared.
    const payload = {
      ...(req.body || {}),
      ...withTenant(req), // after the body: a body cannot file the keyword under another tenant
      ...(await monitoringOwnershipOnCreate(req, req.body || {})),
    };
    delete payload.id; delete payload._id;
    if (typeof payload.keyword === 'string') payload.keyword = payload.keyword.trim();
    if (!payload.keyword) {
      return res.status(400).json({ message: 'Keyword text is required' });
    }
    if (!payload.category) payload.category = 'other';

    /*
     * The model used to carry a fourteen-code enum that was the same for every
     * client. The permitted set is this tenant's own monitoring_languages, so it
     * is checked here; 'all' passes for everyone (a keyword may span languages).
     *
     * An absent language means "not stated", so it becomes the wildcard rather
     * than the model's 'en' default -- calling an unstated language English is
     * the same guess this change exists to remove.
     */
    const code = String(payload.language || '').trim().toLowerCase() || 'all';
    if (!(await isLanguageAllowed(req.tenantId, code, { allowWildcard: true }))) {
      return res.status(400).json({
        message: `${labelFor(code)} is not one of this client's monitoring languages. `
          + 'Monitoring languages are set in Super Admin.',
      });
    }
    payload.language = code;

    const keyword = await Keyword.create(payload);

    // Audit log is non-critical — never let it fail the request
    try {
      await createAuditLog(req.user, 'create', 'keyword', keyword.id, { keyword: keyword.keyword });
    } catch (auditErr) {
      console.warn('[Keyword] Audit log failed (non-fatal):', auditErr.message);
    }
    logHistory(req, { module: 'keywords', action: 'create', recordId: keyword.id, recordLabel: keyword.keyword, changes: { keyword: keyword.keyword, category: keyword.category, language: keyword.language } });

    return res.status(201).json(keyword);
  } catch (error) {
    console.error('[Keyword] Create failed:', error);

    if (error?.code === 11000) {
      return res.status(409).json({ message: `Keyword "${req.body?.keyword}" already exists` });
    }
    if (error?.name === 'ValidationError') {
      const fields = Object.keys(error.errors || {}).join(', ');
      return res.status(400).json({ message: `Validation failed${fields ? ` on: ${fields}` : ''} — ${error.message}` });
    }
    return res.status(500).json({ message: error.message || 'Internal error creating keyword' });
  }
};

// @desc    Delete keyword
// @route   DELETE /api/keywords/:id
// @access  Private
const deleteKeyword = async (req, res) => {
  try {
    const keyword = await Keyword.findOne({ ...withTenant(req), id: req.params.id });

    if (!keyword) {
      return res.status(404).json({ message: 'Keyword not found' });
    }

    /**
     * A scoped user may delete only a keyword they own. A party-wide keyword is
     * the party's, and an unowned one predates ownership and is therefore shared
     * — deleting either would remove a monitoring input from every other user of
     * the tenant, which is not one constituency user's call to make.
     */
    if (!(await canEditMonitoringInput(req, keyword))) {
      return res.status(403).json({
        message: 'This keyword is shared across the party, so it cannot be deleted from a '
          + 'constituency account. Ask an administrator.',
      });
    }

    await keyword.deleteOne();
    await createAuditLog(req.user, 'delete', 'keyword', req.params.id, {});
    logHistory(req, { module: 'keywords', action: 'delete', recordId: req.params.id, recordLabel: keyword.keyword, changes: { keyword: keyword.keyword } });

    res.status(204).json(null);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// Import rescan service
const { rescanContent } = require('../services/monitorService');

// ... existing code ...

const triggerRescan = async (req, res) => {
  try {
    const result = await rescanContent(req.tenantId);
    await createAuditLog(req.user, 'scan', 'content', 'retroactive', { count: result.scanned });
    res.status(200).json({ message: 'Retroactive scan started', result });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

module.exports = {
  getKeywords,
  createKeyword,
  deleteKeyword,
  triggerRescan
};
