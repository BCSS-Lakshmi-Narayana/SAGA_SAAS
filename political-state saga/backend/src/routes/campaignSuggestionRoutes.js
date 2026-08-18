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
const topicSvc = require('../services/campaignTopicService');
const { logHistory } = require('../services/historyLogService');
const { buildCreative, normalizePlatforms, sanitizeHashtags } = require('../utils/viralCreative');

router.use(protect, requireAnyPageAccess(['/ai-suggestions']));

const clampDays = (v) => Math.min(Math.max(Number(v) || 7, 1), 30);

// Local midnight, so a deadline of "today" from an IST browser is not rejected as past.
const startOfToday = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };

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

/**
 * GET /api/campaign-suggestions/topics?days=30
 *
 * The issues present in this tenant's window, ranked by volume, with their stance split.
 * Feeds the Generate filter panel: without it the operator would be picking from the
 * 16-value taxonomy blind, including topics that have no posts at all this window.
 */
router.get('/topics', async (req, res) => {
  try {
    const days = clampDays(req.query?.days);
    const stage = await topicSvc.getSignificantTopics({
      tenantId: req.tenantId,
      days,
      // Show everything available rather than the top 5 the engine would pick — the
      // point of the panel is to reach an issue the volume ranking would have dropped.
      topN: topicSvc.CAMPAIGN_TOPICS.length,
      minPosts: 1,
      source: 'grievance',
    });
    res.json({
      ok: true,
      days,
      grouping: stage.grouping || null,
      topics: (stage.topics || []).map((t) => ({
        topic: t.topic, posts: t.posts, anti: t.anti, pro: t.pro, intent: t.intent,
      })),
    });
  } catch (err) {
    console.error('[campaignSuggestions:topics]', err.message);
    res.status(500).json({ message: err.message });
  }
});

