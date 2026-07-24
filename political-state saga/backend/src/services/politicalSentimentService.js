/**
 * politicalSentimentService
 * ─────────────────────────────────────────────────────────────────────
 * Stage 4 of the target-aware grievance pipeline.
 *
 * Calls an LLM with a DYNAMIC, context-injected prompt that asks the
 * model to reason about the content RELATIVE TO the tenant's configured politician
 * (the client). The political-context snapshot from `politicalContextService`
 * is embedded into the prompt so the model knows:
 *   • who is mentioned
 *   • who is an ally vs opposition of the client
 *   • which language(s) the text uses
 *   • whether civic-grievance signals are present
 *
 * The model returns a multi-dimensional verdict. We then deterministically
 * resolve the final `client_sentiment` from `stance` + `client_relevance` so the
 * output is consistent even if the LLM is a bit chatty.
 *
 *   analyzePoliticalSentiment(text, politicalContext, options)
 *     → {
 *         target_entity,
 *         target_entity_canonical,
 *         relevance_score,           // 0..1
 *         stance,                    // pro_client | anti_client |
 *                                    // pro_client_indirect | anti_client_indirect |
 *                                    // neutral | unrelated
 *         beneficiary,               // 'client' | 'opposition' | 'none'
 *         attack_target,             // entity key being attacked, or null
 *         narrative_direction,       // short label (e.g. "anti-BRS campaign")
 *         political_alignment,       // pro-client | pro-opposition | neutral | unclear
 *         client_sentiment,             // FINAL resolved: positive|negative|neutral
 *         generic_sentiment,         // raw emotional tone (positive|negative|neutral)
 *         toxicity_level,            // none|low|medium|high
 *         hate_speech,               // bool
 *         propaganda_probability,    // 0..1
 *         sarcasm_detected,          // bool
 *         emotional_intensity,       // 0..1
 *         misinformation_probability,// 0..1
 *         language_detected,         // free string from LLM
 *         reasoning,
 *         provider,                  // 'ollama' | 'github' | 'fallback'
 *       }
 */

const axios = require('axios');
const OpenAI = require('openai');

// Every Ollama call goes through the shared fair/priority queue — this path
// (client sentiment) is used by mentions, alerts AND RSS news, so leaving it
// ungated would let it overwhelm the GPU and starve the classification path.
const ollamaQueue = require('./pipeline/ollamaQueue');

// Shared config — single source of truth for server + model (see ollamaConfig).
const { BASE_URL: OLLAMA_BASE_URL, MODEL: OLLAMA_MODEL } = require('./pipeline/ollamaConfig');
const OLLAMA_TIMEOUT  = parseInt(process.env.POLITICAL_SENTIMENT_TIMEOUT_MS || '60000', 10);

const GITHUB_TOKEN    = process.env.GITHUB_TOKEN;
const GITHUB_BASE_URL = 'https://models.inference.ai.azure.com';
const GITHUB_MODEL    = process.env.GITHUB_POLITICAL_MODEL || 'gpt-4o';

const PRIMARY_PROVIDER = (process.env.PRIMARY_LLM_PROVIDER || 'ollama').toLowerCase();

const ALLOWED_STANCES = [
    'pro_client',
    'anti_client',
    'pro_client_indirect',
    'anti_client_indirect',
    'neutral',
    'unrelated',
];
const ALLOWED_GENERIC_SENTIMENTS = ['positive', 'negative', 'neutral'];
const ALLOWED_TOXICITY = ['none', 'low', 'medium', 'high'];
// 'client' = benefits the tenant's politician/party.
const ALLOWED_BENEFICIARIES = ['client', 'opposition', 'none'];

/* ─── JSON extraction (tolerant to wrapping prose) ─────────────────── */
const extractJson = (blob) => {
    if (!blob) return null;
    if (typeof blob === 'object') return blob;
    const s = String(blob).trim();
    try { return JSON.parse(s); } catch (_) { /* try regex */ }
    const m = s.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try { return JSON.parse(m[0]); } catch (_) { return null; }
};

