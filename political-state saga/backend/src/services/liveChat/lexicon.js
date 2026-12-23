/**
 * liveChat/lexicon.js — the always-on analysis layer for YouTube live chat.
 *
 * Two jobs, one tokenisation pass:
 *   lexiconSentiment()  generic tone (positive/neutral/negative)
 *   isChatRelevant()    is this message political at all — the NOISE FILTER
 *
 * Runs on EVERY message. Live chat bursts to hundreds of messages per 10-second
 * chunk, so this path is synchronous and allocation-cheap. The LLM (when enabled
 * at all) only ever sees messages this layer already marked political.
 *
 * ── Ported from the Karnataka clone: mechanism kept, vocabulary replaced ──────
 * The clone's GATING LOGIC is carefully reasoned and language-agnostic — a soft
 * signal never fires alone, it needs a second INDEPENDENT one — so it is ported
 * as-is, comments included. Its VOCABULARY was Kannada and Chhattisgarhi/Hindi,
 * which is simply wrong for Andhra Pradesh and Telangana tenants, so every list
 * below is re-authored as English + Telugu (script and romanised) + Hindi.
 *
 * Hardcoded lists, not per-tenant config, deliberately: this follows the house
 * pattern already set by politicalContextService's CIVIC_GRIEVANCE_TOKENS and
 * CIVIC_APPEAL_TOKENS, which are in-code English/Telugu/Hindi lists. Tenant-
 * SPECIFIC content — who the politicians are, which party is the client — comes
 * from the roster via ctx, never from here. This file holds only the shared
 * civic/political vocabulary of the region, which is the same for both tenants.
 *
 * ── Why not utils/lexiconMatch.js ─────────────────────────────────────────────
 * That matcher is inflection-aware (road/roads) but compiles and runs a regex per
 * token per call, which is the right trade for a few hundred posts a cycle and
 * the wrong one for a chat firehose. This keeps the clone's tokenise-once +
 * Set-lookup matcher instead, and lists inflected ASCII forms explicitly. Indic
 * entries are substring matches, so they are stems — and must be long enough not
 * to hide inside an unrelated word.
 */

/* ─────────────────────────── sentiment vocabulary ─────────────────────────── */

const NEGATIVE_TERMS = [
    // English
    'worst', 'fail', 'failed', 'failure', 'corrupt', 'corruption', 'cheat', 'cheater', 'fraud',
    'liar', 'lies', 'fake', 'scam', 'shame', 'shameful', 'useless', 'waste', 'anti', 'against',
    'protest', 'resign', 'arrest', 'jail', 'criminal', 'looting', 'loot', 'betray', 'traitor',
    'nonsense', 'stupid', 'idiot', 'pathetic', 'disgusting', 'hate', 'worse', 'bad', 'poor',
    'unemployment', 'problem', 'issue', 'complaint', 'injustice', 'bogus', 'drama',
    // English political invective — ASCII words are matched as whole tokens, so
    // inflected forms are listed explicitly.
    'corrupted', 'scams', 'fraudster', 'liars', 'thief', 'thieves', 'shameless', 'betrayed',
    'betrayal', 'turncoat', 'turncoats', 'defector', 'defectors', 'sellout', 'nepotism',
    'goonda', 'goondagiri', 'dictator', 'dictatorship', 'incompetent', 'kickback', 'bribe',
    'looted', 'looters', 'hafta', 'commission',
    'horse trading', 'land grab', 'land mafia', 'sand mafia', 'liquor mafia', 'paper leak',
    // Romanised Telugu (Tenglish) invective — most AP/Telangana chat is written
    // this way, and none of it matches either the English or the Telugu list.
    'avineeti', 'avineethi', 'avinithi', 'nirlakshyam',
    'donga', 'dongalu', 'dongatanam', 'mosam', 'mosagadu', 'abaddham', 'abaddalu',
    'kumbhakonam', 'lancham', 'dopidi', 'droham', 'nammakadroham', 'vanchana',
    'sigguleni', 'siggu', 'anyayam', 'rajinama', 'panikirani', 'nirankusa',
    'bhrashta', 'bhrashtachara', 'dhikkaram',
    // Telugu script — stems, matched as substrings ('అవినీతి' covers అవినీతిపరుడు).
    'అవినీతి', 'దొంగ', 'దొంగతనం', 'మోసం', 'అబద్ధం', 'కుంభకోణం', 'లంచం', 'దోపిడీ',
    'ద్రోహం', 'వంచన', 'సిగ్గు', 'అన్యాయం', 'రాజీనామా', 'విఫల', 'పనికిరాని',
    'గూండా', 'నిరంకుశ', 'ధిక్కార', 'కమిషన్', 'నిర్లక్ష్యం',
    // Hinglish / romanised Hindi
    'chor', 'chori', 'bhrashtachar', 'ghotala', 'ghotale', 'jhootha', 'dhokha', 'dhokebaaz',
    'loota', 'lootere', 'nikamma', 'besharam', 'murdabad', 'dalal', 'gaddar', 'tanashah',
    // Devanagari (Hindi) — stems, so 'भ्रष्ट' covers भ्रष्टाचार and भ्रष्टाचारी.
    'भ्रष्ट', 'घोटाल', 'चोर', 'रिश्वत', 'घूस', 'झूठ', 'धोखा', 'धोखेबाज',
    'लुटेर', 'लूट', 'इस्तीफ', 'धिक्कार', 'शर्मनाक', 'बेशर्म', 'निकम्म', 'नाकाम',
    'नालायक', 'गद्दार', 'विश्वासघात', 'तानाशाह', 'मुर्दाबाद',
];

