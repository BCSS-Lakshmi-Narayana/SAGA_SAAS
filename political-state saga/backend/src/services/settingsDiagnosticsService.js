/**
 * settingsDiagnosticsService — the two checks an operator needs before trusting a tenant's
 * configuration (tracker T3.1: "location-classifier preview" and "Ollama connectivity test").
 *
 * Both exist because the failures they catch are silent:
 *
 *   · A tenant whose `location_config` is empty or misspelled tags nothing. Posts arrive,
 *     `detected_location` stays null, and every constituency-scoped screen is empty —
 *     identical to "the monitors have not run". The preview makes the classifier answer a
 *     question the operator can check by eye.
 *
 *   · Ollama "working" is three separate things: the server answers, the configured model
 *     is actually pulled, and the model is resident in VRAM rather than on the CPU. Any one
 *     of those being false looks like "analysis is slow" rather than like a fault.
 *
 * ── WHY THE OLLAMA CHECK DOES NOT GENERATE ANYTHING BY DEFAULT ───────────────────────
 * One 8GB GPU is shared with the police saga. A diagnostic that ran inference would
 * compete with real analysis and, worse, could be the call that loads the model onto the
 * CPU — which `keep_alive` then pins there. So the default is metadata only: /api/tags and
 * /api/ps, which cost nothing. Generation is strictly opt-in.
 *
 * ── WHY size_vram IS THE FIELD THAT MATTERS ──────────────────────────────────────────
 * Ollama reports a model as loaded whether it sits in VRAM or in system RAM. When the KV
 * contexts do not fit alongside the weights it loads the whole model on the CPU — and then
 * reports itself perfectly healthy while inference takes minutes. `size_vram > 0` is the
 * only field that distinguishes the two, which is why it is checked explicitly rather than
 * trusting a 200.
 */

const axios = require('axios');
const { BASE_URL, MODEL } = require('./pipeline/ollamaConfig');
const { loadLocationConfig, detectContentLocation } = require('../utils/contentLocation');

/** Short, because a diagnostic that hangs is worse than one that says "no answer". */
const PROBE_TIMEOUT_MS = Number(process.env.OLLAMA_PROBE_TIMEOUT_MS) || 5000;

/**
 * Compare two Ollama model tags.
 *
 * ':latest' is implicit, and which side carries it is not predictable: OLLAMA_MODEL may
 * be set as 'llama3.1' or 'llama3.1:latest', and /api/tags reports whichever form the
 * pull used. Normalising only one side reports a model the operator already has as
 * missing — which sends them to re-pull it rather than to the real fault. An explicit
 * non-latest tag is NOT stripped, so qwen2.5:14b and qwen2.5:7b stay distinct.
 */
const tagKey = (name) => String(name || '').trim().replace(/:latest$/, '');
const sameModel = (a, b) => !!tagKey(a) && tagKey(a) === tagKey(b);

/**
 * Run the tenant's own location classifier over a sample of text.
 *
 * The config comes from `loadLocationConfig(tenantId)` — the same loader the ingestion
 * pipeline uses — so the preview cannot disagree with production by construction. A
 * preview that built its own config would be the most misleading possible output.
 */
const previewLocationClassification = async (tenantId, text) => {
  const sample = String(text || '');
  if (!sample.trim()) {
    return { ok: false, message: 'Paste some text to classify.' };
  }

  const config = await loadLocationConfig(tenantId);

  /**
   * An unconfigured tenant is reported as unconfigured rather than as "no location
   * found". The two look identical in the output and have completely different fixes:
   * one is a config gap, the other is text that genuinely names no place.
   */
  const segments = config?.assembly_segments || config?.constituencies || [];
  const villages = config?.villages || [];
  const configured = (Array.isArray(segments) ? segments.length : 0) > 0;

  const detected = await detectContentLocation(sample, config);

  return {
    ok: true,
    configured,
    detected,
    /**
     * Whether the classifier found anything at all — surfaced as its own flag so the
     * UI does not have to guess from an object of nulls, and so "found nothing" reads
     * as a result rather than as an error.
     */
    matched: !!(detected && (detected.constituency || detected.district || detected.village)),
    config_summary: {
      assembly_segments: Array.isArray(segments) ? segments.length : 0,
      villages: Array.isArray(villages) ? villages.length : 0,
    },
    ...(configured ? {} : {
      warning: 'This tenant has no assembly segments configured, so the classifier has nothing to '
        + 'match against and will never tag a location. Configure location_config first — until then '
        + 'every constituency-scoped screen will be empty.',
    }),
  };
};

/**
 * Is the local model server actually usable?
 *
 * Never throws: a diagnostic whose own failure is an exception tells the operator nothing.
 * Every outcome is a structured verdict.
 *
 * @param {object} [opts]
 * @param {boolean} [opts.generate] also run one tiny generation. Opt-in — see the header.
 */
