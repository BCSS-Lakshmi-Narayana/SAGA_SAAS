const axios = require("axios");
const mappingService = require("./mappingService");
const ollamaQueue = require("./pipeline/ollamaQueue");
const { render: renderPrompt, DEFAULT_CLASSIFICATION_TEMPLATE } = require("./promptTemplateService");

/**
 * Ollama LLM-Centric Analysis (V6.0)
 * Single LLM call for: category, intent, sentiment, risk_score (0-100), reasoning.
 * risk_level is derived from settings thresholds, NOT by LLM.
 * Uses qwen2.5:14b for multilingual Indian content moderation.
 * 
 * Includes concurrency queue: Ollama processes 1 request at a time,
 * so we serialize all LLM calls to avoid timeouts under load.
 */

// --- Constants ---
const MAX_TEXT_LENGTH = Math.max(800, Number(process.env.OLLAMA_MAX_TEXT_LENGTH || 2500)); // Lower default for faster inference
const MIN_TEXT_LENGTH = 3;   // Skip trivially short text
const DEFAULT_TIMEOUT_CAP_MS = Math.max(5000, Number(process.env.OLLAMA_TIMEOUT_CAP_MS || 45000));

// Ollama concurrency is governed by a single shared FAIR, PRIORITY-AWARE queue
// (./pipeline/ollamaQueue) shared across ALL tenants and ALL Ollama call sites
// (monitoring analysis + on-demand investigation). It keeps Ollama saturated but
// never overloaded, and dispatches round-robin across tenant+district buckets so
// no district starves another — even within the same state tenant. User-facing
// work ('live') jumps ahead of background ('routine') and bulk retry ('bulk').
// Tune via OLLAMA_MAX_CONCURRENCY (or legacy OLLAMA_CONCURRENCY).

/**
 * Build the FULL classification prompt for a tenant, scoped to that tenant's categories.
 * Uses the tenant's custom prompt (Tenant.ai_config.classification_prompt) when provided,
 * otherwise the built-in default — both rendered through the SAME placeholder engine
 * ({{CATEGORIES}}, {{CATEGORY_DEFINITIONS}}, {{CONTENT}}). This is the single source of
 * truth for both the monitoring path (categorizeText) and on-demand investigation.
 *
 * @param {string} text                 post text to analyse (fills {{CONTENT}})
 * @param {object} opts
 * @param {string} [opts.tenantId]              tenant whose categories to list
 * @param {string} [opts.classificationPrompt]  per-tenant override template (falsy = default)
 * @returns {{ prompt: string, categoryCount: number }}
 */
function buildClassificationPrompt(text, { tenantId = null, districts = null, classificationPrompt = null } = {}) {
  // districts (when given) restricts the offered categories to policies owned by
  // that district plus tenant-wide ones, so one district's policy can't classify
  // another district's content.
  const categories = mappingService.getTenantCategories(tenantId, districts) || [];
  const categoryListStr = categories.map(c => `- ${c.category_id}`).join('\n');
  const definitionsStr = categories.map(c => `- ${c.category_id}\n  ${c.definition || 'No definition provided.'}`).join('\n');

  const template = (classificationPrompt && classificationPrompt.trim())
    ? classificationPrompt
    : DEFAULT_CLASSIFICATION_TEMPLATE;

  const prompt = renderPrompt(template, {
    CATEGORIES: categoryListStr,
    CATEGORY_DEFINITIONS: definitionsStr,
    CONTENT: text,
  });

  return { prompt, categoryCount: categories.length };
}

/**
 * Extracts valid JSON from LLM response that may contain markdown fences or surrounding text.
 */
function extractJSON(raw) {
  if (!raw || typeof raw !== 'string') return null;

  // Try direct parse first
  try { return JSON.parse(raw); } catch (_) {}

  // Strip markdown code fences: ```json ... ``` or ``` ... ```
  const fenceMatch = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenceMatch) {
    try { return JSON.parse(fenceMatch[1].trim()); } catch (_) {}
  }

  // Find first { ... last } in the string
  const firstBrace = raw.indexOf('{');
  const lastBrace = raw.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try { return JSON.parse(raw.substring(firstBrace, lastBrace + 1)); } catch (_) {}
  }

  return null;
}