const POSITIVE_TERMS = [
    // English
    'great', 'good', 'best', 'super', 'excellent', 'awesome', 'thanks', 'thank', 'love',
    'support', 'win', 'winner', 'victory', 'congrats', 'congratulations', 'proud', 'welcome',
    'development', 'progress', 'growth', 'jai', 'salute', 'respect', 'hero', 'leader',
    'wonderful', 'fantastic', 'nice', 'happy', 'blessed', 'strong',
    'well done', 'thank you',
    // Romanised Telugu
    'bagundi', 'chala bagundi', 'adbhutam', 'abhinandanalu', 'dhanyavadalu', 'dhanyavadamulu',
    'abhivruddhi', 'garvam', 'maddatu', 'manchi', 'vijayam', 'subhakankshalu',
    'baagundi', 'jai telangana', 'jai andhra', 'super anna', 'super sir',
    // Telugu script
    'అభినందనలు', 'ధన్యవాదాలు', 'అద్భుతం', 'అభివృద్ధి', 'గర్వం', 'మద్దతు', 'మంచి',
    'విజయం', 'శుభాకాంక్షలు', 'బాగుంది', 'జై', 'ప్రగతి',
    // Hinglish / romanised Hindi
    'badhiya', 'shandar', 'zabardast', 'dhanyawad', 'badhai', 'abhinandan', 'vikas', 'sushasan',
    // Devanagari (Hindi)
    'अभिनंदन', 'धन्यवाद', 'आभार', 'बधाई', 'शुभकामना', 'बढ़िया', 'शानदार', 'जबरदस्त', 'उत्तम',
    'सराहनीय', 'विकास', 'सुशासन', 'गर्व', 'समर्थन',
];

/* ─────────────────────────── relevance vocabulary ─────────────────────────── */

/**
 * Governance vocabulary — unconditionally political, needs no named entity.
 * This is what catches "prabhutvam em chestundi" (what is the government doing).
 *
 * Qualified phrases only where the bare word has a dominant everyday sense:
 * 'policy', 'budget', 'official', 'reservation' and 'quota' live in
 * ENTITY_QUALIFIED_TOPIC_TERMS instead ("refund policy", "trip budget").
 */