const testOllama = async ({ generate = false } = {}) => {
  const result = {
    base_url: BASE_URL,
    configured_model: MODEL,
    reachable: false,
    model_present: false,
    model_loaded: false,
    in_vram: null,
    installed_models: [],
    loaded_models: [],
    generated: null,
    checks: [],
    ok: false,
  };

  const note = (level, message) => result.checks.push({ level, message });

  /* 1 — is anything there? */
  let tags;
  try {
    tags = await axios.get(`${BASE_URL}/api/tags`, { timeout: PROBE_TIMEOUT_MS });
    result.reachable = true;
  } catch (err) {
    note('error', `No answer from ${BASE_URL} (${err.code || err.message}). `
      + 'The model server is not running, or OLLAMA_BASE_URL points somewhere else.');
    return result;
  }

  // Defensive about the shape, not just the status: a null or nameless entry would
  // throw, and an exception from the probe tells the operator nothing about the
  // system they ran it to inspect.
  result.installed_models = (Array.isArray(tags.data?.models) ? tags.data.models : [])
    .map((m) => (m && typeof m === 'object' ? m.name : null))
    .filter((n) => typeof n === 'string' && n.trim());
  note('ok', `Reachable at ${BASE_URL} — ${result.installed_models.length} model(s) installed.`);

  /* 2 — is the model this product is configured to use actually pulled?
   *     A tag may be written with or without ':latest', so compare both ways. */
  result.model_present = result.installed_models.some((m) => sameModel(m, MODEL));
  if (result.model_present) {
    note('ok', `The configured model "${MODEL}" is installed.`);
  } else {
    note('error', `OLLAMA_MODEL is "${MODEL}", which is NOT installed. `
      + `Installed: ${result.installed_models.join(', ') || 'none'}. `
      + 'Every analysis call will fail until this model is pulled or OLLAMA_MODEL is corrected.');
  }

  /* 3 — loaded, and loaded WHERE. This is the check that catches the slow-not-broken case. */
  try {
    const ps = await axios.get(`${BASE_URL}/api/ps`, { timeout: PROBE_TIMEOUT_MS });
    const running = (Array.isArray(ps.data?.models) ? ps.data.models : [])
      .filter((m) => m && typeof m === 'object');
    result.loaded_models = running.map((m) => ({
      name: m.name ?? null,
      size_vram: m.size_vram ?? 0,
      size: m.size ?? null,
    }));

    const mine = running.find((m) => sameModel(m.name, MODEL));
    result.model_loaded = !!mine;

    if (!mine) {
      note('warn', `"${MODEL}" is not resident right now. The next analysis call will load it, `
        + 'which costs roughly 15-30 seconds once.');
    } else if ((mine.size_vram ?? 0) > 0) {
      result.in_vram = true;
      note('ok', `"${MODEL}" is resident in VRAM (${Math.round((mine.size_vram / 1e9) * 10) / 10} GB).`);
    } else {
      /**
       * The important one. Ollama reports this model as loaded and healthy; it is on
       * the CPU, and inference will take minutes rather than seconds. keep_alive then
       * pins it there, so it does not recover on its own.
       */
      result.in_vram = false;
      note('error', `"${MODEL}" is loaded but size_vram is 0 — it is running on the CPU, not the GPU. `
        + 'Analysis will take minutes per call. Cap the parallel contexts (OLLAMA_NUM_PARALLEL) and '
        + 'restart the model server so it can load into VRAM.');
    }
  } catch (err) {
    note('warn', `Could not read /api/ps (${err.code || err.message}), so VRAM placement is unknown.`);
  }

  /* 4 — opt-in generation. */
  if (generate && result.model_present) {
    try {
      const started = Date.now();
      const res = await axios.post(
        `${BASE_URL}/api/generate`,
        { model: MODEL, prompt: 'Reply with the single word: ok', stream: false, options: { num_predict: 5 } },
        { timeout: Math.max(PROBE_TIMEOUT_MS, 60000) },
      );
      result.generated = {
        text: String(res.data?.response || '').trim().slice(0, 120),
        total_ms: Date.now() - started,
        // Ollama reports load time separately. A large value here IS the cold-load tax,
        // and seeing it split out is what tells an operator which problem they have.
        load_ms: res.data?.load_duration ? Math.round(res.data.load_duration / 1e6) : null,
      };
      note('ok', `Generation succeeded in ${result.generated.total_ms} ms`
        + (result.generated.load_ms ? ` (${result.generated.load_ms} ms of it model load).` : '.'));
    } catch (err) {
      note('error', `Generation failed: ${err.response?.data?.error || err.code || err.message}`);
    }
  }

  result.ok = result.reachable && result.model_present && result.in_vram !== false;
  return result;
};

module.exports = { previewLocationClassification, testOllama, sameModel, PROBE_TIMEOUT_MS };
