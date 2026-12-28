const axios = require('axios');
const PDFDocument = require('pdfkit');
const fs = require('fs');
const path = require('path');
const Grievance = require('../models/Grievance');
const GrievanceSource = require('../models/GrievanceSource');
const GrievanceSettings = require('../models/GrievanceSettings');
const Keyword = require('../models/Keyword');
const { markAnalysisPending, markAnalysisComplete } = require('./analysisRetryService');
const rapidApiFacebookService = require('./rapidApiFacebookService');
const rapidApiInstagramService = require('./rapidApiInstagramService');
const rapidApiXService = require('./rapidApiXService');
const blugate = require('./blugate');
const { adaptXPayload } = require('../utils/xLegacyAdapter');
const youtubeService = require('./youtube.service');
const { archiveTwitterMedia } = require('./contentS3Service');
const { generateComplaintCode } = require('./complaintCodeService');
const { syncLegacyFieldsFromWorkflow } = require('./grievanceWorkflowService');
const { analyzeContent, isAnalysisComplete } = require('./analysisService');
const { STATUS: ANALYSIS_STATUS, MAX_ANALYSIS_ATTEMPTS } = require('../models/analysisState');
const { transcribeVideoUrl } = require('./videoTranscriptionService');
const { buildTextWithTranscript } = require('./mediaTranscriptUtils');
const translationService = require('./translationService');

// ═══════════════════════════════════════════════════════════════
//          LOCATION EXTRACTION (backend-side)
// ═══════════════════════════════════════════════════════════════
const LOCATION_SERVICE_URL = process.env.LOCATION_SERVICE_URL || 'http://localhost:5003';

// ── City / Town → District mapping for keyword detection (Telangana) ──

// \u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550
//   TENANT-DYNAMIC LOCATION CONFIG
//   Each tenant can define its own region (districts, assembly
//   constituencies, city\u2192district map) via Tenant.location_config.
//   When a tenant has not configured location data, we fall back to
//   the default single-district config below so the original
//   single-tenant behavior is preserved exactly.
// \u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550
const Tenant = require('../models/Tenant');


// ── Per-tenant config cache (multi-instance safe) ──────────────────────────
// In-process cache with a TTL and an LRU size cap. The TTL bounds cross-instance
// staleness: with N backend instances behind a load balancer, an explicit
// invalidation only clears the instance that handled the super-admin request, so
// the others rely on the TTL to pick up a tenant's new config within TTL ms.
// The size cap keeps memory bounded no matter how many tenants exist.
const CONFIG_TTL_MS = Number(process.env.TENANT_CONFIG_TTL_MS || 60000);
const CONFIG_CACHE_MAX = Number(process.env.TENANT_CONFIG_CACHE_MAX || 5000);

class TtlLruCache {
    constructor(ttlMs, max) { this.ttl = ttlMs; this.max = max; this.m = new Map(); }
    _fresh(key) {
        const e = this.m.get(key);
        if (!e) return null;
        if (Date.now() > e.exp) { this.m.delete(key); return null; }
        return e;
    }
    has(key) { return this._fresh(key) !== null; }            // distinguishes a cached null from a miss
    get(key) {
        const e = this._fresh(key);
        if (!e) return undefined;
        this.m.delete(key); this.m.set(key, e);                // refresh LRU recency
        return e.val;
    }
    set(key, val) {
        if (this.m.has(key)) this.m.delete(key);
        this.m.set(key, { val, exp: Date.now() + this.ttl });
        if (this.m.size > this.max) {
            const oldest = this.m.keys().next().value;
            if (oldest !== undefined) this.m.delete(oldest);
        }
    }
    delete(key) { this.m.delete(key); }
    clear() { this.m.clear(); }
}

const _tenantLocationCache = new TtlLruCache(CONFIG_TTL_MS, CONFIG_CACHE_MAX);

