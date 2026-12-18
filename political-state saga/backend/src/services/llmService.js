
const OpenAI = require("openai");
const axios = require("axios");
const mappingService = require("./mappingService");
const ollamaSemaphore = require("./pipeline/ollamaSemaphore");
const ollamaConfig = require("./pipeline/ollamaConfig");
const { render: renderPrompt, DEFAULT_CLASSIFICATION_TEMPLATE, buildClientBlocks } = require("./promptTemplateService");
const {
  TEXT_TOKEN_BUDGET,
  MAX_OUTPUT_TOKENS,
  fitWithReport,
} = require("../utils/tokenBudget");
const { providerChain } = require("./llmProvider");

/**
 * Build the JOB 3 (sentiment analysis) prompt section from the tenant's
 * political config. No hardcoded politician — stays generic when unset.
 */
function buildSentimentSection(tenantContext) {
  // If the tenant provided explicit free-form sentiment instructions, use them.
  if (tenantContext && tenantContext.sentiment_context && tenantContext.sentiment_context.trim()) {
    return tenantContext.sentiment_context.trim();
  }

  // State-party client: the party and all its leaders (services/clientProfile.js).
  if (tenantContext && tenantContext.client_is_party && tenantContext.party_name) {
    const { clientName, clientIdentity } = buildClientBlocks(tenantContext);
    const tc = tenantContext;
    const partners = (tc.allies || []).filter(Boolean);
    if (tc.partner_stance === 'neutral' && partners.length) {
      // Junior-partner rule (ported from the JSP clone): partners are not the client.
      const depts = (tc.client_departments || []).filter((d) => d && d.department)
        .map((d) => `${d.department}${d.minister ? ` (${d.minister})` : ''}`);
      return `Identify the sentiment in the context of the client, ${clientIdentity}
THE CLIENT IS ${clientName} ONLY. ${partners.join(', ')} and the coalition government are partners, but praise or criticism of THEM is neither good nor bad for the client: score it 'neutral'.${depts.length ? `\nClient-run departments count as the client: ${depts.join('; ')}.` : ''}
- 'positive':
    * Praise, gratitude or support towards ${clientName}, its leaders or ministers${depts.length ? ', or the work of a client-run department' : ''}.
    * Criticism, mockery, or reporting of scandals regarding the opposition (${(tc.opposition || []).join(', ') || 'rival parties'}).
    * Festival greetings and celebrations by or for the party or its leaders.
- 'negative':
    * Criticism, complaints or anger directed at ${clientName}, its leaders or ministers${depts.length ? ', or a client-run department (even when no minister is named)' : ''}.
    * Praise or support of the opposition.
    * Hate speech, communal incitement or personal attacks against the party or its leaders.
- 'neutral':
    * Praise OR criticism of ${partners.join(', ')} or "the government" in general, when the client is not involved.
    * Civic complaints that name nobody and are not about a client-run department.
    * Purely informational news, questions, or vague/balanced statements.`;
    }
    return `Identify the sentiment in the context of the client, ${clientIdentity}
- 'positive':
    * Praise, gratitude or support towards ${clientName}, its leaders or its MLAs.
    * Credit for their work or for the government's work${tenantContext.client_in_power === false ? '' : ' (their alliance is in government)'}.
    * Greetings, festival messages and celebrations involving the party or its leaders.
- 'negative':
    * Criticism, complaints or anger directed at ${clientName}, any of its leaders or MLAs.
    * Genuine public grievances in ${tenantContext.state || 'the state'} (electricity, water, roads, jobs, farmer issues, law & order).
    * Hate speech, communal incitement or personal attacks against the party or its leaders.
- 'neutral':
    * Purely informational news, questions, or vague statements without clear political or emotional bias.`;
  }

  // Build PURELY from the tenant's political config — no hardcoded politician/party.
  const politician = (tenantContext && tenantContext.politician_name) || 'the monitored politician';
  const party = (tenantContext && tenantContext.party_name) ? ` (${tenantContext.party_name})` : '';
  const state = (tenantContext && (tenantContext.state || tenantContext.region_name)) || '';
  const constituency = (tenantContext && tenantContext.constituency) || '';
  const segments = (tenantContext && Array.isArray(tenantContext.assembly_segments) && tenantContext.assembly_segments.length)
    ? ` (${tenantContext.assembly_segments.join(', ')})`
    : '';
  const regionPhrase = constituency ? `${constituency}${segments}` : (state || 'the region');

  return `Identify the sentiment in the context of ${politician}${party}${state ? `, ${state}` : ''}:
- 'positive':
    * Praise, gratitude or support towards ${politician}${party ? `,${party}` : ''}.
    * Appreciation for ${politician}'s work in ${regionPhrase}.
    * General positive greetings, festival messages, and celebrations involving ${politician}.
- 'negative':
    * Direct criticism, complaints, or anger directed at ${politician} or their party/leaders.
    * Genuine public grievances within ${regionPhrase} (electricity, water, roads, jobs, farmer issues, law & order).
    * Hate speech, communal incitement, or personal attacks against ${politician}.
- 'neutral':
    * Purely informational news, questions, or vague statements without clear political or emotional bias.`;
}

