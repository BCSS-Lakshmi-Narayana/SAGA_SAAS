/**
 * Per-client monitoring languages — the resolver and the three write boundaries
 * that used to carry their own language list.
 *
 * What these pin, and why each one matters:
 *
 *   · SECTION A — THE RESOLVER. Four code paths that must not guess: an
 *     unconfigured client falls back to English but SAYS SO (`configured:false`),
 *     an unresolvable code stores as `unknown` rather than as the client's first
 *     language, the wildcard is not a language, and the label for an unknown code
 *     is the code itself, never 'English'.
 *
 *   · SECTION B — EVENT KEYWORDS. The normalizer used to hold
 *     `new Set(['en','hi','te','all'])` and read exactly three `keywords_xx`
 *     payload keys. A client monitoring Marathi had nowhere to type, and anything
 *     they did send was quietly relabelled. B4 is the one that matters most: a
 *     bucket in a language the client does not monitor must be REPORTED, because
 *     a dropped bucket reads to the operator as "saved".
 *
 *   · SECTION C — THE AUTHORITY IS READ-ONLY FROM THE TENANT APP. Add/delete
 *     language now answer 403. If these ever go back to 200, two authorities are
 *     live again and the app can disagree with the client's own record.
 *
 * Tenant isolation of the resolver itself — tenant A's list never reaching tenant
 * B — needs two real tenant documents and lives in tests/e2e.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

/* ───────────────────────── module stubbing ─────────────────────────────────── */

const stub = (relPath, exports) => {
  const resolved = require.resolve(relPath);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports, children: [], paths: [] };
  return resolved;
};

const requireFresh = (relPath) => {
  const resolved = require.resolve(relPath);
  delete require.cache[resolved];
  return require(relPath);
};

/** A Tenant model stand-in whose findOne answers with one fixed document. */
const tenantStub = (doc) => ({
  findOne: () => ({ lean: async () => doc }),
});

/** Load tenantLanguageService against a given Tenant document. */
const serviceFor = (doc) => {
  stub('../../src/models/Tenant', tenantStub(doc));
  return requireFresh('../../src/services/tenantLanguageService');
};

const res = () => {
  const r = { code: 200, body: null };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};

/* ═══════════════════════ SECTION A — the resolver ═══════════════════════════ */

test('A1 — a configured client gets its own list, marked configured', async () => {
  const svc = serviceFor({ state_config: { monitoring_languages: ['pa', 'en'] } });
  const got = await svc.resolveTenantLanguages('t-punjab');
  assert.deepEqual(got.codes, ['pa', 'en']);
  assert.equal(got.configured, true);
  assert.equal(got.source, 'state_config');
  // Punjabi first, because that is the order the client was provisioned in.
  assert.equal(got.languages[0].label, 'Punjabi');
});

test('A2 — an unconfigured client falls back to English and says so', async () => {
  const svc = serviceFor({ state_config: {} });
  const got = await svc.resolveTenantLanguages('t-blank');
  assert.deepEqual(got.codes, ['en']);
  // The flag is the whole point: a blank list is a provisioning gap, and a caller
  // that cannot tell the difference will present the fallback as the client's own.
  assert.equal(got.configured, false);
});

test('A3 — a code the client does not monitor stores as unknown, not as their first language', async () => {
  const svc = serviceFor({ state_config: { monitoring_languages: ['pa', 'en'] } });
  assert.equal(await svc.normalizeForStorage('t-punjab', 'ta'), 'unknown');
  // Not 'pa'. Filing a Tamil article under Punjabi hides it behind the wrong filter.
  assert.notEqual(await svc.normalizeForStorage('t-punjab', 'ta'), 'pa');
  assert.equal(await svc.normalizeForStorage('t-punjab', 'pa'), 'pa');
});

test('A4 — the wildcard is not a language, and an unknown code labels as itself', async () => {
  const svc = serviceFor({ state_config: { monitoring_languages: ['all', 'mr'] } });
  const got = await svc.resolveTenantLanguages('t-mh');
  assert.deepEqual(got.codes, ['mr'], "'all' must not become a language in the list");

  assert.equal(await svc.isLanguageAllowed('t-mh', 'all'), false);
  assert.equal(await svc.isLanguageAllowed('t-mh', 'all', { allowWildcard: true }), true);
  // A code this build has never heard of renders as itself. 'English' would be a
  // claim nobody made.
  assert.equal(svc.labelFor('zz'), 'ZZ');
  assert.equal(svc.labelFor('unknown'), 'Unknown');
});

