/**
 * Investigation Analysis Service
 * ================================
 * Runs through the SHARED fair Ollama queue at 'live' priority (user is watching),
 * so investigations jump ahead of background monitoring without a separate queue.
 * Identical analysis steps to the monitoring path:
 *   Layer 1 → Keyword matching (from Keyword collection, same as performFullAnalysis)
 *   Layer 2 → Direct Ollama call (same model, same prompt, same validation as categorizeText)
 *   Layer 3 → All-platform mapping (same resolveMapping across x/youtube/facebook/instagram)
 *   Layer 4 → Hybrid merge (keyword weight overrides LLM score if higher)
 *   Risk level derived from Settings thresholds (same as performFullAnalysis)
 */
const axios = require('axios');
const { buildClassificationPrompt, extractJSON } = require('./llmService');
const ollamaQueue = require('./pipeline/ollamaQueue');
const mappingService = require('./mappingService');
const tenantContextService = require('./pipeline/tenantContextService');
const Keyword = require('../models/Keyword');
const Settings = require('../models/Settings');

const MIN_TEXT_LENGTH = 3;
const MAX_TEXT_LENGTH = Math.max(800, Number(process.env.OLLAMA_MAX_TEXT_LENGTH || 2500));

/**
 * Direct Ollama call — same model, prompt, and validation as categorizeText().
 * Shares the SAME fair Ollama queue as the monitoring path (one global concurrency
 * cap for the whole app), but enqueues at 'live' priority so an officer's on-demand
 * investigation is served ahead of background 'routine'/'bulk' analysis.
 */
const classifyDirect = async (text, tenantId = null, districts = null) => {
  const baseURL = process.env.OLLAMA_BASE_URL || 'http://localhost:11434';
  const model = process.env.OLLAMA_MODEL || 'llama3.1:latest';
  const timeoutMs = Math.max(5000, Number(process.env.OLLAMA_TIMEOUT_MS || 20000));
  const maxAttempts = Math.max(1, Number(process.env.OLLAMA_INVESTIGATION_ATTEMPTS || 3));
  const outputTokens = Math.max(120, Number(process.env.OLLAMA_MAX_OUTPUT_TOKENS || 240));

  await mappingService.waitForLoad();

  // Use this tenant's custom classification prompt (Super Admin → AI Prompts) when set,
  // else the built-in default — SAME builder as the monitoring path (categorizeText),
  // so investigation and monitoring stay in sync.
  let classificationPrompt = null;
  try {
    const ctx = tenantId ? await tenantContextService.getContext(tenantId) : null;
    classificationPrompt = ctx?.aiContext?.classification_prompt || null;
  } catch (_) { /* fall back to default template */ }

  const { prompt } = buildClassificationPrompt(text, { tenantId, districts, classificationPrompt });

  // Fairness bucket = tenant + district(s), same scheme as the monitoring path,
  // so investigations and monitoring rotate through ONE fair shared queue.
  // Investigations are user-triggered (an officer is watching the screen), so they
  // run at 'live' priority and jump ahead of background 'routine'/'bulk' work.
  const districtSig = Array.isArray(districts) && districts.length
    ? districts.filter(Boolean).slice().sort().join(',')
    : '_tenant';
  const fairnessKey = `${tenantId || 'none'}::${districtSig}`;

  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      // Acquire a fair 'live' slot per attempt. Retries release the GPU and
      // re-schedule (backoff happens OUTSIDE the slot below), so a failing
      // investigation never holds the shared slot and starves other work.
      return await ollamaQueue.run(async () => {
        const response = await axios.post(`${baseURL}/api/generate`, {
          model,
          prompt,
          stream: false,
          format: 'json',
          // Pin model in VRAM (same as the monitoring path) to avoid per-call reload tax.
          keep_alive: Number(process.env.OLLAMA_KEEP_ALIVE) || process.env.OLLAMA_KEEP_ALIVE || -1,
          options: {
            temperature: 0,
            num_predict: outputTokens
          }
        }, {
          timeout: timeoutMs,
          headers: { 'x-api-key': process.env.GATEWAY_API_KEY || '' }
        });

        const raw = response.data?.response || response.data?.message?.content;
        if (!raw || typeof raw !== 'string' || raw.trim().length === 0) {
          throw new Error('Ollama returned empty response');
        }
        const parsed = extractJSON(raw);
        if (!parsed) throw new Error('Invalid JSON from Ollama');

        // ── Validate (same logic as categorizeText) ──
        const availableCategories = (mappingService.getTenantCategories(tenantId, districts) || []).map(c => c.category_id);
        let category = String(parsed.category || 'Normal').trim();
        if (!availableCategories.includes(category)) {
          const match = availableCategories.find(c => String(c).toLowerCase() === category.toLowerCase());
          category = match || 'Normal';
        }

        const validSentiments = ['positive', 'neutral', 'negative'];
        let sentiment = String(parsed.sentiment || 'neutral').toLowerCase().trim();
        if (!validSentiments.includes(sentiment)) sentiment = 'neutral';

        let riskScore = parseInt(parsed.risk_score, 10);
        if (isNaN(riskScore) || riskScore < 0) riskScore = 0;
        if (riskScore > 100) riskScore = 100;

        return {
          category,
          intent: parsed.intent || category,
          sentiment,
          risk_score: riskScore,
          reasoning: parsed.reasoning || ''
        };
      }, { key: fairnessKey, priority: 'live' });
    } catch (error) {
      lastError = error;
      // Backpressure: shared queue saturated — fail fast for this investigation
      // rather than piling on. The caller surfaces a graceful "try again".
      if (error.code === 'OLLAMA_QUEUE_FULL') {
        console.warn('[Investigation-LLM] Ollama queue full — investigation deferred, ask user to retry');
        return null;
      }
      const isOverloaded = error.response?.status === 503 || error.response?.status === 429;
      console.warn(`[Investigation-LLM] Attempt ${attempt}/${maxAttempts} failed: ${error.message}`);
      if (attempt < maxAttempts) {
        await new Promise(r => setTimeout(r, (isOverloaded ? 2000 : 1000) * attempt)); // sleep OUTSIDE the slot
      }
    }
  }
  console.error(`[Investigation-LLM] All ${maxAttempts} attempts failed: ${lastError?.message || 'unknown'}`);
  return null;
};