/**
 * Advanced Multi-Provider Categorization (V5.1)
 * Uses Local Ollama (llama3.1) as Primary for Unlimited Requests.
 * Uses GitHub Models (GPT-4o) as Reliability Fallback.
 *
 * @param {string} text - content to analyze
 * @param {number} retryCount - internal retry control
 * @param {object} [tenantContext] - tenant political config for dynamic sentiment context
 */
// Fixed grievance-topic taxonomy (kept constant across tenants). Exposed via the
// {{TOPICS}} placeholder so a tenant's custom classification prompt reuses it.
const GRIEVANCE_TOPICS_BLOCK = `- Political Criticism — criticism of politicians, political parties, government policies, elections
- Hate Speech — communal hate, caste slurs, religious targeting, extremism
- Public Complaint — general citizen complaints about public services (electricity, water, sanitation, hospitals, schools, pensions etc.)
- Corruption Complaint — allegations of bribery, scams, misuse of funds, nepotism
- Government Praise — content appreciating or praising government work, schemes, or leaders
- Traffic Complaint — traffic jams, signal issues, road rage, challan disputes, parking problems
- Public Nuisance — noise pollution, illegal dumping, encroachments, stray animals, eve teasing
- Road & Infrastructure — potholes, broken roads, damaged bridges, street light issues, construction delays
- Law & Order — police inaction, crime reports, drug menace, theft, safety concerns
- Normal — neutral content with no complaint, grievance, or praise (greetings, casual chat, memes, jokes, blessings)`;

/**
 * Campaign topic — the real-world SUBJECT a post is about.
 *
 * Deliberately separate from `grievance_type`, and deliberately orthogonal to
 * stance. grievance_type answers "what kind of post is this" (Public Complaint,
 * Government Praise); topic answers "what is it about" (Water Supply); stance
 * answers "whose side does it help". A post criticising the government over
 * borewells is grievance_type=Public Complaint, topic=Water Supply,
 * stance=anti_client — three independent axes, and the campaign engine needs all
 * three.
 *
 * This exists because grievance_type is too coarse to campaign on: its
 * "Public Complaint" value covers water, electricity, sanitation, hospitals,
 * schools and pensions at once, so aggregating on it yields one undifferentiated
 * mega-bucket instead of the per-issue split a campaign needs.
 *
 * Keep this list SHORT and STABLE — it is the aggregation's group key. Adding a
 * value means historical posts never carry it until they are re-classified, so
 * additions should be rare and deliberate (bump TOPIC_TAXONOMY_VERSION when they
 * happen).
 */
const CAMPAIGN_TOPICS = [
  'Water Supply',
  'Electricity',
  'Sanitation & Waste',
  'Roads & Transport',
  'Health Services',
  'Education',
  'Housing & Land',
  'Pensions & Welfare',
  'Employment & Jobs',
  'Agriculture & Farmers',
  'Law & Order',
  'Corruption',
  'Environment',
  'Governance & Administration',
  'Elections & Politics',
  'None',
];

