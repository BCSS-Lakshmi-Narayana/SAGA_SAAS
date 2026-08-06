/**
 * ollamaSemaphore — DEPRECATED NAME, kept as a backward-compatibility shim.
 *
 * The raw global FIFO semaphore has been replaced by ./ollamaQueue, a fair,
 * priority-aware, backpressure-capped scheduler for all Ollama calls. Every
 * existing `require('./ollamaSemaphore')` keeps working unchanged: the exported
 * `run(fn, opts)`, `stats()`, and `MAX` come straight from ollamaQueue, and the
 * old single-arg `run(fn)` form still behaves correctly (defaults to the global
 * bucket at 'routine' priority).
 *
 * New code should require './ollamaQueue' directly and pass { key, priority }.
 */

module.exports = require('./ollamaQueue');