test('A5 — detection failure is always storable, in every client', async () => {
  const svc = serviceFor({ state_config: { monitoring_languages: ['mr'] } });
  // Rejecting 'unknown' would leave mislabelling as the only way to store the row.
  assert.equal(await svc.isLanguageAllowed('t-mh', 'unknown'), true);
});

test('A6 — invalidate drops the cached list', async () => {
  let doc = { state_config: { monitoring_languages: ['mr'] } };
  stub('../../src/models/Tenant', { findOne: () => ({ lean: async () => doc }) });
  const svc = requireFresh('../../src/services/tenantLanguageService');

  assert.deepEqual((await svc.resolveTenantLanguages('t')).codes, ['mr']);
  doc = { state_config: { monitoring_languages: ['mr', 'hi'] } };
  // Still the old list: that is the cache doing its job.
  assert.deepEqual((await svc.resolveTenantLanguages('t')).codes, ['mr']);
  svc.invalidateTenantLanguages('t');
  assert.deepEqual((await svc.resolveTenantLanguages('t')).codes, ['mr', 'hi']);
});

/* ═════════════════ SECTION B — event keyword buckets ════════════════════════ */

/**
 * eventController with its models and services stubbed down to nothing.
 *
 * The Event stand-in is one object that stays put: the controller captures the
 * module's exports at require time, so a later stub() that REPLACES the object
 * never reaches it. Each test assigns onto this one instead.
 */
const eventModel = {};
const loadEventController = (codes) => {
  stub('../../src/models/Event', eventModel);
  stub('../../src/models/Content', {});
  stub('../../src/models/Settings', {});
  stub('../../src/services/auditService', { createAuditLog: async () => {} });
  stub('../../src/services/historyLogService', { logHistory: () => {} });
  stub('../../src/services/eventMonitorService', { scanEventOnce: async () => {} });
  stub('../../src/services/keywordGenService', { generateEventKeywords: async () => {} });
  stub('../../src/utils/tenantFilter', { withTenant: () => ({ tenant_id: 't' }) });
  stub('../../src/services/pipeline/tenantContextService', {});
  stub('../../src/services/userScopeService', { ownRecordsFilter: async () => ({}) });
  stub('../../src/services/tenantLanguageService', {
    resolveTenantLanguages: async () => ({ codes, languages: codes.map((c) => ({ code: c, label: c })), configured: true, source: 'state_config' }),
    WILDCARD_CODE: 'all',
  });
  return requireFresh('../../src/controllers/eventController');
};

/** Run createEvent far enough to see what it did with the keywords. */
const createWith = async (codes, body) => {
  const captured = {};
  const ctrl = loadEventController(codes);
  eventModel.create = async (doc) => { captured.doc = doc; return { id: 'e1', name: doc.name }; };
  const r = res();
  await ctrl.createEvent({ body, tenantId: 't', user: { email: 'a@b.c' } }, r);
  return { r, doc: captured.doc };
};

test('B1 — a client monitoring Marathi can post keywords_mr', async () => {
  const { r, doc } = await createWith(['mr', 'en'], { name: 'Rally', keywords_mr: 'सभा, मतदान' });
  assert.equal(r.code, 201);
  assert.deepEqual(doc.keywords, [
    { keyword: 'सभा', language: 'mr' },
    { keyword: 'मतदान', language: 'mr' },
  ]);
});

test('B2 — the old en/hi/te triple is no longer privileged', async () => {
  // Telugu is NOT in this client's list, so keywords_te is not a bucket here.
  const { r } = await createWith(['mr', 'en'], { name: 'Rally', keywords_te: 'ఎన్నిక' });
  assert.equal(r.code, 400);
  assert.match(r.body.message, /te/);
});

test('B3 — the wildcard bucket is open to every client', async () => {
  const { r, doc } = await createWith(['mr'], { name: 'Rally', keywords_all: 'Modi' });
  assert.equal(r.code, 201);
  assert.deepEqual(doc.keywords, [{ keyword: 'Modi', language: 'all' }]);
});

