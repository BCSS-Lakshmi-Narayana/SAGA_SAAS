/**
 * llmGateway — one prompt in, one JSON object out.
 *
 * There was no generic "ask the model for JSON" call in this codebase: every
 * consumer built its own axios request, its own timeout and its own JSON
 * parsing. That is three places to get the shared-GPU etiquette wrong, and the
 * analysis paths had already got it right, so this lifts their behaviour into
 * one place for new callers.
 *
 * What it gets right, and why each one matters on a SHARED Ollama host:
 *
 *   • every call goes through the fairness queue, bucketed by tenant, so one
 *     tenant's burst cannot starve another's — a direct axios call bypasses the
 *     queue entirely and competes with the analysis pipeline for the GPU;
 *   • `num_ctx` is never set, because asking for a different context forces the
 *     host to reload the model for every other team using it;
 *   • `num_predict` is bounded, so a model that starts rambling cannot hold a
 *     slot open;
 *   • the tenant's configured provider is honoured, so a tenant pinned to the
 *     local model never silently reaches a hosted one;
 *   • the reply is parsed tolerantly, because models wrap JSON in prose even
 *     when told not to.
 *
 * This is for secondary features (advice lines, suggestions). The analysis
 * pipeline keeps its own call paths — they are tuned, tested and audited, and
 * rerouting them through here would be a rewrite disguised as a refactor.
 */

const axios = require('axios');

const ollamaQueue = require('./pipeline/ollamaQueue');
const ollamaConfig = require('./pipeline/ollamaConfig');
const { providerChain } = require('./llmProvider');
const { getTenantId } = require('../config/tenantContext');
const { fitToTokenBudget } = require('../utils/tokenBudget');

const DEFAULT_TIMEOUT_MS = parseInt(process.env.LLM_GATEWAY_TIMEOUT_MS || '45000', 10);
const DEFAULT_MAX_TOKENS = parseInt(process.env.LLM_GATEWAY_MAX_TOKENS || '400', 10);

/**
 * Prompt ceiling. A caller that interpolates database rows into a prompt can
 * produce one far larger than the context window without noticing, and Ollama
 * truncates silently from the head — taking the instructions with it.
 */
const PROMPT_TOKEN_BUDGET = parseInt(process.env.LLM_GATEWAY_PROMPT_TOKENS || '2600', 10);

/** Tolerant JSON read: models wrap objects in prose even when told not to. */
const extractJson = (blob) => {
  if (!blob) return null;
  if (typeof blob === 'object') return blob;
  const s = String(blob).trim();
  try { return JSON.parse(s); } catch (_) { /* fall through to the regex */ }
  const m = s.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch (_) { return null; }
};

const callOllama = async ({ prompt, temperature, maxTokens, timeoutMs }) => {
  const res = await axios.post(
    `${ollamaConfig.BASE_URL}/api/chat`,
    {
      model: ollamaConfig.MODEL,
      messages: [{ role: 'user', content: prompt }],
      stream: false,
      format: 'json',
      options: {
        temperature,
        num_predict: maxTokens,
        // num_ctx deliberately omitted — see the note at the top.
      },
    },
    { timeout: timeoutMs },
  );
  return extractJson(res.data?.message?.content);
};

const callGithub = async ({ prompt, temperature, maxTokens }) => {
  const token = process.env.GITHUB_TOKEN;
  if (!token) return null;
  const OpenAI = require('openai');
  const client = new OpenAI({
    apiKey: token,
    baseURL: process.env.GITHUB_BASE_URL || 'https://models.inference.ai.azure.com',
  });
  const response = await client.chat.completions.create({
    messages: [{ role: 'user', content: prompt }],
    model: process.env.GITHUB_MODEL || 'gpt-4o',
    response_format: { type: 'json_object' },
    temperature,
    max_tokens: maxTokens,
  });
  return extractJson(response.choices?.[0]?.message?.content);
};

/**
 * Ask the model for one JSON object.
 *
 * @param {object}  opts
 * @param {string}  opts.prompt
 * @param {number} [opts.temperature=0.2]
 * @param {number} [opts.maxTokens]
 * @param {number} [opts.timeoutMs]
 * @param {string} [opts.tenantId]   defaults to the tenant in scope
 * @param {string} [opts.priority]   queue lane: 'live' | 'routine' | 'bulk'
 * @param {string} [opts.key]        fairness bucket; defaults to the tenant
 * @returns {Promise<object|null>}   null when nothing usable came back
 */
const chatJson = async (opts = {}) => {
  const tenantId = opts.tenantId || getTenantId() || null;
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const maxTokens = Number(opts.maxTokens) > 0 ? Number(opts.maxTokens) : DEFAULT_MAX_TOKENS;
  const temperature = Number.isFinite(Number(opts.temperature)) ? Number(opts.temperature) : 0.2;

  const prompt = fitToTokenBudget(String(opts.prompt || ''), PROMPT_TOKEN_BUDGET);
  if (!prompt.trim()) return null;

  const chain = await providerChain(tenantId);

  let lastError = null;
  for (const provider of chain) {
    try {
      if (provider === 'ollama') {
        // Scheduling happens OUTSIDE the HTTP call so a slow or failed request
        // releases the GPU slot immediately instead of holding it for the whole
        // timeout.
        return await ollamaQueue.run(
          () => callOllama({ prompt, temperature, maxTokens, timeoutMs }),
          { key: opts.key || `${tenantId || 'none'}::gateway`, priority: opts.priority },
        );
      }
      if (provider === 'github') {
        return await callGithub({ prompt, temperature, maxTokens });
      }
    } catch (err) {
      lastError = err;
      // Try the next provider in THIS TENANT's chain. A pinned tenant has only
      // one entry, so its failure surfaces rather than being routed somewhere
      // its configuration forbids.
      console.warn(`[llmGateway] ${provider} failed for ${tenantId || '(no tenant)'}: ${err.message}`);
    }
  }

  if (lastError) throw lastError;
  return null;
};

module.exports = { chatJson, extractJson, PROMPT_TOKEN_BUDGET };
