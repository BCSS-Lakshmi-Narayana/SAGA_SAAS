/**
 * sectionEPanels.test.js — the Section E screens, actually rendered.
 *
 * WHY THIS EXISTS
 * ───────────────
 * Same reason as briefPanels.test.js and leaderPopularityPanels.test.js: there is no jsdom
 * suite here, so a component that throws on a shape the backend genuinely produces blanks
 * the whole screen, and is caught by eye, once, if at all. react-dom/server renders without
 * a DOM, which is enough to catch a crash on a missing section and a figure printed as
 * something the payload does not say.
 *
 * WHAT IS SPECIFIC TO THESE PANELS
 * ────────────────────────────────
 *   · `in_vram` has THREE states, not two. null means "could not tell". Printing "No" for
 *     unknown would send an operator restarting a healthy model server.
 *   · The classifier has three outcomes — rejected, tenant unconfigured, and ran-but-found-
 *     nothing — and conflating any two misdirects whoever is debugging an empty screen.
 *   · The diagnostics payloads come from a probe designed never to throw, which means it
 *     can legitimately return half-filled objects. Every panel here is rendered against one.
 *   · suggestEmail builds a login address from a person's name. A name in Telugu script, or
 *     one that reduces to nothing, must not produce a malformed address.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

/* ════════════════════════════════════════════════════════════════════════════════════
   loader — same as leaderPopularityPanels.test.js
   ════════════════════════════════════════════════════════════════════════════════════ */

const load = (relative, stubs = {}) => {
  const babel = require('@babel/core');
  const file = path.resolve(__dirname, '../src', relative);
  const code = babel.transformSync(fs.readFileSync(file, 'utf8'), {
    presets: [require.resolve('@babel/preset-react')],
    plugins: [require.resolve('@babel/plugin-transform-modules-commonjs')],
    configFile: false,
    babelrc: false,
    filename: file,
  }).code;
  const m = new Module(file);
  m.filename = file;
  m.paths = Module._nodeModulePaths(path.dirname(file));
  const realRequire = m.require.bind(m);
  m.require = (request) => (
    Object.prototype.hasOwnProperty.call(stubs, request) ? stubs[request] : realRequire(request)
  );
  m._compile(code, file);
  return m.exports;
};

/** Each stub renders its children, so the markup under test still appears. */
const passthrough = (tag) => ({ children }) => React.createElement(tag, null, children);

const STUBS = {
  '../lib/api': { __esModule: true, default: { get: async () => ({ data: {} }), post: async () => ({ data: {} }) } },
  '../lib/roles': { __esModule: true, roleLabel: (s) => String(s || '') },
  '../components/ui/card': { __esModule: true, Card: passthrough('div') },
  '../components/ui/button': { __esModule: true, Button: passthrough('button') },
  '../components/ui/label': { __esModule: true, Label: passthrough('label') },
  sonner: { __esModule: true, toast: { error: () => {}, success: () => {} } },
  'lucide-react': new Proxy({ __esModule: true }, {
    get: (t, p) => (p === '__esModule' ? true : () => null),
  }),
};

const diagMod = load('pages/ConfigurationDiagnostics.js', STUBS);
const { ClassificationResult, ProbeResult, Field } = diagMod.panels;

const seatMod = load('pages/SeatLoginProvisioning.js', STUBS);
const { suggestEmail, SEAT_LABEL } = seatMod.helpers;

const render = (name, element) => {
  try {
    return renderToStaticMarkup(element);
  } catch (err) {
    throw new Error(`${name} threw while rendering: ${err.message}`);
  }
};

/* ════════════════════════════════════════════════════════════════════════════════════
   A · the classifier result: three outcomes, kept distinct
   ══════════════════════════════════════════════════════════════════════════════════ */

