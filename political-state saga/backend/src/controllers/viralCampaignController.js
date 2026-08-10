const ViralCampaign = require('../models/ViralCampaign');
const { withTenant } = require('../utils/tenantFilter');
const { createAuditLog } = require('../services/auditService');
const { logHistory } = require('../services/historyLogService');
const { ownRecordsFilter } = require('../services/userScopeService');

// This app's vertical (matches the hardcoded 'political' used elsewhere in index.js).
const SAGA_TYPE = 'political';

// Tenant-facing viral-campaign requests. A tenant raises a request ("trend this for me");
// it lands as `pending` for the Super Admin to validate. Every query is tenant-scoped
// via withTenant(req, ...) so a tenant only ever sees its own requests.

/**
 * Tenant filter plus, for a sub-user, "only the requests I raised".
 *
 * Matched on `requested_by` rather than `created_by`: the latter holds a display
 * name, which two users can share, and matching on it would show each of them
 * the other's requests. `requested_by` has always held the email or user id.
 */
const requestScope = async (req, extra = {}) => ({
  ...withTenant(req),
  ...(await ownRecordsFilter(req, ['requested_by'])),
  ...extra
});

// GET /api/viral-campaigns
const listMyRequests = async (req, res) => {
  try {
    const { status } = req.query;
    const query = await requestScope(req);
    if (status && status !== 'all') query.status = status;
    const requests = await ViralCampaign.find(query).sort({ created_at: -1 });
    res.status(200).json(requests);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// GET /api/viral-campaigns/:id
const getRequest = async (req, res) => {
  try {
    const request = await ViralCampaign.findOne(await requestScope(req, { id: req.params.id }));
    if (!request) return res.status(404).json({ message: 'Request not found' });
    res.status(200).json(request);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// POST /api/viral-campaigns
const createRequest = async (req, res) => {
  try {
    const { title, description, target_platforms, target_reach, budget, location, deadline } = req.body;
    if (!title) return res.status(400).json({ message: 'title is required' });
    // A campaign with no platform cannot be delivered or measured: deliverables fall back
  // to one post per platform, the creator is never told where to post, and nothing can be
  // matched or counted against it. Refuse it rather than publish an unworkable auction.
    const platforms = (Array.isArray(target_platforms) ? target_platforms : []).filter(Boolean);
    if (!platforms.length) return res.status(400).json({ message: 'Select at least one platform' });

    const actor = req.user?.full_name || req.user?.email || req.user?.id || 'tenant';
    const { buildCreative } = require('../utils/viralCreative');
    const request = await ViralCampaign.create({
      ...withTenant(req),
      type: SAGA_TYPE,
      requested_by: req.user?.email || req.user?.id || 'tenant',
      created_by: actor,
      created_by_role: 'tenant',
      history: [{ action: 'created', by: actor, role: 'tenant', note: 'Raised by tenant', at: new Date() }],
      title,
      description: description || '',
      ...buildCreative(req.body),   // content_type, content_url, caption, hashtags, media, platform_content
      target_platforms: platforms,
      target_reach: Number(target_reach) || undefined,
      budget: Number(budget) || undefined,
      location: location || undefined,
      deadline: deadline ? new Date(deadline) : undefined,
      status: 'pending',
    });

    await createAuditLog(req.user, 'create', 'viral_campaign', request.id, { title: request.title }, req.tenantId);
    logHistory(req, { module: 'viral_campaigns', action: 'create', recordId: request.id, recordLabel: request.title, changes: { title, content_type: request.content_type, target_reach, budget } });
    res.status(201).json(request);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// PUT /api/viral-campaigns/:id/cancel — tenant withdraws a request that is still pending.
const cancelRequest = async (req, res) => {
  try {
    const request = await ViralCampaign.findOne(await requestScope(req, { id: req.params.id }));
    if (!request) return res.status(404).json({ message: 'Request not found' });
    if (request.status !== 'pending') {
      return res.status(400).json({ message: 'Only a pending request can be cancelled' });
    }
    request.status = 'cancelled';
    await request.save();
    await createAuditLog(req.user, 'cancel', 'viral_campaign', request.id, null, req.tenantId);
    logHistory(req, { module: 'viral_campaigns', action: 'update', recordId: request.id, recordLabel: request.title, changes: { status: 'cancelled' } });
    res.status(200).json(request);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

module.exports = { listMyRequests, getRequest, createRequest, cancelRequest };
