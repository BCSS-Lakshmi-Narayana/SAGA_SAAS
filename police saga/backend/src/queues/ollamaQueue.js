const Bull = require('bull');
const net = require('net');

let _queue = null;
let _initialized = false;

const parseRedisUrl = (url) => {
  try {
    const u = new URL(url);
    const opts = { host: u.hostname || '127.0.0.1', port: parseInt(u.port, 10) || 6379 };
    if (u.password) opts.password = decodeURIComponent(u.password);
    if (u.pathname && u.pathname.length > 1) {
      const db = parseInt(u.pathname.slice(1), 10);
      if (Number.isFinite(db)) opts.db = db;
    }
    return opts;
  } catch {
    return { host: '127.0.0.1', port: 6379 };
  }
};

// Quick TCP reachability check — resolves false instead of throwing
function probeRedis(host, port, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    const timer = setTimeout(() => { socket.destroy(); resolve(false); }, timeoutMs);
    socket.connect(port, host, () => { clearTimeout(timer); socket.destroy(); resolve(true); });
    socket.on('error', () => { clearTimeout(timer); resolve(false); });
  });
}

/**
 * Async init — call once at startup (from index.js).
 * Probes Redis before creating Bull so an unreachable server never
 * produces unhandled ECONNREFUSED rejections. When Redis isn't configured
 * or unreachable, getOllamaQueue() returns null and callers fall back to
 * calling Ollama directly (see services/pipeline/ollamaQueueClient.js).
 */
async function initOllamaQueue() {
  if (_initialized) return;
  _initialized = true;

  if (!process.env.REDIS_URL) {
    console.log('[OllamaQueue] REDIS_URL not set — queue disabled, using sync fallback');
    return;
  }

  const redisOpts = parseRedisUrl(process.env.REDIS_URL);
  const reachable = await probeRedis(redisOpts.host, redisOpts.port);
  if (!reachable) {
    console.warn(`[OllamaQueue] Redis at ${redisOpts.host}:${redisOpts.port} not reachable — queue disabled, using sync fallback`);
    return;
  }

  try {
    _queue = new Bull('ollama-inference', {
      redis: {
        ...redisOpts,
        connectTimeout: 8000,
        maxRetriesPerRequest: null,
        retryStrategy(times) {
          if (times > 3) {
            console.error('[OllamaQueue] Redis connection lost — disabling queue');
            _queue = null;
            return null;
          }
          return Math.min(times * 2000, 8000);
        },
      },
      defaultJobOptions: {
        // attempts:1 — each service already has its own retry/fallback logic
        // (e.g. llmService falls back to GitHub Models on Ollama failure), so
        // the queue must not add a second, independent retry layer on top.
        attempts: 1,
        removeOnComplete: 500,
        removeOnFail: 200,
      },
    });

    _queue.on('error', (err) => {
      console.error('[OllamaQueue] Error:', err?.message || err?.code || String(err));
    });
    _queue.on('ready', () => console.log('[OllamaQueue] Connected to Redis'));

    console.log('[OllamaQueue] Queue initialized');
  } catch (err) {
    console.error('[OllamaQueue] Failed to initialize:', err?.message || String(err));
    _queue = null;
  }
}

/** Synchronous getter — safe to call anywhere after initOllamaQueue() has been awaited. */
function getOllamaQueue() {
  return _queue;
}

module.exports = { getOllamaQueue, initOllamaQueue };