// Normalize a place string into space-separated ascii tokens for matching.
// Drops "(SC)"/"(ST)" suffixes and punctuation; lowercases.
const _normLoc = (s) => String(s || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// Generic words that appear inside many village names — never match on these alone.
const _VILLAGE_STOPWORDS = new Set([
    'nagar', 'colony', 'road', 'main', 'cross', 'pet', 'peta', 'pally', 'palle',
    'city', 'town', 'new', 'old', 'east', 'west', 'north', 'south', 'rural', 'urban',
    'gram', 'village', 'mandal', 'district', 'state', 'india'
]);

const EMPTY_LOCATION_CFG = { hasConfig: false, acNames: [], acList: [], acByKey: new Map(), villageIndex: new Map(), mandalIndex: new Map(), keywordIndex: new Map(), lokSabhaByAc: new Map(), stateName: '', regionName: '', defaultDistrict: '' };

// Build the tenant's DYNAMIC location matcher from location_config.assembly_segments
// (set by the super-admin map picker). No hardcoded region.
//   villageIndex : normalized village/town name -> { ac, district, village }
//   acByKey      : normalized AC name + aliases  -> { ac, district }
//   acList       : ordered [{ ac, district }] — used for the round-robin fallback,
//                  so unmatched grievances are spread across THIS tenant's own ACs.
// When a tenant has no constituency configured, hasConfig=false and grievances
// are simply left untagged (we never guess/spread a location).
/**
 * The location index for one tenant's location_config. Pure (no database), so the
 * matching rules can be tested on their own; buildTenantLocationConfig caches it.
 */
const indexLocationConfig = (lc = {}, personNames = []) => {
    const segments = Array.isArray(lc.assembly_segments) ? lc.assembly_segments : [];
    if (!segments.length) return EMPTY_LOCATION_CFG;
    const acByKey = new Map();
    const villageIndex = new Map();
    const mandalIndex = new Map();
    const keywordIndex = new Map();
    const lokSabhaByAc = new Map();
    const acNames = [];
    const acList = [];
    const villageSeats = new Map(); // village key -> Set of ACs listing it
    for (const s of segments) {
        if (!s.name) continue;
        const ac = s.name;
        const district = s.district || '';
        const lokSabha = s.lok_sabha || '';
        acNames.push(ac);
        acList.push({ ac, district, lok_sabha: lokSabha });
        // AC -> parent PC, so a report can group seats by Lok Sabha without
        // the PC ever being written onto an individual grievance or alert.
        if (lokSabha) lokSabhaByAc.set(_normLoc(ac), lokSabha);
        const aliases = (Array.isArray(s.aliases) && s.aliases.length) ? s.aliases : [ac];
        for (const a of [ac, ...aliases]) {
            const k = _normLoc(a);
            if (k) acByKey.set(k, { ac, district });
        }
        for (const v of (Array.isArray(s.villages) ? s.villages : [])) {
            const k = _normLoc(v);
            if (!k) continue;
            if (!villageIndex.has(k)) villageIndex.set(k, { ac, district, village: v });
            if (!villageSeats.has(k)) villageSeats.set(k, new Set());
            villageSeats.get(k).add(ac);
        }
        // Mandals/taluks: a name AND its aliases both resolve to the AC.
        for (const m of (Array.isArray(s.mandals) ? s.mandals : [])) {
            const names = [m?.name, ...(Array.isArray(m?.aliases) ? m.aliases : [])].filter(Boolean);
            for (const n of names) {
                const k = _normLoc(n);
                if (k && !mandalIndex.has(k)) mandalIndex.set(k, { ac, district, mandal: m.name || n });
            }
        }
        // Operator-written tokens. `first one wins` on a collision, same as
        // villages — two ACs claiming 'TTD' is a config error, and silently
        // preferring the later segment would make placement depend on the
        // order the map happened to enumerate seats in.
        for (const kw of (Array.isArray(s.keywords) ? s.keywords : [])) {
            const k = _normLoc(kw);
            if (k && !keywordIndex.has(k)) keywordIndex.set(k, { ac, district, keyword: kw });
        }
    }
    /**
     * A village name that does not single out ONE seat cannot place a text.
     * "Nellore" is a district, part of two seat names, and also a village in
     * Rampachodavaram; first-wins sent Nellore city news to Rampachodavaram.
     * Dropped when the name is (a) a district other than the village's own,
     * (b) another seat's name or alias, or (c) a village in more than one seat.
     * Such a text then falls to the mandal / seat-name tiers or stays untagged:
     * no location is better than a wrong one. Built from this tenant's own map.
     */
    const districtKeys = new Set([
        ...(Array.isArray(lc.districts) ? lc.districts : []),
        ...segments.map((s) => s.district),
    ].map(_normLoc).filter(Boolean));
    // Words of the tenant's roster PEOPLE ("Nadendla Manohar", "Kakani Govardhan Reddy"):
    // a surname that is also a village or mandal placed news about the person in that
    // village. Such names fall to the seat-name tier or leave the text untagged.
    // A word that is itself a seat or district name is a place even inside a person's
    // alias ("Pithapuram MLA"), so it is never treated as a name.
    const placeWords = new Set();
    for (const k of acByKey.keys()) for (const w of k.split(' ')) placeWords.add(w);
    const personWords = new Set();
    for (const n of personNames) {
        for (const w of _normLoc(n).split(' ')) if (w.length >= 4 && !placeWords.has(w) && !districtKeys.has(w)) personWords.add(w);
    }
    for (const index of [villageIndex, mandalIndex]) {
        for (const k of [...index.keys()]) if (personWords.has(k)) index.delete(k);
    }
    for (const [k, hit] of villageIndex) {
        const seatHit = acByKey.get(k);
        if ((districtKeys.has(k) && _normLoc(hit.district) !== k)
            || (seatHit && seatHit.ac !== hit.ac)
            || (villageSeats.get(k) || new Set()).size > 1) {
            villageIndex.delete(k);
        }
    }

    return {
        hasConfig: acNames.length > 0,
        acNames,
        acList,
        acByKey,
        villageIndex,
        mandalIndex,
        keywordIndex,
        lokSabhaByAc,
        districtKeys,
        stateName: lc.state_name || '',
        regionName: lc.region_name || '',
        defaultDistrict: (Array.isArray(lc.districts) && lc.districts[0]) || lc.region_name || ''
    };
};

const buildTenantLocationConfig = async (tenantId) => {
    if (!tenantId) return EMPTY_LOCATION_CFG;
    if (_tenantLocationCache.has(tenantId)) return _tenantLocationCache.get(tenantId);

    let cfg = EMPTY_LOCATION_CFG;
    try {
        const tenant = await Tenant.findOne({ id: tenantId });
        // The tenant's roster people, so a leader's surname is not read as a village.
        // No roster (or none loadable here) simply means no such filter.
        let personNames = [];
        try {
            const engine = await require('./stance/tenantEngineContext').getEngineFor(tenantId);
            personNames = (engine?.entityList || []).filter((e) => e.type === 'person')
                .flatMap((e) => [e.canonical, ...(e.aliases || [])]);
        } catch (_) { personNames = []; }
        cfg = indexLocationConfig(tenant?.location_config || {}, personNames);
    } catch (e) {
        console.warn(`[GrievanceLocation] Failed to load tenant location config for ${tenantId}: ${e.message}`);
    }

    _tenantLocationCache.set(tenantId, cfg);
    return cfg;
};

// Drop the cached location (and AI) config for a tenant so the next grievance
// picks up freshly-saved location_config (e.g. after the map is re-assigned).
const invalidateTenantLocationCache = (tenantId) => {
    if (!tenantId) { _tenantLocationCache.clear(); _tenantAICache.clear(); return; }
    _tenantLocationCache.delete(tenantId);
    _tenantAICache.delete(tenantId);
};

// The AI/sentiment context for a tenant: client (party and leaders, or politician),
// camps and region, from services/clientProfile.js — the one builder every analysis
// path shares. Null only when the tenant does not exist.
const _tenantAICache = new TtlLruCache(CONFIG_TTL_MS, CONFIG_CACHE_MAX);
const buildTenantAIContext = async (tenantId) => {
    if (!tenantId) return null;
    if (_tenantAICache.has(tenantId)) return _tenantAICache.get(tenantId);

    let ctx = null;
    try {
        ctx = await require('./clientProfile').loadClientContext(tenantId);
    } catch (e) {
        console.warn(`[GrievanceAI] Failed to load tenant AI context for ${tenantId}: ${e.message}`);
    }

    _tenantAICache.set(tenantId, ctx);
    return ctx;
};

const TELUGU_SCRIPT_REGEX = /[\u0C00-\u0C7F]/;
let lastTranslationWarningAt = 0;
const TRANSLATION_WARNING_THROTTLE_MS = Number(process.env.TRANSLATION_WARNING_THROTTLE_MS || 30000);




const _titleCase = (s) => String(s || '').replace(/\b\w/g, (c) => c.toUpperCase());

// Match a tenant's villages / AC names inside a piece of text.
// Scans word n-grams (3→1) against the tenant's villageIndex first (most specific
// → assigns the AC), then the AC name/alias index. Returns a detection or null.
const matchConstituencyInText = (text, cfg) => {
    const norm = _normLoc(text);
    if (!norm) return null;
    const words = norm.split(' ').filter(Boolean);

    /**
     * Districts the text names. When it names one, a village or mandal hit must lie in
     * it: "Tension in Nellore ... Kakani's residence" matched a village called Kakani
     * in another district (a leader's surname). A seat-name hit is not filtered.
     */
    const named = new Set();
    if (cfg.districtKeys && cfg.districtKeys.size) {
        for (let n = 3; n >= 1; n--) {
            for (let i = 0; i + n <= words.length; i++) {
                const gram = words.slice(i, i + n).join(' ');
                if (cfg.districtKeys.has(gram)) named.add(gram);
            }
        }
    }
    const inNamedDistrict = (hit) => !named.size || named.has(_normLoc(hit.district));

    // 1) Village / town match → resolves to its AC (most specific)
    for (let n = 3; n >= 1; n--) {
        for (let i = 0; i + n <= words.length; i++) {
            const gram = words.slice(i, i + n).join(' ');
            if (n === 1 && (gram.length < 4 || _VILLAGE_STOPWORDS.has(gram))) continue;
            const hit = cfg.villageIndex.get(gram);
            if (hit && inNamedDistrict(hit)) {
                return {
                    constituency: hit.ac, district: hit.district || null,
                    city: _titleCase(hit.village || gram), keyword_matched: gram,
                    confidence: 0.95, source: 'village_match'
                };
            }
        }
    }
    // 2) Mandal / taluk match -> its AC. Between village and AC: more specific
    //    than the seat name, less specific than a single village.
    //    Optional-chained because a cfg cached by a process that started before
    //    these tiers existed has no such Map, and reading .get on undefined
    //    would turn a missing tier into a thrown classification.
    for (let n = 3; n >= 1; n--) {
        for (let i = 0; i + n <= words.length; i++) {
            const gram = words.slice(i, i + n).join(' ');
            if (n === 1 && (gram.length < 4 || _VILLAGE_STOPWORDS.has(gram))) continue;
            const hit = cfg.mandalIndex?.get(gram);
            if (hit && inNamedDistrict(hit)) {
                return {
                    constituency: hit.ac, district: hit.district || null,
                    city: _titleCase(hit.mandal || gram), keyword_matched: gram,
                    confidence: 0.93, source: 'mandal_match'
                };
            }
        }
    }
    // 3) AC name / alias match
    for (let n = 3; n >= 1; n--) {
        for (let i = 0; i + n <= words.length; i++) {
            const gram = words.slice(i, i + n).join(' ');
            if (n === 1 && gram.length < 4) continue;
            const hit = cfg.acByKey.get(gram);
            if (hit) {
                return {
                    constituency: hit.ac, district: hit.district || null,
                    city: hit.ac, keyword_matched: gram,
                    confidence: 0.9, source: 'ac_match'
                };
            }
        }
    }
    // 4) Operator keyword match. LAST and lowest-confidence on purpose: the list
    //    is free text with no map behind it, so a loose entry here must never
    //    outrank a real place name. `city` is left EMPTY rather than echoing the
    //    keyword — 'TTD' is not a city, and writing it into that field would put
    //    an institution name on the map where a place belongs.
    for (let n = 3; n >= 1; n--) {
        for (let i = 0; i + n <= words.length; i++) {
            const gram = words.slice(i, i + n).join(' ');
            if (n === 1 && (gram.length < 3 || _VILLAGE_STOPWORDS.has(gram))) continue;
            const hit = cfg.keywordIndex?.get(gram);
            if (hit) {
                return {
                    constituency: hit.ac, district: hit.district || null,
                    city: '', keyword_matched: hit.keyword || gram,
                    confidence: 0.85, source: 'keyword_match'
                };
            }
        }
    }
    return null;
};

/**
 * The Lok Sabha a constituency sits inside, or '' when the tenant's config does
 * not say. Derived, never stored per row — see Tenant.location_config.
 */
const lokSabhaForConstituency = (cfg, constituency) => {
    if (!constituency) return '';
    return cfg?.lokSabhaByAc?.get(_normLoc(constituency)) || '';
};

// Detect the tenant's constituency from text, translating Telugu → English first
// so Telugu place names are caught. Returns a detection or null.
const detectConstituencyFromText = async (text, cfg) => {
    if (!text || !cfg.hasConfig) return null;
    const candidates = [text];
    if (TELUGU_SCRIPT_REGEX.test(text)) {
        try {
            const translated = await translationService.translate(text, 'en', 'auto');
            if (translated && translated.trim()) candidates.push(translated);
        } catch (error) {
            const now = Date.now();
            if (now - lastTranslationWarningAt >= TRANSLATION_WARNING_THROTTLE_MS) {
                console.warn(`[GrievanceLocation] Telugu translation failed: ${error.message}`);
                lastTranslationWarningAt = now;
            }
        }
    }
    for (const cand of candidates) {
        const hit = matchConstituencyInText(cand, cfg);
        if (hit) return hit;
    }
    return null;
};

// Deterministic 0..n-1 index from a stable id (UUID). Same id → same bucket, so a
// grievance keeps its round-robin AC across re-runs and the spread is even.
const _stableIndex = (id, n) => {
    if (!n) return 0;
    const s = String(id || '');
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return h % n;
};

/**
 * Extract location from a grievance and persist it — TENANT-DYNAMIC.
 * Uses ONLY the tenant's configured constituency (location_config.assembly_segments:
 * its ACs + their villages). Cascade, all scoped to the tenant's own region:
 *   1. PROFILE + TEXT/METADATA  → match villages / AC names (highest confidence)
 *   2. EXTERNAL location service → resolved THROUGH the tenant's village/AC index
 *   3. ROUND-ROBIN              → deterministically spread across the tenant's own
 *                                 ACs (source='round_robin') so the map stays populated
 * Tenants with no constituency configured are left untagged (never guess). All writes
 * are tenant-scoped. Non-blocking: failures are logged but never throw.
 */
const extractAndSaveLocation = async (grievanceId, text, postedBy = {}, extraContext = {}) => {
    try {
        // Note: empty text is allowed. Media-only posts (no caption) still get a
        // round-robin AC so they appear on the map. Profile fields (location/bio)
        // are also matched even when the post text is empty.
        text = text || '';

        // Bootstrap the owning tenant: prefer the explicit context, else look up by id.
        const tenantId = extraContext.tenantId
            || (await Grievance.findOne({ id: grievanceId }).select('tenant_id').lean())?.tenant_id
            || null;
        if (!tenantId) return;                 // can't scope the write → skip safely
        const cfg = await buildTenantLocationConfig(tenantId);

        // No constituency configured for this tenant → nothing to tag (never guess).
        if (!cfg.hasConfig) return;

        // Every write below is scoped to (id + tenant_id) so we never touch another tenant.
        const ownFilter = { id: grievanceId, tenant_id: tenantId };

        const userLocation = postedBy.location || '';
        const userBio = postedBy.bio || postedBy.description || '';
        const combined = [text, userLocation, userBio].filter(Boolean).join(' . ');

        // ── PRIMARY: match the tenant's own villages / AC names in content + profile ──
        let detected = await detectConstituencyFromText(combined, cfg);

        // ── SECONDARY: external location service, but resolved THROUGH the tenant's own
        //    village/AC index so the result stays scoped to this constituency. ──
        //    Skipped in localOnly mode (bulk re-tag) to avoid hammering the shared
        //    Python service across a tenant's whole history.
        if (!detected && !extraContext.localOnly && text.trim()) {
            try {
                const hashtags = (text.match(/#\w+/g) || []).join(' ');
                const res = await axios.post(
                    `${LOCATION_SERVICE_URL}/api/extract-locations-batch`,
                    { items: [{ id: grievanceId, text, user_location: userLocation, user_bio: userBio, hashtags }] },
                    { timeout: 8000 }
                );
                const loc = (res.data?.results || []).find((r) => r.id === grievanceId);
                if (loc && loc.location_found) {
                    for (const cand of [loc.city, loc.constituency, loc.district].filter(Boolean)) {
                        const k = _normLoc(cand);
                        const v = cfg.villageIndex.get(k);
                        if (v) { detected = { constituency: v.ac, district: v.district || null, city: _titleCase(v.village || k), keyword_matched: cand, confidence: 0.9, source: 'location_service+village' }; break; }
                        const a = cfg.acByKey.get(k);
                        if (a) { detected = { constituency: a.ac, district: a.district || null, city: a.ac, keyword_matched: cand, confidence: 0.85, source: 'location_service+ac' }; break; }
                    }
                }
            } catch (err) {
                // external service is optional — primary matching already ran
            }
        }

        // ── TERTIARY: round-robin across THIS tenant's own ACs (last resort) ──
        //    Spreads grievances that named no place across the tenant's configured
        //    assembly segments so the constituency map is fully populated. Stays
        //    strictly within the tenant's own region; flagged source='round_robin'
        //    so it's distinguishable from genuine detections.
        if (!detected && cfg.acList.length) {
            const pick = cfg.acList[_stableIndex(grievanceId, cfg.acList.length)];
            detected = {
                constituency: pick.ac,
                district: pick.district || null,
                city: pick.ac,
                keyword_matched: null,
                confidence: 0.3,
                source: 'round_robin'
            };
        }

        if (detected) {
            const enriched = {
                location_found: true,
                city: detected.city || detected.constituency || null,
                district: detected.district || cfg.defaultDistrict || null,
                constituency: detected.constituency || null,
                keyword_matched: detected.keyword_matched || null,
                lat: null, lng: null,
                confidence: detected.confidence ?? 0.8,
                source: detected.source || 'tenant_match'
            };
            await Grievance.findOneAndUpdate(ownFilter, { $set: { detected_location: enriched } });
            console.log(`[GrievanceLocation] Tagged ${grievanceId}: ${enriched.constituency} (${enriched.source})`);
        } else {
            // No config / no ACs → mark explicitly unresolved.
            await Grievance.findOneAndUpdate(
                ownFilter,
                { $set: { 'detected_location.location_found': false, 'detected_location.source': 'unresolved' } }
            );
        }
    } catch (error) {
        console.error(`[GrievanceLocation] extraction error for ${grievanceId}:`, error.message);
    }
};

/**
 * Re-tag a tenant's existing grievances after its constituency/ACs change in
 * Super Admin. Without this, old detected_location values point at the PREVIOUS
 * region's ACs (which no longer match the new map) → orphaned/stale map counts.
 *
 * Runs the LOCAL cascade only (text/profile match + round-robin, no external
 * service) so a full-history re-tag is fast and never hammers the shared Python
 * service. Strictly tenant-scoped. Designed to be fired in the background.
 */
const retagTenantGrievances = async (tenantId) => {
    if (!tenantId) return { retagged: 0 };
    invalidateTenantLocationCache(tenantId);
    const cfg = await buildTenantLocationConfig(tenantId);

    // Constituency cleared entirely → drop stale tags so the map doesn't show
    // ACs from a region this tenant no longer owns.
    if (!cfg.hasConfig) {
        const r = await Grievance.updateMany(
            { tenant_id: tenantId },
            { $set: { 'detected_location.location_found': false, 'detected_location.constituency': '', 'detected_location.city': '', 'detected_location.district': '', 'detected_location.source': 'unresolved' } }
        );
        console.log(`[GrievanceLocation] Cleared location tags for ${r.modifiedCount} grievances (tenant ${tenantId} has no constituency)`);
        return { retagged: 0, cleared: r.modifiedCount };
    }

    let n = 0;
    const cursor = Grievance.find({ tenant_id: tenantId, is_active: true })
        .select('id content.text posted_by')
        .lean()
        .cursor();
    for (let doc = await cursor.next(); doc; doc = await cursor.next()) {
        const text = doc?.content?.text || '';
        try {
            // Empty-text posts are included: they still get a round-robin AC so the map
            // reflects the new constituency for every grievance.
            await extractAndSaveLocation(doc.id, text, doc.posted_by || {}, { tenantId, localOnly: true });
            n++;
        } catch (e) { /* per-doc failures never abort the batch */ }
    }
    console.log(`[GrievanceLocation] Re-tagged ${n} grievances for tenant ${tenantId} after constituency change`);
    return { retagged: n };
};



/**
 * Run the full analysis pipeline on a grievance's text content.
 * Updates the grievance document in-place with analysis results.
 * Runs async (fire-and-forget) so it doesn't block ingestion.
 */
/**
 * Pure analysis helper — runs AI pipeline on text + context, returns the analysis
 * object without touching the DB. Used both by the pre-save path (embed in one write)
 * and by the legacy post-save path (analyzeGrievanceContent).
 *
 * @param {string} text - Raw tweet / post text
 * @param {string} platform
 * @param {{ taggedAccount, authorHandle, tenantId, media }} ctx
 * @returns {{ analysisData, videoTranscript, sentiment } | null}
 */
const runGrievanceAnalysis = async (text, platform, ctx = {}) => {
    if (!text || !text.trim()) return null;

    let analysisText = text;
    let videoTranscriptSaved = null;

    try {
        const transcriptResult = await buildTextWithTranscript({
            text,
            media: ctx.media || [],
            transcribeFn: async (url) => transcribeVideoUrl(url),
            tenantId: ctx.tenantId || null,
            returnTranscript: true
        });
        analysisText = transcriptResult.text;
        videoTranscriptSaved = transcriptResult.transcript || null;
    } catch (transcribeErr) {
        console.warn(`[AnalyzeContent] Video transcription skipped: ${transcribeErr.message}`);
    }

    const tenantContext = await buildTenantAIContext(ctx.tenantId);
    const analysisData = await analyzeContent(analysisText, {
        platform: platform || 'x',
        skipForensics: true,
        tenantContext,
        taggedKeyword: ctx.taggedAccount || '',
        authorHandle: ctx.authorHandle || '',
        // Shared-Ollama scheduling: bucket by tenant (+seat) so no tenant starves
        // another; normal monitoring runs 'routine'. Callers doing user-triggered
        // work can pass ctx.priority='live' to jump the queue.
        tenantId: ctx.tenantId || null,
        constituency: tenantContext?.constituency || null,
        priority: ctx.priority || 'routine'
    });
    if (!analysisData) return null;

    const sentiment = analysisData.sentiment || analysisData.client_sentiment || 'neutral';
    return { analysisData, videoTranscript: videoTranscriptSaved, sentiment };
};

/**
 * Build the analysis $set payload from a runGrievanceAnalysis result.
 */
const buildAnalysisPayload = ({ analysisData, videoTranscript, sentiment }) => ({
    'analysis.sentiment': sentiment,
    'analysis.risk_level': analysisData.risk_level,
    'analysis.risk_score': analysisData.risk_score,
    'analysis.category': analysisData.category,
    'analysis.grievance_type': analysisData.grievance_type || 'Normal',
    'analysis.grievance_topic_reasoning': analysisData.grievance_topic_reasoning || '',
    // The campaign taxonomy. analyzeContent already asks the model for this on every
    // grievance, so persisting it costs nothing extra — it was simply never listed here
    // and was therefore thrown away on all five write paths that share this payload.
    // Null rather than 'Normal' when unclassified: the topic aggregation must be able to
    // tell "we did not classify this" from "this is genuinely about nothing".
    'analysis.topic': analysisData.topic || null,
    'analysis.topic_taxonomy_version': analysisData.topic_taxonomy_version || null,
    'analysis.intent': analysisData.intent,
    'analysis.explanation': analysisData.explanation,
    'analysis.triggered_keywords': analysisData.triggered_keywords || [],
    'analysis.violated_policies': analysisData.violated_policies || [],
    'analysis.legal_sections': analysisData.legal_sections || [],
    'analysis.reasons': analysisData.reasons || [],
    'analysis.highlights': analysisData.highlights || [],
    'analysis.llm_analysis': analysisData.llm_analysis || null,
    'analysis.forensic_results': analysisData.forensic_results || null,
    ...(videoTranscript && { 'analysis.video_transcript': videoTranscript }),
    'analysis.client_sentiment': analysisData.client_sentiment || sentiment,
    'analysis.generic_sentiment': analysisData.generic_sentiment || sentiment,
    'analysis.target_entity': analysisData.target_entity || null,
    'analysis.target_entity_canonical': analysisData.target_entity_canonical || null,
    'analysis.client_relevance': analysisData.client_relevance || 0,
    'analysis.relevance_score': analysisData.relevance_score || 0,
    'analysis.stance': analysisData.stance || 'unrelated',
    'analysis.beneficiary': analysisData.beneficiary || 'none',
    'analysis.attack_target': analysisData.attack_target || '',
    'analysis.narrative_direction': analysisData.narrative_direction || '',
    'analysis.political_alignment': analysisData.political_alignment || '',
    'analysis.political_mode': analysisData.political_mode || '',
    'analysis.mentioned_entities': analysisData.mentioned_entities || [],
    'analysis.toxicity_level': analysisData.toxicity_level || 'none',
    'analysis.hate_speech': !!analysisData.hate_speech,
    'analysis.propaganda_probability': analysisData.propaganda_probability || 0,
    'analysis.sarcasm_detected': !!analysisData.sarcasm_detected,
    'analysis.emotional_intensity': analysisData.emotional_intensity || 0,
    'analysis.misinformation_probability': analysisData.misinformation_probability || 0,
    'analysis.language_detected': analysisData.language_detected || '',
    'analysis.political_reasoning': analysisData.political_reasoning || '',
    'analysis.political_provider': analysisData.political_provider || '',

    /**
     * The signal layer's advisory read (T4.5). Null when no roster engine ran,
     * so a card can tell "nothing matched" from "this never went through the
     * layer" — the latter is what every pre-backfill record looks like.
     */
    'analysis.signals': analysisData.signals || null,

    /* ── Stage 5: the deterministic stance pipeline ───────────────────────────
     * analyzeContent() returns every field below on every call. They were absent
     * from this builder, so all five write paths that share it computed the full
     * verdict and then persisted only `stance`. The visible consequence was an
     * empty review queue: `needs_review` was never written, so the confidence
     * gate's output could never be acted on.
     *
     * Defaults are deliberate. `target_tone` stays null when absent rather than
     * becoming 'neutral' - the matrix must tell "neutral tone" from "no tone
     * extracted", and collapsing them is THE ONE RULE being broken by omission.
     * `validation_status`/`needs_review` default to the passing value so a post
     * the gate never flagged does not land in the queue.
     */
    'analysis.target': analysisData.target || null,
    'analysis.target_party': analysisData.target_party || null,
    'analysis.target_tone': analysisData.target_tone || null,
    'analysis.emotion': analysisData.emotion || '',
    'analysis.confidence': analysisData.confidence ?? null,
    'analysis.validation': analysisData.validation ?? null,
    'analysis.validation_status': analysisData.validation_status || 'passed',
    'analysis.needs_review': !!analysisData.needs_review,
    'analysis.review_reason': analysisData.review_reason || '',
    'analysis.relevance_label': analysisData.relevance_label || 'uncertain',
    'analysis.stance_rationale': analysisData.stance_rationale || '',
    'analysis.roster_version': analysisData.roster_version || null,
    'analysis.stance_source': analysisData.stance_source || null,
    /* ───────────────────────────────────────────────────────────────────────── */

    'analysis.analyzed_at': new Date()
});

/** Why a runGrievanceAnalysis result is not usable, for analysis_error. */
const incompleteReason = (ar, err) => (err
    ? `error: ${err.message}`
    : (ar?.analysisData?.analysis_incomplete_reasons || []).join(',') || ar?.analysisData?.explanation || 'analysis returned no result'
).slice(0, 300);

/** True when the result may be stored as the record's verdict (same rule as the clones). */
const isCompleteResult = (ar) => !!ar && isAnalysisComplete(ar.analysisData);

/**
 * Complete-or-pending for the analyse-before-save paths. A complete result becomes the
 * new record's verdict; anything else stores NO verdict and leaves the record pending,
 * so displayGate hides it and analysisRetryService re-analyses it.
 */
const preSaveAnalysisFields = (ar, err) => {
    const now = new Date();
    if (!err && isCompleteResult(ar)) {
        return {
            analysis: Object.fromEntries(
                Object.entries(buildAnalysisPayload(ar)).map(([k, v]) => [k.replace(/^analysis\./, ''), v])
            ),
            analysis_status: ANALYSIS_STATUS.COMPLETE,
            analysis_attempts: 1,
            analysis_error: null,
            analysis_completed_at: now,
            analysis_last_attempt_at: now,
        };
    }
    return {
        analysis_status: MAX_ANALYSIS_ATTEMPTS <= 1 ? ANALYSIS_STATUS.FAILED : ANALYSIS_STATUS.PENDING,
        analysis_attempts: 1,
        analysis_error: incompleteReason(ar, err),
        analysis_last_attempt_at: now,
    };
};

const analyzeGrievanceContent = async (grievanceId, text, platform, opts = {}) => {
    try {
        if (!text || !text.trim()) return;

        // Load context from already-saved grievance
        const grievanceDoc = await Grievance.findOne(
            { id: grievanceId },
            'content.media posted_by.handle tagged_account tenant_id'
        ).lean();

        const result = await runGrievanceAnalysis(text, platform, {
            media: grievanceDoc?.content?.media || [],
            taggedAccount: grievanceDoc?.tagged_account || '',
            authorHandle: grievanceDoc?.posted_by?.handle || '',
            tenantId: grievanceDoc?.tenant_id,
            // The retry sweep passes 'bulk' so fresh posts are analysed first.
            priority: opts.priority
        });
        if (!isCompleteResult(result)) {
            // Complete-or-pending: a missing OR incomplete result (Pass A failed, stance
            // from the keyword fallback) writes no verdict. The record stays pending, so
            // displayGate hides it and analysisRetryService re-analyses it.
            await markAnalysisPending(Grievance, { id: grievanceId }, incompleteReason(result));
            return;
        }

        /**
         * `analysis.manual_override` guard: this is the one path that re-analyses an
         * EXISTING grievance, so without the filter a re-run silently discards a
         * reviewer's correction and the post reappears in the queue. Same contract
         * services/stance/mirror.js already enforces.
         */
        const updated = await Grievance.findOneAndUpdate(
            { id: grievanceId, 'analysis.manual_override': { $ne: true } },
            { $set: buildAnalysisPayload(result) }
        );
        if (!updated) {
            /**
             * Manually reviewed, so the reviewer's verdict stands and must not be
             * overwritten. It still has to leave the retry queue: a record left
             * 'pending' here would be re-analysed every sweep, skipped every time,
             * burn through MAX_ANALYSIS_ATTEMPTS, land on 'failed' — and then be
             * hidden by displayGate for ever, despite carrying a good verdict.
             *
             * It IS complete; a human completed it.
             */
            await markAnalysisComplete(Grievance, { id: grievanceId });
            console.log(`[GrievanceAnalysis] Skipped ${grievanceId}: manually reviewed, not overwritten`);
            return;
        }
        await markAnalysisComplete(Grievance, { id: grievanceId });
        console.log(`[GrievanceAnalysis] Completed for ${grievanceId}: sentiment=${result.sentiment} stance=${result.analysisData.stance} source=${result.analysisData.stance_source} review=${!!result.analysisData.needs_review} target=${result.analysisData.target_entity} (${result.analysisData.risk_level || 'low'})`);
    } catch (err) {
        // A model timeout or a malformed reply used to be logged and forgotten, which
        // meant the post silently vanished from every screen that reads a stance.
        // Now it is queued for retry instead.
        await markAnalysisPending(Grievance, { id: grievanceId }, err.message);
        console.error(`[GrievanceAnalysis] Failed for ${grievanceId}: ${err.message}`);
    }
};

/**
 * Grievance Service
 * Handles fetching mentions from X, processing grievances, and generating reports
 */

/**
 * Every X call this service makes, through BluGate.
 *
 * It used to build `x-rapidapi-key` / `x-rapidapi-host` headers from the
 * environment in `getRapidApiHeaders` and hit `https://${RAPIDAPI_HOST}` at five
 * places. That was a second X transport alongside rapidApiXService's, with its
 * own credential source — so a tenant whose key was configured for one was not
 * necessarily configured for the other, and nothing metered the two together.
 *
 * Keeps the axios `{ data }` envelope, so the parsers below read unchanged.
 */
// The provider changes its layout without notice, so every answer goes through the adapter.
const rapidGetX = async (path, params = {}) => ({
    data: adaptXPayload(await blugate.callByPath('x', path, params, { timeout: 90000 }), path)
});

/**
 * Check if text contains any of the provided keywords (case-insensitive, NFKC normalized).
 * Fail-closed: empty/missing keyword list returns false (config bug, not "let everything in").
 * Empty text returns false — media-only posts must use the handle-bypass path.
 */
const textMatchesAnyKeyword = (text, keywords) => {
    if (!Array.isArray(keywords) || keywords.length === 0) return false;
    if (!text || String(text).trim().length === 0) return false;
    const normalizedText = String(text).toLowerCase().normalize('NFKC');
    return keywords.some(k => {
        const kw = String(k.keyword || k).toLowerCase().normalize('NFKC').trim();
        if (!kw) return false;
        return normalizedText.includes(kw);
    });
};

/* ─── INGESTION RELEVANCE GATE (tracker M1.11 / T5.2) ────────────────────────
 *
 * A search API returns posts that RESEMBLE the query, not only posts containing
 * it. That cuts both ways, and the plain substring check below handles neither
 * side:
 *
 *   • it DROPS a post that is genuinely about the subject but was matched
 *     loosely or in another script, so the literal phrase never appears;
 *   • it KEEPS a post fetched by a generic keyword ("fertilizer shortage",
 *     "electricity bill") that is about another state entirely.
 *
 * utils/keywordGate fixes both, using THIS tenant's roster and configured
 * geography. See that file for the reasoning.
 *
 * ── WHY THIS IS OFF BY DEFAULT ───────────────────────────────────────────────
 * Turning it on changes what the live monitors keep, for both live tenants, on
 * the first scan after deploy. That is not a decision to make silently. So it
 * ships in SHADOW MODE: the gate runs, its verdict is logged whenever it
 * disagrees with the current behaviour, and the current behaviour is what
 * actually applies. Set INGESTION_GATE_MODE=enforce once the shadow logs show
 * what it would do.
 *
 *   unset / 'shadow'  — log disagreements, change nothing  (default)
 *   'enforce'         — the gate decides
 *   'off'             — no gate, no logging
 */
const INGESTION_GATE_MODE = String(process.env.INGESTION_GATE_MODE || 'shadow').toLowerCase();

/**
 * The tenant's roster engine + location config, resolved once per call and
 * tolerant of a tenant that has neither (mid-onboarding). Never throws: a gate
 * that crashes would stop ingestion outright, which is far worse than a gate
 * that cannot judge.
 */
const resolveGateContext = async (tenantId) => {
    if (!tenantId) return { engine: null, locationConfig: null };
    let engine = null;
    let locationConfig = null;
    try {
        const { getEngineFor } = require('./stance/tenantEngineContext');
        engine = await getEngineFor(tenantId);
    } catch (e) {
        console.warn(`[IngestionGate] no stance engine for ${tenantId}: ${e.message}`);
    }
    try {
        locationConfig = await buildTenantLocationConfig(tenantId);
    } catch (e) {
        console.warn(`[IngestionGate] no location config for ${tenantId}: ${e.message}`);
    }
    return { engine, locationConfig };
};

/**
 * Decide whether to keep one fetched post.
 *
 * @returns {boolean} keep
 */
const applyIngestionGate = ({
    text, handle = '', keywordPhrase, keywords, gateContext, platform = '', postId = '',
}) => {
    // The behaviour that is live today: does the returned text contain ANY of
    // this tenant's keywords?
    const legacyKeep = textMatchesAnyKeyword(text, keywords);

    if (INGESTION_GATE_MODE === 'off') return legacyKeep;

    const { evaluateKeywordGate } = require('../utils/keywordGate');
    let verdict;
    try {
        /**
         * Some callers know only "one of our keywords matched", not WHICH one.
         * Judging the subject against an empty phrase would drop everything, so
         * in that case the legacy answer stands as the subject test and the gate
         * contributes only the place test — which is the part that needs the
         * roster anyway.
         */
        const phrase = String(keywordPhrase || '').trim();
        if (!phrase) {
            if (!legacyKeep) return false;
            const { hasStateSignal, hasStateSignalSources } = require('../utils/stateSignal');
            const engine = gateContext?.engine || null;
            const locationConfig = gateContext?.locationConfig || null;
            if (!hasStateSignalSources(engine, locationConfig)) return true;
            const local = hasStateSignal(`${text || ''} ${handle || ''}`, {
                engine,
                locationConfig,
                entities: engine && typeof engine.aliasMatches === 'function'
                    ? engine.aliasMatches(String(text || ''))
                    : [],
            });
            verdict = local
                ? { keep: true, reason: 'legacy_subject:post_is_local' }
                : { keep: false, reason: 'legacy_subject:out_of_state' };
        } else {
            verdict = evaluateKeywordGate({
                text,
                handle,
                keywordPhrase: phrase,
                engine: gateContext?.engine || null,
                locationConfig: gateContext?.locationConfig || null,
            });
        }
    } catch (e) {
        console.warn(`[IngestionGate] evaluation failed, keeping legacy decision: ${e.message}`);
        return legacyKeep;
    }

    if (verdict.keep !== legacyKeep) {
        const verb = verdict.keep ? 'would KEEP (legacy drops)' : 'would DROP (legacy keeps)';
        console.log(
            `[IngestionGate][${INGESTION_GATE_MODE}][${platform}] ${verb} ${postId || '(no id)'} `
            + `kw="${keywordPhrase}" reason=${verdict.reason}`,
        );
    }

    return INGESTION_GATE_MODE === 'enforce' ? verdict.keep : legacyKeep;
};

// Active keywords cache — PER TENANT. A global cache would let one tenant's
// ingestion match another tenant's keywords (cross-tenant contamination).
// Fail-closed: no tenantId → no keywords (so unscoped callers can't leak).
const KEYWORD_CACHE_TTL_MS = 60 * 1000;
const _keywordCacheByTenant = new TtlLruCache(KEYWORD_CACHE_TTL_MS, CONFIG_CACHE_MAX);
const getActiveKeywordsCached = async (tenantId) => {
    if (!tenantId) return [];
    const cached = _keywordCacheByTenant.get(tenantId);
    if (cached && cached.length > 0) return cached;
    const data = await Keyword.find({ is_active: true, tenant_id: tenantId }).lean();
    _keywordCacheByTenant.set(tenantId, data);
    return data;
};

const extractMediaFromLegacy = (legacy) => {
    const media = [];
    const mediaEntities = legacy?.extended_entities?.media || legacy?.entities?.media || [];

    for (const m of mediaEntities) {
        const mediaType = m.type || 'photo';
        let mediaUrl = m.media_url_https || m.url;
        let videoUrl = null;

        // For videos and animated_gifs, extract the actual video URL from video_info
        if ((mediaType === 'video' || mediaType === 'animated_gif') && m.video_info?.variants) {
            const mp4Variants = m.video_info.variants
                .filter(v => v.content_type === 'video/mp4')
                .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));

            if (mp4Variants.length > 0) {
                videoUrl = mp4Variants[0].url;
            } else if (m.video_info.variants.length > 0) {
                videoUrl = m.video_info.variants[0].url;
            }
        }

        media.push({
            type: mediaType,
            url: videoUrl || mediaUrl,
            video_url: videoUrl,
            preview_url: m.media_url_https
        });
    }

    return media;
};

const extractTweetSnapshot = (tweetResult) => {
    if (!tweetResult) return null;

    // Handle TweetWithVisibilityResults wrapper
    let result = tweetResult;
    if (result.__typename === 'TweetWithVisibilityResults' && result.tweet) {
        result = result.tweet;
    }
    if (result.__typename === 'TweetUnavailable' || result.__typename === 'TweetTombstone') return null;

    const legacy = result.legacy;
    if (!legacy?.id_str) return null;

    const userResult = result.core?.user_results?.result;
    const userLegacy = userResult?.legacy || {};

    let createdAt = null;
    try {
        if (legacy.created_at) {
            const parsed = new Date(legacy.created_at);
            if (!isNaN(parsed)) createdAt = parsed;
        }
    } catch (e) {
        createdAt = null;
    }

    const handle = userLegacy.screen_name || userResult?.core?.screen_name || 'unknown';
    const tweetUrl = handle && handle !== 'unknown'
        ? `https://x.com/${handle}/status/${legacy.id_str}`
        : `https://x.com/i/web/status/${legacy.id_str}`;

    const noteText = result.note_tweet?.note_tweet_results?.result?.text;
    const text = noteText || legacy.full_text || legacy.text || '';

    return {
        tweet_id: legacy.id_str,
        tweet_url: tweetUrl,
        posted_by: {
            handle,
            display_name: userLegacy.name || userResult?.core?.name || userResult?.legacy?.name || (handle !== 'unknown' ? handle : 'Unknown User'),
            profile_image_url: userLegacy.profile_image_url_https || userResult?.avatar?.image_url,
            is_verified: userResult?.is_blue_verified || userLegacy.verified || false
        },
        content: {
            text,
            full_text: text,
            media: extractMediaFromLegacy(legacy)
        },
        post_date: createdAt
    };
};

const getTimelineEntriesFromSearchResponse = (data) => {
    const instructions = data?.result?.timeline?.instructions ||
        data?.timeline?.instructions ||
        data?.data?.search_by_raw_query?.search_timeline?.timeline?.instructions ||
        [];

    return instructions.find(i => i.type === 'TimelineAddEntries')?.entries ||
        instructions[0]?.entries ||
        [];
};

const fetchTweetById = async (tweetId, cache = null) => {
    const key = String(tweetId || '').trim();
    if (!key) return null;
    if (cache && cache.has(key)) return cache.get(key);

    let snapshot = null;

    // Attempt 1: provider-specific tweet endpoint (if available)
    const endpointAttempts = [
        // Both routes take the post id as `pid`; any other name is refused.
        { path: '/tweet-v2', params: { pid: key } },
        { path: '/tweet', params: { pid: key } }
    ];

    for (const attempt of endpointAttempts) {
        try {
            const res = await rapidGetX(attempt.path, attempt.params);

            const tweetResult = res.data?.result?.tweet ||
                res.data?.result?.tweet_results?.result ||
                res.data?.result?.tweet_result_by_rest_id?.result ||
                res.data?.tweet_results?.result ||
                res.data?.result;

            snapshot = extractTweetSnapshot(tweetResult);
            if (snapshot) break;
        } catch (e) {
            // continue
        }
    }

    // Attempt 2: fallback to search by URL operator
    if (!snapshot) {
        try {
            const searchQuery = `url:\"/status/${key}\"`;
            const res = await rapidGetX('/search', { query: searchQuery, type: 'Latest', count: 10 });

            const entries = getTimelineEntriesFromSearchResponse(res.data);
            for (const entry of entries) {
                if (entry.entryId?.startsWith('cursor-')) continue;
                let tweetResult = entry.content?.itemContent?.tweet_results?.result;
                if (!tweetResult) continue;

                // unwrap
                if (tweetResult.__typename === 'TweetWithVisibilityResults' && tweetResult.tweet) {
                    tweetResult = tweetResult.tweet;
                }
                const legacy = tweetResult?.legacy;
                if (!legacy?.id_str) continue;
                if (legacy.id_str !== key) continue;

                snapshot = extractTweetSnapshot(tweetResult);
                if (snapshot) break;
            }
        } catch (e) {
            snapshot = null;
        }
    }

    if (cache) cache.set(key, snapshot);
    return snapshot;
};

/**
 * Fetch user profile to get user ID
 */
const fetchUserProfile = async (handle) => {
    try {
        const cleanHandle = handle.replace('@', '').trim();

        const userResponse = await rapidGetX('/user', { username: cleanHandle });

        let result = null;
        if (userResponse.data?.result?.data?.user?.result) {
            result = userResponse.data.result.data.user.result;
        } else if (userResponse.data?.data?.user?.result) {
            result = userResponse.data.data.user.result;
        } else if (userResponse.data?.result) {
            result = userResponse.data.result;
        }

        if (!result) return null;

        return {
            id: result.rest_id,
            name: result.legacy?.name,
            screenName: result.legacy?.screen_name,
            isVerified: result.is_blue_verified || result.legacy?.verified || false,
            profileImageUrl: result.avatar?.image_url || result.legacy?.profile_image_url_https
        };
    } catch (error) {
        return null;
    }
};

/**
 * Format date to YYYY-MM-DD for Twitter search query
 */
const formatDateForSearch = (dateStr) => {
    if (!dateStr) return null;
    const date = new Date(dateStr);
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

/**
 * Search for tweets mentioning a specific account using the search endpoint
 * @param {string} handle - Twitter handle to search mentions for
 * @param {number} limit - Maximum number of tweets to fetch
 * @param {string} startDate - Start date for search (YYYY-MM-DD)
 * @param {string} endDate - End date for search (YYYY-MM-DD)
 * @param {object} opts - cursor: next page; storedIds: async (ids) => Set of posts already saved
 * @returns {Array} posts, with `nextCursor`, and `searchOk` only when the answer could be read
 */
const searchMentions = async (handle, limit = 50, startDate = null, endDate = null, opts = {}) => {
    try {
        const cleanHandle = handle.replace('@', '').trim();

        // Build search query with date filters
        let searchQuery = `@${cleanHandle}`;

        // Calculate days range to adjust limit
        let daysRange = 1;
        if (startDate && endDate) {
            const start = new Date(startDate);
            const end = new Date(endDate);
            daysRange = Math.ceil((end - start) / (1000 * 60 * 60 * 24)) + 1;
        }

        // Increase limit based on date range (more days = need more tweets)
        const adjustedLimit = Math.min(100, Math.max(limit, daysRange * 20));

        // Add date filter using Twitter's since: operator only
        // Twitter search works best with just since: (until: can cause issues)
        if (startDate) {
            const formattedStart = formatDateForSearch(startDate);
            if (formattedStart) {
                searchQuery += ` since:${formattedStart}`;
            }
        }



        const response = await rapidGetX('/search', {
            query: searchQuery,
            type: 'Latest',
            count: adjustedLimit,
            ...(opts.cursor ? { cursor: opts.cursor } : {})
        });

        // Not "no mentions": the caller must not count these days as fetched.
        if (response.data?.unreadable) throw new Error('answer in an unknown format');

        // Parse the timeline entries - handle multiple response structures
        const instructions = response.data?.result?.timeline?.instructions ||
            response.data?.timeline?.instructions ||
            response.data?.data?.search_by_raw_query?.search_timeline?.timeline?.instructions ||
            [];

        const timelineEntries = instructions.find(i => i.type === 'TimelineAddEntries')?.entries ||
            instructions[0]?.entries ||
            [];


        const tweets = [];
        const processedIds = new Set();
        const parentTweetCache = new Map();
        // Posts already saved are skipped by the caller: do not spend calls on what they reply to.
        const pageIds = timelineEntries.map((e) => String(e.entryId || '').replace(/^tweet-/, '')).filter((id) => /^\d+$/.test(id));
        const stored = opts.storedIds ? await opts.storedIds(pageIds) : new Set();

        for (const entry of timelineEntries) {
            // Skip cursor entries
            if (entry.entryId?.startsWith('cursor-')) continue;

            let tweetResult = entry.content?.itemContent?.tweet_results?.result;
            if (!tweetResult) continue;

            // Handle TweetWithVisibilityResults wrapper
            if (tweetResult.__typename === 'TweetWithVisibilityResults' && tweetResult.tweet) {
                tweetResult = tweetResult.tweet;
            }

            // Skip unavailable tweets
            if (tweetResult.__typename === 'TweetUnavailable' || tweetResult.__typename === 'TweetTombstone') {
                continue;
            }

            const legacy = tweetResult.legacy;
            if (!legacy) continue;

            // Skip duplicates
            if (processedIds.has(legacy.id_str)) continue;
            processedIds.add(legacy.id_str);

            // Extract user info
            const userResult = tweetResult.core?.user_results?.result;
            const userLegacy = userResult?.legacy || {};

            // Verify this tweet actually mentions the target account
            const mentions = legacy.entities?.user_mentions || [];
            const isMentioned = mentions.some(m =>
                m.screen_name?.toLowerCase() === cleanHandle.toLowerCase()
            );
            const textContainsMention = legacy.full_text?.toLowerCase().includes(`@${cleanHandle.toLowerCase()}`);

            if (!isMentioned && !textContainsMention) {
                continue;
            }

            let media = extractMediaFromLegacy(legacy);

            // Repost (retweet) context
            let repostedFrom = null;
            let retweetResult = legacy.retweeted_status_result?.result;
            if (retweetResult && retweetResult.__typename === 'TweetWithVisibilityResults' && retweetResult.tweet) {
                retweetResult = retweetResult.tweet;
            }
            if (retweetResult) {
                repostedFrom = extractTweetSnapshot(retweetResult);
                // Retweets often don't have media on the wrapper tweet; pull from original.
                if ((!media || media.length === 0) && repostedFrom?.content?.media?.length) {
                    media = repostedFrom.content.media;
                }
            }

            // Quote tweet context
            let quoted = null;
            let rawQuote = tweetResult?.quoted_status_result?.result || tweetResult?.quoted_status_result;
            if (rawQuote && (rawQuote.result || rawQuote.tweet)) {
                rawQuote = rawQuote.result || rawQuote.tweet;
            }
            if (rawQuote && rawQuote.__typename === 'TweetWithVisibilityResults' && rawQuote.tweet) {
                rawQuote = rawQuote.tweet;
            }
            if (rawQuote) {
                quoted = extractTweetSnapshot(rawQuote);
            } else if (legacy.quoted_status_id_str && !stored.has(legacy.id_str)) {
                quoted = await fetchTweetById(legacy.quoted_status_id_str, parentTweetCache);
            }

            // Reply context (original post)
            const inReplyToId = legacy.in_reply_to_status_id_str;
            const inReplyToHandle = legacy.in_reply_to_screen_name;

            let inReplyTo = null;
            if (inReplyToId) {
                inReplyTo = stored.has(legacy.id_str) ? null : await fetchTweetById(inReplyToId, parentTweetCache);
                if (!inReplyTo) {
                    const fallbackUrl = inReplyToHandle
                        ? `https://x.com/${inReplyToHandle}/status/${inReplyToId}`
                        : `https://x.com/i/web/status/${inReplyToId}`;
                    inReplyTo = {
                        tweet_id: String(inReplyToId),
                        tweet_url: fallbackUrl,
                        posted_by: { handle: inReplyToHandle || undefined },
                        content: {},
                        post_date: null
                    };
                }
            }

            // Parse date safely
            let createdAt = new Date();
            try {
                if (legacy.created_at) {
                    const parsed = new Date(legacy.created_at);
                    if (!isNaN(parsed)) {
                        createdAt = parsed;
                    }
                }
            } catch (e) {
            }

            const screenName = userLegacy.screen_name || userResult?.core?.screen_name || 'unknown';
            const tweetUrl = `https://x.com/${screenName}/status/${legacy.id_str}`;

            const context = {
                ...(inReplyTo ? { in_reply_to: inReplyTo } : {}),
                ...(repostedFrom ? { reposted_from: repostedFrom } : {}),
                ...(quoted ? { quoted } : {})
            };

            tweets.push({
                tweet_id: legacy.id_str,
                text: legacy.full_text,
                url: tweetUrl,
                created_at: createdAt,
                author: {
                    handle: screenName,
                    display_name: userLegacy.name || userResult?.core?.name || userResult?.legacy?.name || (screenName !== 'unknown' ? screenName : 'Unknown User'),
                    profile_image_url: userLegacy.profile_image_url_https || userResult?.avatar?.image_url,
                    is_verified: userResult?.is_blue_verified || userLegacy.verified || false,
                    follower_count: userLegacy.followers_count || 0
                },
                media,
                context: Object.keys(context).length > 0 ? context : undefined,
                engagement: {
                    likes: legacy.favorite_count || 0,
                    retweets: legacy.retweet_count || 0,
                    replies: legacy.reply_count || 0,
                    views: parseInt(tweetResult.views?.count || '0', 10),
                    quotes: legacy.quote_count || 0
                }
            });
        }

        tweets.nextCursor = timelineEntries.find((e) => /^cursor-bottom/i.test(String(e?.entryId || '')) || e?.content?.cursorType === 'Bottom')?.content?.value || null;
        tweets.searchOk = true;
        return tweets;
    } catch (error) {
        const status = error.response?.status;
        const body = JSON.stringify(error.response?.data || {}).slice(0, 200);
        console.error(`[searchMentions] API error for handle="${handle}": HTTP ${status || 'N/A'} — ${error.message} | body: ${body}`);
        if (status === 429) {
            console.warn(`[searchMentions] RATE LIMITED (429) — Twitter API quota exceeded. Will retry next scheduler tick.`);
        }
        return [];
    }
};

const isWithinDateRange = (dateValue, startDate, endDate) => {
    const d = new Date(dateValue);
    if (isNaN(d)) return false;

    if (startDate) {
        const start = new Date(startDate);
        start.setHours(0, 0, 0, 0);
        if (d < start) return false;
    }

    if (endDate) {
        const end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
        if (d > end) return false;
    }

    return true;
};

const toSafeDate = (value, fallback = new Date()) => {
    const d = value ? new Date(value) : null;
    return d && !isNaN(d) ? d : fallback;
};

const toSafeHandle = (value, fallback = 'unknown') => {
    const v = String(value || '').trim();
    if (!v) return fallback;
    return v.replace(/\s+/g, '_').replace(/[^\w.-]/g, '').toLowerCase() || fallback;
};

const normalizeFacebookMedia = (mediaArray = []) => {
    if (!Array.isArray(mediaArray)) return [];

    return mediaArray
        .map((item) => {
            if (!item) return null;

            if (typeof item === 'string') {
                const guessedType = /\.(mp4|webm|mov)(\?|$)/i.test(item) ? 'video' : 'photo';
                return {
                    type: guessedType,
                    url: item,
                    video_url: guessedType === 'video' ? item : undefined,
                    preview_url: guessedType === 'photo' ? item : undefined
                };
            }

            const url = item.url || item.src || item.video || item.image || item.image_url || item.thumbnail || item.preview;
            if (!url) return null;

            const rawType = String(item.type || item.media_type || '').toLowerCase();
            const isVideo = rawType.includes('video') || /\.(mp4|webm|mov)(\?|$)/i.test(url);

            return {
                type: isVideo ? 'video' : 'photo',
                url,
                video_url: isVideo ? (item.video || url) : undefined,
                preview_url: item.preview || item.thumbnail || item.image || (isVideo ? undefined : url)
            };
        })
        .filter(Boolean);
};

const archiveTwitterMediaSafe = async (mediaItems, contentId, archiveMediaFn = archiveTwitterMedia, options = {}) => {
    if (!Array.isArray(mediaItems) || mediaItems.length === 0) {
        return { media: [], failures: 0 };
    }

    try {
        const archived = await archiveMediaFn(mediaItems, contentId, options);
        const failures = archived.filter((item) => (item?.url || item?.video_url) && !item?.s3_url).length;
        return { media: archived, failures };
    } catch (error) {
        console.error(`[Grievance] Failed to archive media for ${contentId}: ${error.message}`);
        return { media: mediaItems, failures: mediaItems.length };
    }
};

const archiveMentionMediaForStorage = async (mention, archiveMediaFn = archiveTwitterMedia) => {
    const prepared = { ...mention };
    let failures = 0;

    // Pass tweet URL so the Python service (yt-dlp) can download videos from the page
    const tweetUrl = mention.url || (mention.tweet_id ? `https://x.com/i/status/${mention.tweet_id}` : undefined);
    const mainArchive = await archiveTwitterMediaSafe(mention.media, mention.tweet_id, archiveMediaFn, { postUrl: tweetUrl });
    prepared.media = mainArchive.media;
    failures += mainArchive.failures;

    if (mention.context && typeof mention.context === 'object') {
        const contextCopy = { ...mention.context };
        const contextKeys = ['in_reply_to', 'reposted_from', 'quoted'];

        for (const key of contextKeys) {
            const contextPost = mention.context[key];
            if (!contextPost?.content || !Array.isArray(contextPost.content.media) || contextPost.content.media.length === 0) continue;

            // Use context post's tweet_url for video downloads
            const contextTweetUrl = contextPost.tweet_url ||
                (contextPost.tweet_id ? `https://x.com/i/status/${contextPost.tweet_id}` : undefined);

            const contextArchive = await archiveTwitterMediaSafe(
                contextPost.content.media,
                `${mention.tweet_id}_${key}_${contextPost.tweet_id || 'unknown'}`,
                archiveMediaFn,
                { postUrl: contextTweetUrl }
            );

            failures += contextArchive.failures;
            contextCopy[key] = {
                ...contextPost,
                content: {
                    ...contextPost.content,
                    media: contextArchive.media
                }
            };
        }

        prepared.context = contextCopy;
    }

    prepared.upload_failures = failures;
    return prepared;
};

/**
 * Mentions of one tracked account. A search page holds about 25 posts, so a busy account needs
 * more than one: keep going while a page still brings new posts. When catching up, read on to
 * the first day asked for, because missed days lie behind newer posts that are saved already.
 */
const MENTION_MAX_PAGES = 3;
const CATCH_UP_MAX_PAGES = 40;
const CATCH_UP_BATCH = 10;
const searchMentionPages = async (searchFn, source, startDate, endDate, GrievanceModel, catchUp) => {
    const storedIds = async (ids) => new Set((await GrievanceModel.find({ tweet_id: { $in: ids }, tenant_id: source.tenant_id }).select('tweet_id').lean()).map((g) => g.tweet_id));
    const all = [];
    all.searchOk = true;
    let cursor = null;
    for (let page = 0; page < (catchUp ? CATCH_UP_MAX_PAGES : MENTION_MAX_PAGES); page += 1) {
        const found = await searchFn(source.handle, 100, startDate, endDate, { storedIds, ...(cursor ? { cursor } : {}) });
        all.push(...found);
        if (!found.searchOk) all.searchOk = false;
        cursor = found.nextCursor;
        if (catchUp && cursor) continue;
        if (!cursor || !found.length) break;
        const stored = await storedIds(found.map((m) => m.tweet_id));
        if (found.every((m) => stored.has(m.tweet_id))) break;
    }
    return all;
};

const upsertXGrievancesForSource = async (source, startDate = null, endDate = null, deps = {}) => {
    const searchMentionsFn = deps.searchMentionsFn || searchMentions;
    const GrievanceModel = deps.GrievanceModel || Grievance;
    const archiveMentionFn = deps.archiveMentionFn || archiveMentionMediaForStorage;
    const archiveMediaFn = deps.archiveMediaFn || archiveTwitterMedia;
    const complaintCodeFn = deps.complaintCodeFn || generateComplaintCode;

    const mentions = await searchMentionPages(searchMentionsFn, source, startDate, endDate, GrievanceModel, deps.catchUp);
    console.log(`[Grievance][X] API returned ${mentions.length} mention(s) for ${source.handle} (date: ${startDate}→${endDate})`);

    // ── Filter to only new, in-range mentions before launching parallel work ──
    const toProcess = [];
    let skippedRange = 0;
    let skippedExisting = 0;
    const seen = new Set();
    for (const mention of mentions) {
        if (seen.has(mention.tweet_id)) continue; // the same post can be on two pages
        seen.add(mention.tweet_id);
        const postDate = toSafeDate(mention.created_at);
        if ((startDate || endDate) && !isWithinDateRange(postDate, startDate, endDate)) { skippedRange++; continue; }
        // Scope dedup to THIS tenant so ghost-tenant data doesn't block ingestion
        const existing = await GrievanceModel.findOne({ tweet_id: mention.tweet_id, tenant_id: source.tenant_id });
        if (existing) { skippedExisting++; continue; }
        toProcess.push({ mention, postDate });
    }

    console.log(`[Grievance][X] ${source.handle}: ${toProcess.length} to process  (skipped: ${skippedRange} out-of-range, ${skippedExisting} already in DB)`);
    if (toProcess.length === 0) return { newCount: 0, totalFetched: mentions.length, fetchOk: mentions.searchOk };

    console.log(`[Grievance][X] ${toProcess.length} new mention(s) for ${source.handle} — processing in parallel (analyze then save)`);

    // All tweets run in parallel. Each one: archive → analyze → save.
    // Every tweet appears on the frontend as soon as its own analysis is done.
    let newCount = 0;
    const saveOne = async ({ mention, postDate }) => {
        try {
            const preparedMention = await archiveMentionFn(mention, archiveMediaFn);
            if (preparedMention.upload_failures > 0) {
                console.warn(`[Grievance] Partial media archive failure for tweet ${mention.tweet_id}: ${preparedMention.upload_failures} item(s)`);
            }

            // Analyze before save — one write with full analysis (or pending, never a fake verdict)
            let analysisFields;
            try {
                const ar = await runGrievanceAnalysis(preparedMention.text, 'x', {
                    media: preparedMention.media || [],
                    taggedAccount: source.handle,
                    authorHandle: preparedMention.author?.handle || '',
                    tenantId: source.tenant_id
                });
                analysisFields = preSaveAnalysisFields(ar);
                console.log(`[GrievanceAnalysis][X] ${mention.tweet_id}: ${analysisFields.analysis_status} sentiment=${ar?.sentiment}`);
            } catch (e) {
                analysisFields = preSaveAnalysisFields(null, e);
                console.warn(`[Grievance][X] Analysis failed for ${mention.tweet_id}: ${e.message}`);
            }

            const grievance = new GrievanceModel({
                complaint_code: await complaintCodeFn(),
                tweet_id: preparedMention.tweet_id,
                tagged_account: source.handle,
                grievance_source_id: source.id,
                tenant_id: source.tenant_id,
                candidate_id: source.candidate_id || null,
                platform: 'x',
                posted_by: {
                    handle: preparedMention.author.handle,
                    display_name: preparedMention.author.display_name,
                    profile_image_url: preparedMention.author.profile_image_url,
                    is_verified: preparedMention.author.is_verified,
                    follower_count: preparedMention.author.follower_count
                },
                content: {
                    text: preparedMention.text,
                    full_text: preparedMention.text,
                    media: preparedMention.media
                },
                context: preparedMention.context,
                tweet_url: preparedMention.url,
                engagement: preparedMention.engagement,
                post_date: postDate,
                detected_date: new Date(),
                workflow_status: 'received',
                workflow_timestamps: { received_at: new Date() },
                escalation_count: 0,
                ...analysisFields
            });

            syncLegacyFieldsFromWorkflow(grievance, 'received');
            await grievance.save();
            newCount += 1;
            console.log(`[Grievance][X] Saved tweet ${mention.tweet_id} with full analysis (${newCount}/${toProcess.length})`);
            try { await extractAndSaveLocation(grievance.id, preparedMention.text, preparedMention.author, { tagged_account: source.handle, tenantId: source.tenant_id }); } catch (e) { /* ignore */ }
        } catch (err) {
            console.error(`[Grievance][X] Failed to process tweet ${mention.tweet_id}: ${err.message}`);
        }
    };
    // Several missed days can be hundreds of posts: a few at a time, so they do not crowd out other tenants.
    const batch = deps.catchUp ? CATCH_UP_BATCH : toProcess.length;
    for (let i = 0; i < toProcess.length; i += batch) await Promise.allSettled(toProcess.slice(i, i + batch).map(saveOne));

    return { newCount, totalFetched: mentions.length, fetchOk: mentions.searchOk };
};

const upsertFacebookGrievancesForSource = async (source, startDate = null, endDate = null) => {
    const keywords = await getActiveKeywordsCached(source.tenant_id);
    const posts = await rapidApiFacebookService.fetchPagePosts(source.handle, 40, source.display_name);
    let newCount = 0;
    let totalFetched = 0;

    for (const post of posts) {
        const postId = String(post?.id || '').trim();
        if (!postId) continue;

        const postDate = toSafeDate(post.created_at);
        if ((startDate || endDate) && !isWithinDateRange(postDate, startDate, endDate)) continue;

        totalFetched += 1;

        const canonicalPostId = `facebook:post:${postId}`;
        const existingPost = await Grievance.findOne({ tweet_id: canonicalPostId, tenant_id: source.tenant_id });
        const postUrl = post.url || `https://facebook.com/${postId}`;
        const postMedia = normalizeFacebookMedia(post.media);
        const postAuthorHandle = toSafeHandle(post.author_id || post.author_name);
        const postAuthorName = post.author_name || source.display_name || source.handle;
        const postText = String(post.text || '').trim() || '[Facebook post without text]';

        // Handle-bypass: posts from the tracked source's own page are always kept
        // (their relevance comes from the source itself, not from keyword match).
        // Keyword filter still applies to comments below — those are from third parties.

        if (!existingPost) {
            const grievance = new Grievance({
                complaint_code: await generateComplaintCode(),
                tweet_id: canonicalPostId,
                tagged_account: source.handle,
                grievance_source_id: source.id,
                tenant_id: source.tenant_id,
                candidate_id: source.candidate_id || null,
                platform: 'facebook',
                posted_by: {
                    handle: postAuthorHandle,
                    display_name: postAuthorName,
                    profile_image_url: '',
                    is_verified: false,
                    follower_count: 0
                },
                content: {
                    text: postText,
                    full_text: postText,
                    media: postMedia
                },
                tweet_url: postUrl,
                engagement: {
                    likes: post.engagement?.likes || 0,
                    retweets: post.engagement?.shares || 0,
                    replies: post.engagement?.comments || 0,
                    views: post.engagement?.views || 0,
                    quotes: 0
                },
                post_date: postDate,
                detected_date: new Date(),
                workflow_status: 'received',
                workflow_timestamps: { received_at: new Date() },
                escalation_count: 0
            });

            try {
                const ar = await runGrievanceAnalysis(postText, 'facebook', { taggedAccount: source.handle, tenantId: source.tenant_id });
                grievance.set(preSaveAnalysisFields(ar));
            } catch (e) {
                grievance.set(preSaveAnalysisFields(null, e));
                console.warn(`[Grievance][FB] Analysis failed for post ${canonicalPostId}: ${e.message}`);
            }

            syncLegacyFieldsFromWorkflow(grievance, 'received');
            await grievance.save();
            newCount += 1;
            console.log(`[Grievance][FB] Saved post ${canonicalPostId} with full analysis`);
            try { await extractAndSaveLocation(grievance.id, postText, { location: '', bio: '' }, { tagged_account: source.handle, tenantId: source.tenant_id }); } catch (e) { /* ignore */ }
        }

        const comments = await rapidApiFacebookService.fetchPostComments(postId, 50);

        for (const comment of comments) {
            const commentId = String(comment?.id || '').trim();
            if (!commentId) continue;

            const commentDate = toSafeDate(comment.created_at, postDate);
            if ((startDate || endDate) && !isWithinDateRange(commentDate, startDate, endDate)) continue;
            const commentText = String(comment.text || '').trim() || '[Facebook comment without text]';

            totalFetched += 1;

            const canonicalCommentId = `facebook:comment:${commentId}`;
            const existingComment = await Grievance.findOne({ tweet_id: canonicalCommentId, tenant_id: source.tenant_id });
            if (existingComment) continue;

            /**
             * NOT the ingestion gate, deliberately. These are comments on a page
             * the operator chose to FOLLOW, so the subject is the source itself,
             * not a search phrase — and place-filtering a followed page's own
             * comments would drop content we explicitly asked to monitor. The
             * gate is for keyword-fetched posts, which is where the off-topic
             * volume comes from.
             */
            if (!textMatchesAnyKeyword(commentText, keywords)) {
                console.log(`[Grievance][FB] Skipping comment ${commentId}: no keyword match in "${commentText.substring(0, 80)}..."`);
                continue;
            }

            const commentUrl = postUrl.includes('?')
                ? `${postUrl}&comment_id=${encodeURIComponent(commentId)}`
                : `${postUrl}?comment_id=${encodeURIComponent(commentId)}`;

            const grievance = new Grievance({
                complaint_code: await generateComplaintCode(),
                tweet_id: canonicalCommentId,
                tagged_account: source.handle,
                grievance_source_id: source.id,
                tenant_id: source.tenant_id,
                candidate_id: source.candidate_id || null,
                platform: 'facebook',
                posted_by: {
                    handle: toSafeHandle(comment.author_id || comment.author_name),
                    display_name: comment.author_name || 'Facebook User',
                    profile_image_url: comment.author_image || '',
                    is_verified: false,
                    follower_count: 0
                },
                content: {
                    text: commentText,
                    full_text: commentText,
                    media: []
                },
                context: {
                    in_reply_to: {
                        tweet_id: canonicalPostId,
                        tweet_url: postUrl,
                        posted_by: {
                            handle: postAuthorHandle,
                            display_name: postAuthorName,
                            profile_image_url: '',
                            is_verified: false
                        },
                        content: {
                            text: postText,
                            full_text: postText,
                            media: postMedia
                        },
                        post_date: postDate
                    }
                },
                tweet_url: commentUrl,
                engagement: {
                    likes: comment.likes || 0,
                    retweets: 0,
                    replies: comment.replies_count || 0,
                    views: 0,
                    quotes: 0
                },
                post_date: commentDate,
                detected_date: new Date(),
                workflow_status: 'received',
                workflow_timestamps: { received_at: new Date() },
                escalation_count: 0
            });

            try {
                const ar = await runGrievanceAnalysis(commentText, 'facebook', { taggedAccount: source.handle, tenantId: source.tenant_id });
                grievance.set(preSaveAnalysisFields(ar));
            } catch (e) {
                grievance.set(preSaveAnalysisFields(null, e));
                console.warn(`[Grievance][FB] Analysis failed for comment ${canonicalCommentId}: ${e.message}`);
            }

            syncLegacyFieldsFromWorkflow(grievance, 'received');
            await grievance.save();
            newCount += 1;
            console.log(`[Grievance][FB] Saved comment ${canonicalCommentId} with full analysis`);
            try { await extractAndSaveLocation(grievance.id, commentText, { location: '', bio: '' }, { tenantId: source.tenant_id }); } catch (e) { /* ignore */ }
        }
    }

    return { newCount, totalFetched, fetchOk: posts.length > 0 };
};

const upsertGrievancesForSource = async (source, startDate = null, endDate = null, opts = {}) => {
    const platform = (source.platform || 'x').toLowerCase();
    if (platform === 'facebook') {
        return upsertFacebookGrievancesForSource(source, startDate, endDate);
    }
    return upsertXGrievancesForSource(source, startDate, endDate, opts);
};

/**
 * First day the scheduled fetch must ask for: the day of this account's last fetch that really
 * worked, so days missed by an outage, a refused key or a changed format come in by themselves.
 * At most a week back, and never before the account was added.
 */
const CATCH_UP_DAYS = 7;
const catchUpStart = (source, today) => {
    const oldest = new Date(`${today}T00:00:00Z`);
    oldest.setUTCDate(oldest.getUTCDate() - CATCH_UP_DAYS);
    const last = new Date(source.last_fetch_ok || source.created_at || oldest);
    const day = (last > oldest ? last : oldest).toISOString().split('T')[0];
    return day < today ? day : today;
};

/**
 * Fetch and process grievances for all active sources with optional date filter.
 * `catchUp` (the scheduler): also fetch the days since each account's last working fetch.
 */
const fetchAllGrievances = async (startDate = null, endDate = null, tenantId = null, platformFilter = null, { catchUp = false } = {}) => {
    try {
        const sourceQuery = { is_active: true };
        if (tenantId) sourceQuery.tenant_id = tenantId;
        // Optional platform scope so the scheduler can honor per-platform grievance
        // monitoring frequencies (settings.api_config.grievances.[x|facebook]).
        if (platformFilter) sourceQuery.platform = platformFilter;
        const sources = await GrievanceSource.find(sourceQuery);
        let totalNew = 0;

        // All sources processed in parallel — each fetches, analyzes, and saves independently
        await Promise.allSettled(sources.map(async (source) => {
            let newCount = 0;
            let fetchOk = false;
            const startedAt = new Date();
            const from = catchUp ? catchUpStart(source, startDate) : startDate;
            try {
                const result = await upsertGrievancesForSource(source, from, endDate, { catchUp: catchUp && from < startDate });
                newCount = result.newCount;
                fetchOk = !!result.fetchOk;
                totalNew += newCount;
            } catch (sourceErr) {
                console.error(`[Grievance] fetch error for source "${source.handle}": ${sourceErr.message}`);
            }
            await GrievanceSource.findOneAndUpdate(
                { id: source.id },
                { $inc: { total_grievances: newCount }, last_fetched: new Date(), ...(catchUp && fetchOk ? { last_fetch_ok: startedAt } : {}) }
            );
        }));

        return { newGrievances: totalNew };
    } catch (error) {
        throw error;
    }
};

/**
 * Fetch grievances for a specific source with optional date filter
 */
const fetchGrievancesForSource = async (sourceId, startDate = null, endDate = null) => {
    try {
        const source = await GrievanceSource.findOne({ id: sourceId });
        if (!source) {
            throw new Error('Source not found');
        }

        const result = await upsertGrievancesForSource(source, startDate, endDate);

        await GrievanceSource.findOneAndUpdate(
            { id: sourceId },
            {
                $inc: { total_grievances: result.newCount },
                last_fetched: new Date()
            }
        );

        return { newGrievances: result.newCount, total: result.totalFetched };
    } catch (error) {
        throw error;
    }
};

/**
 * Generate unique report number
 */
const generateReportNumber = async () => {
    const date = new Date();
    const day = String(date.getDate()).padStart(2, '0');
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const year = String(date.getFullYear()).slice(-2);

    // Get count of reports generated today
    const startOfDay = new Date(date);
    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date(date);
    endOfDay.setHours(23, 59, 59, 999);

    const count = await Grievance.countDocuments({
        'complaint.report_number': { $exists: true, $ne: null },
        'complaint.action_taken_at': { $gte: startOfDay, $lte: endOfDay }
    });

    const serial = String(count + 1).padStart(3, '0');
    return `X-GRV-${day}-${month}-${year}-${serial}`;
};

/**
 * Generate PDF report for a grievance
 */
const generatePDFReport = async (grievanceId) => {
    try {
        const grievance = await Grievance.findOne({ id: grievanceId });
        if (!grievance) {
            throw new Error('Grievance not found');
        }

        // Generate report number if not exists
        if (!grievance.complaint.report_number) {
            grievance.complaint.report_number = await generateReportNumber();
            grievance.complaint.action_taken_at = new Date();
            await grievance.save();
        }

        const settings = await GrievanceSettings.findOne({ id: 'grievance_settings' });
        const reportSettings = settings?.report_settings || {};

        // Create PDF
        const doc = new PDFDocument({ margin: 50 });
        const chunks = [];

        doc.on('data', chunk => chunks.push(chunk));

        // Header
        doc.fontSize(18).font('Helvetica-Bold')
            .text(reportSettings.header_text || 'OFFICIAL GRIEVANCE REPORT', { align: 'center' });

        doc.moveDown();
        doc.fontSize(12).font('Helvetica')
            .text(`Report Number: ${grievance.complaint.report_number}`, { align: 'center' });
        doc.text(`Generated: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`, { align: 'center' });

        doc.moveDown(2);

        // Complaint Details Table
        doc.fontSize(14).font('Helvetica-Bold').text('COMPLAINT DETAILS');
        doc.moveDown(0.5);

        // Draw table
        const tableTop = doc.y;
        const tableLeft = 50;
        const colWidth = 250;

        const drawRow = (label, value, y) => {
            doc.font('Helvetica-Bold').fontSize(10).text(label, tableLeft, y, { width: 150 });
            doc.font('Helvetica').fontSize(10).text(value || 'N/A', tableLeft + 160, y, { width: colWidth });
        };

        let currentY = tableTop;
        const rowHeight = 25;

        drawRow('Posted By:', `@${grievance.posted_by.handle}`, currentY);
        currentY += rowHeight;

        drawRow('Post Date & Time:', new Date(grievance.post_date).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }), currentY);
        currentY += rowHeight;

        drawRow('Detected Date & Time:', new Date(grievance.detected_date).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }), currentY);
        currentY += rowHeight;

        drawRow('Tagged Account:', grievance.tagged_account, currentY);
        currentY += rowHeight;

        drawRow('Platform:', 'X (Twitter)', currentY);
        currentY += rowHeight;

        drawRow('Priority:', (grievance.complaint.priority || 'Medium').toUpperCase(), currentY);
        currentY += rowHeight;

        drawRow('Status:', (grievance.complaint.status || 'Pending').replace('_', ' ').toUpperCase(), currentY);
        currentY += rowHeight;

        doc.moveDown(2);

        // Post Content
        doc.fontSize(14).font('Helvetica-Bold').text('POST CONTENT');
        doc.moveDown(0.5);

        doc.rect(tableLeft, doc.y, 500, 100).stroke();
        const contentY = doc.y + 10;
        doc.fontSize(10).font('Helvetica').text(grievance.content.text, tableLeft + 10, contentY, {
            width: 480,
            height: 80
        });

        doc.y = contentY + 90;
        doc.moveDown();

        // Engagement Stats
        if (reportSettings.include_engagement_stats !== false) {
            doc.fontSize(14).font('Helvetica-Bold').text('ENGAGEMENT METRICS');
            doc.moveDown(0.5);

            const eng = grievance.engagement || {};
            doc.fontSize(10).font('Helvetica');
            doc.text(`Likes: ${eng.likes || 0}  |  Retweets: ${eng.retweets || 0}  |  Replies: ${eng.replies || 0}  |  Views: ${eng.views || 0}`);
        }

        doc.moveDown(2);

        // Action Details
        if (grievance.complaint.action_taken) {
            doc.fontSize(14).font('Helvetica-Bold').text('ACTION DETAILS');
            doc.moveDown(0.5);
            doc.fontSize(10).font('Helvetica').text(grievance.complaint.action_taken);
        }

        // Footer
        doc.moveDown(2);
        doc.fontSize(8).font('Helvetica')
            .text(reportSettings.footer_text || 'This is a system-generated report.', { align: 'center' });

        doc.text(`Tweet URL: ${grievance.tweet_url}`, { align: 'center' });

        doc.end();

        return new Promise((resolve, reject) => {
            doc.on('end', () => {
                const pdfBuffer = Buffer.concat(chunks);
                resolve({
                    buffer: pdfBuffer,
                    filename: `${grievance.complaint.report_number}.pdf`,
                    reportNumber: grievance.complaint.report_number
                });
            });
            doc.on('error', reject);
        });
    } catch (error) {
        throw error;
    }
};

