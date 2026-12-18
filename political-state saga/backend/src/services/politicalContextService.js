/**
 * politicalContextService
 * ─────────────────────────────────────────────────────────────────────
 * Stage 3 of the target-aware grievance pipeline.
 *
 * Pure-JS, deterministic, NO LLM call. Given a piece of social-media
 * text, this service produces a structured snapshot of which political
 * entities are mentioned, who the primary target is, and how the content
 * relates to the TENANT's configured politician (no hardcoded entity graph).
 *
 * The downstream `politicalSentimentService` injects this snapshot into
 * its LLM prompt so the model reasons about sentiment RELATIVE TO the tenant's
 * politician rather than performing generic positive/negative classification.
 *
 *   buildPoliticalContext(text, { taggedKeyword, authorHandle, platform })
 *     → {
 *         mentioned_entities: [{ key, canonical, alignment, ... }],
 *         primary_target,            // entity key with highest priority
 *         primary_target_alignment,  // 'ally' | 'opposition' | 'neutral' | null
 *         client_relevance,             // 0..1 (deterministic heuristic)
 *         mode,                      // 'about_client' | 'about_opposition'
 *                                    // | 'general_politics' | 'civic_grievance'
 *                                    // | 'irrelevant'
 *         has_target_mention,
 *         has_opposition_mention,
 *         has_ally_mention,
 *         language_hints: { has_telugu, has_hindi, has_devanagari, ... },
 *         summary,                   // human-readable one-liner for prompt
 *       }
 */

/* ─── language / script detection ──────────────────────────────────── */

// Signal layer (T4.5). Required lazily inside the functions would re-resolve on
// every post; at module scope it is resolved once and holds no tenant state \u2014
// every call takes the engine as an argument.
const { readSignals, segmentHashtags, segmentHandles } = require('./signals/signalLayer');
const { tokenOccurs } = require('../utils/lexiconMatch');
const { hasStateSignal, hasStateSignalSources } = require('../utils/stateSignal');

const TELUGU_RANGE   = /[\u0C00-\u0C7F]/;
const DEVANAGARI_RX  = /[\u0900-\u097F]/;
const TAMIL_RX       = /[\u0B80-\u0BFF]/;
const KANNADA_RX     = /[\u0C80-\u0CFF]/;
const URDU_ARABIC_RX = /[\u0600-\u06FF]/;

/**
 * Romanised Telugu ("Tenglish") is a large share of AP/Telangana posts; script detection
 * alone files it as English. High-frequency words only; short forms that collide with
 * English ("adi", "ela") are excluded. Ported from the JSP clone.
 */
const TELUGU_ROMAN_MARKERS = new Set([
    'ledu', 'ledhu', 'undi', 'unnadi', 'unnaru', 'avunu', 'kadu', 'kaadu',
    'prajalu', 'prabhutvam', 'rashtram', 'rashtra', 'nayakudu',
    'chala', 'chaala', 'enti', 'emiti', 'ekkada', 'eppudu', 'endukante', 'enduku',
    'kani', 'mariyu', 'kuda', 'koodaa', 'manam', 'meeru', 'vallu', 'vaallu',
    'bagundi', 'manchi', 'chedu', 'nijam', 'abaddam', 'garu',
    'cheyyali', 'chesaru', 'cheppadu', 'cheppindi', 'vachindi', 'ayyindi',
    'ivvali', 'teliyadu', 'telusu', 'thammudu',
    'mosam', 'antha', 'raavu', 'ravadu', 'kashtalu', 'kastalu', 'unte', 'ippudu', 'cheyaledu', 'cheyaledhu',
    'chesindi', 'chesindhi', 'matladaru', 'matladutunnaru', 'rythulaku', 'prajalaku',
    'ammalaku', 'yuvathaku', 'nirudyogulaku', 'emi', 'ledani', 'kakapothe', 'chestunnaru',
    'janasainikulu', 'janasainiku', 'veera', 'mahilalu', 'sainikulu', 'kootami', 'samsthalu',
]);
/** Hindi written in Roman script (Hinglish). */
const HINGLISH_MARKERS = new Set(['hai', 'hain', 'nahi', 'nahin', 'kya', 'kyun', 'kyon', 'aur', 'lekin', 'bhi', 'yeh', 'ye', 'woh', 'wo', 'hum', 'humara', 'hamara', 'aap', 'sarkar', 'kaha', 'kab', 'kuch', 'bahut', 'gaya', 'raha', 'karo', 'karna', 'chahiye', 'jai', 'bhaiyon', 'behno']);
const countMarkers = (tokens, markers) => tokens.reduce((n, t) => n + (markers.has(t) ? 1 : 0), 0);