test('A. ClassificationResult', async (t) => {
  await t.test('A1 nothing to show renders nothing, not a crash', () => {
    assert.equal(render('null', React.createElement(ClassificationResult, { classification: null })), '');
    assert.equal(render('undef', React.createElement(ClassificationResult, {})), '');
  });

  await t.test('A2 a rejected request shows its own message', () => {
    const html = render('rejected', React.createElement(ClassificationResult, {
      classification: { ok: false, message: 'Paste some text to classify.' },
    }));
    assert.ok(html.includes('Paste some text to classify.'));
  });

  await t.test('A3 an UNCONFIGURED tenant shows the warning, not "no location found"', () => {
    const html = render('unconfigured', React.createElement(ClassificationResult, {
      classification: {
        ok: true,
        configured: false,
        matched: false,
        detected: { constituency: null, district: null, village: null },
        warning: 'This tenant has no assembly segments configured',
        config_summary: { assembly_segments: 0, villages: 0 },
      },
    }));
    assert.ok(html.includes('no assembly segments configured'));
    assert.ok(!html.includes('No location found in this text'),
      'the two outcomes have different fixes and must not both be shown');
  });

  await t.test('A4 a configured tenant that matched nothing says so plainly', () => {
    const html = render('nomatch', React.createElement(ClassificationResult, {
      classification: {
        ok: true, configured: true, matched: false,
        detected: { constituency: null, district: null, village: null },
        config_summary: { assembly_segments: 12, villages: 300 },
      },
    }));
    assert.ok(html.includes('No location found in this text'));
    // RULE 2: a value the classifier did not find prints as an em dash.
    assert.ok(html.includes('—'), 'unfound fields must print an em dash, not a blank');
  });

  await t.test('A5 a match prints the detected fields', () => {
    const html = render('match', React.createElement(ClassificationResult, {
      classification: {
        ok: true, configured: true, matched: true,
        detected: { constituency: 'Pulivendula', district: 'YSR', village: null },
        config_summary: { assembly_segments: 175, villages: 1000 },
      },
    }));
    assert.ok(html.includes('Matched a location'));
    assert.ok(html.includes('Pulivendula'));
    assert.ok(html.includes('YSR'));
  });

  await t.test('A6 a payload with NO detected object does not crash', () => {
    // The probe is built never to throw, so it can legitimately return a
    // half-filled object. The panel must survive one.
    const html = render('nodetected', React.createElement(ClassificationResult, {
      classification: { ok: true, configured: true, matched: false },
    }));
    assert.ok(html.length > 0);
    assert.ok(html.includes('0 assembly segment(s)'), 'a missing summary reads as 0, not NaN');
    assert.ok(!html.includes('NaN') && !html.includes('undefined'));
  });
});

/* ════════════════════════════════════════════════════════════════════════════════════
   B · the model-server result. in_vram has THREE states.
   ══════════════════════════════════════════════════════════════════════════════════ */

test('B. ProbeResult', async (t) => {
  const base = {
    base_url: 'http://localhost:11434',
    configured_model: 'llama3.1:latest',
    installed_models: ['llama3.1:latest'],
    checks: [],
    ok: true,
  };

  await t.test('B1 nothing to show renders nothing', () => {
    assert.equal(render('null', React.createElement(ProbeResult, { probe: null })), '');
  });

  await t.test('B2 in VRAM reads "Yes"', () => {
    const html = render('vram', React.createElement(ProbeResult, { probe: { ...base, in_vram: true } }));
    assert.ok(html.includes('Usable'));
    assert.ok(html.includes('Yes'));
  });

  await t.test('B3 on the CPU reads "No — on CPU", and the verdict is not usable', () => {
    const html = render('cpu', React.createElement(ProbeResult, {
      probe: { ...base, ok: false, in_vram: false },
    }));
    assert.ok(html.includes('on CPU'));
    assert.ok(html.includes('Not usable'));
  });

  await t.test('B4 UNKNOWN is "Unknown", never "No"', () => {
    // Printing "No" for unknown would send an operator restarting a model server
    // that is fine. null and undefined both mean "could not tell".
    for (const value of [null, undefined]) {
      const html = render(`unknown:${value}`, React.createElement(ProbeResult, {
        probe: { ...base, in_vram: value },
      }));
      assert.ok(html.includes('Unknown'), `in_vram=${value} must read Unknown`);
      assert.ok(!html.includes('on CPU'), `in_vram=${value} must not claim CPU`);
    }
  });

  await t.test('B5 the check lines render at every level', () => {
    const html = render('checks', React.createElement(ProbeResult, {
      probe: {
        ...base,
        in_vram: true,
        checks: [
          { level: 'ok', message: 'Reachable' },
          { level: 'warn', message: 'Not resident' },
          { level: 'error', message: 'Running on the CPU' },
        ],
      },
    }));
    for (const msg of ['Reachable', 'Not resident', 'Running on the CPU']) {
      assert.ok(html.includes(msg), `missing: ${msg}`);
    }
  });

  await t.test('B6 a junk checks array does not crash', () => {
    const html = render('junkchecks', React.createElement(ProbeResult, {
      probe: { ...base, in_vram: true, checks: [null, {}, { level: 'nonsense', message: 'x' }] },
    }));
    assert.ok(html.length > 0);
    assert.ok(!html.includes('undefined'));
  });

  await t.test('B7 a probe with NO arrays at all does not crash', () => {
    // What an early-return failure actually looks like: reachable false, nothing else.
    const html = render('minimal', React.createElement(ProbeResult, {
      probe: { base_url: 'http://x', configured_model: 'm', reachable: false, ok: false },
    }));
    assert.ok(html.includes('Not usable'));
    assert.ok(!html.includes('undefined') && !html.includes('NaN'));
  });

  await t.test('B8 generation timings print, and a missing one does not read as 0 ms', () => {
    const html = render('gen', React.createElement(ProbeResult, {
      probe: { ...base, in_vram: true, generated: { total_ms: 1200, load_ms: 15000 } },
    }));
    assert.ok(html.includes('1200 ms'));
    assert.ok(html.includes('15000 ms load'), 'the load tax is the useful half of the number');

    const partial = render('gen-partial', React.createElement(ProbeResult, {
      probe: { ...base, in_vram: true, generated: {} },
    }));
    assert.ok(!partial.includes('0 ms'), 'an absent timing must not be reported as zero');
  });
});