const POLITICAL_CONTEXT_TERMS = [
    // English institutions
    'government', 'govt', 'minister', 'mla', 'mlas', 'mp', 'parliament', 'assembly',
    'cabinet', 'election', 'elections', 'voting', 'corruption', 'resign',
    'resignation', 'arrest', 'arrested', 'protest', 'protested', 'protesting',
    'bandh', 'strike', 'alliance', 'manifesto', 'gst', 'panchayat', 'sarpanch',
    'government policy', 'state budget', 'union budget', 'central budget',
    'government official', 'caste reservation', 'reservation policy',
    'chief minister', 'state government', 'central government',
    'political party', 'ruling party', 'opposition party', 'party president',
    'opposition leader', 'lok sabha', 'rajya sabha', 'vidhan sabha',
    'zilla parishad', 'mandal parishad', 'municipal corporation', 'gram panchayat',
    'government scheme', 'welfare scheme',
    // Romanised Telugu institution vocabulary
    'prabhutvam', 'prabhutvaniki', 'mukhyamantri', 'mantri', 'mantrulu', 'emmelye',
    'ennikalu', 'ennika', 'otu', 'shasanasabha', 'pratipaksha', 'adhikara party',
    'neta', 'netalu', 'pathakam', 'hami', 'hamilu', 'sarkar', 'sarkaru', 'rajakeeya', 'rajakiya',
    // Telugu script governance vocabulary, as stems
    'ప్రభుత్వ', 'ముఖ్యమంత్రి', 'మంత్రి', 'ఎమ్మెల్యే', 'ఎంపీ', 'అసెంబ్లీ', 'శాసనసభ',
    'ఎన్నిక', 'ఓటు', 'ప్రతిపక్ష', 'అధికార పార్టీ', 'పంచాయతీ', 'సర్పంచ్',
    'పథకం', 'హామీ', 'సంక్షేమ', 'రాజకీయ',
    // Near-unconditionally political Andhra Pradesh / Telangana issues
    'amaravati', 'polavaram', 'kaleshwaram', 'dharani', 'rythu bandhu', 'rythu bharosa',
    'aasara pension', 'asara pension', 'aarogyasri', 'arogyasri', 'fee reimbursement',
    'job calendar', 'group 1', 'group 2', 'tspsc', 'appsc', 'mega dsc',
    'liquor scam', 'phone tapping', 'formula e', 'kaleshwaram barrage',
    'special category status', 'capital shifting', 'land titling act',
    'అమరావతి', 'పోలవరం', 'కాళేశ్వరం', 'ధరణి', 'రైతు బంధు', 'రైతు భరోసా',
    'ఆసరా పెన్షన్', 'ఆరోగ్యశ్రీ', 'ఫీజు రీయింబర్స్‌మెంట్', 'ఉద్యోగ క్యాలెండర్',
    // Romanised + Devanagari Hindi institution vocabulary
    'mantri', 'mukhyamantri', 'vidhayak', 'sansad', 'chunav',
    'सरकार', 'मुख्यमंत्री', 'मंत्री', 'विधायक', 'सांसद', 'चुनाव', 'विधानसभा',
    'भ्रष्टाचार', 'पंचायत', 'इस्तीफा',
];

/**
 * Softer "topic" words — public-policy subject matter too generic to be
 * unconditionally political alone (see isChatRelevant for the required second
 * signal). Anything already in politicalContextService's CIVIC_GRIEVANCE_TOKENS
 * (water, power, roads, pension, …) is left out — those already drive
 * ctx.has_civic_signal, and listing them twice would collapse "topic + civic
 * confirmation" into "topic alone".
 */
const POLITICAL_TOPIC_TERMS = [
    // English
    'price', 'prices', 'tax', 'taxes', 'job', 'jobs', 'employment', 'unemployment',
    'education', 'healthcare', 'infrastructure', 'repair', 'repaired',
    'project', 'projects', 'inflation', 'price rise', 'govt job', 'govt jobs',
    'vacancy', 'vacancies', 'recruitment', 'notification', 'bonus', 'subsidy',
    'fertiliser', 'fertilizer', 'msp', 'support price', 'potholes', 'traffic', 'metro',
    // Romanised Telugu
    'dharalu', 'dharala peruhudala', 'pannu', 'udyogam', 'udyogalu', 'nirudyogam',
    'vidya', 'vaidyam', 'bharti', 'khalilu', 'eruvulu', 'maddatu dhara',
    // Telugu script
    'ధరలు', 'ధరల పెరుగుదల', 'పన్ను', 'ఉద్యోగం', 'ఉద్యోగాలు', 'నిరుద్యోగం',
    'విద్య', 'వైద్యం', 'భర్తీ', 'ఖాళీ', 'ఎరువులు', 'మద్దతు ధర', 'ప్రాజెక్ట్',
    'నోటిఫికేషన్', 'బోనస్', 'రుణమాఫీ',
    // Hindi
    'mehngai', 'mehangai', 'naukri',
    'महंगाई', 'महँगाई', 'बेरोजगारी', 'नौकरी', 'भर्ती', 'परियोजना', 'शिक्षा', 'बोनस',
];