const detectLanguageHints = (text) => {
    const latin = String(text).toLowerCase().split(/[^a-z]+/).filter(Boolean);
    const teRoman = countMarkers(latin, TELUGU_ROMAN_MARKERS);
    const hinglish = countMarkers(latin, HINGLISH_MARKERS);
    return {
        ...scriptHints(text),
        // Reported only on ≥2 marker hits, and more than the other romanised language.
        has_telugu_roman: teRoman >= 2 && teRoman >= hinglish,
        has_hinglish: hinglish >= 2 && hinglish > teRoman,
    };
};

const scriptHints = (text) => ({
    has_telugu:     TELUGU_RANGE.test(text),
    has_hindi:      DEVANAGARI_RX.test(text),
    has_devanagari: DEVANAGARI_RX.test(text),
    has_tamil:      TAMIL_RX.test(text),
    has_kannada:    KANNADA_RX.test(text),
    has_urdu:       URDU_ARABIC_RX.test(text),
    has_latin:      /[a-z]/i.test(text),
});

/* ─── civic-grievance lexicon (multilingual; ported from the JSP clone) ── */

/**
 * A civic-grievance signal is what lets a service-failure complaint with NO named
 * politician still be scored against the government. Shared terms live here; a
 * state's own scheme names and local issues live in data/civic/<state-slug>.json and
 * are merged per tenant (civicTermsFor). Latin terms match on word boundaries
 * (utils/lexiconMatch), so 'ration' no longer fires inside 'administration'.
 */
const CIVIC_GRIEVANCE_TOKENS = [
    // English — services
    'pothole', 'power cut', 'power outage', 'no current', 'electricity', 'water supply',
    'water tanker', 'water shortage', 'no water', 'drinking water', 'road repair', 'bad road',
    'street light', 'sanitation', 'garbage', 'drainage', 'sewage',
    'ration card', 'ration shop', 'ration', 'pension', 'school fee', 'hospital', 'ambulance',
    'farmer', 'crop loss', 'unemployment', 'salary not paid',
    'irrigation', 'flood', 'stray cattle', 'stray dog', 'noise pollution', 'drugs', 'narcotic',
    'fertiliser shortage', 'fertilizer shortage', 'paddy procurement', 'paddy not purchased',
    'token not issued', 'msp not paid', 'electricity bill', 'smart meter', 'teacher shortage', 'no teacher',
    'price hike',
    // Law and order — the JUDGEMENT phrases only, never bare 'crime' or 'murder':
    // a routine crime report is news, not a complaint about the government.
    'law and order', 'law & order', 'lawlessness', 'no fear of law', 'crime capital',
    // Central schemes
    'pm awas', 'pradhan mantri awas', 'ayushman', 'jal jeevan mission', 'mgnrega', 'manrega',
    'crop insurance', 'pm kisan', 'grain purchase',
    // Romanised Telugu — how most of this is actually typed
    'current ledu', 'neeru ledu', 'water ledu', 'road bagaledu', 'rastha bagaledu', 'roads bagaledu',
    'pension raledu', 'ration raledu', 'jeetham raledu', 'panta nashtam', 'udyogam ledu',
    'dabbulu raledu', 'dabbu raledu', 'gunthalu', 'gunta roads',
    // Telugu script — bare nouns are the stable part of an inflected complaint
    'కరెంట్', 'కరెంటు', 'విద్యుత్', 'నీళ్లు', 'నీరు', 'తాగునీరు', 'రోడ్డు', 'రోడ్లు', 'గుంత', 'గుంతలు',
    'డ్రైనేజీ', 'మురికి', 'ఆస్పత్రి', 'ఆసుపత్రి', 'పాఠశాల', 'పెన్షన్', 'పింఛన్', 'పించన్', 'రేషన్',
    'ఉద్యోగం', 'పంట', 'భూమి', 'రైతు', 'వీధి దీపం', 'వీధి లైట్',
    'కరెంటు లేదు', 'నీరు లేదు', 'రోడ్డు బాగాలేదు', 'మురికినీరు', 'చెత్త',
    'పింఛన్ రాలేదు', 'పించన్ రాలేదు', 'రేషన్ కార్డు', 'మందులు లేవు', 'అంబులెన్స్',
    'పంట నష్టం', 'నిరుద్యోగం', 'జీతం రాలేదు', 'యూరియా', 'ఎరువులు', 'ధాన్యం కొనుగోలు',
    'ఇసుక', 'మద్యం', 'విద్యుత్ ఛార్జీలు', 'కరెంటు ఛార్జీలు', 'ధరల పెరుగుదల', 'శాంతిభద్రతలు', 'డబ్బులు రాలేదు',
    // Hindi (Devanagari)
    'बिजली', 'पानी', 'सड़क', 'खराब सड़क', 'सड़क खराब', 'गड्ढा', 'गड्ढे', 'राशन', 'पेंशन', 'किसान',
    'अस्पताल', 'स्कूल फीस', 'सीवर', 'बेरोजगारी', 'कानून व्यवस्था',
];

