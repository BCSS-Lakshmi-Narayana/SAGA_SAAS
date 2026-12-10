/**
 * settingsDiagnostics.test.js — the two configuration probes (tracker T3.1).
 *
 * WHAT IS ACTUALLY WORTH TESTING HERE
 * ───────────────────────────────────
 * A diagnostic's only job is to tell the truth about a system that is lying. Each
 * section below pins one way these could lie:
 *
 *   A — an UNCONFIGURED tenant must be reported as unconfigured, not as "no location
 *       found". Those two outputs look identical and have completely different fixes.
 *   B — "Ollama is fine" is three separate facts (reachable, model installed, model in
 *       VRAM). B4 is the one that matters most: Ollama reports a CPU-resident model as
 *       perfectly healthy, and inference then takes minutes instead of seconds.
 *   C — the probe must never throw. A diagnostic whose own failure is an exception
 *       tells the operator nothing about the thing they ran it for.
 *   D — it must not burn the shared GPU just because somebody opened a settings page.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', '..', 'src');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');
const stub = (rel, exports) => {
  const p = path.join(SRC, ...rel);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};

/* ── stubs ──────────────────────────────────────────────────────────────────── */

let LOC_CONFIG = null;
let DETECTED = { constituency: null, district: null, village: null };
stub(['utils', 'contentLocation.js'], {
  loadLocationConfig: async () => LOC_CONFIG,
  detectContentLocation: async () => DETECTED,
  EMPTY_LOCATION: { constituency: null, district: null, village: null },
});

/** A scripted axios: each test sets what /api/tags, /api/ps and /api/generate do. */
let ROUTES = {};
const callLog = [];
stub(['..', 'node_modules', 'axios'], null); // placeholder, replaced below
const axiosStub = {
  get: async (url, opts) => {
    callLog.push({ method: 'get', url, opts });
    const key = url.includes('/api/tags') ? 'tags' : url.includes('/api/ps') ? 'ps' : 'other';
    const handler = ROUTES[key];
    if (!handler) throw Object.assign(new Error('not scripted'), { code: 'ENOTSCRIPTED' });
    return handler();
  },
  post: async (url, body, opts) => {
    callLog.push({ method: 'post', url, body, opts });
    const handler = ROUTES.generate;
    if (!handler) throw Object.assign(new Error('not scripted'), { code: 'ENOTSCRIPTED' });
    return handler();
  },
};
// axios resolves out of node_modules, so it is stubbed by its resolved path.
require.cache[require.resolve('axios')] = {
  id: require.resolve('axios'), filename: require.resolve('axios'), loaded: true, exports: axiosStub,
};

stub(['services', 'pipeline', 'ollamaConfig.js'], {
  BASE_URL: 'http://localhost:11434',
  MODEL: 'llama3.1:latest',
});

const diag = require('../../src/services/settingsDiagnosticsService');

const reset = () => {
  ROUTES = {};
  callLog.length = 0;
  LOC_CONFIG = null;
  DETECTED = { constituency: null, district: null, village: null };
};

const okTags = (names) => () => ({ data: { models: names.map((n) => ({ name: n })) } });
const okPs = (models) => () => ({ data: { models } });
const level = (out, lvl) => out.checks.filter((c) => c.level === lvl);

/* ════════════════════════════════════════════════════════════════════════════════════
   A · the classifier preview
   ══════════════════════════════════════════════════════════════════════════════════ */