const TOPIC_TAXONOMY_VERSION = 1;

/**
 * Match an LLM-returned topic to the taxonomy, or null when it does not belong.
 *
 * Returns null — never a guess — for anything unrecognised, and for the explicit
 * "None". A wrong topic is worse than a missing one: the aggregation would surface
 * a phantom issue and a campaign would be written about it.
 */
/**
 * Near-misses that are UNAMBIGUOUS — the model named the right bucket by a shorter or
 * more common name. Measured against real output: "Transport" came back for a bus-pass
 * complaint and was discarded, losing a correctly classified post.
 *
 * Only synonyms with exactly one possible target belong here. Anything that could
 * plausibly be two topics is deliberately absent, so it still returns null rather than
 * being filed under a guess.
 */
const CAMPAIGN_TOPIC_ALIASES = {
  transport: 'Roads & Transport',
  roads: 'Roads & Transport',
  road: 'Roads & Transport',
  infrastructure: 'Roads & Transport',
  water: 'Water Supply',
  drinkingwater: 'Water Supply',
  power: 'Electricity',
  powersupply: 'Electricity',
  sanitation: 'Sanitation & Waste',
  waste: 'Sanitation & Waste',
  garbage: 'Sanitation & Waste',
  health: 'Health Services',
  healthcare: 'Health Services',
  hospitals: 'Health Services',
  schools: 'Education',
  housing: 'Housing & Land',
  land: 'Housing & Land',
  pension: 'Pensions & Welfare',
  pensions: 'Pensions & Welfare',
  welfare: 'Pensions & Welfare',
  employment: 'Employment & Jobs',
  jobs: 'Employment & Jobs',
  unemployment: 'Employment & Jobs',
  agriculture: 'Agriculture & Farmers',
  farmers: 'Agriculture & Farmers',
  lawandorder: 'Law & Order',
  crime: 'Law & Order',
  police: 'Law & Order',
  corruption: 'Corruption',
  governance: 'Governance & Administration',
  administration: 'Governance & Administration',
  politics: 'Elections & Politics',
  elections: 'Elections & Politics',
  election: 'Elections & Politics',
};

const normalizeCampaignTopic = (raw) => {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return null;
  // Case- and separator-insensitive: models return "water supply", "Water_Supply",
  // "Water and Sanitation" — the first two are the same topic, the third is not.
  const key = (v) => v.toLowerCase().replace(/[\s_&-]+/g, '');
  const k = key(s);
  const hit = CAMPAIGN_TOPICS.find((t) => key(t) === k);
  if (hit) return hit === 'None' ? null : hit;
  // Exact match failed — try the unambiguous synonyms before giving up.
  return CAMPAIGN_TOPIC_ALIASES[k] || null;
};

const CAMPAIGN_TOPICS_BLOCK = `- Water Supply — drinking water, borewells, taps, tankers, pipelines, water scarcity or contamination
- Electricity — power cuts, voltage, billing, transformers, street lighting supply
- Sanitation & Waste — garbage collection, drainage, sewage, open defecation, public toilets
- Roads & Transport — potholes, road quality, bridges, buses, traffic, parking, public transport
- Health Services — hospitals, clinics, doctors, medicines, ambulances, disease outbreaks
- Education — schools, colleges, teachers, fees, admissions, scholarships, mid-day meals
- Housing & Land — housing schemes, land disputes, encroachment, evictions, property records
- Pensions & Welfare — pensions, ration, subsidies, welfare schemes, benefit delays
- Employment & Jobs — unemployment, recruitment, job notifications, wages, labour issues
- Agriculture & Farmers — crops, irrigation, fertiliser, procurement, MSP, farm loans, compensation
- Law & Order — crime, police action or inaction, safety, drugs, communal tension
- Corruption — bribery, scams, misuse of funds, nepotism, tender irregularities
- Environment — pollution, tree felling, lakes, mining, industrial waste, climate
- Governance & Administration — general administration, officials, delays, transfers, policy with no single service above
- Elections & Politics — elections, campaigning, party politics, alliances, political statements with no civic issue
- None — no identifiable real-world subject (greetings, memes, jokes, casual chat, spam)`;