test('B4 — an unmonitored bucket is reported, never silently dropped', async () => {
  const { r, doc } = await createWith(['mr'], { name: 'Rally', keywords_mr: 'सभा', keywords_ta: 'தேர்தல்' });
  assert.equal(r.code, 400, 'a dropped bucket reads to the operator as saved');
  assert.equal(doc, undefined, 'nothing is written when part of the input was rejected');
  assert.match(r.body.message, /ta/);
});

test('B5 — an EMPTY unmonitored bucket is not an error', async () => {
  // The form posts every box it renders, including the blank ones. A blank box in
  // a language the client dropped is nothing to report.
  const { r, doc } = await createWith(['mr'], { name: 'Rally', keywords_mr: 'सभा', keywords_ta: '   ' });
  assert.equal(r.code, 201);
  assert.deepEqual(doc.keywords, [{ keyword: 'सभा', language: 'mr' }]);
});

test('B6 — the scratch field never reaches the document', async () => {
  const { doc } = await createWith(['mr'], { name: 'Rally', keywords_mr: 'सभा' });
  assert.ok(!('unmonitored_keyword_languages' in doc), 'internal bookkeeping must not be stored or logged');
});

test('B7 — an explicit per-item language outside the list falls back, it is not stored', async () => {
  const { r, doc } = await createWith(['mr'], {
    name: 'Rally',
    keywords: [{ keyword: 'சபை', language: 'ta' }],
  });
  assert.equal(r.code, 201);
  // Falls back to the wildcard: the keyword is still monitored, but it is not
  // filed under a language this client never configured.
  assert.deepEqual(doc.keywords, [{ keyword: 'சபை', language: 'all' }]);
});

/* ═══════════ SECTION C — the tenant app cannot change the list ══════════════ */

test('C1 — add/delete language answer 403 and name where the list lives', async () => {
  const src = require('fs').readFileSync(require.resolve('../../src/controllers/newsController'), 'utf8');
  // Read as source because loading newsController pulls the whole analysis stack.
  // What is being pinned is the CONTRACT: these two must not write.
  assert.match(src, /exports\.addLanguage[\s\S]{0,400}?403/, 'addLanguage must refuse');
  assert.match(src, /exports\.deleteLanguage[\s\S]{0,400}?403/, 'deleteLanguage must refuse');
  assert.match(src, /Super Admin/, 'the refusal must say where the list is actually set');
});