const analyzeInvestigationText = async (text, options = {}) => {
  const input = String(text || '').trim();
  if (input.length < MIN_TEXT_LENGTH) {
    return {
      risk_level: 'low',
      risk_score: 0,
      intent: 'Normal',
      category: 'Normal',
      sentiment: 'neutral',
      reasons: ['No analyzable text found.'],
      highlights: [],
      violated_policies: [],
      legal_sections: [],
      explanation: 'No analyzable text found.',
      llm_analysis: null
    };
  }

  // ── Layer 1: Keyword Matching (same as performFullAnalysis) ──
  // Scope to the investigating tenant's keywords ONLY — never match against other
  // tenants' keywords. Fail closed: if no tenant context, skip the keyword layer.
  const matchedKeywords = [];
  let keywordRiskScore = 0;
  try {
    const rawKeywords = options.tenant_id
      ? await Keyword.find({ tenant_id: options.tenant_id, is_active: true }).lean()
      : [];
    // District-aware, same as monitorService's performFullAnalysis: a keyword
    // with no districts is tenant-wide and always applies; one WITH districts
    // only applies when it overlaps the investigating officer's own districts.
    const wantedDistricts = Array.isArray(options.districts) ? options.districts.filter(Boolean) : null;
    const keywords = (!wantedDistricts || wantedDistricts.length === 0)
      ? rawKeywords
      : rawKeywords.filter((k) => {
          const kd = Array.isArray(k.districts) ? k.districts.filter(Boolean) : [];
          if (kd.length === 0) return true;
          return kd.some((d) => wantedDistricts.includes(d));
        });
    const normalize = (str) => String(str || '').toLowerCase().trim();
    const normalizedText = normalize(input);

    keywords.forEach(k => {
      if (!k.keyword) return;
      const kw = normalize(k.keyword);
      if (normalizedText.includes(kw)) {
        matchedKeywords.push({
          keyword: k.keyword,
          weight: k.weight || 50,
          category: k.category || 'other'
        });
        if ((k.weight || 50) > keywordRiskScore) {
          keywordRiskScore = k.weight || 50;
        }
      }
    });

    if (matchedKeywords.length > 0) {
      console.log(`[Investigation] Layer 1: Matched ${matchedKeywords.length} keywords (max weight: ${keywordRiskScore})`);
    }
  } catch (kwErr) {
    console.warn(`[Investigation] Keyword check failed: ${kwErr.message}`);
  }

  // ── Layer 2: Direct LLM call (same model/prompt, bypasses shared queue) ──
  const analysisText = input.length > MAX_TEXT_LENGTH
    ? input.substring(0, MAX_TEXT_LENGTH) + '\n[...content truncated for analysis]'
    : input;

  console.log(`[Investigation] Layer 2: Direct Ollama call (bypasses shared queue)...`);
  const llmResult = await classifyDirect(analysisText, options.tenant_id, options.districts || null);

  if (!llmResult) {
    console.warn(`[Investigation] LLM failed — using keyword-only fallback`);
    // If keywords matched, use keyword risk; otherwise low
    const fallbackScore = keywordRiskScore > 0 ? keywordRiskScore : 0;
    return {
      risk_level: fallbackScore >= 70 ? 'high' : fallbackScore >= 40 ? 'medium' : 'low',
      risk_score: fallbackScore,
      intent: 'unknown',
      category: 'Normal',
      sentiment: 'neutral',
      reasons: ['LLM analysis unavailable.'],
      highlights: matchedKeywords.map(k => k.keyword),
      violated_policies: [],
      legal_sections: [],
      explanation: 'LLM analysis unavailable.',
      llm_analysis: null
    };
  }

  // ── Layer 3: All-platform mapping (same as analysisService.analyzeContent) ──
  await mappingService.waitForLoad();
  const supportedPlatforms = ['x', 'youtube', 'facebook', 'instagram'];
  let allViolatedPolicies = [];
  let aggregatedLegalSections = [];
  let aggregatedKeywords = [];
  const country = options.country || 'IN';

  supportedPlatforms.forEach(p => {
    const result = mappingService.resolveMapping(llmResult.category, analysisText, p, country, options.tenant_id, options.districts || null);
    if (result.platform_policies && result.platform_policies.length > 0) {
      allViolatedPolicies.push(...result.platform_policies);
    }
    if (aggregatedLegalSections.length === 0) aggregatedLegalSections = result.legal_sections || [];
    if (aggregatedKeywords.length === 0) aggregatedKeywords = result.triggered_keywords || [];
  });

  const triggeredKeywords = [...aggregatedKeywords];

  // ── Layer 4: Hybrid Merge (keyword weight overrides LLM score if higher) ──
  if (matchedKeywords.length > 0) {
    const existingTriggers = new Set(triggeredKeywords);
    matchedKeywords.forEach(m => {
      if (!existingTriggers.has(m.keyword)) {
        triggeredKeywords.push(m.keyword);
      }
    });

    if (keywordRiskScore > llmResult.risk_score) {
      console.log(`[Investigation] Layer 4: Keyword weight (${keywordRiskScore}) overrides LLM score (${llmResult.risk_score})`);
      llmResult.risk_score = keywordRiskScore;
    }
  }

  // ── Derive risk_level from Settings thresholds (same as performFullAnalysis) ──
  let high = 70, medium = 40;
  try {
    const settings = await Settings.findOne().lean();
    if (settings) {
      high = settings.high_risk_threshold ?? settings.risk_threshold_high ?? 70;
      medium = settings.medium_risk_threshold ?? settings.risk_threshold_medium ?? 40;
    }
  } catch (_) { /* use defaults */ }

  const finalScore = llmResult.risk_score;
  let riskLevel;
  if (finalScore >= high) riskLevel = 'high';
  else if (finalScore >= medium) riskLevel = 'medium';
  else riskLevel = 'low';

  const reasons = [
    llmResult.reasoning || `Detected intent: ${llmResult.intent}`,
    `Risk Score: ${finalScore}%`,
    ...allViolatedPolicies.map(p => `Policy: ${p.policy_name}`),
    ...aggregatedLegalSections.map(l => `Legal: ${l.act} ${l.section}`)
  ].filter(Boolean);

  console.log(`[Investigation] Final: score=${finalScore}, level=${riskLevel}, cat=${llmResult.category}, keywords=${matchedKeywords.length}`);

  return {
    risk_level: riskLevel,
    risk_score: finalScore,
    intent: llmResult.intent,
    category: llmResult.category,
    sentiment: llmResult.sentiment,
    reasons,
    highlights: triggeredKeywords,
    violated_policies: allViolatedPolicies,
    legal_sections: aggregatedLegalSections,
    explanation: llmResult.reasoning || '',
    llm_analysis: {
      category: llmResult.category,
      intent: llmResult.intent,
      sentiment: llmResult.sentiment,
      reasoning: llmResult.reasoning || '',
      score: finalScore,
      platform_policies_violated: allViolatedPolicies,
      bns_sections_violated: aggregatedLegalSections
    }
  };
};

module.exports = {
  analyzeInvestigationText
};
