/**
 * ollamaQueueClient — drop-in replacement for `axios.post(url, body, {timeout})`
 * when the target is the local Ollama instance.
 *
 * Contract: returns a Promise resolving to `{ data }` and throws on error/timeout,
 * exactly like axios.post — so every existing caller's surrounding logic (JSON
 * parsing, retry/fallback-to-GitHub, error handling) needs no changes.
 *
 * The actual HTTP call is routed through a durable Bull/Redis queue
 * (queues/ollamaQueue.js + workers/ollamaWorker.js) so concurrency is capped
 * uniformly across every caller and every tenant, instead of each service
 * calling Ollama directly with no cap (or via its own separate semaphore).
 *
 * Falls back to calling axios directly — today's exact behavior — when
 * Redis/the queue is unavailable, mirroring queues/trendsQueue.js's fallback.
 *
 * Usage:
 *   const ollamaQueueClient = require('./pipeline/ollamaQueueClient');
 *   const response = await ollamaQueueClient.post(url, body, { timeout: 300000, headers: {...} });
 *   response.data // same shape as axios's response.data
 *
 * `options` is forwarded to axios verbatim (timeout, headers, etc.) whether the
 * call goes through the queue or the sync fallback, so callers that pass extra
 * axios options (e.g. custom headers) keep working unchanged.
 */
const axios = require('axios');
const { getOllamaQueue } = require('../../queues/ollamaQueue');

async function post(url, body, options = {}) {
  const queue = getOllamaQueue();

  if (!queue) {
    const response = await axios.post(url, body, options);
    return { data: response.data };
  }

  const job = await queue.add({ url, body, options });
  const data = await job.finished();
  return { data };
}

module.exports = { post };