/* ════════════════════════════════════════════════════════════════════════════════════
   C · Field — the em-dash rule
   ══════════════════════════════════════════════════════════════════════════════════ */

test('C. Field prints an em dash for anything missing', async (t) => {
  await t.test('C1 null, undefined and empty all print the dash', () => {
    for (const v of [null, undefined, '']) {
      const html = render(`field:${v}`, React.createElement(Field, { label: 'L', value: v }));
      assert.ok(html.includes('—'), `value=${v} should print an em dash`);
    }
  });

  await t.test('C2 a real value prints itself', () => {
    const html = render('field', React.createElement(Field, { label: 'L', value: 'Pulivendula' }));
    assert.ok(html.includes('Pulivendula'));
    assert.ok(!html.includes('—'));
  });
});

/* ════════════════════════════════════════════════════════════════════════════════════
   D · the provisioning helpers
   ══════════════════════════════════════════════════════════════════════════════════ */

test('D. suggestEmail and the seat labels', async (t) => {
  await t.test('D1 a plain name becomes a plausible address', () => {
    assert.equal(suggestEmail('Y S Jagan Mohan Reddy'), 'y.s.jagan.mohan.reddy@saga.com');
  });

  await t.test('D2 punctuation and case are normalised', () => {
    assert.equal(suggestEmail("N. Chandrababu  Naidu"), 'n.chandrababu.naidu@saga.com');
    assert.equal(suggestEmail('  Pawan   Kalyan  '), 'pawan.kalyan@saga.com');
  });

  await t.test('D3 a name that reduces to nothing yields an EMPTY suggestion, not "@saga.com"', () => {
    // A Telugu-script roster name has no ASCII to slug. A malformed address is
    // worse than none: it looks valid in the field and fails on save.
    assert.equal(suggestEmail('వై ఎస్ జగన్'), '');
    assert.equal(suggestEmail('—'), '');
    assert.equal(suggestEmail(''), '');
    assert.equal(suggestEmail(null), '');
    assert.equal(suggestEmail(undefined), '');
  });

  await t.test('D4 no leading or trailing dots survive', () => {
    for (const name of ['...Jagan...', '!!Jagan!!', '  .Jagan.  ']) {
      const out = suggestEmail(name);
      assert.ok(!out.startsWith('.'), `${name} -> ${out}`);
      assert.ok(!out.includes('..'), `${name} -> ${out}`);
      assert.ok(!out.includes('.@'), `${name} -> ${out}`);
    }
  });

  await t.test('D5 both seat kinds have a label', () => {
    assert.equal(SEAT_LABEL.mla, 'MLA');
    assert.equal(SEAT_LABEL.mp, 'MP');
  });
});
