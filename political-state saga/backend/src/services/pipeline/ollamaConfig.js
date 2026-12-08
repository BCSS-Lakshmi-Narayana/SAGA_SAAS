/**
 * ollamaConfig — the SINGLE source of truth for which Ollama server and which
 * model every LLM path in this app talks to.
 *
 * Why this exists:
 *
 * 1. MODEL DRIFT (the important one). The model used to be re-declared in each
 *    service with its own hardcoded default. They drifted: llmService and
 *    politicalSentimentService defaulted to `qwen2.5:14b-instruct-q4_K_M`, while
 *    the old single-client relevance filter and campaignSuggestionService defaulted to
 *    `llama3.1:latest`. Whenever OLLAMA_MODEL was not set in the environment,
 *    those two families of calls loaded DIFFERENT models onto the same GPU and
 *    evicted each other from VRAM — so nearly every call paid the ~15s cold-load
 *    tax and the warm keeper fought a losing battle. One constant makes that
 *    class of bug impossible.
 *
 * 2. BASE-URL NORMALISATION. Half the services stripped a trailing slash and half
 *    did not, so OLLAMA_BASE_URL="http://host:11434/" produced "…//api/chat" in
 *    some paths. Normalised once, here.
 *
 * RULE: import BASE_URL / MODEL from this module. Never re-read the env with a
 * local default — that is exactly how the drift above happened.
 *
 * Env:
 *   OLLAMA_BASE_URL  default http://localhost:11434
 *   OLLAMA_MODEL     default qwen2.5:14b-instruct-q4_K_M
 */

const BASE_URL = (process.env.OLLAMA_BASE_URL || 'http://localhost:11434').replace(/\/+$/, '');
const MODEL = process.env.OLLAMA_MODEL || 'qwen2.5:14b-instruct-q4_K_M';

module.exports = { BASE_URL, MODEL };