/**
 * Words safe as a political signal ONLY when a named political entity is already
 * confirmed present — never as a standalone TOPIC: "why is the budget so high for
 * our trip" is not political, "<leader> budget" is.
 */
const ENTITY_QUALIFIED_TOPIC_TERMS = [
    'policy', 'budget', 'official', 'officials', 'reservation', 'quota',
    'బడ్జెట్', 'విధానం', 'రిజర్వేషన్', 'కోటా',
    'बजट', 'आरक्षण', 'नीति',
];

/**
 * Political-action verbs. English-only on purpose — generic verbs ("changed",
 * "said") stay out. 'increased'/'reduced' are excluded: they collide with
 * 'price' in ordinary shop talk ("this shop increased the price").
 */
const POLITICAL_ACTION_TERMS = [
    'announced', 'announce', 'implemented', 'implement',
    'banned', 'ban', 'approved', 'approve',
    'demanded', 'demand', 'promised', 'promise',
];

/**
 * Question/demand words — only ever combined with topic/civic, never sufficient
 * alone. Words too short to substring-match safely are left out: Telugu 'ఏ' (which),
 * Hindi 'का' (also "of").
 */
const QUESTION_DEMAND_TERMS = [
    'why', 'should', 'must', 'we want', 'we demand', 'when will',
    // Romanised Telugu
    'enduku', 'eppudu', 'ekkada', 'kavali', 'ivvali', 'cheyali', 'emaindi',
    // Telugu script
    'ఎందుకు', 'ఎప్పుడు', 'ఎక్కడ', 'కావాలి', 'ఇవ్వాలి', 'చేయాలి', 'ఏమైంది',
    // Hindi
    'kyon', 'kyun', 'kab tak', 'kab milega',
    'क्यों', 'कब तक', 'कब मिलेगा', 'चाहिए',
];

/** Unambiguous political sloganeering, entity-gated only (see isChatRelevant). */
const POLITICAL_PRAISE_TERMS = [
    'jai', 'victory', 'zindabad', 'jindabad', 'jai hind',
    'jai telangana', 'jai andhra', 'jai jai',
    'జిందాబాద్', 'జై హింద్', 'జై తెలంగాణ', 'జై ఆంధ్ర', 'అమర్ రహే', 'జయహో',
    'abhinandan', 'जिंदाबाद', 'ज़िंदाबाद', 'जय हिंद', 'अमर रहे',
];

/**
 * "X was not given / received / done" negation forms — confirms an actual
 * service-non-delivery complaint even when NEGATIVE_TERMS doesn't match.
 *
 * Bare negatives are excluded on purpose: Telugu 'కాదు' / 'లేదు' and Hindi
 * 'नहीं' / 'nahi' are plain "no" in ordinary chat and would reintroduce the
 * false-positive class the two-signal rule exists to prevent. Only the complete
 * verb forms are listed.
 */
const CIVIC_COMPLAINT_MARKERS = [
    // English
    'not received', 'not done', 'no action', 'no response', 'still waiting',
    // Telugu script: ఇవ్వలేదు "did not give", రాలేదు "did not come",
    // అందలేదు "not received", జరగలేదు "did not happen", పడలేదు "not deposited".
    'ఇవ్వలేదు', 'రాలేదు', 'చేయలేదు', 'జరగలేదు', 'అందలేదు', 'పడలేదు', 'కట్టలేదు',
    'ఇవ్వడం లేదు', 'రావడం లేదు', 'పట్టించుకోలేదు',
    // Romanised Telugu
    'ivvaledu', 'raledu', 'cheyaledu', 'jaragaledu', 'andaledu', 'padaledu',
    'pattinchukoledu',
    // Hindi
    'नहीं मिला', 'नहीं मिली', 'नहीं मिल रहा', 'नहीं हुआ', 'नहीं आया', 'नहीं दिया',
    'nahi mila', 'nahi mili', 'nahi hua', 'nahi aaya',
];

/**
 * Criticism terms carrying a political charge that NEGATIVE_TERMS (built for
 * sentiment scoring, not relevance) doesn't carry. CRITICISM-tier only — never
 * sufficient alone, always needs the accompanying entity or civic signal.
 */
