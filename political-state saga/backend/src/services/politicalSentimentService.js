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
const ALLOWED_CLIENT_RELEVANCE = ['relevant', 'not_relevant', 'uncertain'];
const ALLOWED_TARGETS = ['ruling_party', 'state_government', 'opposition', 'other', 'unknown', 'none'];
const ALLOWED_EMOTIONS = [
    'anger', 'joy', 'fear', 'sadness', 'frustration',
    'hope', 'pride', 'sarcasm', 'concern', 'neutral',
];

/**
 * Stance spellings we accept on the way IN and then map to this app's
 * vocabulary (tracker D1).
 *
 * Two sources produce them. A model prompted with an older template can answer
 * in the old words; and a record written before the rename still carries them.
 * Without this map both land in the `else` branch of the validity check and
 * become `unrelated` — a confident verdict quietly turned into "not about us",
 * which is the one value nothing downstream ever questions.
 */
const LEGACY_STANCE_MAP = {
    pro_target: 'pro_client',
    anti_target: 'anti_client',
    pro_target_indirect: 'pro_client_indirect',
    anti_target_indirect: 'anti_client_indirect',
};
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
        ? ctx.mentioned_entities.map((m) => `  • ${m.canonical}${m.party ? ` (${String(m.party).toUpperCase()})` : ''} — ${m.alignment} of ${clientName}`).join('\n')
        : '  (none detected by the deterministic gate — you must still read the text)';
    const prescan = `Platform: ${ctx.platform || 'unknown'} | Tagged: ${ctx.tagged_keyword || 'unknown'} | Author: ${ctx.author_handle || 'unknown'} | Languages: ${langListEarly} | Mode: ${ctx.mode} | Relevance: ${Number(ctx.client_relevance || 0).toFixed(2)} | Primary target: ${ctx.primary_target_canonical || 'none'} (${ctx.primary_target_alignment || 'n/a'}) | Civic: ${ctx.has_civic_signal ? 'yes' : 'no'}${ctx.client_department ? ` | Client-run department: ${ctx.client_department.department} (${ctx.client_department.minister})` : ''}`;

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
// Output cap for the Stage 4 JSON. 700 cut long news articles mid-"reasoning"
// (done_reason=length, 732 tokens needed), so the JSON never parsed and the article
// failed six times. Short texts stop well before the cap, so it costs nothing there.
const STANCE_NUM_PREDICT = Number(process.env.STANCE_LLM_NUM_PREDICT) || 1100;
const callOllama = async (prompt, sched = {}, numPredict = STANCE_NUM_PREDICT) => {
    return ollamaQueue.run(async () => {
        const res = await axios.post(
            `${OLLAMA_BASE_URL}/api/chat`,
            {
                model: OLLAMA_MODEL,
                messages: [{ role: 'user', content: prompt }],
                stream: false,
                format: 'json',
                options: { temperature: 0.1, num_predict: numPredict },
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

/**
 * First present value among `keys` (dotted paths), clamped to 0..1.
 *
 * Models are inconsistent about where they put per-dimension confidence —
 * `confidence_stance`, `confidence.stance`, `stance_confidence` — and a reader
 * that knows only one spelling silently falls back to a default for the rest,
 * so every post looks equally (un)certain and the review floor stops
 * discriminating.
 */
const readConfidence = (raw, keys, fallback) => {
    for (const key of keys) {
        const value = String(key).split('.').reduce(
            (obj, part) => (obj && obj[part] !== undefined ? obj[part] : undefined),
            raw,
        );
        if (value !== undefined && value !== null && value !== '') return clamp01(value);
    }
    return fallback;
};

/** Accepts the legacy vocabulary, then maps it. Unknown → 'unrelated'. */
const normalizeStance = (value) => {
    let s = String(value || '').toLowerCase().trim().replace(/[-\s]/g, '_');
    if (LEGACY_STANCE_MAP[s]) s = LEGACY_STANCE_MAP[s];
    return ALLOWED_STANCES.includes(s) ? s : 'unrelated';
};

/**
 * NULL for anything unusable, not 'neutral'. A caller that needs a value can
 * default it; a caller that must distinguish "neutral tone" from "no tone
 * extracted" cannot recover the difference once it is thrown away.
 */
const normalizeGeneric = (value) => {
    let v = String(value || '').toLowerCase().trim();
    if (v === 'moderate') v = 'neutral'; // retired label
    return ALLOWED_GENERIC_SENTIMENTS.includes(v) ? v : null;
};

/** Near-synonyms a model reaches for, folded onto the allowed set. */
const normalizeEmotion = (value) => {
    let e = String(value || 'neutral').toLowerCase().trim().replace(/[-\s]/g, '_');
    if (e === 'optimism') e = 'hope';
    if (e === 'happy') e = 'joy';
    if (e === 'worried') e = 'concern';
    if (e === 'angry') e = 'anger';
    return ALLOWED_EMOTIONS.includes(e) ? e : 'neutral';
};

/**
 * Who the post is aimed at, when the model did not say.
 *
 * Derived from the deterministic context only — never guessed from the text —
 * so a tenant whose client is out of office does not get `ruling_party` just
 * because a post mentions a government.
 */
const defaultTarget = (ctx) => {
    if (ctx?.primary_target_alignment === 'ally') return 'ruling_party';
    if (ctx?.mode === 'civic_grievance') return 'state_government';
    if (ctx?.has_opposition_mention) return 'opposition';
    if ((ctx?.target_relevance || 0) <= 0.2) return 'none';
    return 'unknown';
};

/**
 * Is this post relevant to the client, when the model did not say?
 *
 * A clear, non-neutral verdict about EITHER camp is relevant: an attack on the
 * opposition matters to the client as much as praise of their own leader. The
 * mistake worth avoiding here is filing those as `not_relevant`, which removes
 * them from every pool that excludes irrelevant content.
 */
const SCORED_STANCES = ['pro_client', 'anti_client', 'pro_client_indirect', 'anti_client_indirect'];
const defaultClientRelevance = (ctx, scored = null) => {
    if ((ctx?.target_relevance || 0) >= 0.65
        || ctx?.mode === 'about_target'
        || ctx?.mode === 'civic_grievance') return 'relevant';
    if (scored && scored.scored_side) {
        return SCORED_STANCES.includes(scored.stance) ? 'relevant' : 'uncertain';
    }
    if ((ctx?.target_relevance || 0) <= 0.2 && !(ctx?.mentioned_entities || []).length) return 'not_relevant';
    return 'uncertain';
};

const alignmentOf = (stance) => (stance.startsWith('pro_client') ? 'pro-client'
    : stance.startsWith('anti_client') ? 'pro-opposition' : 'neutral');

const sanitizeRaw = (raw, ctx) => {
    const get = (k, def) => (raw && raw[k] !== undefined ? raw[k] : def);

    // Via normalizeStance so the legacy vocabulary is READ rather than silently
    // collapsed to 'unrelated'. See LEGACY_STANCE_MAP.
    const stance = normalizeStance(get('stance'));
    const generic = normalizeGeneric(get('generic_sentiment')) || 'neutral';
    const toxicity = ALLOWED_TOXICITY.includes(get('toxicity_level'))
        ? get('toxicity_level') : 'none';
    const beneficiary = ALLOWED_BENEFICIARIES.includes(get('beneficiary'))
        ? get('beneficiary') : 'none';
    const target = ALLOWED_TARGETS.includes(String(get('target', '')).toLowerCase().trim())
        ? String(get('target')).toLowerCase().trim()
        : defaultTarget(ctx);
    const clientRelevance = ALLOWED_CLIENT_RELEVANCE.includes(String(get('client_relevance', '')).toLowerCase().trim())
        ? String(get('client_relevance')).toLowerCase().trim()
        : defaultClientRelevance(ctx);

    return {
        target_entity: String(get('target_entity', ctx.primary_target || 'none')),
        target_entity_canonical: ctx.primary_target_canonical || null,

        /**
         * `target_entity` is a CATEGORY ('client' | 'opposition' | ...), which is no use to
         * the roster resolver - it needs a name to look up. `target_name` carries the name
         * as the text wrote it, falling back to whatever Stage 3 identified.
         */
        target_name: String(get('target_name', '') || ctx.primary_target_canonical || ''),

        /**
         * NULL, not 'neutral', when the model gave nothing usable.
         *
         * The deterministic matrix has to tell "the tone toward this actor is neutral" apart
         * from "no tone was extracted" - the first is an answer, the second is a missing
         * input, and treating the second as the first would score real attacks as neutral.
         * A tenant running a custom sentiment_prompt may never request this field, so its
         * absence is a normal state and not an error.
         */
        target_tone: ALLOWED_GENERIC_SENTIMENTS.includes(get('target_tone'))
            ? get('target_tone') : null,

        relevance_score: clamp01(get('relevance_score', ctx.client_relevance)),
        stance,
        beneficiary,

        /**
         * Stage-5 fields the model can answer directly. Each falls back to the
         * DETERMINISTIC context, never to a guess from the text: a tenant whose
         * client is out of office must not be handed `ruling_party` just
         * because a post mentions a government.
         */
        target,
        client_relevance: clientRelevance,
        emotion: normalizeEmotion(get('emotion')),

        /**
         * Per-dimension confidence, read from whichever spelling the model used.
         * These feed the review floor, so a reader that knew only one spelling
         * would default every post to the same certainty and the floor would
         * stop telling confident verdicts from shaky ones.
         */
        confidence: {
            relevance: readConfidence(raw, ['confidence.relevance', 'confidence_relevance', 'relevance_confidence'], 0.7),
            sentiment: readConfidence(raw, ['confidence.sentiment', 'confidence_sentiment', 'sentiment_confidence'], 0.65),
            stance: readConfidence(raw, ['confidence.stance', 'confidence_stance', 'stance_confidence'], 0.65),
            emotion: readConfidence(raw, ['confidence.emotion', 'confidence_emotion', 'emotion_confidence'], 0.6),
        },

        attack_target: String(get('attack_target', '') || ''),
        narrative_direction: String(get('narrative_direction', '') || ''),
        // The default prompt no longer asks for this (nothing reads it, and every token the
        // model writes costs time): it follows from the stance. A custom prompt may still send it.
        political_alignment: String(get('political_alignment', '') || alignmentOf(stance)),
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
        // Who the text speaks favourably / unfavourably about — read by stance/stanceGuards.
        praised: nameList(get('praised', [])),
        criticised: nameList(get('criticised', [])),
    };
};

/** ["A", {text:"B"}] → ["A","B"], at most 10 short names. */
const nameList = (v) => (Array.isArray(v) ? v : [])
    .map((x) => String(typeof x === 'string' ? x : (x && (x.text || x.name)) || '').trim())
    .filter((x) => x && x.length <= 80)
    .slice(0, 10);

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
    /**
     * Derive a coarse stance purely from the deterministic context.
     *
     * ⚠ This block used to compute `stance` and then return a separate
     * `finalStance` that was never assigned, so every branch below was dead and
     * EVERY post analysed while the model was unavailable came back
     * `unrelated`. That is the worst possible default: `unrelated` is also the
     * value that excludes a post from risk escalation and from every
     * stance rollup, so an outage silently filed real content as "not about
     * us" and nothing flagged it. The result is now the stance that was
     * actually derived.
     */
    let stance = 'unrelated';
    let beneficiary = 'none';

    if (ctx.has_target_mention && ctx.has_civic_signal) {
        stance = 'neutral';
    } else if (ctx.has_target_mention && ctx.has_opposition_mention) {
        stance = 'neutral';
    } else if (ctx.has_target_mention) {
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
        target_name: ctx.primary_target_canonical || '',
        // No LLM ran, so no tone was extracted. Null keeps the deterministic matrix from
        // mistaking "unknown" for "neutral".
        target_tone: null,
        relevance_score: ctx.client_relevance,
        stance,
        beneficiary,
        // Derived from context, same as the stance above.
        target: defaultTarget(ctx),
        client_relevance: defaultClientRelevance(ctx),
        emotion: 'neutral',
        /**
         * Low across the board, on purpose. No model ran, so this verdict is a
         * guess from mention flags and it must land under the review floor
         * rather than pass as a confident answer.
         */
        confidence: { relevance: 0.3, sentiment: 0.3, stance: 0.3, emotion: 0.3 },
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

/* ─── attack check (second look before an anti_client verdict) ──────── */

/**
 * The 7B model reads rhetorical questions, teaser headlines and fan posts as attacks
 * ("Why <leader>? Why <party>?" → anti_client). Asked ONE narrow question — does the
 * author attack this person, and with which words — it answers that far more reliably.
 * Generic: it only needs the target's name.
 */
const buildAttackCheckPrompt = (text, targetName, clientLabel = '') => {
    // The target the matrix scored, widened to the client's camp: an attack on a
    // spokesperson or on "<party> people" hurts the client as much as one on the leader.
    const camp = '(its leaders, members or supporters)';
    const who = !clientLabel ? targetName
        : (clientLabel === targetName ? `${clientLabel} or anyone from it ${camp}` : `${targetName} or anyone from ${clientLabel} ${camp}`);
    return `Read this social-media post (it may be Telugu, Hindi, English or code-mixed).

Question: does the AUTHOR attack, accuse, insult, threaten or mock ${who}?

Answer NO when the post only: asks or teases a news question; reports what they said or did; praises or supports them; asks them for help; criticises someone else; quotes what critics say about them in order to reject them.
Answer YES when the author blames, accuses, insults, threatens, ridicules or sarcastically mocks them (directly, by nickname or by hashtag).

Reply with JSON only: {"attacks": true or false, "quote": "<the exact words of the attack, or empty>"}

POST:
<<<
${String(text || '').slice(0, 1200)}
>>>`;
};

/**
 * @returns {Promise<{attacks: boolean, quote: string}|null>} null when no usable answer
 *          (the caller then keeps the verdict it already has).
 */
const verifyAttack = async (text, targetName, opts = {}) => {
    if (!text || !String(text).trim() || !targetName) return null;
    const prompt = buildAttackCheckPrompt(text, targetName, opts.clientLabel || '');
    const sched = {
        key: `${opts.tenantId || 'none'}::${opts.constituency || '_tenant'}`,
        priority: opts.priority,
    };
    const order = PRIMARY_PROVIDER === 'github' ? ['github', 'ollama'] : ['ollama', 'github'];
    for (const provider of order) {
        try {
            const raw = provider === 'ollama' ? await callOllama(prompt, sched, 150) : await callGithub(prompt);
            if (!raw || typeof raw.attacks !== 'boolean') continue;
            return { attacks: raw.attacks, quote: String(raw.quote || '').slice(0, 300) };
        } catch (err) {
            console.warn(`[politicalSentiment] attack check via ${provider} failed: ${err.message}`);
        }
    }
    return null;
};

module.exports = {
    analyzePoliticalSentiment,
    verifyAttack,
    buildAttackCheckPrompt,
    resolveClientSentiment,
    // exported for unit tests
    buildPrompt,
    sanitizeRaw,
    heuristicFallback,
    // Normalizers (M1.7). Exported so the re-score sweep and the backfills apply
    // exactly the same rules the live path does, rather than a second copy that
    // drifts from it.
    normalizeStance,
    normalizeGeneric,
    normalizeEmotion,
    readConfidence,
    defaultTarget,
    defaultClientRelevance,
    LEGACY_STANCE_MAP,
    ALLOWED_STANCES,
    ALLOWED_TARGETS,
    ALLOWED_EMOTIONS,
    ALLOWED_CLIENT_RELEVANCE,
};
