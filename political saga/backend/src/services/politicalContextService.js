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
 *         has_bsk_mention,
 *         has_opposition_mention,
 *         has_ally_mention,
 *         language_hints: { has_telugu, has_hindi, has_devanagari, ... },
 *         summary,                   // human-readable one-liner for prompt
 *       }
 */

/* ─── language / script detection ──────────────────────────────────── */

const TELUGU_RANGE   = /[\u0C00-\u0C7F]/;
const DEVANAGARI_RX  = /[\u0900-\u097F]/;
const TAMIL_RX       = /[\u0B80-\u0BFF]/;
const KANNADA_RX     = /[\u0C80-\u0CFF]/;
const URDU_ARABIC_RX = /[\u0600-\u06FF]/;

const detectLanguageHints = (text) => ({
    has_telugu:     TELUGU_RANGE.test(text),
    has_hindi:      DEVANAGARI_RX.test(text),
    has_devanagari: DEVANAGARI_RX.test(text),
    has_tamil:      TAMIL_RX.test(text),
    has_kannada:    KANNADA_RX.test(text),
    has_urdu:       URDU_ARABIC_RX.test(text),
    has_latin:      /[a-z]/i.test(text),
});

/* ─── lightweight civic-grievance lexicon (multilingual) ──────────── */

const CIVIC_GRIEVANCE_TOKENS = [
    // English
    'pothole', 'power cut', 'electricity', 'water supply', 'road repair',
    'street light', 'sanitation', 'garbage', 'drainage', 'sewage',
    'ration', 'pension', 'school fee', 'hospital', 'ambulance',
    'farmer', 'crop loss', 'unemployment', 'salary not paid',
    // Telugu
    'కరెంట్', 'నీళ్లు', 'నీరు', 'రోడ్డు', 'గుంత', 'డ్రైనేజీ',
    'రేషన్', 'పెన్షన్', 'పంట', 'రైతు', 'ఆస్పత్రి', 'పాఠశాల',
    'వీధి దీపం', 'ఉద్యోగం',
    // Hindi
    'बिजली', 'पानी', 'सड़क', 'गड्ढा', 'राशन', 'पेंशन', 'किसान',
    'अस्पताल', 'स्कूल फीस', 'सीवर',
];

const containsCivicSignal = (lowerText) =>
    CIVIC_GRIEVANCE_TOKENS.some((t) => lowerText.includes(t.toLowerCase()));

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

    let mode = 'irrelevant';
    if (hasPolitician && hasCivic) mode = 'civic_grievance';
    else if (hasPolitician || hasParty) mode = 'about_client';
    else if (hasOpposition) mode = 'about_opposition';
    else if (hasCivic) mode = 'civic_grievance';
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
        has_bsk_mention: hasPolitician,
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
    };
};

// ALWAYS tenant-scoped: relevance/mode/target are computed from the tenant's own
// politician + party + opposition aliases. There is NO hardcoded entity graph.
const buildPoliticalContext = (text, opts = {}) => {
    const raw = String(text || '');
    const lower = raw.toLowerCase();
    return buildTenantPoliticalContext(raw, lower, opts);
};

module.exports = {
    buildPoliticalContext,
    // exposed for unit tests
    detectLanguageHints,
    containsCivicSignal,
};