const RELEVANCE_CRITICISM_TERMS = [
    'turncoat', 'turncoats', 'horse trading', 'defection', 'defected',
    'land grab', 'land mafia', 'sand mafia', 'paper leak', 'question paper leak',
    'sellout', 'commission khor', 'commissionkhor', 'vote bank',
    'ఇసుక మాఫియా', 'భూ మాఫియా', 'కమిషన్ దందా', 'పేపర్ లీక్',
    'isuka mafia', 'bhu mafia', 'commission danda',
    'गद्दार', 'दलाल', 'रेत माफिया', 'भू माफिया',
];

/**
 * Political relevance is NOT restricted to entities in this tenant's own
 * ally/opposition roster. Andhra Pradesh and Telangana chat regularly discusses
 * each other and the neighbouring states — river water (Krishna, Godavari),
 * bifurcation obligations, Bengaluru/Chennai migration — and those messages are
 * still political.
 *
 * This list only extends what counts as "a named political entity" for the entity
 * branch of isChatRelevant; it carries no alignment and is never sufficient alone.
 */
const GENERIC_POLITICAL_ENTITY_TERMS = [
    'tamil nadu', 'stalin', 'karnataka', 'kerala', 'maharashtra', 'odisha',
    'chhattisgarh', 'bengal', 'delhi', 'centre', 'central govt',
    'prime minister', 'modi', 'rahul gandhi', 'amit shah', 'governor',
    'supreme court', 'high court', 'election commission', 'cbi', 'ed', 'income tax',
    'తమిళనాడు', 'కర్ణాటక', 'కేరళ', 'మహారాష్ట్ర', 'ఒడిశా', 'ఢిల్లీ',
    'ప్రధానమంత్రి', 'గవర్నర్', 'సుప్రీంకోర్టు', 'హైకోర్టు', 'ఎన్నికల సంఘం',
];

/* ─────────────────────────── matcher ─────────────────────────── */

/**
 * Split a term list into the two matching strategies:
 *   ascii  single lowercase ASCII words -> matched as WHOLE TOKENS (Set lookup)
 *   other  everything else (Indic script, multi-word phrases) -> SUBSTRING match
 */
const buildMatcher = (terms) => {
    const ascii = new Set(terms.filter((t) => /^[a-z]+$/.test(t)));
    const other = terms.filter((t) => !/^[a-z]+$/.test(t));
    return { ascii, other };
};

const countHits = (lower, tokens, matcher) => {
    let hits = 0;
    for (const t of tokens) if (matcher.ascii.has(t)) hits++;
    for (const t of matcher.other) if (lower.includes(t)) hits++;
    return hits;
};

/**
 * Single lowercase+tokenize pass, reused by lexiconSentiment AND the relevance
 * gate — analyzeFast calls this once and passes the result to both, so the same
 * message text is never scanned twice.
 */
const tokenize = (text) => {
    const lower = String(text || '').toLowerCase();
    const tokens = lower.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    return { lower, tokens };
};

const NEG = buildMatcher(NEGATIVE_TERMS);
const POS = buildMatcher(POSITIVE_TERMS);
const CONTEXT_TERMS = buildMatcher(POLITICAL_CONTEXT_TERMS);
const TOPIC_TERMS = buildMatcher(POLITICAL_TOPIC_TERMS);
const ENTITY_QUALIFIED_TOPIC = buildMatcher(ENTITY_QUALIFIED_TOPIC_TERMS);
const ACTION_TERMS = buildMatcher(POLITICAL_ACTION_TERMS);
const QUESTION_TERMS = buildMatcher(QUESTION_DEMAND_TERMS);
const PRAISE_TERMS = buildMatcher(POLITICAL_PRAISE_TERMS);
const CIVIC_MARKERS = buildMatcher(CIVIC_COMPLAINT_MARKERS);
const RELEVANCE_CRITICISM = buildMatcher(RELEVANCE_CRITICISM_TERMS);
const GENERIC_POLITICAL_ENTITY = buildMatcher(GENERIC_POLITICAL_ENTITY_TERMS);

/* ─────────────────────────── sentiment ─────────────────────────── */

const isNumericToken = (t) => /^\d+(\.\d+)?$/.test(t);

/**
 * "cm" is both Chief Minister and centimetres. A preceding number means the
 * measurement ("30 cm rain"); anything else means the office.
 */
const hasPoliticalCm = (tokens) => {
    for (let i = 0; i < tokens.length; i++) {
        if (tokens[i] !== 'cm') continue;
        const prev = i > 0 ? tokens[i - 1] : null;
        if (!prev || !isNumericToken(prev)) return true;
    }
    return false;
};

