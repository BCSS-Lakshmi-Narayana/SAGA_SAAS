/**
 * ollamaWorker.js
 *
 * Processes queued Ollama HTTP calls (see queues/ollamaQueue.js). Every caller
 * across the app (classification, sentiment, BSK relevance filter, campaign
 * suggestions) enqueues via services/pipeline/ollamaQueueClient.js instead of
 * calling axios.post directly, so this single worker's concurrency setting is
 * the one shared cap protecting the local Ollama instance from every tenant.
 */
const axios = require('axios');
const { getOllamaQueue } = require('../queues/ollamaQueue');

// Same env var/default that previously bounded llmService's ollamaSemaphore,
// so there is no throughput regression versus today.
const CONCURRENCY = Math.max(1, Number(process.env.OLLAMA_MAX_CONCURRENCY) || 5);

function registerWorker() {
  const queue = getOllamaQueue();
  if (!queue) {
    console.log('[OllamaWorker] Queue not available — using synchronous fallback');
    return;
  }

  queue.process(CONCURRENCY, async (job) => {
    const { url, body, options } = job.data;
    const response = await axios.post(url, body, options);
    return response.data;
  });

  queue.on('completed', (job) => {
    console.log(`[OllamaWorker] Job ${job.id} completed`);
  });
  queue.on('failed', (job, err) => {
    console.error(`[OllamaWorker] Job ${job.id} failed — ${err.message}`);
  });

  console.log(`[OllamaWorker] Worker registered (concurrency: ${CONCURRENCY})`);
}

module.exports = { registerWorker };