async function categorizeText(text, options = {}) {

  // 0. Input validation
  if (!text || typeof text !== 'string') {
    console.warn('[LLM] Skipped: text is null/undefined/non-string');
    return null;
  }
  const trimmed = text.trim();
  if (trimmed.length < MIN_TEXT_LENGTH) {
    console.warn(`[LLM] Skipped: text too short (${trimmed.length} chars)`);
    return null;
  }

  // Truncate very long text to prevent Ollama OOM/timeouts
  const analysisText = trimmed.length > MAX_TEXT_LENGTH
    ? trimmed.substring(0, MAX_TEXT_LENGTH) + '\n[...content truncated for analysis]'
    : trimmed;

  // 1. Ensure Mapping Data is loaded (avoid empty categorization lists)
  await mappingService.waitForLoad();

  // 2. Resolve Provider Configuration
  const config = {
    baseURL: process.env.OLLAMA_BASE_URL || "http://localhost:11434",
    model: options.model || process.env.OLLAMA_MODEL || "llama3.1:latest",
    timeoutMs: Math.min(
      Math.max(5000, Number(options.timeoutMs || process.env.OLLAMA_TIMEOUT_MS || 20000)),
      Math.max(3000, Number(options.timeoutCapMs || process.env.OLLAMA_TIMEOUT_CAP_MS || DEFAULT_TIMEOUT_CAP_MS))
    ),
    maxAttempts: Math.max(1, Number(options.maxAttempts || process.env.OLLAMA_MAX_ATTEMPTS || 3))
  };

  // Dynamic Prompt Construction — use this tenant's custom prompt (configured in
  // Super Admin → AI Prompts) when set, else the built-in default. Both rendered via
  // the shared placeholder engine with this tenant's categories + the post text.
  const { prompt, categoryCount } = buildClassificationPrompt(analysisText, {
    tenantId: options.tenant_id,
    districts: options.districts || null,
    classificationPrompt: options.tenantContext?.classification_prompt,
  });
  console.log(`[LLM] Constructing prompt with ${categoryCount} allowed categories${options.tenantContext?.classification_prompt ? ' (custom tenant prompt)' : ''}.`);

  try {
    // Fairness bucket = tenant + district(s). The shared Ollama queue rotates
    // evenly across buckets so one busy district can't starve another (even
    // within the same state tenant). Priority ('live' > 'routine' > 'bulk') lets
    // user-facing work jump ahead of bulk churn; defaults to 'routine'.
    const districtSig = Array.isArray(options.districts) && options.districts.length
      ? options.districts.filter(Boolean).slice().sort().join(',')
      : '_tenant';
    const fairnessKey = `${options.tenant_id || 'none'}::${districtSig}`;
    const priority = options.priority; // queue normalizes falsy → 'routine'

    let result;
    let lastError;

    // Retries live OUTSIDE the queue slot: on failure we RELEASE the GPU and back
    // off, then RE-ACQUIRE for the next attempt. This is deliberate — holding the
    // slot across retry backoff would let one failing item block every other
    // tenant/district on the single shared Ollama. Each attempt is fairly
    // re-scheduled through the queue.
    for (let attempt = 1; attempt <= config.maxAttempts; attempt++) {
      try {
        result = await ollamaQueue.run(async () => {
          const response = await axios.post(`${config.baseURL}/api/generate`, {
            model: config.model,
            prompt,
            stream: false,
            format: "json",
            // Keep the model pinned in VRAM between calls so we don't pay the 15-25s
            // model-load tax on every request. -1 = never unload. Numeric strings (e.g.
            // "-1") are sent as numbers; duration strings (e.g. "30m") pass through.
            keep_alive: Number(process.env.OLLAMA_KEEP_ALIVE) || process.env.OLLAMA_KEEP_ALIVE || -1,
            options: {
              temperature: 0,
              num_predict: Math.max(120, Number(process.env.OLLAMA_MAX_OUTPUT_TOKENS || 240))
            }
          }, {
            timeout: config.timeoutMs,
            headers: { 'x-api-key': process.env.GATEWAY_API_KEY || '' }
          });

          const raw = response.data?.response || response.data?.message?.content;
          if (!raw || typeof raw !== 'string' || raw.trim().length === 0) {
            throw new Error('Ollama returned empty response content');
          }
          const parsed = extractJSON(raw);
          if (!parsed) {
            console.warn(`[LLM] Failed to parse JSON from response (length=${raw.length}): ${raw.substring(0, 200)}`);
            throw new Error('LLM response is not valid JSON');
          }
          return parsed;
        }, { key: fairnessKey, priority });
        break; // success — leave the retry loop
      } catch (err) {
        lastError = err;
        // Backpressure: the shared queue is saturated. Don't spin on retries —
        // leave the item unanalysed so the pending-analysis sweep picks it up
        // later. Nothing is lost, and we stop adding load to an overloaded queue.
        if (err.code === 'OLLAMA_QUEUE_FULL') {
          console.warn('[LLM] Ollama queue full — deferring analysis to the pending-analysis retry sweep');
          break;
        }
        const isTimeout = err.code === 'ECONNABORTED' || err.message?.includes('timeout');
        const isOverloaded = err.response?.status === 503 || err.response?.status === 429;
        console.warn(`[LLM] Attempt ${attempt}/${config.maxAttempts} failed: ${err.message}${isTimeout ? ' (TIMEOUT)' : ''}${isOverloaded ? ' (OVERLOADED)' : ''}`);
        if (attempt < config.maxAttempts) {
          const delay = isOverloaded ? 2000 * attempt : 1000 * attempt;
          await new Promise(r => setTimeout(r, delay)); // sleep OUTSIDE the slot
        }
      }
    }

    if (!result) {
      throw lastError || new Error(`All ${config.maxAttempts} LLM attempts failed`);
    }

    // --- CATEGORY VALIDATION ---
    const availableCategories = (mappingService.getTenantCategories(options.tenant_id) || []).map(c => c.category_id);
    let finalCategory = result.category;

    console.log(`[LLM] Raw Category: "${finalCategory}"`);

    if (!availableCategories.includes(finalCategory)) {
      // Try strict case-insensitive match (trim + case)
      const exactMatch = availableCategories.find(c =>
        String(c).trim().toLowerCase() === String(finalCategory).trim().toLowerCase()
      );

      if (exactMatch) {
        finalCategory = exactMatch;
      } else {
        finalCategory = 'Normal';
      }
    }

    // --- SENTIMENT VALIDATION ---
    const validSentiments = ['positive', 'neutral', 'negative'];
    let finalSentiment = String(result.sentiment || 'neutral').toLowerCase().trim();
    if (!validSentiments.includes(finalSentiment)) finalSentiment = 'neutral';

    // --- RISK SCORE VALIDATION ---
    let finalRiskScore = parseInt(result.risk_score, 10);
    if (isNaN(finalRiskScore) || finalRiskScore < 0) finalRiskScore = 0;
    if (finalRiskScore > 100) finalRiskScore = 100;

    console.log(`[LLM] Result: cat=${finalCategory}, sentiment=${finalSentiment}, risk_score=${finalRiskScore}, intent="${(result.intent || '').substring(0, 50)}"`);

    return {
      category: finalCategory,
      intent: result.intent || finalCategory,
      sentiment: finalSentiment,
      risk_score: finalRiskScore,
      reasoning: result.reasoning || ""
    };
  } catch (err) {
    console.error(`[LLM] [ollama] Analysis Failed:`, err.message);

    return null;
  }
}

module.exports = {
  categorizeText,
  buildClassificationPrompt,
  extractJSON,
  // Concurrency is governed by the shared fair Ollama queue; expose its live stats
  // ({ max, active, queued, lanes:{ live, routine, bulk } }) for health/diagnostics.
  getLLMQueueStats: () => ollamaQueue.stats()
};