// POST /api/campaign-suggestions/generate
//   { days, sources: ['mentions','alerts','events'],
//     topics: ['Corruption', …], per_topic: 8, max_topics: 5, campaigns_per_topic: 2,
//     stance: 'all'|'criticize'|'support' }
// Every filter is optional; omitting them all reproduces the original behaviour exactly.
router.post('/generate', async (req, res) => {
  try {
    const days = clampDays(req.body?.days);
    const sources = Array.isArray(req.body?.sources) ? req.body.sources : undefined;
    const topics = Array.isArray(req.body?.topics) ? req.body.topics : undefined;
    const perTopic = req.body?.per_topic;
    const maxTopics = req.body?.max_topics;
    const stance = req.body?.stance;
    const campaignsPerTopic = req.body?.campaigns_per_topic;
    const actor = req.user?.full_name || req.user?.email || req.user?.id || 'tenant';
    // Strictly this tenant — generateForTenant filters every read/write by tenant_id.
    const suggestions = await generateForTenant(req.tenantId, {
      days, sources, topics, perTopic, maxTopics, stance, campaignsPerTopic,
      generatedBy: actor, generatedByRole: 'tenant',
    });
    // One entry for the run, not one per suggestion — the batch is the user's action.
    logHistory(req, {
      module: 'ai_suggestions',
      action: 'create',
      recordLabel: `${suggestions?.length || 0} suggestion${suggestions?.length === 1 ? '' : 's'} generated`,
      changes: { days, sources: sources || 'all', topics: topics || 'auto', per_topic: perTopic || 'default', stance: stance || 'all', campaigns_per_topic: campaignsPerTopic || 'auto' }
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
    // 'superseded' is accepted so an archived suggestion can be restored to the current
    // batch, and so a dismissal can be undone back to the archive rather than to 'new'.
    if (['new', 'superseded', 'dismissed', 'converted'].includes(req.body?.status)) update.status = req.body.status;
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

/**
 * Compose the campaign brief.
 *
 * The suggestion's `summary` diagnoses the SITUATION ("there is negative sentiment
 * about X"); shipping that as the description produced campaigns that described the
 * problem instead of stating what to publish. So the brief leads with the objective and
 * the copy, and keeps the situation at the bottom as background.
 */
/**
 * The campaign description — read by an EXTERNAL influencer, not by us.
 *
 * This is the field that leaked. It used to be assembled from our own analysis, so a
 * creator opening the auction saw:
 *
 *     AMPLIFY — push a story that is already going our way.
 *     161 posts on this issue — 108 supportive, 53 critical.
 *     Why now: … Work these points in: …
 *
 * Three things wrong with that. It publishes the client's monitoring data to someone
 * outside the tenant. It uses internal vocabulary ("AMPLIFY", "counter") that means
 * nothing to a creator. And it reads as strategy notes rather than a brief — the reader
 * is being asked to make a post, and nothing there told them how.
 *
 * So the model now writes a `brief` addressed to the creator, and that is what ships.
 * The counts, the intent and the evidence stay on the suggestion, where the tenant and
 * the Super Admin can see them and the influencer cannot.
 */
const buildBrief = (s) => {
  const points = (s.suggested_news || []).filter(Boolean).slice(0, 4);

  // Fallback only — used when an older suggestion predates the `brief` field.
  const fallback = s.summary
    ? `This campaign is about ${s.topic || s.title}. ${s.summary}`
    : `This campaign is about ${s.topic || s.title}.`;

  return [
    String(s.brief || fallback).trim(),
    points.length ? `Key points to include:\n${points.map((p) => `• ${p}`).join('\n')}` : '',
    // The caption is stored on the campaign and rendered directly beneath this, so
    // repeating it here made the card state the same paragraph twice under two headings.
    'Post the copy provided below. You may adapt it to your own voice, but keep the facts and the hashtags.',
  ].filter(Boolean).join('\n\n').slice(0, 2000);
};

// POST /api/campaign-suggestions/:id/send-to-viral
//   { title, description, budget, target_reach, location, deadline, content_type,
//     caption, hashtags, media, platform_content }
// Prefill a Viral Campaign request from the suggestion, then mark it converted. Every
// field the manual request form collects is accepted here; anything the operator leaves
// blank falls back to the suggestion's own creative.
router.post('/:id/send-to-viral', async (req, res) => {
  try {
    const suggestion = await CampaignSuggestion.findOne(withTenant(req, { id: req.params.id }));
    if (!suggestion) return res.status(404).json({ message: 'Suggestion not found' });

    // Same guard the manual path applies — a campaign that has not launched cannot be
    // due yesterday, and the auction deadline is what drives closure.
    const deadline = req.body?.deadline ? new Date(req.body.deadline) : null;
    if (deadline && Number.isNaN(deadline.getTime())) {
      return res.status(400).json({ message: 'Deadline is not a valid date.' });
    }
    if (deadline && deadline < startOfToday()) {
      return res.status(400).json({ message: 'Deadline cannot be in the past — pick today or a future date.' });
    }

    const platforms = normalizePlatforms(
      Array.isArray(req.body?.target_platforms) && req.body.target_platforms.length
        ? req.body.target_platforms
        : suggestion.target_platforms,
    );
    if (!platforms.length) {
      return res.status(400).json({ message: 'Select at least one platform — we need to know where this should be posted.' });
    }

    // The operator's creative wins; otherwise the suggestion supplies it. `caption` is
    // the important one: suggested_message is the copy meant to be POSTED, and before
    // this it was dropped entirely, so every AI campaign reached the influencer with
    // "No caption" and no counter-messaging at all.
    const creative = buildCreative(req.body);
    const caption = creative.caption || String(suggestion.suggested_message || '').slice(0, 2000);
    const hashtags = creative.hashtags.length
      ? creative.hashtags
      : sanitizeHashtags(suggestion.suggested_hashtags);

    const actor = req.user?.full_name || req.user?.email || req.user?.id || 'tenant';
    const now = new Date();
    const campaign = await ViralCampaign.create({
      ...withTenant(req),
      type: 'political', // ViralCampaign.type enum is political|police; tenant vertical is resolved elsewhere
      requested_by: actor,
      created_by: actor,
      created_by_role: 'tenant',
      history: [{ action: 'created', by: actor, role: 'tenant', note: 'From AI suggestion', at: now }],
      title: String(req.body?.title || suggestion.title || 'Awareness campaign').trim().slice(0, 200),
      description: String(req.body?.description || '').trim().slice(0, 2000) || buildBrief(suggestion),
      ...creative,
      caption,
      hashtags,
      target_platforms: platforms,
      target_reach: Number(req.body?.target_reach) || undefined,
      budget: Number(req.body?.budget) || undefined,
      location: req.body?.location || undefined,
      deadline: deadline || undefined,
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
