/**
 * campaignSuggestionRoutes — tenant-facing "AI Suggestions".
 *
 * The SAME engine the Super Admin uses (campaignSuggestionService.generateForTenant
 * → Ollama), but scoped to the CALLER'S own tenant via withTenant/req.tenantId, so a
 * tenant only ever generates and sees suggestions built from its own mentions /
 * alerts / events. Publishing to influencers stays a Super Admin function; a tenant
 * can instead push a suggestion into its existing Viral Campaign request flow.
 *
 * Mounted at /api/campaign-suggestions. Gated by the /ai-suggestions RBAC page so it
 * appears in Access Management like every other page.
 */

const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/authMiddleware');
const { requireAnyPageAccess } = require('../middleware/rbacMiddleware');
const { withTenant } = require('../utils/tenantFilter');
const CampaignSuggestion = require('../models/CampaignSuggestion');
const ViralCampaign = require('../models/ViralCampaign');
const { generateForTenant } = require('../services/campaignSuggestionService');
const { logHistory } = require('../services/historyLogService');

router.use(protect, requireAnyPageAccess(['/ai-suggestions']));

const clampDays = (v) => Math.min(Math.max(Number(v) || 7, 1), 30);

// GET /api/campaign-suggestions?status=new|dismissed|converted|all
router.get('/', async (req, res) => {
  try {
    const status = req.query.status && req.query.status !== 'all' ? req.query.status : undefined;
    const suggestions = await CampaignSuggestion
      .find(withTenant(req, status ? { status } : {}))
      .sort({ impact_score: -1, urgency_score: -1, generated_at: -1 })
      .lean();
    res.json({ ok: true, suggestions });
  } catch (err) {
    console.error('[campaignSuggestions:list]', err.message);
    res.status(500).json({ message: err.message });
  }
});

// POST /api/campaign-suggestions/generate   { days, sources: ['mentions','alerts','events'] }
router.post('/generate', async (req, res) => {
  try {
    const days = clampDays(req.body?.days);
    const sources = Array.isArray(req.body?.sources) ? req.body.sources : undefined;
    const actor = req.user?.full_name || req.user?.email || req.user?.id || 'tenant';
    // Strictly this tenant — generateForTenant filters every read/write by tenant_id.
    const suggestions = await generateForTenant(req.tenantId, { days, sources, generatedBy: actor, generatedByRole: 'tenant' });
    // One entry for the run, not one per suggestion — the batch is the user's action.
    logHistory(req, {
      module: 'ai_suggestions',
      action: 'create',
      recordLabel: `${suggestions?.length || 0} suggestion${suggestions?.length === 1 ? '' : 's'} generated`,
      changes: { days, sources: sources || 'all' }
    });
    res.json({ ok: true, suggestions });
  } catch (err) {
    if (err.code === 'AI_NOT_CONFIGURED') return res.status(503).json({ message: err.message });
    console.error('[campaignSuggestions:generate]', err.message);
    res.status(500).json({ message: err.message });
  }
});

// PUT /api/campaign-suggestions/:id   { status }  — dismiss / restore
router.put('/:id', async (req, res) => {
  try {
    const update = {};
    if (['new', 'dismissed', 'converted'].includes(req.body?.status)) update.status = req.body.status;
    if (req.body?.linked_campaign_id !== undefined) update.linked_campaign_id = req.body.linked_campaign_id;
    const suggestion = await CampaignSuggestion.findOneAndUpdate(
      withTenant(req, { id: req.params.id }), update, { new: true },
    );
    if (!suggestion) return res.status(404).json({ message: 'Suggestion not found' });
    logHistory(req, { module: 'ai_suggestions', action: 'update', recordId: suggestion.id, recordLabel: suggestion.title, changes: update });
    res.json({ ok: true, suggestion });
  } catch (err) {
    console.error('[campaignSuggestions:update]', err.message);
    res.status(500).json({ message: err.message });
  }
});

// POST /api/campaign-suggestions/:id/send-to-viral  { budget, target_reach, location, content_type }
// Prefill a Viral Campaign request from the suggestion, then mark it converted.
router.post('/:id/send-to-viral', async (req, res) => {
  try {
    const suggestion = await CampaignSuggestion.findOne(withTenant(req, { id: req.params.id }));
    if (!suggestion) return res.status(404).json({ message: 'Suggestion not found' });

    const actor = req.user?.full_name || req.user?.email || req.user?.id || 'tenant';
    const now = new Date();
    const campaign = await ViralCampaign.create({
      ...withTenant(req),
      type: 'political', // ViralCampaign.type enum is political|police; tenant vertical is resolved elsewhere
      requested_by: actor,
      created_by: actor,
      created_by_role: 'tenant',
      history: [{ action: 'created', by: actor, role: 'tenant', note: 'From AI suggestion', at: now }],
      title: String(suggestion.title || 'Awareness campaign').slice(0, 200),
      description: (suggestion.summary || suggestion.suggested_message || '').slice(0, 2000),
      content_type: ['post', 'video', 'reel', 'story'].includes(req.body?.content_type) ? req.body.content_type : undefined,
      target_platforms: Array.isArray(suggestion.target_platforms) ? suggestion.target_platforms.filter(Boolean) : [],
      target_reach: Number(req.body?.target_reach) || undefined,
      budget: Number(req.body?.budget) || undefined,
      location: req.body?.location || undefined,
      status: 'pending',
    });

    suggestion.status = 'converted';
    suggestion.linked_campaign_id = campaign.id;
    suggestion.converted_by = actor;
    suggestion.converted_at = now;
    if (!Array.isArray(suggestion.history)) suggestion.history = [];
    suggestion.history.push({ action: 'sent_to_viral', by: actor, role: 'tenant', note: campaign.id, at: now });
    await suggestion.save();

    logHistory(req, {
      module: 'ai_suggestions',
      action: 'update',
      recordId: suggestion.id,
      recordLabel: suggestion.title,
      changes: { status: 'converted', linked_campaign_id: campaign.id }
    });

    res.status(201).json({ ok: true, campaign, suggestion });
  } catch (err) {
    console.error('[campaignSuggestions:sendToViral]', err.message);
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