/**
 * Get grievance statistics
 */
const getGrievanceStats = async () => {
    try {
        const total = await Grievance.countDocuments({ is_active: true });
        const unclassified = await Grievance.countDocuments({ classification: 'unclassified', is_active: true });
        const acknowledged = await Grievance.countDocuments({ classification: 'acknowledged', is_active: true });
        const complaints = await Grievance.countDocuments({ classification: 'complaint', is_active: true });

        const pending = await Grievance.countDocuments({
            classification: 'complaint',
            'complaint.status': 'pending',
            is_active: true
        });
        const sent = await Grievance.countDocuments({
            classification: 'complaint',
            'complaint.status': 'sent',
            is_active: true
        });
        const reviewed = await Grievance.countDocuments({
            classification: 'complaint',
            'complaint.status': 'reviewed',
            is_active: true
        });
        const caseBooked = await Grievance.countDocuments({
            classification: 'complaint',
            'complaint.status': 'case_booked',
            is_active: true
        });
        const workflowPending = await Grievance.countDocuments({
            is_active: true,
            workflow_status: { $in: ['received', 'reviewed', 'action_taken'] }
        });
        const workflowClosed = await Grievance.countDocuments({
            is_active: true,
            workflow_status: 'closed'
        });
        const workflowFir = await Grievance.countDocuments({
            is_active: true,
            workflow_status: 'converted_to_fir'
        });

        const sources = await GrievanceSource.countDocuments({ is_active: true });

        return {
            total,
            total_complaints: total,
            unclassified,
            acknowledged,
            complaints,
            pending: workflowPending,
            closed: workflowClosed,
            converted_to_fir: workflowFir,
            byStatus: {
                pending,
                sent,
                reviewed,
                case_booked: caseBooked
            },
            activeSources: sources
        };
    } catch (error) {
        throw error;
    }
};