/* ─── dynamic prompt builder ───────────────────────────────────────── */

const { render: renderPrompt, buildClientBlocks, DEFAULT_SENTIMENT_TEMPLATE } = require('./promptTemplateService');

const buildPrompt = (text, ctx, tenantContext = null) => {
    // ── Client identity + political map built PURELY from the tenant profile ──
    // No hardcoded politician — fields stay generic when a tenant omits them.
    const tc = tenantContext || {};
    const { clientName, clientParty, clientRegion } = buildClientBlocks(tc);

    const langListEarly = Object.entries(ctx.language_hints || {})
        .filter(([, v]) => v).map(([k]) => k.replace('has_', '')).join(', ') || 'unknown';
    const mentionedEarly = (ctx.mentioned_entities && ctx.mentioned_entities.length)
        ? ctx.mentioned_entities.map((m) => `  • ${m.canonical} — ${m.alignment} of ${clientName}${m.party ? ` (${m.party})` : ''}`).join('\n')
        : '  (none detected by the deterministic gate — you must still read the text)';
    const prescan = `Platform: ${ctx.platform || 'unknown'} | Tagged: ${ctx.tagged_keyword || 'unknown'} | Author: ${ctx.author_handle || 'unknown'} | Languages: ${langListEarly} | Mode: ${ctx.mode} | Relevance: ${Number(ctx.client_relevance || 0).toFixed(2)} | Primary target: ${ctx.primary_target_canonical || 'none'} (${ctx.primary_target_alignment || 'n/a'}) | Civic: ${ctx.has_civic_signal ? 'yes' : 'no'}`;

    // ── Tenant-defined prompt (configured in Super Admin) takes precedence ──
    if (tenantContext && tenantContext.sentiment_prompt && tenantContext.sentiment_prompt.trim()) {
        return renderPrompt(tenantContext.sentiment_prompt, {
            CLIENT_NAME: clientName,
            CLIENT_PARTY: clientParty,
            CLIENT_REGION: clientRegion,
            ALLIES: [clientParty, ...(tc.allies || [])].filter(Boolean).join(', '),
            OPPOSITION: (tc.opposition || []).filter(Boolean).join(', '),
            SENTIMENT_CONTEXT: tc.sentiment_context || '',
            PRESCAN: prescan,
            MENTIONED: mentionedEarly,
            LANGUAGES: langListEarly,
            CONTENT: String(text || '').slice(0, 1800),
        });
    }

    // DEFAULT path — render the shared default template (single source of truth,
    // same template the Super Admin editor shows). buildClientBlocks fills the
    // client identity + political map purely from the tenant profile.
    const { clientIdentity, politicalMap } = buildClientBlocks(tc);
    return renderPrompt(DEFAULT_SENTIMENT_TEMPLATE, {
        CLIENT_NAME: clientName,
        CLIENT_IDENTITY: clientIdentity,
        POLITICAL_MAP: politicalMap,
        PRESCAN: prescan,
        MENTIONED: mentionedEarly,
        CONTENT: String(text || '').slice(0, 1800),
    });
};

/* ─── provider calls ───────────────────────────────────────────────── */

// `sched` = { key, priority } for the shared queue. Scheduling happens OUTSIDE
// the HTTP call so a slow/failed request releases the GPU slot immediately.
const callOllama = async (prompt, sched = {}) => {
    return ollamaQueue.run(async () => {
        const res = await axios.post(
            `${OLLAMA_BASE_URL}/api/chat`,
            {
                model: OLLAMA_MODEL,
                messages: [{ role: 'user', content: prompt }],
                stream: false,
                format: 'json',
                options: { temperature: 0.1, num_predict: 700 },
            },
            { timeout: OLLAMA_TIMEOUT }
        );
        return extractJson(res.data?.message?.content);
    }, { key: sched.key, priority: sched.priority });
};

const callGithub = async (prompt) => {
    if (!GITHUB_TOKEN) return null;
    const client = new OpenAI({ apiKey: GITHUB_TOKEN, baseURL: GITHUB_BASE_URL });
    const response = await client.chat.completions.create({
        messages: [{ role: 'user', content: prompt }],
        model: GITHUB_MODEL,
        response_format: { type: 'json_object' },
        temperature: 0.1,
    });
    return extractJson(response.choices?.[0]?.message?.content);
};

