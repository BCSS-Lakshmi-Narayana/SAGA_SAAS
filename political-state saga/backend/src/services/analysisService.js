require('dotenv').config();
const axios = require('axios');
const { categorizeText } = require('./llmService');
const mappingService = require('./mappingService');
const { buildPoliticalContext } = require('./politicalContextService');
const { analyzePoliticalSentiment, verifyAttack } = require('./politicalSentimentService');
const { getEngine } = require('./stance/tenantEngineContext');
const { analyze: analyzeStance } = require('./stance/stancePipeline');
const { crossCheckTone, applyGuards: applyStanceGuards, attackCheckCorrection, doubtfulAttack, isRivalAccount } = require('./stance/stanceGuards');
const { resolveRiskThresholds, scoreToLevel } = require('../utils/riskThresholds');
const { buildQualityGate } = require('./stance/qualityGate');
const { getCachedAnalysis, setCachedAnalysis } = require('../utils/analysisCache');
const { prepareAnalysisText } = require('./analysisTranslation');
const LegalSection = require('../models/LegalSection');
const PlatformPolicy = require('../models/PlatformPolicy');

/**
 * Advanced Dual-Pass AI Analysis (V5.1)
 * Pass A: Multi-Provider LLM (Ollama/GitHub) for Intent & Categorization
 * Pass B: Local Fine-Tuned Model for Legal & Policy Mapping
 * Replaces legacy Toxicity and Distilbert models.
 * Pass D: Standalone Deepfake Forensics (S3-First, Async)
 */

/**
 * //
 * Global lock to ensure forensic analyses are processed strictly one-by-one.
 */
let forensicLock = Promise.resolve();

const triggerForensicAnalysis = async (content, analysisId) => {
  const log = (msg) => console.log(`[ForensicLock] ${msg}`);
  // No forensics service configured: skip instead of queueing every post behind
  // a sequential lock waiting on a host that does not exist.
  if (!process.env.DEEPFAKE_ML_URL) return null;
  const mlServiceUrl = process.env.DEEPFAKE_ML_URL;

  // Entry into sequential queue
  return forensicLock = forensicLock.then(async () => {
    try {
      log(`Acquired lock for Analysis: ${analysisId}`);
      let mediaItems = content.media || [];

      // Fallback: If no media items but platform is YouTube/Facebook, use content_url
      if (mediaItems.length === 0 && (content.platform === 'youtube' || content.platform === 'facebook')) {
        const url = content.content_url || content.url;
        if (url) {
          mediaItems = [{ url, type: 'video' }];
        }
      }

      if (mediaItems.length === 0) return null;

      // Prioritize S3 URLs if archived, fallback to platform URL
      const payload = {
        media_items: mediaItems.map(m => ({
          url: m.s3_url || m.video_url || m.url,
          type: m.type === 'video' ? 'video' : 'image'
        }))
      };

      log(`Triggering batch forensics for ${payload.media_items.length} items (Analysis: ${analysisId})`);

      const response = await axios.post(`${mlServiceUrl}/detect/batch`, payload, { timeout: 300000 });
      log(`Forensics Complete for ${analysisId}`);
      return response.data.results || null;

    } catch (err) {
      log(`Forensics Failed for ${analysisId}: ${err.message}`);
      return null;
    } finally {
      log(`Released lock for Analysis: ${analysisId}`);
    }
  });
};