/**
 * Search variants for a keyword.
 *
 * An UNPREFIXED single word is expanded three ways (@handle, #hashtag, plain), because
 * for a distinctive term like "ysrcp" all three are the same subject.
 *
 * A PREFIXED keyword is used exactly as written, and this is the important case. The
 * previous version stripped the prefix and re-expanded, so "#ycp" was still searched as
 * the bare word `ycp` — which on X also matches York College of Pennsylvania and an
 * Indonesian telco support handle. Three of those posts reached this tenant's Education
 * topic and produced a campaign about a US university law-school partnership. Writing
 * "#ycp" is now the way to say "only the hashtag", and it is honoured.
 *
 * A MULTI-WORD phrase gets only the plain form: "@YSR Congress Party" and
 * "#YSR Congress Party" are not things anyone posts, and querying them burned an API
 * call each per fetch cycle for guaranteed-empty results.
 */
const generateKeywordVariants = (keyword) => {
    const raw = String(keyword || '').trim();
    if (!raw) return [];

    // Explicitly prefixed — the operator has already said which form they want.
    if (/^[@#]/.test(raw)) {
        const prefix = raw[0];
        const base = raw.replace(/^[@#]+/, '').trim();
        return base ? [`${prefix}${base}`] : [];
    }

    const base = raw.replace(/^[@#]+/, '').trim();
    if (!base) return [];

    // Phrases cannot be handles or hashtags.
    if (/\s/.test(base)) return [base];

    return [`@${base}`, `#${base}`, base];
};

/**
 * Search X for tweets matching a keyword query.
 */
const searchXByKeyword = async (query, limit = 50) => {
    try {
        if (!query.trim()) return [];
        const response = await rapidGetX('/search', { query: query.trim(), type: 'Latest', count: Math.min(100, limit) });

        const instructions = response.data?.result?.timeline?.instructions ||
            response.data?.timeline?.instructions ||
            response.data?.data?.search_by_raw_query?.search_timeline?.timeline?.instructions || [];
        const timelineEntries = instructions.find(i => i.type === 'TimelineAddEntries')?.entries ||
            instructions[0]?.entries || [];

        const tweets = [];
        const processedIds = new Set();
        const parentTweetCache = new Map();

        for (const entry of timelineEntries) {
            if (entry.entryId?.startsWith('cursor-')) continue;
            let tweetResult = entry.content?.itemContent?.tweet_results?.result;
            if (!tweetResult) continue;
            if (tweetResult.__typename === 'TweetWithVisibilityResults' && tweetResult.tweet) tweetResult = tweetResult.tweet;
            if (tweetResult.__typename === 'TweetUnavailable' || tweetResult.__typename === 'TweetTombstone') continue;
            const legacy = tweetResult.legacy;
            if (!legacy || processedIds.has(legacy.id_str)) continue;
            processedIds.add(legacy.id_str);

            const userResult = tweetResult.core?.user_results?.result;
            const userLegacy = userResult?.legacy || {};
            let media = extractMediaFromLegacy(legacy);

            let repostedFrom = null;
            let retweetResult = legacy.retweeted_status_result?.result;
            if (retweetResult && retweetResult.__typename === 'TweetWithVisibilityResults' && retweetResult.tweet) retweetResult = retweetResult.tweet;
            if (retweetResult) {
                repostedFrom = extractTweetSnapshot(retweetResult);
                if ((!media || media.length === 0) && repostedFrom?.content?.media?.length) media = repostedFrom.content.media;
            }

            let quoted = null;
            let rawQuote = tweetResult?.quoted_status_result?.result || tweetResult?.quoted_status_result;
            if (rawQuote && (rawQuote.result || rawQuote.tweet)) rawQuote = rawQuote.result || rawQuote.tweet;
            if (rawQuote && rawQuote.__typename === 'TweetWithVisibilityResults' && rawQuote.tweet) rawQuote = rawQuote.tweet;
            if (rawQuote) quoted = extractTweetSnapshot(rawQuote);
            else if (legacy.quoted_status_id_str) quoted = await fetchTweetById(legacy.quoted_status_id_str, parentTweetCache);

            let inReplyTo = null;
            if (legacy.in_reply_to_status_id_str) {
                inReplyTo = await fetchTweetById(legacy.in_reply_to_status_id_str, parentTweetCache);
                if (!inReplyTo) {
                    inReplyTo = {
                        tweet_id: String(legacy.in_reply_to_status_id_str),
                        tweet_url: legacy.in_reply_to_screen_name
                            ? `https://x.com/${legacy.in_reply_to_screen_name}/status/${legacy.in_reply_to_status_id_str}`
                            : `https://x.com/i/web/status/${legacy.in_reply_to_status_id_str}`,
                        posted_by: { handle: legacy.in_reply_to_screen_name || undefined },
                        content: {}, post_date: null
                    };
                }
            }

            let createdAt = new Date();
            try { if (legacy.created_at) { const p = new Date(legacy.created_at); if (!isNaN(p)) createdAt = p; } } catch (e) { }
            const screenName = userLegacy.screen_name || userResult?.core?.screen_name || 'unknown';
            const context = {
                ...(inReplyTo ? { in_reply_to: inReplyTo } : {}),
                ...(repostedFrom ? { reposted_from: repostedFrom } : {}),
                ...(quoted ? { quoted } : {})
            };
            const noteText = tweetResult.note_tweet?.note_tweet_results?.result?.text;
            const text = noteText || legacy.full_text || legacy.text || '';

            tweets.push({
                tweet_id: legacy.id_str,
                text, url: `https://x.com/${screenName}/status/${legacy.id_str}`,
                created_at: createdAt,
                author: { handle: screenName, display_name: userLegacy.name || screenName, profile_image_url: userLegacy.profile_image_url_https || userResult?.avatar?.image_url, is_verified: userResult?.is_blue_verified || userLegacy.verified || false, follower_count: userLegacy.followers_count || 0 },
                media, context: Object.keys(context).length > 0 ? context : undefined,
                engagement: { likes: legacy.favorite_count || 0, retweets: legacy.retweet_count || 0, replies: legacy.reply_count || 0, views: parseInt(tweetResult.views?.count || '0', 10), quotes: legacy.quote_count || 0 }
            });
        }
        return tweets;
    } catch (error) {
        console.error(`[X-KeywordSearch] Failed for "${query}": ${error.message}`);
        return [];
    }
};

/**
 * Create a Grievance doc from a generic post object (platform-agnostic).
 */
const createGrievanceFromPost = async (post, platform, taggedKeyword, forceLocation = null, tenantId = null, trusted = false) => {
    // Scope dedup to this tenant so ghost-tenant / cross-tenant data doesn't block ingestion
    const dedupFilter = tenantId
        ? { tweet_id: post.tweet_id, tenant_id: tenantId }
        : { tweet_id: post.tweet_id };
    const existing = await Grievance.findOne(dedupFilter);
    if (existing) return null;

    // Skip keyword relevance gate when caller already validated via API keyword search.
    if (!trusted) {
        const keywords = await getActiveKeywordsCached(tenantId);
        const keep = applyIngestionGate({
            text: post.text,
            handle: post.author_handle || post.author || '',
            // The keyword that fetched this post, where the caller knows it.
            keywordPhrase: taggedKeyword || '',
            keywords,
            gateContext: await resolveGateContext(tenantId),
            platform: String(platform || '').toUpperCase(),
            postId: post.tweet_id,
        });
        if (!keep) {
            console.log(`[createGrievanceFromPost] Skipping ${post.tweet_id}: failed the relevance gate ("${String(post.text).substring(0, 80)}...")`);
            return null;
        }
    }

    const postDate = toSafeDate(post.created_at);

    // Sanitize media — ensure all URLs are plain strings (FB sometimes sends {uri, height, width})
    const sanitizedMedia = (post.media || []).map(m => {
        let url = typeof m === 'string' ? m : (typeof m.url === 'string' ? m.url : (m.url?.uri || m.uri || m.src || ''));
        let previewUrl = typeof m.preview_url === 'string' ? m.preview_url : (m.preview_url?.uri || url);
        let videoUrl = typeof m.video_url === 'string' ? m.video_url : (m.video_url?.uri || undefined);

        const original_url = String(url || '');
        const original_video_url = videoUrl ? String(videoUrl) : (m.type === 'video' ? original_url : undefined);

        // Proxy media to bypass CORS/Referer issues
        const mediaAnalyzerService = require('./mediaAnalyzerService');
        if (url && (url.includes('twimg.com') || url.includes('fbcdn.net') || url.includes('cdninstagram.com'))) {
            url = mediaAnalyzerService.MEDIA_ANALYZER_URL.includes('127.0.0.1') || mediaAnalyzerService.MEDIA_ANALYZER_URL.includes('localhost')
                ? `/api/media/stream?url=${encodeURIComponent(url)}`
                : url;
        }
        if (videoUrl && (videoUrl.includes('twimg.com') || videoUrl.includes('fbcdn.net') || videoUrl.includes('cdninstagram.com'))) {
            videoUrl = mediaAnalyzerService.MEDIA_ANALYZER_URL.includes('127.0.0.1') || mediaAnalyzerService.MEDIA_ANALYZER_URL.includes('localhost')
                ? `/api/media/stream?url=${encodeURIComponent(videoUrl)}`
                : videoUrl;
        }

        return {
            type: m.type || 'photo',
            url: String(url || ''),
            preview_url: String(previewUrl || ''),
            original_url: original_url,
            ...(videoUrl ? { video_url: String(videoUrl), original_video_url } : {})
        };
    }).filter(m => m.url);

    const textContent = post.text || '(no text)';

    const grievance = new Grievance({
        complaint_code: await generateComplaintCode(),
        tweet_id: post.tweet_id,
        tagged_account: taggedKeyword,
        tenant_id: tenantId,
        platform,
        posted_by: {
            handle: post.author?.handle || post.author?.author_handle || 'unknown',
            display_name: post.author?.display_name || post.author?.handle || 'Unknown',
            profile_image_url: post.author?.profile_image_url || '',
            is_verified: post.author?.is_verified || false,
            follower_count: post.author?.follower_count || 0
        },
        content: {
            text: textContent,
            full_text: textContent,
            media: sanitizedMedia
        },
        context: post.context,
        tweet_url: post.url || '',
        engagement: post.engagement || { likes: 0, retweets: 0, replies: 0, views: 0, quotes: 0 },
        post_date: postDate,
        detected_date: new Date(),
        workflow_status: 'received',
        workflow_timestamps: { received_at: new Date() },
        escalation_count: 0
    });

    syncLegacyFieldsFromWorkflow(grievance, 'received');

    if (forceLocation) {
        grievance.detected_location = {
            ...forceLocation,
            location_found: true,
            confidence: 1.0
        };
    }

    // Analyze before save — grievance saved once with full analysis attached
    try {
        const ar = await runGrievanceAnalysis(textContent, platform, {
            media: sanitizedMedia,
            taggedAccount: taggedKeyword,
            authorHandle: post.author?.handle || '',
            tenantId
        });
        grievance.set(preSaveAnalysisFields(ar));
        console.log(`[GrievanceAnalysis][${platform}] ${post.tweet_id}: ${grievance.analysis_status} sentiment=${ar?.sentiment}`);
    } catch (e) {
        grievance.set(preSaveAnalysisFields(null, e));
        console.warn(`[Grievance][${platform}] Analysis failed for ${post.tweet_id}: ${e.message}`);
    }

    await grievance.save();
    console.log(`[Grievance][${platform}] Saved ${post.tweet_id} with full analysis`);

    // TENANT-DYNAMIC location tagging for the MAIN ingestion path. Without this,
    // keyword-search grievances (FB/X/IG/YouTube) never get a detected_location
    // and never appear on the constituency map. Skipped when a location was forced.
    if (!forceLocation) {
        try {
            await extractAndSaveLocation(grievance.id, textContent, post.author || {}, { tenantId });
        } catch (e) { /* non-fatal — tagging never blocks ingestion */ }
    }

    // Trigger background media archival if video exists
    if (sanitizedMedia.some(m => m.type === 'video')) {
        const mediaAnalyzerService = require('./mediaAnalyzerService');
        const firstVideo = sanitizedMedia.find(m => m.type === 'video');
        const downloadUrl = firstVideo.original_video_url || firstVideo.original_url;
        if (firstVideo && downloadUrl) {
            console.log(`[MediaArchival] Triggering archival for grievance ${grievance.id} with URL: ${downloadUrl}`);
            mediaAnalyzerService.downloadVideo(downloadUrl).then(async (result) => {
                if (result && result.download_url) {
                    console.log(`[MediaArchival] Archival SUCCESS for ${grievance.id}. Result URL: ${result.download_url}`);
                    await Grievance.findOneAndUpdate(
                        { id: grievance.id, tenant_id: tenantId },
                        { $set: { 'content.archived_video_url': result.download_url } }
                    );
                    console.log(`[MediaArchival] Updated DB for ${grievance.id}`);
                } else {
                    console.warn(`[MediaArchival] Archival returned no download_url for ${grievance.id}`, result);
                }
            }).catch(err => {
                console.error(`[MediaArchival] Archival failed for ${grievance.id}: ${err.message}`);
            });
        }
    }

    return grievance;
};

/**
 * Fetch content from Facebook, Instagram, and YouTube
 * matching keywords from the Keyword model.
 * @param {string|null} platformFilter - 'facebook', 'instagram', 'youtube', or null for all
 */
// `adhocKeywords` ([{ keyword, tenant_id }]) searches those terms once instead of the stored keywords.
const fetchKeywordGrievances = async (platformFilter = null, tenantId = null, adhocKeywords = null) => {
    try {
        const keywordQuery = { is_active: true };
        if (tenantId) keywordQuery.tenant_id = tenantId;
        const keywords = adhocKeywords || await Keyword.find(keywordQuery);

        if (keywords.length === 0) {
            console.log('[KeywordFetch] No active keywords configured');
            return { newGrievances: 0, keywordsSearched: 0 };
        }

        const runFB = !platformFilter || platformFilter === 'facebook';
        const runIG = !platformFilter || platformFilter === 'instagram';
        const runYT = !platformFilter || platformFilter === 'youtube';
        const runX = !platformFilter || platformFilter === 'x' || platformFilter === 'twitter';
        console.log(`[KeywordFetch] Platforms: FB=${runFB} IG=${runIG} YT=${runYT} X=${runX}`);

        let totalNew = 0;
        let keywordsSearched = 0;
        const seenTweetIds = new Set();

        // Keywords run CONCURRENTLY, in bounded batches. Processing them one at a
        // time meant each keyword's grievances were fetched, analysed and location
        // tagged before the next keyword started — so a tenant's later keywords were
        // never reached before the job's timeout, and produced nothing at all.
        // The batch size keeps the platform APIs from being hit too hard at once.
        // Resolved ONCE per run, not per post: the engine build reads the whole
        // roster, and doing it inside the per-post loop would rebuild it
        // thousands of times a scan.
        const gateContext = await resolveGateContext(tenantId);

        const KEYWORD_CONCURRENCY = Math.max(1, Number(process.env.GRIEVANCE_KEYWORD_CONCURRENCY) || 3);

        const runKeyword = async (kw) => {
                const rawKeyword = (kw.keyword || '').trim();
                if (!rawKeyword) return;
                keywordsSearched++;

                const variants = generateKeywordVariants(rawKeyword);
                const baseKeyword = rawKeyword.replace(/^[@#]+/, '').trim();
                console.log(`[KeywordFetch] Keyword: "${rawKeyword}" → variants: ${variants.join(', ')}`);

                // Run selected platforms in parallel for speed
                const platformResults = await Promise.allSettled([
                    // ── Facebook (all 3 variants) ──
                    (async () => {
                        if (!runFB) return 0;
                        let count = 0;
                        for (const variant of variants) {
                            try {
                                console.log(`[KeywordFetch][FB] Searching: "${variant}"`);
                                const fbPosts = await rapidApiFacebookService.searchPosts(variant, 20);
                                console.log(`[KeywordFetch][FB] Found ${fbPosts.length} for "${variant}"`);

                                for (const fbPost of fbPosts) {
                                    const postId = String(fbPost.id || '').trim();
                                    if (!postId) continue;
                                    const canonicalId = `facebook:keyword:${postId}`;
                                    if (seenTweetIds.has(canonicalId)) continue;
                                    seenTweetIds.add(canonicalId);

                                    if (!applyIngestionGate({
                                        text: fbPost.text,
                                        handle: fbPost.author_handle || fbPost.author || '',
                                        keywordPhrase: rawKeyword,
                                        keywords,
                                        gateContext,
                                        platform: 'FB',
                                        postId,
                                    })) {
                                        console.log(`[KeywordFetch][FB] Skipping post ${postId}: failed the relevance gate`);
                                        continue;
                                    }

                                    const fbMedia = (fbPost.media || []).map(m => {
                                        if (typeof m === 'string') {
                                            const isVideo = /\.(mp4|webm|mov)(\?|$)/i.test(m);
                                            return { type: isVideo ? 'video' : 'photo', url: m, video_url: isVideo ? m : undefined, preview_url: !isVideo ? m : undefined };
                                        }
                                        // Handle FB objects like {uri, height, width, id}
                                        const url = typeof m.url === 'string' ? m.url : (m.uri || m.src || '');
                                        const isVideo = m.type === 'video' || /\.(mp4|webm|mov)(\?|$)/i.test(String(url));
                                        return { type: isVideo ? 'video' : 'photo', url: String(url), preview_url: String(m.preview || m.thumbnail || url), ...(isVideo ? { video_url: String(url) } : {}) };
                                    }).filter(m => m.url);

                                    const post = {
                                        tweet_id: canonicalId,
                                        text: fbPost.text || '',
                                        url: fbPost.url || `https://facebook.com/${postId}`,
                                        created_at: fbPost.created_at,
                                        author: { handle: fbPost.author_handle || fbPost.author || 'facebook_user', display_name: fbPost.author || 'Facebook User', profile_image_url: fbPost.author_avatar || '', is_verified: false, follower_count: 0 },
                                        media: fbMedia,
                                        engagement: { likes: fbPost.metrics?.likes || 0, retweets: fbPost.metrics?.shares || 0, replies: fbPost.metrics?.comments || 0, views: fbPost.metrics?.views || 0, quotes: 0 }
                                    };
                                    const created = await createGrievanceFromPost(post, 'facebook', rawKeyword, null, kw.tenant_id, true); // trusted: already validated above
                                    if (created) count++;
                                }
                            } catch (err) {
                                console.error(`[KeywordFetch][FB] Error for "${variant}": ${err.message}`);
                            }
                        }
                        return count;
                    })(),

                    // ── X / Twitter (all 3 variants) ──
                    (async () => {
                        if (!runX) return 0;
                        let count = 0;
                        for (const variant of variants) {
                            try {
                                console.log(`[KeywordFetch][X] Searching: "${variant}"`);
                                const xTweets = await rapidApiXService.searchTweets(variant);
                                console.log(`[KeywordFetch][X] Found ${xTweets.length} for "${variant}"`);

                                for (const tweet of xTweets) {
                                    const canonicalId = `x:keyword:${tweet.id}`;
                                    if (seenTweetIds.has(canonicalId)) continue;
                                    seenTweetIds.add(canonicalId);

                                    if (!applyIngestionGate({
                                        text: tweet.text,
                                        handle: tweet.author_handle || tweet.author || '',
                                        keywordPhrase: rawKeyword,
                                        keywords,
                                        gateContext,
                                        platform: 'X',
                                        postId: tweet.id,
                                    })) {
                                        console.log(`[KeywordFetch][X] Skipping tweet ${tweet.id}: failed the relevance gate`);
                                        continue;
                                    }

                                    const post = {
                                        tweet_id: canonicalId,
                                        text: tweet.text || '',
                                        url: tweet.url || `https://x.com/${tweet.author_handle}/status/${tweet.id}`,
                                        created_at: tweet.created_at,
                                        author: {
                                            handle: tweet.author_handle || 'x_user',
                                            display_name: tweet.author || tweet.author_handle || 'X User',
                                            profile_image_url: tweet.author_avatar || '',
                                            is_verified: tweet.verified || false,
                                            follower_count: 0
                                        },
                                        media: tweet.media || [],
                                        engagement: {
                                            likes: parseInt(tweet.metrics?.like) || 0,
                                            retweets: parseInt(tweet.metrics?.retweet) || 0,
                                            replies: parseInt(tweet.metrics?.reply) || 0,
                                            views: parseInt(tweet.metrics?.views) || 0,
                                            quotes: parseInt(tweet.metrics?.quote) || 0
                                        }
                                    };
                                    const created = await createGrievanceFromPost(post, 'x', rawKeyword, null, kw.tenant_id, true); // trusted: already validated above
                                    if (created) count++;
                                }
                            } catch (err) {
                                console.error(`[KeywordFetch][X] Error for "${variant}": ${err.message}`);
                            }
                        }
                        return count;
                    })(),

                    // ── Instagram (username-based — API only fetches by exact IG username) ──
                    (async () => {
                        if (!runIG) return 0;
                        // Instagram API only works with exact usernames, not general text queries.
                        // Only attempt if the keyword looks like a handle (@username or single word, no spaces)
                        const igUsername = baseKeyword.replace(/\s+/g, '');
                        if (baseKeyword.includes(' ') && !rawKeyword.startsWith('@')) {
                            console.log(`[KeywordFetch][IG] Skipping "${baseKeyword}"(not a username)`);
                            return 0;
                        }
                        let count = 0;
                        try {
                            console.log(`[KeywordFetch][IG] Fetching posts for user: "${igUsername}"`);
                            const igPosts = await rapidApiInstagramService.searchPosts(igUsername, 20);
                            console.log(`[KeywordFetch][IG] Found ${igPosts.length} for "${igUsername}"`);

                            for (const igPost of igPosts) {
                                const postId = String(igPost.id || '').trim();
                                if (!postId) continue;
                                const canonicalId = `instagram: keyword:${postId} `;
                                if (seenTweetIds.has(canonicalId)) continue;
                                seenTweetIds.add(canonicalId);

                                if (!applyIngestionGate({
                                    text: igPost.text,
                                    handle: igPost.author_handle || igPost.author || '',
                                    keywordPhrase: rawKeyword,
                                    keywords,
                                    gateContext,
                                    platform: 'IG',
                                    postId,
                                })) {
                                    console.log(`[KeywordFetch][IG] Skipping post ${postId}: failed the relevance gate`);
                                    continue;
                                }

                                const igMedia = (igPost.media || []).map(m => ({
                                    type: m.type || 'photo', url: m.url, preview_url: m.url
                                }));

                                const post = {
                                    tweet_id: canonicalId,
                                    text: igPost.text || '',
                                    url: igPost.url || '',
                                    created_at: igPost.created_at,
                                    author: { handle: igPost.author_handle || igUsername, display_name: igPost.author || igUsername, profile_image_url: igPost.author_avatar || '', is_verified: false, follower_count: 0 },
                                    media: igMedia,
                                    engagement: { likes: igPost.metrics?.likes || 0, retweets: 0, replies: igPost.metrics?.comments || 0, views: igPost.metrics?.views || 0, quotes: 0 }
                                };
                                const created = await createGrievanceFromPost(post, 'instagram', rawKeyword, null, kw.tenant_id, true);
                                if (created) count++;
                            }
                        } catch (err) {
                            console.error(`[KeywordFetch][IG] Error for "${igUsername}": ${err.message} `);
                        }
                        return count;
                    })(),

                    // ── YouTube (all 3 variants) ──
                    (async () => {
                        if (!runYT) return 0;
                        let count = 0;
                        for (const variant of variants) {
                            try {
                                console.log(`[KeywordFetch][YT] Searching: "${variant}"`);
                                const ytVideos = await youtubeService.searchVideos(variant);
                                console.log(`[KeywordFetch][YT] Found ${(ytVideos || []).length} for "${variant}"`);

                                for (const video of (ytVideos || [])) {
                                    const videoId = video.id;
                                    if (!videoId) continue;
                                    const canonicalId = `youtube: keyword:${videoId} `;
                                    if (seenTweetIds.has(canonicalId)) continue;
                                    seenTweetIds.add(canonicalId);

                                    const text = `${video.title || ''} \n\n${video.description || ''} `.trim();
                                    if (!applyIngestionGate({
                                        text,
                                        handle: video.channel_title || video.channel_id || '',
                                        keywordPhrase: rawKeyword,
                                        keywords,
                                        gateContext,
                                        platform: 'YT',
                                        postId: videoId,
                                    })) {
                                        console.log(`[KeywordFetch][YT] Skipping video ${videoId}: failed the relevance gate`);
                                        continue;
                                    }

                                    const thumbnail = video.thumbnails?.high?.url || video.thumbnails?.medium?.url || video.thumbnails?.default?.url || '';

                                    const post = {
                                        tweet_id: canonicalId,
                                        text,
                                        url: `https://www.youtube.com/watch?v=${videoId}`,
                                        created_at: video.publishedAt,
                                        author: { handle: video.channelId || 'youtube_channel', display_name: video.channelTitle || 'YouTube Channel', profile_image_url: '', is_verified: false, follower_count: 0 },
                                        media: thumbnail ? [{ type: 'photo', url: thumbnail, preview_url: thumbnail }] : [],
                                        engagement: { likes: video.statistics?.likeCount || 0, retweets: 0, replies: video.statistics?.commentCount || 0, views: video.statistics?.viewCount || 0, quotes: 0 }
                                    };
                                    const created = await createGrievanceFromPost(post, 'youtube', rawKeyword, null, kw.tenant_id, true); // trusted: already validated above
                                    if (created) count++;
                                }
                            } catch (err) {
                                console.error(`[KeywordFetch][YT] Error for "${variant}": ${err.message}`);
                            }
                        }
                        return count;
                    })()
                ]);

                // Sum results from all platforms
                for (const result of platformResults) {
                    if (result.status === 'fulfilled') totalNew += result.value;
                }
        };

        for (let i = 0; i < keywords.length; i += KEYWORD_CONCURRENCY) {
            const batch = keywords.slice(i, i + KEYWORD_CONCURRENCY);
            // allSettled: one keyword failing must not abandon the keywords after it.
            const results = await Promise.allSettled(batch.map((kw) => runKeyword(kw)));
            results.forEach((r, idx) => {
                if (r.status === 'rejected') {
                    console.error(`[KeywordFetch] Keyword "${(batch[idx].keyword || '').trim()}" failed: ${r.reason?.message || r.reason}`);
                }
            });
        }

        console.log(`[KeywordFetch] Complete: ${totalNew} new posts from ${keywordsSearched} keywords`);
        return { newGrievances: totalNew, keywordsSearched };
    } catch (error) {
        console.error(`[KeywordFetch] Error: ${error.message}`);
        throw error;
    }
};

module.exports = {
    fetchUserProfile,
    searchMentions,
    fetchAllGrievances,
    fetchGrievancesForSource,
    generateReportNumber,
    generatePDFReport,
    getGrievanceStats,
    analyzeGrievanceContent,
    preSaveAnalysisFields,
    extractAndSaveLocation,
    invalidateTenantLocationCache,
    retagTenantGrievances,
    // Exposed so other ingestion paths (e.g. RSS news) can reuse the SAME
    // tenant-scoped location config + matcher instead of duplicating the logic
    // or falling back to a static keyword list.
    buildTenantLocationConfig,
    lokSabhaForConstituency,
    detectConstituencyFromText,
    fetchKeywordGrievances,
    createGrievanceFromPost,
    textMatchesAnyKeyword,
    // Ingestion relevance gate (M1.11 / T5.2) — exported for the audit script
    // and the tenancy verifier, which both need to run it without ingesting.
    applyIngestionGate,
    resolveGateContext,
    INGESTION_GATE_MODE,
    getActiveKeywordsCached,
    __private: {
        indexLocationConfig,
        archiveMentionMediaForStorage,
        upsertXGrievancesForSource,
        catchUpStart,
        fetchTweetById,
        // The offline matcher, exposed for tests only. It takes a cfg object and
        // returns a verdict with no database and no network, so the tier order
        // (village > mandal > AC > keyword) can be pinned directly instead of
        // inferred from the shape of the source file.
        matchConstituencyInText
    }
};