/**
 * @param {string} text
 * @param {number} retryCount
 * @param {object|null} tenantContext
 * @param {{ tenantId?: string, constituency?: string, priority?: 'live'|'routine'|'bulk' }} [opts]
 *        Scheduling hints for the shared Ollama queue: `tenantId`/`constituency`
 *        form the fairness bucket, `priority` lets user-facing work jump ahead of
 *        background churn. All optional — omitted means global bucket / 'routine'.
 */
async function categorizeText(rawText, retryCount = 1, tenantContext = null, opts = {}) {
  // Which backends this TENANT may use, in order. A tenant pinned to 'ollama'
  // gets a one-entry chain, so a local failure surfaces as a failure instead of
  // quietly sending its text to a hosted model. See services/llmProvider.
  const chain = await providerChain(opts.tenantId);
  const currentProvider = (retryCount === 1) ? chain[0] : (chain[1] || chain[0]);

  // 1. Ensure Mapping Data is loaded (avoid empty categorization lists)
  await mappingService.waitForLoad();

  // ── Context budget ─────────────────────────────────────────────────────
  // Ollama drops the OLDEST tokens when a prompt overruns num_ctx, and it does
  // so silently — so an over-long post costs us the head of the prompt, which
  // is the category list the model is being asked to choose from. Trim the one
  // part that is unbounded (the post text) instead. See utils/tokenBudget.
  const fit = fitWithReport(rawText, TEXT_TOKEN_BUDGET);
  const text = fit.text;
  if (fit.truncated) {
    console.log(
      `[LLM] Post text truncated to fit the model context: ${String(rawText || '').length} → ${text.length} chars ` +
      `(~${fit.originalTokens} → ~${fit.keptTokens} tokens, budget ${TEXT_TOKEN_BUDGET}).`
    );
  }

  // 2. Resolve Provider Configuration
  let config = {
    apiKey: '',
    baseURL: '',
    model: ''
  };

  if (currentProvider === 'ollama') {
    // Shared config — single source of truth for server + model (see ollamaConfig).
    config.baseURL = ollamaConfig.BASE_URL;
    config.model = ollamaConfig.MODEL;
    config.apiKey = "ollama"; // Dummy key for OpenAI SDK compatibility
  } else if (currentProvider === 'github') {
    config.apiKey = process.env.GITHUB_TOKEN;
    config.baseURL = "https://models.inference.ai.azure.com";
    config.model = "gpt-4o";
  }

  // Early exit if missing primary config
  if (currentProvider === 'github' && !config.apiKey) {
    console.warn(`[LLM] No GITHUB_TOKEN found. Skipping fallback.`);
    return null;
  }

  // Dynamic Prompt Construction
  const categories = mappingService.mappingData.category_mappings || [];
  console.log(`[LLM] Constructing prompt with ${categories.length} allowed categories.`);
  const categoryListStr = categories.map(c => `- ${c.category_id}`).join('\n');
  const definitionsStr = categories.map(c => `
- ${c.category_id}
  ${c.definition || "No definition provided."}
`).join('\n');
  const sentimentSection = buildSentimentSection(tenantContext);

  // ── Tenant-defined classification prompt (configured in Super Admin) takes
  //    precedence. The fixed CATEGORIES/TOPICS and the SENTIMENT_SECTION are
  //    injected via placeholders; {{CONTENT}} carries the post text. ──
  let prompt;
  if (tenantContext && tenantContext.classification_prompt && tenantContext.classification_prompt.trim()) {
    prompt = renderPrompt(tenantContext.classification_prompt, {
      CATEGORIES: categoryListStr,
      CATEGORY_DEFINITIONS: definitionsStr,
      TOPICS: GRIEVANCE_TOPICS_BLOCK,
      CAMPAIGN_TOPICS: CAMPAIGN_TOPICS_BLOCK,
      SENTIMENT_SECTION: sentimentSection,
      CONTENT: text,
    });
  } else {
    // DEFAULT path — render the shared default template (single source of truth,
    // identical to what the Super Admin "AI Prompts" editor shows).
    prompt = renderPrompt(DEFAULT_CLASSIFICATION_TEMPLATE, {
      CATEGORIES: categoryListStr,
      CATEGORY_DEFINITIONS: definitionsStr,
      TOPICS: GRIEVANCE_TOPICS_BLOCK,
      CAMPAIGN_TOPICS: CAMPAIGN_TOPICS_BLOCK,
      SENTIMENT_SECTION: sentimentSection,
      CONTENT: text,
    });
  }

  try {
    // The actual LLM network call is bounded by a shared concurrency semaphore so
    // many tenants' analysis requests saturate Ollama without overloading it.
    // Fairness bucket = tenant + constituency. The shared queue rotates evenly
    // across buckets so one tenant's burst can never starve another (and within
    // a tenant, one constituency can't starve the rest). Priority lets live
    // user-facing work jump ahead of routine monitoring and bulk backfills.
    const fairnessKey = `${opts.tenantId || 'none'}::${opts.constituency || '_tenant'}`;
    const result = await ollamaSemaphore.run(async () => {
      if (currentProvider === 'ollama') {
        // Use direct axios for Ollama as it's often more reliable for local setup than SDK
        const ollamaTimeout = parseInt(process.env.OLLAMA_TIMEOUT_MS || '300000', 10); // 5 min default for remote/cold-load
        console.log(`[LLM] Calling Ollama at ${config.baseURL} model=${config.model} timeout=${ollamaTimeout}ms (sem ${JSON.stringify(ollamaSemaphore.stats())})`);
        const response = await axios.post(`${config.baseURL}/api/chat`, {
          model: config.model,
          messages: [{ role: "user", content: prompt }],
          stream: false,
          format: "json",
          options: {
            temperature: 0,
            // Reserve only what the answer actually needs. The JSON this prompt
            // asks for measures 108-135 tokens; anything reserved beyond that is
            // taken out of the same context the prompt itself has to fit in.
            // `num_ctx` is deliberately NOT set — the shared host keeps the model
            // resident at its own value and asking for a different one forces a
            // reload for every other caller on that GPU.
            num_predict: MAX_OUTPUT_TOKENS
          }
        }, { timeout: ollamaTimeout });

        const content = response.data?.message?.content;
        return JSON.parse(content);
      } else {
        // Use OpenAI SDK for GitHub
        const client = new OpenAI({ apiKey: config.apiKey, baseURL: config.baseURL });
        const response = await client.chat.completions.create({
          messages: [{ role: "user", content: prompt }],
          model: config.model,
          response_format: { type: "json_object" },
          temperature: 0
        });
        return JSON.parse(response.choices[0].message.content);
      }
    }, { key: fairnessKey, priority: opts.priority });

    // --- CATEGORY VALIDATION ---
    const availableCategories = (mappingService.mappingData.category_mappings || []).map(c => c.category_id);
    let finalCategory = (result.category && result.category !== 'undefined') ? result.category : null;

    console.log(`[LLM] Raw Category: "${finalCategory}"`);

    if (!availableCategories.includes(finalCategory)) {
      // Try strict case-insensitive match (trim + case)
      const exactMatch = availableCategories.find(c =>
        String(c).trim().toLowerCase() === String(finalCategory).trim().toLowerCase()
      );

      if (exactMatch) {
        finalCategory = exactMatch;
      } else {
        // --- GRIEVANCE TOPIC RESCUE ---
        // LLM sometimes puts a grievance topic (Job 2) into the category field (Job 1).
        // Detect this by normalizing underscores → spaces and checking against allowed topics.
        const ALLOWED_TOPICS_RESCUE = [
          'Political Criticism', 'Hate Speech', 'Public Complaint', 'Corruption Complaint',
          'Government Praise', 'Traffic Complaint', 'Public Nuisance', 'Road & Infrastructure',
          'Law & Order', 'Normal'
        ];
        const normalizedCategory = String(finalCategory).replace(/_/g, ' ').trim();
        const rescuedTopic = ALLOWED_TOPICS_RESCUE.find(t =>
          t.toLowerCase() === normalizedCategory.toLowerCase()
        );
        if (rescuedTopic && !result.grievance_type) {
          result.grievance_type = rescuedTopic;
        }
        finalCategory = 'Normal';
      }
    }

    // --- GRIEVANCE TOPIC VALIDATION ---
    const ALLOWED_TOPICS = [
      'Political Criticism', 'Hate Speech', 'Public Complaint', 'Corruption Complaint',
      'Government Praise', 'Traffic Complaint', 'Public Nuisance', 'Road & Infrastructure',
      'Law & Order', 'Normal'
    ];
    let finalTopic = result.grievance_type || 'Normal';
    if (!ALLOWED_TOPICS.includes(finalTopic)) {
      const topicMatch = ALLOWED_TOPICS.find(t => t.toLowerCase() === String(finalTopic).trim().toLowerCase());
      if (topicMatch) {
        finalTopic = topicMatch;
      } else {
        console.warn(`[LLM] INVALID TOPIC: "${finalTopic}". Fallback to 'Normal'.`);
        finalTopic = 'Normal';
      }
    }

    // --- CAMPAIGN TOPIC VALIDATION ---
    // The aggregation groups on this, so an unrecognised value would silently
    // create a one-post topic. Anything not in the taxonomy collapses to 'None'
    // rather than being stored as-is.
    //
    // A tenant running a CUSTOM classification prompt written before Job 3 existed
    // will not return `topic` at all. That is expected: it stays null here, the
    // backfill leaves those posts unclassified for topic, and the aggregation
    // simply does not see them — far better than guessing a subject from the
    // moderation category.
    const finalCampaignTopic = normalizeCampaignTopic(result.topic);

    // --- SENTIMENT VALIDATION ---
    const ALLOWED_SENTIMENTS = ['positive', 'negative', 'neutral'];
    let finalSentiment = result.sentiment || 'neutral';
    if (!ALLOWED_SENTIMENTS.includes(finalSentiment)) {
      finalSentiment = 'neutral';
    }

    return {
      category: finalCategory,
      reasoning: result.reasoning || "",
      grievance_type: finalTopic,
      grievance_reasoning: result.grievance_reasoning || "",
      topic: finalCampaignTopic,
      topic_taxonomy_version: finalCampaignTopic ? TOPIC_TAXONOMY_VERSION : null,
      sentiment: finalSentiment,
      risk_level: result.risk_level || 'low',
      risk_score: result.risk_score || 10
    };
  } catch (err) {
    console.error(`[LLM] [${currentProvider}] Analysis Failed:`, err.message);

    // Fall back only to a backend this tenant's chain actually allows. A pinned
    // tenant has no second entry, so its failure is reported rather than routed
    // somewhere its configuration forbids.
    const fallback = chain[1];
    if (fallback && currentProvider === chain[0] && retryCount > 0) {
      console.log(`[LLM] ${currentProvider} unavailable for tenant ${opts.tenantId || '(none)'}. Falling back to ${fallback}...`);
      return categorizeText(text, retryCount - 1, tenantContext, opts);
    }
    if (!fallback) {
      console.error(`[LLM] tenant ${opts.tenantId || '(none)'} is pinned to '${currentProvider}' — not falling back.`);
    }

    return null;
  }
}

module.exports = {
  categorizeText,
  buildSentimentSection,
  // Exported for the campaign aggregation (which validates a caller-supplied topic
  // filter against the taxonomy) and for the backfill.
  CAMPAIGN_TOPICS,
  CAMPAIGN_TOPICS_BLOCK,
  TOPIC_TAXONOMY_VERSION,
  normalizeCampaignTopic,
};
