/**
 * ollamaWarmKeeper — keeps the classification model resident in the GPU so real
 * requests hit a WARM model (~1.9s) instead of paying the cold model-load tax
 * (~15s) measured on the shared 8GB GPU.
 *
 * Why this exists: `keep_alive: -1` on every generate already asks Ollama never to
 * unload the model by idle timeout. But on a SHARED GPU, loading a *different*
 * model (e.g. a heavier one, or another saga's model that doesn't fit alongside
 * ours) EVICTS our model from VRAM. The next real analysis request then pays the
 * full cold-load penalty — the most common cause of user-facing timeouts/retries.
 *
 * This keeper periodically checks whether our model is still resident (cheap
 * /api/ps call, no inference) and, only if it has been evicted AND the shared
 * queue is idle, sends a 1-token warm-up generate to reload it proactively during
 * quiet time — so the cold-load cost is paid by a throwaway ping, not by an
 * officer's live request.
 *
 * Safety / non-interference:
 *   • It NEVER warms while real work is in flight (a real request will warm it
 *     anyway) — it only acts when the queue is completely idle. So it adds no load
 *     under traffic and cannot compete with tenant analysis.
 *   • It only reloads when the model is actually absent, so it won't ping-pong
 *     with a correctly-configured co-tenant that uses the SAME model.
 *   • Every failure is swallowed — the keeper can never crash or block the app.
 *   • Fully disableable via OLLAMA_WARM_KEEPER=false.
 *
 * The real, permanent fix for cross-saga eviction is configuration: every service
 * sharing this GPU should use the SAME model so they coexist instead of evicting
 * each other. This keeper is a resilience net, not a substitute for that.
 *
 * Config (env):
 *   OLLAMA_WARM_KEEPER        default 'true'  ('false' disables entirely)
 *   OLLAMA_WARM_INTERVAL_MS   default 120000  (how often to check residency)
 *   OLLAMA_BASE_URL / OLLAMA_MODEL   same as the analysis path
 */

const axios = require('axios');
const ollamaQueue = require('./ollamaQueue');

const ENABLED = String(process.env.OLLAMA_WARM_KEEPER || 'true').toLowerCase() !== 'false';
const INTERVAL_MS = Math.max(30000, Number(process.env.OLLAMA_WARM_INTERVAL_MS) || 120000);
const BASE_URL = process.env.OLLAMA_BASE_URL || 'http://localhost:11434';
const MODEL = process.env.OLLAMA_MODEL || 'llama3.1:latest';

let started = false;
let checking = false;

// Is our model currently resident in VRAM? Cheap — /api/ps lists loaded models
// and does NO inference.
const isModelLoaded = async () => {
  const res = await axios.get(`${BASE_URL}/api/ps`, {
    timeout: 5000,
    headers: { 'x-api-key': process.env.GATEWAY_API_KEY || '' },
  });
  const loaded = Array.isArray(res.data?.models) ? res.data.models : [];
  return loaded.some((m) => m?.name === MODEL || m?.model === MODEL);
};

// Send a 1-token warm-up generate to pull the model back into VRAM and pin it.
const warmUp = async () => {
  await axios.post(`${BASE_URL}/api/generate`, {
    model: MODEL,
    prompt: 'ok',
    stream: false,
    keep_alive: Number(process.env.OLLAMA_KEEP_ALIVE) || process.env.OLLAMA_KEEP_ALIVE || -1,
    options: { num_predict: 1, temperature: 0 },
  }, {
    // Generous timeout: a cold load can take ~15s on the shared GPU.
    timeout: Math.max(20000, Number(process.env.OLLAMA_WARM_TIMEOUT_MS) || 60000),
    headers: { 'x-api-key': process.env.GATEWAY_API_KEY || '' },
  });
};

const tick = async () => {
  if (checking) return; // overlap guard
  checking = true;
  try {
    // Never compete with real work — if anything is running or queued, a real
    // request is (or will be) warming the model. Only act during true idle.
    const q = ollamaQueue.stats();
    if (q.active > 0 || q.queued > 0) return;

    let loaded = false;
    try {
      loaded = await isModelLoaded();
    } catch (err) {
      // Ollama unreachable / no /api/ps — stay quiet; the analysis path logs real
      // failures. Don't spam here.
      return;
    }
    if (loaded) return; // already warm — nothing to do

    // Re-check idle right before warming (a request may have arrived); if so,
    // let that real request pay the warm cost instead.
    const q2 = ollamaQueue.stats();
    if (q2.active > 0 || q2.queued > 0) return;

    try {
      await warmUp();
      console.log(`[OllamaWarmKeeper] Reloaded '${MODEL}' into VRAM proactively (was evicted; queue idle).`);
    } catch (err) {
      console.warn(`[OllamaWarmKeeper] Warm-up failed for '${MODEL}': ${err.message}`);
    }
  } finally {
    checking = false;
  }
};

/**
 * Start the warm-keeper. Idempotent and safe to call once at boot. No-op when
 * disabled via OLLAMA_WARM_KEEPER=false.
 * @returns {{ stop: () => void } | null}
 */
const start = () => {
  if (!ENABLED || started) return null;
  started = true;
  console.log(`[OllamaWarmKeeper] Enabled — keeping '${MODEL}' warm (check every ${(INTERVAL_MS / 1000).toFixed(0)}s, idle-only).`);
  // First check shortly after boot, then on the interval. unref() so this timer
  // never keeps the process alive on its own.
  const first = setTimeout(tick, 20000);
  const timer = setInterval(tick, INTERVAL_MS);
  if (first.unref) first.unref();
  if (timer.unref) timer.unref();
  return {
    stop: () => { clearTimeout(first); clearInterval(timer); started = false; },
  };
};

module.exports = { start };
