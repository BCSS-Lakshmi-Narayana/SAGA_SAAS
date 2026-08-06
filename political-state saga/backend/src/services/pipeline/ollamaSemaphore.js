/**
 * ollamaSemaphore — DEPRECATED NAME, kept as a backward-compatibility shim.
 *
 * The old raw global FIFO semaphore has been replaced by ./ollamaQueue — a fair,
 * priority-aware, backpressure-capped scheduler for every Ollama call. The old
 * FIFO claimed tenants "interleave fairly", but they did not: whoever enqueued
 * first won, so one tenant's burst (or a background batch) sat in front of a
 * user's live request.
 *
 * Every existing `require('./ollamaSemaphore')` keeps working unchanged: the
 * exported `run(fn, opts)`, `stats()` and `MAX` come straight from ollamaQueue,
 * and the old single-arg `run(fn)` form still behaves correctly (it defaults to
 * the global bucket at 'routine' priority).
 *
 * NOTE: concurrency now defaults to 2 (ollamaQueue) instead of the old 5. Set
 * OLLAMA_MAX_CONCURRENCY to tune it for your GPU/model.
 *
 * New code should require './ollamaQueue' directly and pass { key, priority }.
 */

module.exports = require('./ollamaQueue');
