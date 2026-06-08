/**
 * ollamaSemaphore — a counting semaphore that caps how many LLM (Ollama) calls
 * run at once, shared across ALL tenants.
 *
 * Why: a single Ollama instance can only handle so many concurrent generations.
 * Without a cap, many tenants' analysis calls would overwhelm it and ALL calls slow
 * down. With a FIFO cap, we keep Ollama saturated but never overloaded, and items
 * from different tenants interleave fairly (no tenant starves another).
 *
 * This is the SINGLE global gate for every Ollama call in the app — background
 * monitoring analysis (all tenants) AND on-demand investigation all acquire from it,
 * so total concurrent Ollama generations never exceed MAX regardless of how many
 * tenants are active.
 *
 * Config: OLLAMA_MAX_CONCURRENCY (preferred) or legacy OLLAMA_CONCURRENCY (env, default 3).
 * Start low; tune by watching latency.
 *
 * Usage:
 *   const ollama = require('./ollamaSemaphore');
 *   const result = await ollama.run(() => llmService.categorizeText(text, 1, ctx));
 */

const MAX = Math.max(1, Number(process.env.OLLAMA_MAX_CONCURRENCY || process.env.OLLAMA_CONCURRENCY) || 3);

let active = 0;
const waiters = []; // FIFO queue of resolve fns

const acquire = () =>
  new Promise((resolve) => {
    if (active < MAX) {
      active += 1;
      resolve();
    } else {
      waiters.push(resolve);
    }
  });

const release = () => {
  active -= 1;
  if (active < 0) active = 0;
  const next = waiters.shift();
  if (next) {
    active += 1;
    next();
  }
};

/**
 * Run an async function within a concurrency slot.
 * @template T
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
const run = async (fn) => {
  await acquire();
  try {
    return await fn();
  } finally {
    release();
  }
};

const stats = () => ({ max: MAX, active, waiting: waiters.length });

module.exports = { run, stats, MAX };