test('A. previewLocationClassification', async (t) => {
  await t.test('A1 empty text is refused rather than classified', async () => {
    reset();
    const out = await diag.previewLocationClassification('t1', '   ');
    assert.equal(out.ok, false);
    assert.match(out.message, /Paste some text/);
  });

  await t.test('A2 an UNCONFIGURED tenant is reported as unconfigured', async () => {
    reset();
    LOC_CONFIG = { assembly_segments: [] };
    const out = await diag.previewLocationClassification('t1', 'potholes on the main road');
    assert.equal(out.configured, false);
    // Without this the output is indistinguishable from "this text names no place",
    // and the operator goes looking for a classifier bug instead of a config gap.
    assert.match(out.warning, /no assembly segments configured/);
    assert.match(out.warning, /every constituency-scoped screen will be empty/);
  });

  await t.test('A3 a configured tenant that matched nothing reports a RESULT, not a warning', async () => {
    reset();
    LOC_CONFIG = { assembly_segments: [{ name: 'Pulivendula' }], villages: [] };
    DETECTED = { constituency: null, district: null, village: null };
    const out = await diag.previewLocationClassification('t1', 'the weather is nice');
    assert.equal(out.configured, true);
    assert.equal(out.matched, false);
    assert.equal(out.warning, undefined, 'a configured tenant finding nothing is not a fault');
  });

  await t.test('A4 a match is reported with the detected fields', async () => {
    reset();
    LOC_CONFIG = { assembly_segments: [{ name: 'Pulivendula' }] };
    DETECTED = { constituency: 'Pulivendula', district: 'YSR', village: null };
    const out = await diag.previewLocationClassification('t1', 'road in Pulivendula');
    assert.equal(out.matched, true);
    assert.equal(out.detected.constituency, 'Pulivendula');
  });

  await t.test('A5 a district-only or village-only hit still counts as matched', async () => {
    reset();
    LOC_CONFIG = { assembly_segments: [{ name: 'X' }] };
    DETECTED = { constituency: null, district: 'Kadapa', village: null };
    assert.equal((await diag.previewLocationClassification('t1', 'x')).matched, true);
    DETECTED = { constituency: null, district: null, village: 'Vemula' };
    assert.equal((await diag.previewLocationClassification('t1', 'x')).matched, true);
  });

  await t.test('A6 it uses the PIPELINE\'S loader, so the preview cannot disagree with production', () => {
    const svc = read('services/settingsDiagnosticsService.js');
    assert.match(svc, /require\('\.\.\/utils\/contentLocation'\)/);
    assert.ok(!/assembly_segments\s*=\s*\[/.test(svc), 'the preview must not build its own config');
  });
});

/* ════════════════════════════════════════════════════════════════════════════════════
   B · the Ollama probe: three separate facts
   ══════════════════════════════════════════════════════════════════════════════════ */

test('B. testOllama', async (t) => {
  await t.test('B1 nothing listening is reported, and stops there', async () => {
    reset();
    const out = await diag.testOllama();
    assert.equal(out.reachable, false);
    assert.equal(out.ok, false);
    assert.equal(level(out, 'error').length, 1);
    assert.match(out.checks[0].message, /No answer from/);
    // No point asking /api/ps of a server that is not there.
    assert.equal(callLog.filter((c) => c.url.includes('/api/ps')).length, 0);
  });

  await t.test('B2 reachable but the configured model is MISSING', async () => {
    reset();
    ROUTES.tags = okTags(['qwen2.5:14b']);
    ROUTES.ps = okPs([]);
    const out = await diag.testOllama();
    assert.equal(out.reachable, true);
    assert.equal(out.model_present, false);
    assert.equal(out.ok, false);
    const err = level(out, 'error')[0].message;
    // Name both sides: this is the exact drift the shared-GPU incident came from.
    assert.match(err, /llama3\.1:latest/);
    assert.match(err, /qwen2\.5:14b/);
  });

  await t.test('B3 a tag written without :latest still matches', async () => {
    reset();
    ROUTES.tags = okTags(['llama3.1']);
    ROUTES.ps = okPs([]);
    // Configured as 'llama3.1:latest'; installed as 'llama3.1'. Reporting that as
    // missing would send an operator chasing a model they already have.
    assert.equal((await diag.testOllama()).model_present, true);
  });

  await t.test('B3b but a real version tag is NOT stripped', () => {
    // The risk of the fix above is over-stripping. qwen2.5:14b and qwen2.5:7b are
    // different models on a GPU that fits one of them; conflating them would report
    // the wrong one as installed.
    assert.equal(diag.sameModel('qwen2.5:14b', 'qwen2.5:7b'), false);
    assert.equal(diag.sameModel('llama3.1', 'llama3.1:latest'), true);
    assert.equal(diag.sameModel('llama3.1:latest', 'llama3.1'), true);
    assert.equal(diag.sameModel('', 'llama3.1'), false);
    assert.equal(diag.sameModel(null, null), false);
  });

  await t.test('B4 THE IMPORTANT ONE: loaded on the CPU is a FAULT, not health', async () => {
    reset();
    ROUTES.tags = okTags(['llama3.1:latest']);
    // Ollama reports this model as loaded and will answer 200 all day. size_vram: 0
    // is the only field that says inference will take minutes instead of seconds.
    ROUTES.ps = okPs([{ name: 'llama3.1:latest', size_vram: 0, size: 4.9e9 }]);
    const out = await diag.testOllama();
    assert.equal(out.model_loaded, true);
    assert.equal(out.in_vram, false);
    assert.equal(out.ok, false, 'a CPU-resident model must not report ok');
    const err = level(out, 'error').map((c) => c.message).join(' ');
    assert.match(err, /running on the CPU/);
    assert.match(err, /OLLAMA_NUM_PARALLEL/, 'the message must name the actual fix');
  });

  await t.test('B5 resident in VRAM is the healthy case', async () => {
    reset();
    ROUTES.tags = okTags(['llama3.1:latest']);
    ROUTES.ps = okPs([{ name: 'llama3.1:latest', size_vram: 4.9e9 }]);
    const out = await diag.testOllama();
    assert.equal(out.in_vram, true);
    assert.equal(out.ok, true);
    assert.equal(level(out, 'error').length, 0);
  });

  await t.test('B6 installed but not resident is a WARNING, not an error', async () => {
    reset();
    ROUTES.tags = okTags(['llama3.1:latest']);
    ROUTES.ps = okPs([]);
    const out = await diag.testOllama();
    assert.equal(out.model_loaded, false);
    assert.equal(out.in_vram, null, 'unknown, not false — nothing is loaded to be misplaced');
    // A cold model is normal; it costs one load. Calling it an error would train
    // operators to ignore the probe.
    assert.equal(level(out, 'error').length, 0);
    assert.ok(level(out, 'warn').length >= 1);
    assert.equal(out.ok, true);
  });

  await t.test('B7 an unreadable /api/ps degrades to "unknown" rather than failing', async () => {
    reset();
    ROUTES.tags = okTags(['llama3.1:latest']);
    // ps not scripted → throws
    const out = await diag.testOllama();
    assert.equal(out.in_vram, null);
    assert.match(level(out, 'warn')[0].message, /VRAM placement is unknown/);
    assert.equal(out.ok, true, 'placement unknown is not proof of a fault');
  });
});

/* ════════════════════════════════════════════════════════════════════════════════════
   C · it never throws
   ══════════════════════════════════════════════════════════════════════════════════ */

test('C. the probe is exception-free', async (t) => {
  await t.test('C1 a malformed /api/tags body does not throw', async () => {
    reset();
    ROUTES.tags = () => ({ data: null });
    ROUTES.ps = () => ({ data: undefined });
    const out = await diag.testOllama();
    assert.deepEqual(out.installed_models, []);
    assert.equal(out.model_present, false);
  });

  await t.test('C2 a models array of junk does not throw', async () => {
    reset();
    ROUTES.tags = () => ({ data: { models: [null, {}, { name: '' }, { name: 'llama3.1:latest' }] } });
    ROUTES.ps = okPs([{ name: 'llama3.1:latest' }]);
    const out = await diag.testOllama();
    assert.deepEqual(out.installed_models, ['llama3.1:latest'], 'blank and missing names are dropped');
    // size_vram absent → treated as 0 → CPU, which is the safe direction to report.
    assert.equal(out.in_vram, false);
  });
});

/* ════════════════════════════════════════════════════════════════════════════════════
   D · the shared GPU is not spent on a page load
   ══════════════════════════════════════════════════════════════════════════════════ */

test('D. generation is opt-in and admin-only', async (t) => {
  await t.test('D1 by default NOTHING is generated', async () => {
    reset();
    ROUTES.tags = okTags(['llama3.1:latest']);
    ROUTES.ps = okPs([{ name: 'llama3.1:latest', size_vram: 1e9 }]);
    await diag.testOllama();
    // One 8GB GPU is shared with the police saga. A probe that inferred would
    // compete with real analysis — and could be the call that loads the model onto
    // the CPU, where keep_alive then pins it.
    assert.equal(callLog.filter((c) => c.method === 'post').length, 0);
  });

  await t.test('D2 opt-in generation runs and splits out the load time', async () => {
    reset();
    ROUTES.tags = okTags(['llama3.1:latest']);
    ROUTES.ps = okPs([{ name: 'llama3.1:latest', size_vram: 1e9 }]);
    ROUTES.generate = () => ({ data: { response: ' ok ', load_duration: 15_000_000_000 } });
    const out = await diag.testOllama({ generate: true });
    assert.equal(out.generated.text, 'ok');
    // Reporting load separately is what distinguishes "cold model" from "slow GPU".
    assert.equal(out.generated.load_ms, 15000);
  });

  await t.test('D3 generation is skipped when the model is not installed', async () => {
    reset();
    ROUTES.tags = okTags(['something-else']);
    ROUTES.ps = okPs([]);
    ROUTES.generate = () => ({ data: { response: 'ok' } });
    await diag.testOllama({ generate: true });
    assert.equal(callLog.filter((c) => c.method === 'post').length, 0,
      'generating with a model that is not there only produces a confusing second error');
  });

  await t.test('D4 a failed generation is reported, not thrown', async () => {
    reset();
    ROUTES.tags = okTags(['llama3.1:latest']);
    ROUTES.ps = okPs([{ name: 'llama3.1:latest', size_vram: 1e9 }]);
    ROUTES.generate = () => { throw Object.assign(new Error('boom'), { code: 'ECONNRESET' }); };
    const out = await diag.testOllama({ generate: true });
    assert.equal(out.generated, null);
    assert.match(level(out, 'error')[0].message, /Generation failed/);
  });

  await t.test('D5 the controller gates generation on an admin role', () => {
    const ctrl = read('controllers/settingsController.js');
    const fn = ctrl.slice(ctrl.indexOf('const testOllamaConnectivity'), ctrl.indexOf('module.exports'));
    assert.match(fn, /hasAnyRole\(req\.user\?\.role/,
      'any user could otherwise starve real analysis from a settings screen');
    assert.match(fn, /generate/);
  });

  await t.test('D6 the preview is scoped to the REQUEST\'S tenant, never a body value', () => {
    const ctrl = read('controllers/settingsController.js');
    const fn = ctrl.slice(ctrl.indexOf('const classifyLocationPreview'), ctrl.indexOf('const testOllamaConnectivity'));
    assert.match(fn, /req\.tenantId/);
    assert.ok(!/req\.body\?\.tenant|body\.tenant_id/.test(fn),
      'previewing another tenant\'s geography would be both a leak and a wrong answer');
  });
});

/* ════════════════════════════════════════════════════════════════════════════════════
   E · wiring, and the per-seat roster fields
   ══════════════════════════════════════════════════════════════════════════════════ */

test('E. T3.1 wiring', async (t) => {
  await t.test('E1 both endpoints are routed', () => {
    const routes = read('routes/settingsRoutes.js');
    assert.match(routes, /router\.post\('\/classify-location', classifyLocationPreview\)/);
    assert.match(routes, /router\.post\('\/test-ollama', testOllamaConnectivity\)/);
  });

  await t.test('E2 they inherit the router\'s auth and page guard', () => {
    const routes = read('routes/settingsRoutes.js');
    // Mounted after `router.use(protect, requireAnyPageAccess(['/settings']))`,
    // so they cannot be reached unauthenticated.
    assert.match(routes, /router\.use\(protect, requireAnyPageAccess\(\['\/settings'\]\)\)/);
    const guardAt = routes.indexOf('router.use(protect');
    assert.ok(routes.indexOf("'/classify-location'") > guardAt);
    assert.ok(routes.indexOf("'/test-ollama'") > guardAt);
  });

  await t.test('E3 the controller IMPORTS the service', () => {
    assert.match(read('controllers/settingsController.js'),
      /require\('\.\.\/services\/settingsDiagnosticsService'\)/);
  });

  await t.test('E4 the per-seat profile fields live on the ROSTER, not a parallel collection', () => {
    const model = read('models/PoliticalEntity.js');
    for (const f of ['contact_email', 'contact_phone', 'notes', 'priority_categories', 'escalation_to']) {
      assert.match(model, new RegExp(`${f}:`), `PoliticalEntity is missing ${f}`);
    }
    // The clone's MlaProfileSettings also carries display_name, party,
    // monitored_handles and custom_keywords — all of which this row already owns.
    // Two documents holding one person's party is the drift RULE A exists to stop.
    assert.ok(!fs.existsSync(path.join(SRC, 'models', 'MlaProfileSettings.js')),
      'a parallel per-seat collection must not exist');
    assert.ok(!fs.existsSync(path.join(SRC, 'models', 'GlobalProfileSettings.js')),
      'global settings are the tenant-scoped Settings model, not a singleton');
  });

  await t.test('E5 the new fields survive the write path', () => {
    // The roster save normalises before writing, so a field normalizeRow drops is
    // a field the form appears to save and silently does not.
    const imp = read('services/stance/rosterImport.js');
    for (const f of ['contact_email', 'contact_phone', 'notes', 'priority_categories', 'escalation_to']) {
      assert.match(imp, new RegExp(`${f}:`), `normalizeRow drops ${f}`);
    }
  });

  await t.test('E6 none of them can reach a stance verdict', () => {
    // They are contact and routing details. If one were read by the engine, a
    // typo in a phone number could move a tenant's numbers.
    for (const f of ['contact_email', 'contact_phone', 'escalation_to', 'priority_categories']) {
      for (const file of ['services/stance/labels.js', 'services/stance/aliasIndex.js']) {
        assert.ok(!read(file).includes(f), `${file} must not read ${f}`);
      }
    }
  });
});