/* ─── output normalization & sentiment resolution ──────────────────── */

const clamp01 = (n) => Math.max(0, Math.min(1, Number(n) || 0));

const sanitizeRaw = (raw, ctx) => {
    const get = (k, def) => (raw && raw[k] !== undefined ? raw[k] : def);

    const stance = ALLOWED_STANCES.includes(get('stance')) ? get('stance') : 'unrelated';
    const generic = ALLOWED_GENERIC_SENTIMENTS.includes(get('generic_sentiment'))
        ? get('generic_sentiment') : 'neutral';
    const toxicity = ALLOWED_TOXICITY.includes(get('toxicity_level'))
        ? get('toxicity_level') : 'none';
    const beneficiary = ALLOWED_BENEFICIARIES.includes(get('beneficiary'))
        ? get('beneficiary') : 'none';

    return {
        target_entity: String(get('target_entity', ctx.primary_target || 'none')),
        target_entity_canonical: ctx.primary_target_canonical || null,
        relevance_score: clamp01(get('relevance_score', ctx.client_relevance)),
        stance,
        beneficiary,
        attack_target: String(get('attack_target', '') || ''),
        narrative_direction: String(get('narrative_direction', '') || ''),
        political_alignment: String(get('political_alignment', 'unclear')),
        generic_sentiment: generic,
        toxicity_level: toxicity,
        hate_speech: !!get('hate_speech', false),
        propaganda_probability: clamp01(get('propaganda_probability', 0)),
        sarcasm_detected: !!get('sarcasm_detected', false),
        emotional_intensity: clamp01(get('emotional_intensity', 0)),
        misinformation_probability: clamp01(get('misinformation_probability', 0)),
        language_detected: String(get('language_detected', '') || ''),
        english_translation: String(get('english_translation', '') || ''),
        analysis: String(get('analysis', '') || ''),
        reasoning: String(get('reasoning', '') || ''),
    };
};

/**
 * Resolve the final client-relative sentiment from stance + generic sentiment.
 * This is deterministic so the value is stable across runs. It is the
 * only post-LLM transformation — we do NOT second-guess the model's
 * stance with keyword lists. If the model misreads the text, fix it by
 * sharpening the prompt, not by patching outputs.
 */
const resolveClientSentiment = (verdict, ctx) => {
    switch (verdict.stance) {
        case 'pro_client':
        case 'pro_client_indirect':
            return 'positive';
        case 'anti_client':
        case 'anti_client_indirect':
            return 'negative';
        case 'neutral':
            // Civic grievance addressed TO the client stays neutral on the client axis;
            // generic tone is captured in generic_sentiment.
            return 'neutral';
        case 'unrelated':
        default:
            // No political target — fall back to generic emotional sentiment.
            return verdict.generic_sentiment || 'neutral';
    }
};

/* ─── deterministic fallback (no LLM available) ────────────────────── */

const heuristicFallback = (ctx) => {
    // Derive a coarse stance purely from the deterministic context.
    let stance = 'unrelated';
    let beneficiary = 'none';
    let finalStance = 'unrelated';
    let finalBskSentiment = 'neutral';

    if (ctx.has_bsk_mention && ctx.has_civic_signal) {
        stance = 'neutral';
    } else if (ctx.has_bsk_mention && ctx.has_opposition_mention) {
        stance = 'neutral';
    } else if (ctx.has_bsk_mention) {
        // Cannot tell pro vs anti without LLM — be conservative.
        stance = 'neutral';
    } else if (ctx.has_opposition_mention) {
        stance = 'pro_client_indirect';
        beneficiary = 'client';
    } else if (ctx.has_ally_mention) {
        stance = 'pro_client_indirect';
        beneficiary = 'client';
    }

    return {
        target_entity: ctx.primary_target || 'none',
        target_entity_canonical: ctx.primary_target_canonical || null,
        relevance_score: ctx.client_relevance,
        stance: finalStance,
        beneficiary,
        attack_target: '',
        narrative_direction: 'heuristic (LLM unavailable)',
        political_alignment: 'unclear',
        generic_sentiment: 'neutral',
        toxicity_level: 'none',
        hate_speech: false,
        propaganda_probability: 0,
        sarcasm_detected: false,
        emotional_intensity: 0,
        misinformation_probability: 0,
        language_detected: '',
        reasoning: 'LLM unavailable; fell back to deterministic political-context heuristic.',
    };
};

