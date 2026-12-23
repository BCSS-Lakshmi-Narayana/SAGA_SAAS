/**
 * liveChatAnalyzer — the LLM pass for YouTube live chat (LIVE_CHAT_LLM_ENABLED=true).
 *
 * The lexicon marks political messages `pending`; this sweep runs each one through the
 * SAME analyzeContent() engine as mentions, posts and news (same roster, same stance
 * rules, same guards), on the bulk lane so a busy stream never delays live monitoring.
 * Ported from the JSP clone's liveChatCanonicalAnalyzer; the queue is the database, so
 * it survives restarts and is per tenant by construction.
 *
 * A result counts only when isAnalysisComplete() passes. Otherwise the message goes
 * back to `pending` and, after MAX_ATTEMPTS, to `failed` — never a guessed verdict.
 */

const LiveChatMessage = require('../../models/LiveChatMessage');
const { analyzeContent, isAnalysisComplete } = require('../analysisService');
const tenantContextService = require('../pipeline/tenantContextService');
const { getTenantId } = require('../../config/tenantContext');
const { withTenantId } = require('../../utils/tenantFilter');

const BATCH = Number(process.env.LIVE_CHAT_LLM_BATCH) || 8;
const MAX_ATTEMPTS = 3;
/** An 'analyzing' row older than this was orphaned by a restart. */
const STALE_MS = 10 * 60 * 1000;

/** The canonical verdict, in LiveChatMessage fields. `sentiment` becomes the client-axis one. */
const buildUpdate = (r) => ({
    sentiment: r.sentiment,
    stance: r.stance,
    tone: r.target_tone || null,
    target_entity: r.target_entity_canonical || null,
    risk_level: r.risk_level,
    needs_review: !!r.needs_review,
    review_reason: r.review_reason || '',
    matched_entities: (Array.isArray(r.mentioned_entities) ? r.mentioned_entities : [])
        .map((e) => e && (e.canonical || e.key)).filter(Boolean),
    analysis_provider: 'llm',
    analysis_reason: r.political_reasoning || r.explanation || null,
    analysis_status: 'complete',
    analysis_completed_at: new Date(),
});

/** Oldest first, taken round-robin across streams so one busy stream cannot fill the batch. */
const pickFair = (rows, n) => {
    const byStream = new Map();
    for (const r of rows) {
        if (!byStream.has(r.stream_id)) byStream.set(r.stream_id, []);
        byStream.get(r.stream_id).push(r);
    }
    const queues = [...byStream.values()];
    const out = [];
    while (out.length < n && queues.some((q) => q.length)) {
        for (const q of queues) if (q.length && out.length < n) out.push(q.shift());
    }
    return out;
};

/** One sweep for the tenant in scope. */
const analyzePending = async ({ analyze = analyzeContent } = {}) => {
    const tenantId = getTenantId();

    await LiveChatMessage.updateMany(
        withTenantId(tenantId, { analysis_status: 'analyzing', analysis_started_at: { $lt: new Date(Date.now() - STALE_MS) } }),
        { $set: { analysis_status: 'pending' } },
    );

    const rows = await LiveChatMessage.find(withTenantId(tenantId, { analysis_status: 'pending' }))
        .sort({ analysis_queued_at: 1 })
        .limit(BATCH * 5)
        .select('id stream_id text analysis_attempts is_political')
        .lean();
    const batch = pickFair(rows, BATCH);
    if (!batch.length) return { picked: 0, done: 0, failed: 0 };

    const ctx = await tenantContextService.getContext(tenantId).catch(() => null);
    const tenantContext = (ctx && ctx.aiContext) || null;
    let done = 0;
    let failed = 0;

    await Promise.all(batch.map(async (m) => {
        const claim = await LiveChatMessage.updateOne(
            withTenantId(tenantId, { id: m.id, analysis_status: 'pending' }),
            { $set: { analysis_status: 'analyzing', analysis_started_at: new Date() }, $inc: { analysis_attempts: 1 } },
        );
        if (!claim.modifiedCount) return; // another sweep took it

        let result = null;
        let reason = '';
        try {
            result = await analyze(m.text, {
                platform: 'youtube_live', skipForensics: true, tenantContext, tenantId, priority: 'bulk',
            });
        } catch (err) {
            reason = err.message;
        }

        if (isAnalysisComplete(result)) {
            const update = buildUpdate(result);
            if (!m.is_political) {
                // An entity-only candidate: the model decides whether it is political.
                // Confirmed -> it joins the feed and is kept; unrelated -> it stays noise.
                if (result.stance === 'unrelated') {
                    await LiveChatMessage.updateOne(withTenantId(tenantId, { id: m.id }), { $set: {
                        stance: 'unrelated', analysis_provider: 'llm', analysis_status: 'complete', analysis_completed_at: new Date(),
                    } });
                    done += 1;
                    return;
                }
                Object.assign(update, { is_political: true, expires_at: null });
            }
            await LiveChatMessage.updateOne(withTenantId(tenantId, { id: m.id }), { $set: update });
            done += 1;
            return;
        }
        failed += 1;
        const giveUp = (m.analysis_attempts || 0) + 1 >= MAX_ATTEMPTS;
        await LiveChatMessage.updateOne(
            withTenantId(tenantId, { id: m.id }),
            { $set: giveUp
                ? { analysis_status: 'failed', analysis_reason: reason || 'analysis incomplete' }
                : { analysis_status: 'pending' } },
        );
    }));

    return { picked: batch.length, done, failed };
};

module.exports = { analyzePending, buildUpdate, pickFair, MAX_ATTEMPTS };