const analyzeContent = async (text, options = {}) => {
  const log = (msg) => console.log(`[AnalysisService] ${msg}`);

  if (!text || !text.trim()) {
    return {
      risk_level: 'low',
      risk_score: 0,
      explanation: 'No text provided.',
      violated_policies: [],
      legal_sections: [],
      triggered_keywords: []
    };
  }

  try {
    log(`Starting Dual-Pass analysis for: "${text.substring(0, 50)}..."`);

    // Shared-Ollama scheduling hints, threaded into BOTH LLM passes so every
    // call lands in the right fairness bucket (tenant+constituency) and priority
    // lane ('live' user-facing > 'routine' monitoring > 'bulk' backfills).
    const sched = {
      tenantId: options.tenantId || options.tenant_id || null,
      constituency: options.constituency || options.tenantContext?.constituency || null,
      priority: options.priority,
    };

    /**
     * ── TEXT CACHE ─────────────────────────────────────────────────────────
     * Reposts, retweets and the same article picked up by several keyword
     * sweeps all arrive as identical text. Reusing the verdict saves two LLM
     * calls on a shared GPU and, more importantly, keeps one post from showing
     * two different verdicts because the model answered slightly differently
     * the second time.
     *
     * The key is scoped to the TENANT and its roster stamp: the same sentence
     * is `anti_client` for the tenant in office and `pro_client` for the tenant
     * in opposition, so a text-only key would hand one tenant the other's
     * conclusion. See utils/analysisCache. No tenant in scope ⇒ no caching,
     * rather than a shared slot.
     */
    // A post from a monitored profile brings its author on the post itself.
    const author = {
      handle: options.authorHandle || options.author_handle || options.content?.author_handle || '',
      name: options.content?.author || '',
    };
    const cacheIdentity = sched.tenantId
      ? {
        text,
        tenantId: sched.tenantId,
        authorHandle: author.handle,
        rosterAsOf: options.rosterAsOf || '',
      }
      : null;

    if (cacheIdentity && !options.skipAnalysisCache) {
      const cached = await getCachedAnalysis(cacheIdentity);
      if (cached) {
        log(`Cache hit (skipping Pass A + stance LLM calls) for: "${text.substring(0, 50)}..."`);
        let cachedForensics = null;
        if (!options.skipForensics && options.content && options.analysisId) {
          cachedForensics = await triggerForensicAnalysis(options.content, options.analysisId);
        }
        return { ...cached, forensic_results: cachedForensics, from_text_cache: true };
      }
    }

    /**
     * What each pass reads. Text in one of this tenant's own non-English languages is
     * read by the LLM passes in English (analysisTranslation; off unless
     * ANALYSIS_TRANSLATE_ENABLED). The deterministic passes - roster, place names,
     * keyword mapping - read the original AND the translation, so a roster alias or a
     * village written in the local script still matches.
     */
    const prepared = await prepareAnalysisText(text, sched.tenantId);
    const readText = prepared.text;
    const scanText = prepared.translated ? `${text}\n${readText}` : text;
    if (prepared.translated) log(`Read in English (source ${prepared.language}): "${readText.substring(0, 60)}..."`);

    // --- PASS A: LLM INTENT ANALYSIS ---
    log("Running Pass A (Primary AI Content Understanding)...");
    let llmResult = await categorizeText(readText, 1, options.tenantContext || null, sched);

    // Tracked for the completeness check below: a defaulted category is not an
    // answer, and a record built on one must not be saved as a finished verdict.
    const passAFailed = !llmResult;

    if (!llmResult) {
      log("Pass A failed. Using fallback categorization (Normal).");
      llmResult = {
        category: 'Normal',
        reasoning: 'Primary AI analysis unavailable. Defaulting to Normal category.'
      };
    }

    // --- PASS B: DETERMINISTIC MAPPING ENGINE ---
    // --- PASS B: DETERMINISTIC MAPPING ENGINE ---
    log("Running Pass B (Deterministic Mapping Engine)...");

    // Check against ALL platforms for comprehensive policy analysis
    const supportedPlatforms = ['x', 'youtube', 'facebook', 'instagram'];
    let allViolatedPolicies = [];
    let aggregatedLegalSections = []; // Should be same across platforms for same country
    let aggregatedKeywords = [];

    // Mappings are cached per tenant and loaded on demand, so make sure this
    // tenant's are in before resolving against them.
    await mappingService.ensureLoaded();

    // We run mapping for all platforms to show "Cyber Simulation" results
    supportedPlatforms.forEach(p => {
      const result = mappingService.resolveMapping(
        llmResult.category,
        scanText,
        p,
        options.country || 'IN'
      );
      if (result.platform_policies && result.platform_policies.length > 0) {
        allViolatedPolicies.push(...result.platform_policies);
      }
      // Capture legal/keywords from the first valid run (they don't depend on platform)
      if (aggregatedLegalSections.length === 0) aggregatedLegalSections = result.legal_sections || [];
      if (aggregatedKeywords.length === 0) aggregatedKeywords = result.triggered_keywords || [];
    });

    const mappingResult = {
      legal_sections: aggregatedLegalSections,
      platform_policies: allViolatedPolicies,
      triggered_keywords: aggregatedKeywords
    };

    // --- PASS C: RISK ASSESSMENT (LLM-Driven) ---
    // Pass C was previously a standalone ML model, now integrated into Pass A (LLM) for efficiency.
    log("Applying Risk Assessment from LLM...");
    let finalRiskLevel = llmResult.risk_level || 'low';
    let finalRiskScore = Number(llmResult.risk_score || 0);
    log(`Risk Level: ${finalRiskLevel.toUpperCase()} (Score: ${finalRiskScore})`);

    /*
    // --- PASS C: RISK SCORING ML MODEL ---
    log("Running Pass C (Risk Scoring ML Model)...");
    let finalRiskLevel = 'low';
    let finalRiskScore = 0;

    const mlServiceUrl = process.env.ML_SERVICE_URL || 'http://localhost:8006';

    try {
      const riskResponse = await axios.post(`${mlServiceUrl}/score-risk`, {
        text: text,
        category: llmResult.category,
        legal_sections: mappingResult.legal_sections.map(s => s.section)
      });

      const riskData = riskResponse.data;

      // Pass C (ML) is the "Final Word" on physical risk scoring
      finalRiskLevel = riskData.risk.toLowerCase();
      finalRiskScore = Math.round(riskData.confidence * 100);

      log(`Risk Scoring Complete: ${finalRiskLevel.toUpperCase()} (${finalRiskScore}%) [Method: ${riskData.method}]`);

    } catch (error) {
      log(`Pass C (Risk Service) failed: ${error.message}.`);

      // Fallback: If ML is down, use a heuristic based on LLM category
      const highRiskCategories = ['Violence', 'Hate_Speech', 'Sexual_Violence', 'Threat'];
      if (highRiskCategories.includes(llmResult.category)) {
        finalRiskLevel = 'high';
        finalRiskScore = 85;
        log(`ML Service Down. Fallback to HIGH risk based on LLM category: ${llmResult.category}`);
      } else {
        finalRiskLevel = 'low';
        finalRiskScore = 15;
      }
    }
    */

    // --- TARGET-AWARE POLITICAL SENTIMENT (Stages 3 & 4) ---
    // The old category-driven sentiment override is GONE. Sentiment is now
    // resolved RELATIVE TO the tenant's configured politician via the deterministic
    // politicalContextService + LLM politicalSentimentService.
    /**
     * The tenant's roster engine, if it has one.
     *
     * `getEngine()` THROWS outside a tenant context, deliberately: there is no global roster
     * to fall back on, and inventing one is the bug this whole subsystem exists to prevent.
     * Two states are normal and neither is an error:
     *
     *   • no tenant in scope (a script, a health check) → fall back to alias-list Stage 3
     *   • a tenant mid-onboarding whose roster is still empty → same
     *
     * An empty engine is treated as no engine. Scoring against an empty roster would mark
     * every post irrelevant while reporting full confidence, which is worse than the coarse
     * read, because nothing in the output would say so.
     */
    let engine = null;
    try {
      engine = await getEngine();
      if (!engine.stats || !engine.stats.entities) {
        log(`Roster is EMPTY for tenant ${engine.tenantId} — falling back to alias-list `
          + 'context and skipping the deterministic matrix. Seed it (onboarding step 4).');
        engine = null;
      } else {
        log(`Roster engine: ${engine.stats.entities} entities, ${engine.stats.aliases} aliases, `
          + `client_in_power=${engine.clientInPower}`);
      }
    } catch (err) {
      log(`No roster engine (${err.message.split('.')[0]}) — using alias-list context.`);
    }

    // The tenant's seats and villages, so Stage 3 can tell an in-state post by its place
    // names (cached per tenant in grievanceService). Missing ⇒ state name + roster only.
    let locationConfig = options.locationConfig || null;
    // Only with a live DB connection: otherwise the query buffers for 10 s and fails anyway.
    if (!locationConfig && engine && require('mongoose').connection.readyState === 1) {
      try {
        locationConfig = await require('../utils/contentLocation').loadLocationConfig(options.tenantId || options.tenant_id || engine.tenantId);
      } catch (_) { locationConfig = null; }
    }

    log("Running Stage 3 (Political Context Gate)...");
    const politicalCtx = buildPoliticalContext(scanText, {
      locationConfig,
      taggedKeyword: options.taggedKeyword || '',
      authorHandle: options.authorHandle || '',
      platform: options.platform || '',
      tenantContext: options.tenantContext || null,
      engine,
    });
    log(`Political context: mode=${politicalCtx.mode} target=${politicalCtx.primary_target || 'none'} relevance=${politicalCtx.client_relevance.toFixed(2)}`);

    log("Running Stage 4 (Target-Aware Political Sentiment LLM)...");
    const political = await analyzePoliticalSentiment(readText, politicalCtx, options.tenantContext || null, sched);
    const stage4Stance = political.stance; // the model's own verdict, before the matrix
    log(`Stance=${political.stance} client_sentiment=${political.client_sentiment} beneficiary=${political.beneficiary} provider=${political.provider}`);

    /**
     * ── STAGE 5: THE DETERMINISTIC STANCE MATRIX ────────────────────────────────
     *
     * Stage 4 reads the text; this decides what the text MEANS FOR THIS CLIENT. The split
     * matters because the mapping from "tone toward an actor" to "good or bad for us" is not
     * a language judgement at all - it is a lookup against the tenant's camp table. Asking
     * the model to do both is what let the same sentence score pro-client for one tenant and
     * anti-client for another depending on prose.
     *
     * It runs BEFORE the risk elevation below and merges into `political`, so the stance, the
     * risk level and the llm_analysis block cannot end up disagreeing with each other.
     */
    let stanceVerdict = null;
    if (engine) {
      log("Running Stage 5 (Deterministic Stance Matrix)...");
      /**
       * A reference to "the government" is not a roster entity, so it is not in
       * mentioned_entities - but it IS something the resolver can place, via its generic
       * government path (whoever holds office, which follows client_in_power). Feeding it is
       * what makes "ఈ ప్రభుత్వం విఫలమైంది" score pro-client for an opposition-bench client
       * instead of landing on `unrelated`.
       */
      const govMention = politicalCtx.generic_government_match || null;
      const actors = (politicalCtx.mentioned_entities || []).map((e) => ({ text: e.canonical }));
      if (govMention) actors.push({ text: govMention });

      // Praised/criticised cross-check (JSP clone): fixes a tone paired with the wrong clause.
      if (political.target_tone) {
        const checked = crossCheckTone(engine, {
          targetName: political.target_name,
          tone: political.target_tone,
          praised: political.praised,
          criticised: political.criticised,
          reasoning: political.reasoning,
        });
        if (checked !== political.target_tone) {
          log(`Target ${political.target_name} is listed as ${checked === 'positive' ? 'PRAISED' : 'CRITICISED'} but target_tone=${political.target_tone} — using ${checked}.`);
          political.target_tone = checked;
        }
      }

      stanceVerdict = analyzeStance(engine, {
        candidate_actors: actors,
        sentiment_target: political.target_name
          || politicalCtx.primary_target_canonical
          || govMention
          || '',
        target_tone: political.target_tone,
        generic_sentiment: political.generic_sentiment,
        raw_sentiment: political.generic_sentiment,
        emotion: political.emotion || '',
        confidence: political.relevance_score,
        candidate_subjects: [],
      }, politicalCtx, { analyzedAt: new Date() });

      const llmStance = political.stance;
      const agrees = stanceVerdict.stance === llmStance;

      if (political.target_tone) {
        // The matrix had the input it needs, so it is authoritative.
        Object.assign(political, {
          stance: stanceVerdict.stance,
          beneficiary: stanceVerdict.beneficiary,
          client_sentiment: stanceVerdict.client_sentiment,
          attack_target: stanceVerdict.attack_target,
          target_entity: stanceVerdict.target_entity,
          target_entity_canonical: stanceVerdict.target_entity_canonical,
        });
        if (!agrees) {
          log(`Stage 5 overrode Stage 4: ${llmStance} -> ${stanceVerdict.stance} `
            + `(${stanceVerdict.stance_rationale})`);
        }
      } else if (!agrees) {
        /**
         * No target_tone, so the matrix ran on a weaker input (a tenant with a custom prompt
         * that never asks for it, or a model that dropped the field). Overriding a verdict on
         * a guessed input would be worse than keeping the model's - but silently discarding
         * the disagreement is how a systematic prompt regression stays invisible for months.
         * Keep Stage 4's answer, and put the post in front of a human.
         */
        stanceVerdict.needs_review = true;
        stanceVerdict.validation_status = 'needs_review';
        stanceVerdict.review_reason = `Stage 4 said ${llmStance}, the roster matrix said `
          + `${stanceVerdict.stance}, and no target_tone was returned to arbitrate`;
        log(`Stage 5 DISAGREES (${llmStance} vs ${stanceVerdict.stance}) with no target_tone `
          + '— keeping Stage 4 and flagging for review.');
      }

      // Guards (JSP clone): off-state or courtesy → unrelated;
      // criticising both camps → neutral. They settle the FINAL stance.
      const guard = applyStanceGuards(engine, {
        stance: political.stance,
        rationale: stanceVerdict.stance_rationale,
        ctx: politicalCtx,
        criticised: political.criticised,
        tone: political.target_tone,
        generic: political.generic_sentiment,
      });
      if (guard && guard.stance !== political.stance) {
        log(`Stance guard: ${political.stance} -> ${guard.stance} (${guard.why})`);
        Object.assign(political, { stance: guard.stance, beneficiary: 'none', attack_target: '', client_sentiment: 'neutral' });
        Object.assign(stanceVerdict, {
          stance: guard.stance,
          beneficiary: 'none',
          attack_target: '',
          client_sentiment: 'neutral',
          stance_rationale: `${stanceVerdict.stance_rationale || ''} → ${guard.why}`.trim(),
        });
      }
    }

    /**
     * ATTACK CHECK — anti_client raises a high-risk alert, so it gets a second, narrow look:
     * "does the author attack <target>?". An explicit no → neutral + needs_review. No answer
     * keeps the verdict. Costs one short call, only on anti_client posts. A rival's own account
     * is not asked about: see isRivalAccount.
     */
    if (political.stance === 'anti_client' && !options.skipAttackCheck && !isRivalAccount(engine, author)) {
      const targetName = (stanceVerdict && stanceVerdict.target_entity_canonical)
        || political.target_entity_canonical || political.target_name || '';
      const doubt = doubtfulAttack(engine, {
        stance: political.stance, stage4Stance, authorHandle: options.authorHandle || options.author_handle,
      });
      const tc = options.tenantContext || {};
      const clientLabel = tc.party_name || tc.politician_name || '';
      const check = doubt ? null : await verifyAttack(readText, targetName, { ...sched, clientLabel });
      const fix = doubt || attackCheckCorrection(political.stance, check);
      if (fix) {
        log(`Attack check: ${fix.why} — anti_client -> neutral.`);
        Object.assign(political, { stance: fix.stance, beneficiary: 'none', attack_target: '', client_sentiment: 'neutral' });
        if (stanceVerdict) {
          Object.assign(stanceVerdict, {
            stance: fix.stance,
            beneficiary: 'none',
            attack_target: '',
            client_sentiment: 'neutral',
            needs_review: true,
            validation_status: 'needs_review',
            review_reason: fix.why,
            stance_rationale: `${stanceVerdict.stance_rationale || ''} → ${fix.why}`.trim(),
          });
        }
      } else if (check && check.attacks) {
        log(`Attack check confirmed: "${check.quote.slice(0, 80)}"`);
      }
    }

    // ── Political-risk elevation (sync risk with stance/sentiment) ──
    // Pass A risk is moderation-only (hate/threats). Political damage
    // to the client (anti-client content) raises risk independently.
    /**
     * The floors come from the TENANT's thresholds, not from literals. This used to
     * hardcode 75/55 while monitorService read the configured value (default 70), so a
     * tenant that raised its high threshold to 80 still had posts filed `high` here at
     * 75 — its setting silently did nothing, and the two paths disagreed on the same
     * post. Callers pass `riskThresholds` (monitorService already loads Settings); the
     * defaults match the previous monitorService behaviour. Tracker M1.16 / R8.
     */
    const thresholds = resolveRiskThresholds(options.riskThresholds || options.settings);
    if (political.stance === 'anti_client') {
        finalRiskScore = Math.max(finalRiskScore, thresholds.high);
        finalRiskLevel = scoreToLevel(finalRiskScore, thresholds);
        log(`Political risk elevation: anti_client detected → ${finalRiskLevel} (${finalRiskScore})`);
    } else if (political.stance === 'anti_client_indirect') {
        finalRiskScore = Math.max(finalRiskScore, thresholds.medium);
        finalRiskLevel = scoreToLevel(finalRiskScore, thresholds);
        log(`Political risk elevation: anti_client_indirect detected → ${finalRiskLevel} (${finalRiskScore})`);
    }

    const finalSentiment = political.client_sentiment || 'neutral';
    const currentCategory = llmResult.category;

    // --- RESULT CONSOLIDATION ---
    const finalResult = {
      // True when the LLM passes read an English translation of the text.
      analysis_translated: prepared.translated,
      risk_level: finalRiskLevel,
      risk_score: finalRiskScore,
      primary_intent: currentCategory,
      category: currentCategory,
      grievance_type: llmResult.grievance_type || 'Normal',
      grievance_topic_reasoning: llmResult.grievance_reasoning || '',
      // Campaign topic — the real-world SUBJECT, orthogonal to grievance_type and to
      // stance. Null when the model gave nothing usable; the aggregation skips those
      // rather than filing them under a guessed subject.
      topic: llmResult.topic || null,
      topic_taxonomy_version: llmResult.topic_taxonomy_version || null,
      intent: currentCategory,
      violated_policies: mappingResult.platform_policies || [],
      legal_sections: mappingResult.legal_sections || [],
      triggered_keywords: mappingResult.triggered_keywords || [],
      sentiment: finalSentiment,
      // ── Target-aware political fields (NEW) ──────────────────────
      client_sentiment: political.client_sentiment,
      generic_sentiment: political.generic_sentiment,
      target_entity: political.target_entity,
      target_entity_canonical: political.target_entity_canonical,
      relevance_score: political.relevance_score,
      client_relevance: politicalCtx.client_relevance,
      stance: political.stance,
      beneficiary: political.beneficiary,
      attack_target: political.attack_target,
      narrative_direction: political.narrative_direction,
      political_alignment: political.political_alignment,
      political_mode: politicalCtx.mode,
      mentioned_entities: politicalCtx.mentioned_entities,
      toxicity_level: political.toxicity_level,
      hate_speech: political.hate_speech,
      propaganda_probability: political.propaganda_probability,
      sarcasm_detected: political.sarcasm_detected,
      emotional_intensity: political.emotional_intensity,
      misinformation_probability: political.misinformation_probability,
      language_detected: political.language_detected,
      political_reasoning: political.reasoning,
      political_analysis: political.analysis || political.reasoning,
      // The model no longer repeats text it was already given in English.
      english_translation: political.english_translation || (prepared.translated ? readText : ''),
      political_provider: political.provider,

      // ── Stage 5: deterministic stance pipeline ───────────────────
      // `stance_source` records which stage produced the stance above, so a verdict can
      // always be traced back to the roster matrix or to the model.
      ...(stanceVerdict ? {
        target: stanceVerdict.target,
        target_party: stanceVerdict.target_party,
        target_tone: stanceVerdict.target_tone,
        emotion: stanceVerdict.emotion,
        confidence: stanceVerdict.confidence,
        validation_status: stanceVerdict.validation_status,
        needs_review: stanceVerdict.needs_review,
        review_reason: stanceVerdict.review_reason,
        relevance_label: stanceVerdict.relevance_label,
        stance_rationale: stanceVerdict.stance_rationale,
        roster_version: stanceVerdict.roster_version,
        stance_source: political.target_tone ? 'roster_matrix' : 'llm_matrix_advisory',
      } : { stance_source: 'llm' }),

      /**
       * What the signal layer noticed (T4.5): hashtags, the campaign tags this
       * TENANT has flagged and which way they cut, the agenda themes matched,
       * the issues they roll up into.
       *
       * ADVISORY. It never changes the stance above — a hashtag is a claim
       * about a post, not a verdict on it. It is persisted because the layer
       * ran anyway during Stage 3, and without storing it every card and report
       * would have to re-derive it from text that may have been edited since.
       */
      signals: politicalCtx.signals || null,
      // ─────────────────────────────────────────────────────────────
      explanation: llmResult.reasoning || '',
      highlights: mappingResult.triggered_keywords || [],
      // Structure for ReasonModal
      llm_analysis: {
        category: currentCategory,
        grievance_type: llmResult.grievance_type || 'Normal',
        grievance_reasoning: llmResult.grievance_reasoning || '',
        intent: currentCategory,
        sentiment: finalSentiment,
        client_sentiment: political.client_sentiment,
        stance: political.stance,
        beneficiary: political.beneficiary,
        attack_target: political.attack_target,
        narrative_direction: political.narrative_direction,
        target_entity: political.target_entity,
        mentioned_entities: politicalCtx.mentioned_entities,
        reasoning: llmResult.reasoning || '',
        political_reasoning: political.reasoning,
        score: finalRiskScore,
        platform_policies_violated: mappingResult.platform_policies || [],
        bns_sections_violated: mappingResult.legal_sections || []
      }
    };

    // 3. Final Metadata for UI
    finalResult.reasons = [
      finalResult.explanation,
      `Risk Assessment: ${finalRiskLevel.toUpperCase()} (${finalRiskScore}%)`,
      ...finalResult.violated_policies.map(p => `Policy: ${p.policy_name}`),
      ...finalResult.legal_sections.map(l => `Legal: ${l.act} ${l.section}`)
    ].filter(Boolean);

    /**
     * ── QUALITY GATE ───────────────────────────────────────────────────────
     * A second, independent question from the confidence gate: do Pass A and
     * the deterministic matrix AGREE about whether this post helps or hurts the
     * client? Two confident, contradictory client-relative verdicts mean one of
     * them is wrong, and that is worth a human's time.
     *
     * The matrix's own fields win where it produced them, so the gate scores the
     * verdict that is actually being saved.
     *
     * ONLY when the matrix actually ran. With no roster the stance comes from
     * the model alone, so this would be comparing the model against itself —
     * not an independent check, just noise that would push an un-rostered
     * tenant's whole feed into the review queue for no information. A tenant
     * without a roster gets the model's verdict untouched and no invented
     * deterministic fields.
     */
    if (stanceVerdict) {
      const quality = buildQualityGate({
        llmResult,
        political: { ...political, ...stanceVerdict },
        finalSentiment,
        reviewFloor: options.reviewConfidenceFloor,
      });

      /**
       * MERGED, never overwritten. Stage 5 may already have flagged this record
       * (for instance a matrix/Stage-4 disagreement with no target_tone to
       * arbitrate). Assigning the gate's answer on top would clear that flag
       * and the post would leave the review queue without anyone seeing it.
       */
      finalResult.confidence = { ...(finalResult.confidence || {}), ...quality.confidence };
      finalResult.validation = quality.validation;
      finalResult.needs_review = !!finalResult.needs_review || quality.needs_review;
      finalResult.validation_status = finalResult.needs_review ? 'needs_review' : 'passed';
      finalResult.review_reason = [
        finalResult.review_reason,
        ...quality.validation.reasons,
      ].filter(Boolean).join(',') || undefined;
    }

    /**
     * ── COMPLETENESS ───────────────────────────────────────────────────────
     * One definition, used by every consumer (mentions, alerts, news). A result
     * is complete only when Pass A answered, the stance did not come from the
     * keyword fallback, and a stance exists. An incomplete result is still
     * RETURNED, so the caller can see why, but it must not be stored as a
     * finished verdict — the caller keeps the record pending and retries. It is
     * never cached either, so a retry really re-analyses instead of being
     * served the same failure for a week.
     */
    const incompleteReasons = [];
    if (passAFailed) incompleteReasons.push('pass_a_failed');
    if (political?.provider === 'fallback') incompleteReasons.push('stance_llm_fallback');
    if (!finalResult.stance) incompleteReasons.push('no_stance');
    finalResult.analysis_complete = incompleteReasons.length === 0;
    finalResult.analysis_incomplete_reasons = incompleteReasons;
    if (finalResult.llm_analysis) {
      finalResult.llm_analysis.analysis_complete = finalResult.analysis_complete;
    }

    // Cache the text-derived verdict only. `forensic_results` is per-content
    // media, not per-text, so it is attached after the cache and never stored.
    if (cacheIdentity && finalResult.analysis_complete) {
      await setCachedAnalysis(cacheIdentity, finalResult);
    }

    // --- PASS D: STANDALONE FORENSICS (POST-SAVE TRIGGER) ---
    // If we have content metadata (from monitorService), trigger forensics
    let forensicResults = null;
    if (!options.skipForensics && options.content && options.analysisId) {
      forensicResults = await triggerForensicAnalysis(options.content, options.analysisId);
    }

    finalResult.forensic_results = forensicResults;


    return finalResult;

  } catch (error) {
    log(`Critical Analysis Error: ${error.message}`);
    return {
      risk_level: 'low',
      risk_score: 0,
      explanation: `Analysis failed: ${error.message}`,
      violated_policies: [],
      legal_sections: [],
      triggered_keywords: []
    };
  }
};

const VALID_SENTIMENTS = ['positive', 'negative', 'neutral'];
const VALID_RISK_LEVELS = ['low', 'medium', 'high', 'critical'];

/**
 * True only for a finished, real analysis: every field shown as a verdict is
 * present and came from the model.
 *
 * This is the ONE definition every writer should check before saving a verdict —
 * mentions, alerts, news and the monitors. Without it, a record written during
 * an Ollama outage looks exactly like a real one: `Normal` category, `neutral`
 * sentiment, `unrelated` stance. Nothing marks it as "we never actually
 * analysed this", so it is never retried and it quietly dilutes every
 * percentage on the dashboards.
 */
const isAnalysisComplete = (r) => !!(
  r
  && r.analysis_complete === true
  && r.stance
  && VALID_SENTIMENTS.includes(r.sentiment)
  && VALID_RISK_LEVELS.includes(r.risk_level)
);

module.exports = {
  analyzeContent,
  isAnalysisComplete,
  VALID_SENTIMENTS,
  VALID_RISK_LEVELS
};