/**
 * A road / rail accident report mentions roads and hospitals, but it is news, not a
 * service-failure complaint — unless the post blames the administration.
 */
const ACCIDENT_RX = /accident|mishap|collision|\bcrash|हादसा|हादसे|दुर्घटना|अपघात|टक्कर|ప్రమాదం/i;
const ADMIN_BLAME_RX = /negligen|administration|government|govt|sarkar|prabhutvam|pothole|compensation|నిర్లక్ష్యం|ప్రభుత్వం|పాలన|గుంత|పరిహారం|लापरवाही|प्रशासन|सरकार|गड्ढ|खड्ड|जर्जर|बदहाल|मुआवज/i;

/** Tributes, condolences, anniversaries: praise there is courtesy, not a political position. */
const CEREMONIAL_RX = /(నివాళులు|నివాళి|జయంతి|వర్ధంతి|సంతాపం|అమరవీరులకు|మరణం|श्रद्धांजलि|श्रद्धा सुमन|जयंती|पुण्यतिथि|पुण्य तिथि|बलिदान दिवस|शहादत दिवस|शोक संवेदना|निधन|tribute|condolence|birth anniversary|death anniversary|jayanti|punyatithi|homage|rest in peace|\brip\b|birthday|\bhbd|\bb'?day\b|wedding anniversary|marriage anniversary|పుట్టినరోజు|పుట్టిన రోజు|జన్మదిన|जन्मदिन|ಹುಟ್ಟುಹಬ್ಬ|ಜನ್ಮದಿನ)/i;

/** "the STATE government" is the tenant's own; a bare "this government" may be another state's. */
const STATE_GOV_RX = /\bstate\s+(?:government|govt|sarkar)|రాష్ట్ర\s*ప్రభుత్వ|राज्य\s*सरकार|प्रदेश\s*सरकार|ರಾಜ್ಯ\s*ಸರ್ಕಾರ/i;

const slugOf = (s) => String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** data/civic/<state-slug>.json terms, read once per state. */
const stateTermsCache = new Map();
const stateCivicTerms = (stateName) => {
    const slug = slugOf(stateName);
    if (!slug) return [];
    if (!stateTermsCache.has(slug)) {
        let terms = [];
        try {
            const file = require('path').join(__dirname, '..', 'data', 'civic', `${slug}.json`);
            if (require('fs').existsSync(file)) terms = (JSON.parse(require('fs').readFileSync(file, 'utf8')).terms || []).map((t) => String(t).toLowerCase());
        } catch (err) {
            console.warn(`[politicalContext] civic terms for ${slug} unreadable: ${err.message}`);
        }
        stateTermsCache.set(slug, terms);
    }
    return stateTermsCache.get(slug);
};

const containsCivicSignal = (lowerText, extraTerms = []) => {
    if (ACCIDENT_RX.test(lowerText) && !ADMIN_BLAME_RX.test(lowerText)) return false;
    return CIVIC_GRIEVANCE_TOKENS.some((t) => tokenOccurs(lowerText, t))
        || extraTerms.some((t) => tokenOccurs(lowerText, t));
};

/** The client-run department a post is about ({ minister, department }), or null. */
const findClientDepartment = (engine, lowerText) => {
    for (const d of (engine && engine.clientDepartments) || []) {
        if (d.tokens.some((t) => tokenOccurs(lowerText, t))) return { minister: d.minister, department: d.department };
    }
    return null;
};

/* ─── civic APPEAL (the speech act, not the topic) ─────────────────── */

/**
 * A civic TOPIC word is not a civic COMPLAINT, and conflating the two inverts verdicts.
 *
 * "BJP has done nothing for farmers" contains the civic token 'farmer', but it is an attack
 * on a party, not a citizen asking for help. Classifying it as `civic_grievance` sends it to
 * stanceEngine's civicVerdict, which blames whoever holds office - so for an OUT-of-power
 * client the post scores pro_client when it is plainly anti_client. The output stays
 * well-formed; it is just backwards.
 *
 * This was latent in the clone: its client governed, so civicVerdict returned anti_client and
 * the two readings happened to agree. Only an opposition-bench client separates them, and
 * both live state tenants are on the opposition benches.
 *
 * So a civic grievance now needs the ASK, not just the subject.
 */
const CIVIC_APPEAL_TOKENS = [
    // English
    'please', 'kindly', 'request', 'help us', 'help me', 'do something',
    'take action', 'we appeal', 'appeal to', 'look into', 'resolve this',
    'no one is listening', 'nobody is listening', 'when will', 'how long',
    'suffering for', 'since many days', 'since days', 'urgent',
    // Telugu
    'దయచేసి', 'సహాయం', 'విన్నపం', 'అర్జీ', 'చూడండి', 'పరిష్కరించండి',
    'కావాలి', 'ఎప్పుడు', 'ఇబ్బంది',
    // Hindi
    'कृपया', 'मदद', 'निवेदन', 'ध्यान दें', 'कब तक', 'समाधान',
    'परेशान', 'जल्दी',
];

const containsAppealSignal = (lowerText) =>
    CIVIC_APPEAL_TOKENS.some((t) => lowerText.includes(t.toLowerCase()));

/* ─── public API ───────────────────────────────────────────────────── */

// ── Tenant-driven relevance (generic, no hardcoded entity graph) ──
// When a tenant political profile is supplied we compute relevance/mode against
// the tenant's OWN politician + party aliases, so the pipeline works for any
// cloned tenant. When no profile is given it returns a neutral, generic context.
const buildTenantPoliticalContext = (raw, lower, opts) => {
    const tc = opts.tenantContext || {};
    const norm = (s) => String(s || '').toLowerCase().trim();
    const politicianTerms = [tc.politician_name, ...(tc.politician_aliases || [])].map(norm).filter(Boolean);
    const partyTerms = [tc.party_name, ...(tc.party_aliases || [])].map(norm).filter(Boolean);
    const oppositionTerms = (tc.opposition || []).map(norm).filter(Boolean);
    const tagged = norm(opts.taggedKeyword);

    const mentionsAny = (terms) => terms.some((t) => t && (lower.includes(t) || tagged.includes(t)));
    const hasPolitician = mentionsAny(politicianTerms);
    const hasParty = mentionsAny(partyTerms);
    const hasOpposition = mentionsAny(oppositionTerms);
    const hasCivic = containsCivicSignal(lower);

    let relevance = 0.1;
    if (hasPolitician) relevance = 1.0;
    else if (hasParty && hasOpposition) relevance = 0.8;
    else if (hasParty) relevance = 0.6;
    else if (hasOpposition) relevance = 0.5;
    else if (hasCivic) relevance = 0.4;

    /**
     * civic_grievance requires the ASK, not merely a civic topic word - see
     * CIVIC_APPEAL_TOKENS. Naming a politician next to the word 'farmer' is usually an
     * attack, and routing an attack through civicVerdict inverts it.
     */
    const hasAppeal = containsAppealSignal(lower);
    const named = hasPolitician || hasParty || hasOpposition;

    let mode = 'irrelevant';
    if (hasCivic && (!named || hasAppeal)) mode = 'civic_grievance';
    else if (hasPolitician || hasParty) mode = 'about_client';
    else if (hasOpposition) mode = 'about_opposition';
    else if (relevance >= 0.2) mode = 'general_politics';

    const mentioned = [];
    if (hasPolitician) mentioned.push({ key: 'client', canonical: tc.politician_name, alignment: 'ally', party: tc.party_name || null });
    if (hasParty) mentioned.push({ key: 'party', canonical: tc.party_name, alignment: 'ally', party: tc.party_name || null });
    if (hasOpposition) mentioned.push({ key: 'opposition', canonical: 'Opposition', alignment: 'opposition', party: null });

    const summaryParts = [];
    if (hasPolitician) summaryParts.push(`mentions ${tc.politician_name} directly`);
    if (hasParty && !hasPolitician) summaryParts.push(`mentions party (${tc.party_name})`);
    if (hasOpposition) summaryParts.push('mentions opposition');
    if (hasCivic) summaryParts.push('contains civic grievance signal');
    if (!summaryParts.length) summaryParts.push('no clear political target detected');

    return {
        mentioned_entities: mentioned,
        primary_target: hasPolitician ? 'client' : (hasParty ? 'party' : (hasOpposition ? 'opposition' : null)),
        primary_target_canonical: hasPolitician ? tc.politician_name : (hasParty ? tc.party_name : (hasOpposition ? 'Opposition' : null)),
        primary_target_alignment: hasPolitician || hasParty ? 'ally' : (hasOpposition ? 'opposition' : null),
        has_target_mention: hasPolitician,
        has_ally_mention: hasParty,
        has_opposition_mention: hasOpposition,
        has_civic_signal: hasCivic,
        client_relevance: relevance,
        mode,
        language_hints: detectLanguageHints(raw),
        tagged_keyword: opts.taggedKeyword || null,
        author_handle: opts.authorHandle || null,
        platform: opts.platform || null,
        summary: summaryParts.join('; '),
        tenant_profile: true,
        roster_backed: false,
    };
};

/* ─── roster-backed context (preferred) ───────────────────────────── */

/**
 * Stage 3 against the tenant's REAL roster.
 *
 * WHY THIS EXISTS
 * ───────────────
 * `buildTenantPoliticalContext` above knows exactly three entities - 'client', 'party' and
 * 'opposition' - synthesised from three alias arrays on political_config. When those arrays
 * are empty (which is their default, and the state both live state tenants shipped in) it
 * matches nothing at all, so every post lands in 'irrelevant' or a bare 'civic_grievance'
 * and the whole target-aware pipeline downstream has nothing to reason about.
 *
 * This path uses the per-tenant roster engine instead, which gives Stage 3 four things the
 * alias-array version structurally cannot have:
 *
 *   1. REAL entity keys and canonicals, so `mentioned_entities` feeds entityResolver's
 *      pre-scan path (its highest-confidence route) instead of the string 'client'.
 *   2. Per-entity alignment, so an ally and an opposition leader named in the same post are
 *      told apart rather than collapsed into two booleans.
 *   3. Priority, so `primary_target` is the most senior actor named, not whichever boolean
 *      was checked first.
 *   4. author_alignment / author_party from the handle index. stanceEngine's author-is-target
 *      corrections read exactly those two fields and can never fire without them, so a post
 *      BY a politician was previously indistinguishable from a post ABOUT them.
 *
 * The mode vocabulary is deliberately UNCHANGED - stanceEngine branches on 'civic_grievance'
 * and 'irrelevant', and politicalSentimentService's consistency enforcer on 'about_client'.
 * This returns a superset of the legacy shape so either path can feed the same prompt.
 */
const buildRosterPoliticalContext = (engine, raw, lower, opts) => {
    const tagged = String(opts.taggedKeyword || '');

    /**
     * An alias can appear in the post body or in the keyword that captured the post. Both
     * are searched; `matched_via` records which, because a tagged-keyword-only match is
     * weaker evidence than the text naming someone.
     */
    const collected = new Map();
    const absorb = (matches, source) => {
        for (const m of matches || []) {
            for (const key of (m.entityKeys || [])) {
                const ent = engine.entities[key];
                if (!ent) continue;
                const prev = collected.get(key);
                if (prev) {
                    // An unambiguous hit anywhere beats an ambiguous one.
                    if (!m.ambiguous) prev.ambiguous = false;
                    continue;
                }
                collected.set(key, {
                    key: ent.key,
                    canonical: ent.canonical,
                    alignment: ent.alignment,
                    party: ent.party || null,
                    type: ent.type,
                    priority: Number(ent.priority) || 0,
                    is_primary_target: !!ent.is_primary_target,
                    matched_via: source,
                    ambiguous: !!m.ambiguous,
                });
            }
        }
    };
    absorb(engine.aliasMatches(raw), 'text');
    if (tagged) absorb(engine.aliasMatches(tagged), 'tagged_keyword');

    /**
     * Compound hashtags, split and re-scanned (tracker T4.5).
     *
     * The plain scan above misses a SHORT alias glued to the end of a word: in
     * `#KarnatakaRejectsBJP` the "bjp" has no word boundary before it, and short
     * aliases require one so that "inc" does not match "including". Splitting on
     * case transitions restores the boundary and the existing rule then works.
     *
     * Recorded as `hashtag`, not `text`, because it IS weaker evidence — a tag is
     * cheap to attach and is often used in rebuttal or sarcasm. The source is on
     * the record so a reviewer can see why an entity was counted.
     */
    const segmented = segmentHashtags(raw);
    if (segmented) absorb(engine.aliasMatches(segmented), 'hashtag');

    /**
     * And the same for @handles.
     *
     * `@BJP4India` names the client's own party, but the alias is glued to a
     * digit and short aliases need a word boundary, so the plain scan above
     * misses it entirely. On the first real re-analysis run this put
     * `mode=irrelevant relevance=0.10` on post after post that was openly about
     * the client's party, and Stage 5 then reported "no actors/subjects" —
     * correctly, because Stage 3 had handed it nothing.
     *
     * Kept as a SEPARATE source from 'hashtag' so the provenance of a mention
     * stays legible on the review screen: an entity found only inside a handle
     * is weaker evidence than one written out in the text.
     */
    const segmentedHandles = segmentHandles(raw);
    if (segmentedHandles) absorb(engine.aliasMatches(segmentedHandles), 'handle');

    // Most senior first: priority is what decides which actor a multi-actor post is about.
    const mentioned = [...collected.values()].sort((a, b) => b.priority - a.priority);

    const allies = mentioned.filter((e) => e.alignment === 'ally');
    const opposition = mentioned.filter((e) => e.alignment === 'opposition');
    const targetHit = mentioned.find((e) => engine.isTarget(e.key)) || null;

    // A complaint about a client-run department is civic even when it names no service word.
    const clientDepartment = findClientDepartment(engine, lower);
    const hasCivic = containsCivicSignal(lower, stateCivicTerms(engine.stateName)) || !!clientDepartment;
    const hasAppeal = containsAppealSignal(lower);
    const ceremonial = CEREMONIAL_RX.test(raw);

    /**
     * Search for a government reference, do not anchor-test the whole post against the
     * resolver's candidate regex. An earlier version of this called
     * `engine.genericGovernmentRx.test(raw)`, which is anchored ^…$ — so it was false for
     * every real sentence and this signal was dead on arrival.
     */
    const govMention = engine.findGovernmentMention
      ? engine.findGovernmentMention(raw)
      : null;
    const genericGov = !!govMention;

    // A post BY a politician is not a post ABOUT them.
    const authorEntity = opts.authorHandle ? engine.entityForHandle(opts.authorHandle) : null;

    /**
     * Is the post about this tenant's state at all? false ⇒ it can only be `unrelated`
     * (a Telangana or national post fetched by a generic keyword). null when the tenant has
     * nothing to test against — unknown, never "off-state". A post BY a state-level rostered
     * account counts. Writing in the state's language does NOT (Telangana shares Telugu).
     */
    const stateSources = hasStateSignalSources(engine, opts.locationConfig || null);
    const hasStateContext = !stateSources ? null
        : (hasStateSignal(`${raw} ${tagged}`, { engine, locationConfig: opts.locationConfig || null, entities: mentioned })
            || STATE_GOV_RX.test(`${raw} ${tagged}`)
            || !!(authorEntity && authorEntity.scope !== 'national'));

    let relevance = 0.1;
    if (targetHit) relevance = 1.0;
    else if (allies.length && opposition.length) relevance = 0.85;
    else if (allies.length) relevance = 0.7;
    else if (opposition.length) relevance = 0.5;
    else if (genericGov) relevance = 0.45;
    else if (hasCivic) relevance = 0.4;

    /**
     * civic_grievance only when the post actually ASKS for something, or when it names no
     * roster entity at all (a plain citizen complaint). A civic topic word beside a party
     * name is an attack, and civicVerdict would invert it. See CIVIC_APPEAL_TOKENS.
     */
    let mode = 'irrelevant';
    if (hasCivic && (!mentioned.length || hasAppeal)) {
        mode = 'civic_grievance';
    } else if (targetHit || allies.length) {
        mode = 'about_client';
    } else if (opposition.length) {
        mode = 'about_opposition';
    } else if (genericGov || mentioned.length) {
        mode = 'general_politics';
    }

    /**
     * A MONITORED TARGET outranks raw priority. The clone never had to choose: its client was
     * the Chief Minister, so the client always held the top rung anyway. Here the client sits
     * at 95 and the opposition CM at 100, so pure priority would report a post naming both as
     * being about the rival - and would disagree with `mode`, which the prompt prints on the
     * same line.
     */
    const primary = targetHit || mentioned[0] || null;

    const summaryParts = [];
    if (targetHit) summaryParts.push(`names ${targetHit.canonical} (a monitored target)`);
    if (allies.length) summaryParts.push(`${allies.length} ally mention(s)`);
    if (opposition.length) summaryParts.push(`${opposition.length} opposition mention(s)`);
    if (genericGov) summaryParts.push('refers to the government generically');
    if (hasCivic) summaryParts.push('contains civic grievance signal');
    if (authorEntity) summaryParts.push(`authored by ${authorEntity.canonical} (${authorEntity.alignment})`);
    if (!summaryParts.length) summaryParts.push('no roster entity detected');

    return {
        mentioned_entities: mentioned,
        primary_target: primary ? primary.key : null,
        primary_target_canonical: primary ? primary.canonical : null,
        primary_target_alignment: primary ? primary.alignment : null,

        /**
         * `has_target_mention` means "a monitored target was named". The prompt builder
         * and the heuristic fallback both read it, so the key stays stable even though
         * the monitored target differs per tenant.
         */
        has_target_mention: !!targetHit,
        has_ally_mention: allies.length > 0,
        has_opposition_mention: opposition.length > 0,
        has_civic_signal: hasCivic,
        has_civic_appeal: hasAppeal,
        has_generic_government: genericGov,
        // { minister, department } when the post is about a department the client runs.
        client_department: clientDepartment,
        ceremonial,
        has_state_signal: hasStateContext,
        // The phrase that matched, so the caller can hand it to the resolver as a candidate.
        generic_government_match: govMention,

        client_relevance: relevance,
        mode,

        /**
         * The tenant's own signals (tracker T4.5): campaign hashtags with the
         * direction they carry, the policy themes the post touches, and the
         * grievances those roll up into.
         *
         * ADVISORY. These go into the prompt and onto the review screen; they
         * never decide a stance. A tag is cheap to attach and is routinely used
         * in rebuttal — "they call it #DoubleEngineSarkara while the roads
         * flood" carries that government's own slogan while attacking it. A
         * layer that let the tag win would score that post backwards, and do it
         * confidently. The matrix keeps deciding from the tone of the text.
         */
        signals: readSignals(raw, {
            engine,
            entities: mentioned,
            source: opts.source || opts.sourceName || '',
        }),

        // Read by stanceEngine's author corrections. Null when the author is not rostered,
        // which is what keeps those corrections from firing on a stranger's post.
        author_handle: opts.authorHandle || null,
        author_entity: authorEntity ? authorEntity.key : null,
        author_alignment: authorEntity ? authorEntity.alignment : null,
        author_party: authorEntity ? (authorEntity.party || null) : null,

        language_hints: detectLanguageHints(raw),
        tagged_keyword: opts.taggedKeyword || null,
        platform: opts.platform || null,
        summary: summaryParts.join('; '),

        tenant_profile: true,
        roster_backed: true,
        roster_entities: (engine.stats && engine.stats.entities) || 0,
    };
};

/**
 * Stage 3 entry point.
 *
 * Uses the roster engine when the caller supplies one that actually has entities in it, and
 * otherwise falls back to the alias-array context. The fallback is not dead code: a tenant
 * mid-onboarding has no roster yet, and silently scoring its posts against an empty roster
 * would be worse than the coarse legacy read.
 */
const buildPoliticalContext = (text, opts = {}) => {
    const raw = String(text || '');
    const lower = raw.toLowerCase();

    const engine = opts.engine || null;
    if (engine && engine.stats && engine.stats.entities > 0) {
        return buildRosterPoliticalContext(engine, raw, lower, opts);
    }
    return buildTenantPoliticalContext(raw, lower, opts);
};

module.exports = {
    buildPoliticalContext,
    buildRosterPoliticalContext,
    // exposed for unit tests
    detectLanguageHints,
    containsCivicSignal,
    containsAppealSignal,
};