test('C2 — no controller carries its own language list any more', async () => {
  const fs = require('fs');
  const files = [
    '../../src/controllers/newsController',
    '../../src/controllers/eventController',
    '../../src/controllers/keywordController',
  ];
  for (const f of files) {
    const src = fs.readFileSync(require.resolve(f), 'utf8');
    // Strip comments: the history of the old list is documented on purpose.
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert.doesNotMatch(
      code,
      /\[\s*'en'\s*,\s*'hi'\s*,\s*'te'/,
      `${f} still hardcodes en/hi/te`,
    );
  }
});

/* ═══════════ SECTION D — monitoring keywords (the Keyword model) ════════════ */

/**
 * The Keyword model's fourteen-code enum is gone, so the ONLY thing standing
 * between a typo and the database is this controller. One stable model object,
 * for the reason given above eventModel.
 */
const keywordModel = {};
const loadKeywordController = (codes) => {
  stub('../../src/models/Keyword', keywordModel);
  stub('../../src/utils/tenantFilter', { withTenant: () => ({ tenant_id: 't' }) });
  stub('../../src/services/userScopeService', {
    monitoringOwnershipFilter: async () => ({}),
    canEditMonitoringInput: async () => true,
    monitoringOwnershipOnCreate: async () => ({}),
  });
  stub('../../src/services/auditService', { createAuditLog: async () => {} });
  stub('../../src/services/historyLogService', { logHistory: () => {} });
  stub('../../src/services/monitorService', { rescanContent: async () => ({ scanned: 0 }) });
  stub('../../src/services/tenantLanguageService', {
    isLanguageAllowed: async (tid, code, { allowWildcard = false } = {}) => (
      code === 'all' ? allowWildcard : code === 'unknown' || codes.includes(code)
    ),
    labelFor: (c) => String(c).toUpperCase(),
  });
  return requireFresh('../../src/controllers/keywordController');
};

const addKeyword = async (codes, body) => {
  const captured = {};
  const ctrl = loadKeywordController(codes);
  keywordModel.create = async (doc) => { captured.doc = doc; return { id: 'k1', ...doc }; };
  const r = res();
  await ctrl.createKeyword({ body, tenantId: 't', user: { email: 'a@b.c' } }, r);
  return { r, doc: captured.doc };
};

test('D1 — a keyword in one of the client\'s languages is accepted', async () => {
  const { r, doc } = await addKeyword(['pa', 'en'], { keyword: 'ਵੋਟ', category: 'other', language: 'pa' });
  assert.equal(r.code, 201);
  assert.equal(doc.language, 'pa');
});

test('D2 — a keyword in a language the client does not monitor is refused', async () => {
  const { r, doc } = await addKeyword(['pa', 'en'], { keyword: 'ఓటు', category: 'other', language: 'te' });
  assert.equal(r.code, 400, 'with the model enum gone, this controller is the only check left');
  assert.equal(doc, undefined);
  assert.match(r.body.message, /Super Admin/);
});

test('D3 — an unstated language becomes the wildcard, not English', async () => {
  // The model default is 'en'. Letting it apply would file a Punjabi client's
  // keyword as English on any caller that simply left the field out.
  const { r, doc } = await addKeyword(['pa'], { keyword: 'ਵੋਟ', category: 'other' });
  assert.equal(r.code, 201);
  assert.equal(doc.language, 'all');
  assert.notEqual(doc.language, 'en');
});

test('D4 — the stored code is normalised', async () => {
  const { r, doc } = await addKeyword(['pa'], { keyword: 'ਵੋਟ', category: 'other', language: ' PA ' });
  assert.equal(r.code, 201);
  assert.equal(doc.language, 'pa');
});

/* ════════════ SECTION E — script detection is client-resolved ═══════════════ */

test('E1 — Gurmukhi is Punjabi for a Punjab client, not English', async () => {
  const svc = serviceFor({ state_config: { monitoring_languages: ['pa', 'en'] } });
  // Only Telugu and Devanagari were recognised before, so Gurmukhi fell through
  // to the English branch and a Punjabi keyword was filed as English.
  assert.equal(svc.detectScriptLanguage('ਵੋਟ', ['pa', 'en']), 'pa');
  assert.notEqual(svc.detectScriptLanguage('ਵੋਟ', ['pa', 'en']), 'en');
});

test('E2 — one script, different clients, different answers', async () => {
  const svc = serviceFor({ state_config: { monitoring_languages: ['hi'] } });
  // Devanagari carries Hindi, Marathi, Nepali and more. No range can tell them
  // apart; the client's own list is what resolves it.
  assert.equal(svc.detectScriptLanguage('सभा', ['hi', 'en']), 'hi');
  assert.equal(svc.detectScriptLanguage('सभा', ['mr', 'en']), 'mr');
});

test('E3 — a script the client does not monitor is unknown, not their first language', async () => {
  const svc = serviceFor({ state_config: { monitoring_languages: ['te', 'en'] } });
  assert.equal(svc.detectScriptLanguage('ਵੋਟ', ['te', 'en']), 'unknown');
  assert.notEqual(svc.detectScriptLanguage('ਵੋਟ', ['te', 'en']), 'te');
});

test('E4 — "no script here" and "a script we could not place" are different answers', async () => {
  const svc = serviceFor({ state_config: { monitoring_languages: ['pa'] } });
  // Latin text matches no range at all. Returning 'unknown' for it would make a
  // caller unable to tell "plain English" from "a script this client never configured".
  assert.equal(svc.detectScriptLanguage('election 2026', ['pa', 'en']), '');
  assert.equal(svc.detectScriptLanguage('ਵੋਟ', ['te']), 'unknown');
});

test('E5 — the major Indian scripts are each recognised', async () => {
  const svc = serviceFor({ state_config: { monitoring_languages: ['en'] } });
  const cases = [['ਵੋਟ', 'pa'], ['ఓటు', 'te'], ['வாக்கு', 'ta'], ['ಮತ', 'kn'],
    ['വോട്ട്', 'ml'], ['મત', 'gu'], ['ଭୋଟ', 'or'], ['ভোট', 'bn'], ['ووٹ', 'ur']];
  for (const [text, code] of cases) {
    assert.equal(svc.detectScriptLanguage(text, [code]), code, `${text} should resolve to ${code}`);
  }
});