/* ─── public API ───────────────────────────────────────────────────── */

/**
 * @param {{ tenantId?: string, constituency?: string, priority?: 'live'|'routine'|'bulk' }} [opts]
 *        Shared-queue scheduling hints (fairness bucket + priority lane).
 */
const analyzePoliticalSentiment = async (text, politicalContext, tenantContext = null, opts = {}) => {
    const ctx = politicalContext;
    if (!text || !String(text).trim()) {
        const v = heuristicFallback(ctx);
        return { ...v, client_sentiment: resolveClientSentiment(v, ctx), provider: 'fallback' };
    }

    const prompt = buildPrompt(text, ctx, tenantContext);
    const order = PRIMARY_PROVIDER === 'github' ? ['github', 'ollama'] : ['ollama', 'github'];

    // Fairness bucket = tenant + constituency (same convention as llmService), so
    // the shared queue rotates evenly and no tenant/seat starves another.
    const sched = {
        key: `${opts.tenantId || 'none'}::${opts.constituency || '_tenant'}`,
        priority: opts.priority,
    };

    for (const provider of order) {
        try {
            const raw = provider === 'ollama' ? await callOllama(prompt, sched) : await callGithub(prompt);
            if (!raw) continue;
            const verdict = sanitizeRaw(raw, ctx);

            // ────────────────────────────────────────────────────────────────
            // CONSISTENCY ENFORCER (deterministic — catches logical contradictions
            // in the LLM's own verdict, not hardcoded language rules)
            // ────────────────────────────────────────────────────────────────
            if (verdict.stance === 'neutral' && ctx.mode === 'about_client') {
                // Contradiction 1: LLM reports an explicit attack target that is
                // the client's ally, yet claims neutral stance.
                if (verdict.attack_target) {
                    const attacked = ctx.mentioned_entities.find(
                        e => e.canonical_name === verdict.attack_target || e.name === verdict.attack_target
                    );
                    if (attacked && attacked.alignment === 'ally') {
                        console.warn(`[politicalSentiment] Consistency enforcer: attack on ally "${verdict.attack_target}" in about_client mode cannot be neutral. Correcting stance → anti_client.`);
                        verdict.stance = 'anti_client';
                        verdict.beneficiary = 'opposition';
                    }
                }
                // Contradiction 2: LLM reports negative sentiment AND the target
                // is the client or their camp, yet claims neutral stance. A negative
                // tone about the client's own camp is an attack.
                else if (verdict.generic_sentiment === 'negative') {
                    const targetIsAlly = ['client', 'ally'].includes(verdict.target_entity);
                    if (targetIsAlly) {
                        console.warn(`[politicalSentiment] Consistency enforcer: negative sentiment about ally target "${verdict.target_entity}" in about_client mode cannot be neutral. Correcting stance → anti_client.`);
                        verdict.stance = 'anti_client';
                        verdict.beneficiary = 'opposition';
                    }
                }
            }

            const client_sentiment = resolveClientSentiment(verdict, ctx);
            return { ...verdict, client_sentiment, provider };
        } catch (err) {
            console.warn(`[politicalSentiment] ${provider} failed: ${err.message}`);
            continue;
        }
    }

    const fb = heuristicFallback(ctx);
    return { ...fb, client_sentiment: resolveClientSentiment(fb, ctx), provider: 'fallback' };
};

module.exports = {
    analyzePoliticalSentiment,
    resolveClientSentiment,
    // exported for unit tests
    buildPrompt,
    sanitizeRaw,
};