/**
 * Generic tone only — see THE ONE RULE in models/LiveChatMessage.js. This is not
 * client-relative stance and must never be read as one.
 */
const lexiconSentimentFromTokens = (lower, tokens) => {
    if (!lower.trim()) return { sentiment: 'neutral', score: 0 };

    const neg = countHits(lower, tokens, NEG);
    const pos = countHits(lower, tokens, POS);

    if (neg === 0 && pos === 0) return { sentiment: 'neutral', score: 0 };

    // Net direction, scaled to [-1, 1] by the total number of hits so a message
    // with one negative term does not outrank one with five.
    const net = pos - neg;
    const total = pos + neg;
    const score = Math.max(-1, Math.min(1, net / total));

    if (net > 0) return { sentiment: 'positive', score };
    if (net < 0) return { sentiment: 'negative', score };
    // Equal hits both ways — a mixed message. Neutral, but say so with a reason
    // rather than pretending nothing matched.
    return { sentiment: 'neutral', score: 0 };
};

const lexiconSentiment = (text) => {
    const { lower, tokens } = tokenize(text);
    return lexiconSentimentFromTokens(lower, tokens);
};

/* ─────────────────────────── relevance (the noise filter) ─────────────────── */

/**
 * Is this message political at all?
 *
 * The rule throughout: a SOFT signal never fires alone — it needs a second,
 * INDEPENDENT one. Signal tiers:
 *
 *   context     — governance vocabulary (government, minister, election, …),
 *                 unconditionally political, plus the "cm" check
 *   topic       — softer public-policy words (price, tax, jobs, project, …);
 *                 NOT sufficient alone
 *   action      — political-action verbs (announced, banned, promised, …)
 *   criticism   — NEGATIVE_TERMS, plus RELEVANCE_CRITICISM_TERMS
 *   praise      — political slogans (jai, zindabad, …)
 *   civic       — politicalContextService's ctx.has_civic_signal
 *   civicMarker — "X was not given/received/done" negation forms
 *   question    — question/demand words; only ever combined with topic/civic
 *
 * `ctx` is a politicalContextService context. The eight fields read here are
 * exactly the ones political-state's roster-backed builder already produces —
 * the clone's own `has_bsk_mention` / `bsk_relevance` were its hardcoded party;
 * here they are `has_target_mention` / `client_relevance`, resolved per tenant
 * from the roster, so this function needs no tenant knowledge of its own.
 */
const isChatRelevant = (lower, tokens, ctx = {}) => {
    if (!lower.trim()) return false;

    const hasCriticism = countHits(lower, tokens, NEG) > 0 || countHits(lower, tokens, RELEVANCE_CRITICISM) > 0;
    const hasCivicMarker = countHits(lower, tokens, CIVIC_MARKERS) > 0;

    // Civic-grievance signal (power cuts, water, roads, farmer distress, …) needs
    // a second confirming signal — an existing criticism-lexicon hit, an explicit
    // service-non-delivery marker, or a question/demand word.
    if (ctx.has_civic_signal) {
        if (hasCriticism || hasCivicMarker) return true;
        if (countHits(lower, tokens, QUESTION_TERMS) > 0) return true;
    }

    // Governance vocabulary needs no named entity — this is what catches
    // "prabhutvam em chestundi" (what is the government even doing).
    if (countHits(lower, tokens, CONTEXT_TERMS) > 0) return true;
    if (hasPoliticalCm(tokens)) return true;

    // A softer "topic" word (price, tax, jobs, project, …) needs a second,
    // INDEPENDENT signal — criticism, a political-action verb, an explicit civic
    // non-delivery marker, or a question/demand word.
    //
    // Deliberately hasCivicMarker here, NOT the bare ctx.has_civic_signal boolean:
    // a topic word can ALSO be a civic-service noun in the shared civic lexicon, so
    // has_civic_signal can become true from the SAME word that made hasTopic true —
    // collapsing "topic + confirmation" into "topic alone" (an astrology-spam
    // message mentioning "job" once passed exactly this way). hasCivicMarker
    // requires an explicit "X was not done/given" negation form instead of just any
    // civic-service noun, so it stays a genuinely distinct signal.
    const hasTopic = countHits(lower, tokens, TOPIC_TERMS) > 0;
    const hasAction = countHits(lower, tokens, ACTION_TERMS) > 0;
    if (hasTopic) {
        if (hasCriticism || hasAction || hasCivicMarker) return true;
        if (countHits(lower, tokens, QUESTION_TERMS) > 0) return true;
    }

    // No named political entity — ctx.mentioned_entities resolves the tenant's own
    // roster (including bare party short-forms); GENERIC_POLITICAL_ENTITY extends
    // this to well-known politics outside that roster, so relevance isn't limited
    // to one state's own cast. Nothing below is reachable without one, and — same
    // as a roster entity — neither is sufficient alone.
    const hasEntity = (ctx.mentioned_entities || []).length > 0
        || countHits(lower, tokens, GENERIC_POLITICAL_ENTITY) > 0;
    if (!hasEntity) return false;

    // Both camps named in one message is a comparison — inherently political.
    const hasAlly = ctx.has_target_mention || ctx.has_ally_mention;
    if (hasAlly && ctx.has_opposition_mention) return true;

    // Entity + real criticism (curated lexicon: corruption, fraud, resign,
    // traitor, backstab, …) is criticism, not fan noise.
    if (hasCriticism) return true;

    // Entity + an unambiguous political-slogan/praise word.
    if (countHits(lower, tokens, PRAISE_TERMS) > 0) return true;

    // Entity + political topic.
    if (hasTopic) return true;

    // Entity + a topic word too ambiguous to trust standalone (policy, budget,
    // official, reservation, quota — see ENTITY_QUALIFIED_TOPIC_TERMS).
    if (countHits(lower, tokens, ENTITY_QUALIFIED_TOPIC) > 0) return true;

    // NOTE: entity + a bare question/demand word ("when is X coming to our
    // village") is deliberately NOT political on its own — it is as often fan
    // chatter as politics, and letting it through was the single largest source
    // of false positives in the clone.
    return false;
};

/**
 * One pass over a message: tone + relevance + a relevance score.
 *
 * `political_relevance` is a coarse 0–1 confidence, not a probability: it exists
 * so the feed can sort "most clearly political first" and so a future LLM pass can
 * prioritise. It is 0 for anything the gate rejected.
 */
const analyzeFast = (text, ctx = {}) => {
    const { lower, tokens } = tokenize(text);
    const { sentiment, score } = lexiconSentimentFromTokens(lower, tokens);
    const isPolitical = isChatRelevant(lower, tokens, ctx);

    let relevance = 0;
    if (isPolitical) {
        // Count how many independent tiers fired. More tiers = more confident.
        const tiers = [
            countHits(lower, tokens, CONTEXT_TERMS) > 0,
            countHits(lower, tokens, TOPIC_TERMS) > 0,
            countHits(lower, tokens, NEG) > 0 || countHits(lower, tokens, RELEVANCE_CRITICISM) > 0,
            countHits(lower, tokens, PRAISE_TERMS) > 0,
            countHits(lower, tokens, CIVIC_MARKERS) > 0,
            !!ctx.has_civic_signal,
            (ctx.mentioned_entities || []).length > 0,
        ].filter(Boolean).length;
        relevance = Math.min(1, 0.4 + tiers * 0.1);
    }

    // Names a party or leader without the gate's second signal ("public lost trust on
    // <party>"). Not political to the lexicon; the LLM pass, when on, decides.
    const entityCandidate = !isPolitical && (
        (ctx.mentioned_entities || []).length > 0 || countHits(lower, tokens, GENERIC_POLITICAL_ENTITY) > 0);

    return {
        sentiment,
        sentiment_score: score,
        is_political: isPolitical,
        entity_candidate: entityCandidate,
        political_relevance: relevance,
        matched_entities: (ctx.mentioned_entities || [])
            .map((e) => (typeof e === 'string' ? e : e && e.key))
            .filter(Boolean),
        analysis_provider: 'lexicon',
    };
};

module.exports = {
    analyzeFast,
    lexiconSentiment,
    isChatRelevant,
    tokenize,
    // exposed for unit tests
    buildMatcher,
    countHits,
    hasPoliticalCm,
    NEGATIVE_TERMS,
    POSITIVE_TERMS,
    POLITICAL_CONTEXT_TERMS,
    POLITICAL_TOPIC_TERMS,
    CIVIC_COMPLAINT_MARKERS,
};
