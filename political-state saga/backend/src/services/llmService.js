
const OpenAI = require("openai");
const axios = require("axios");
const mappingService = require("./mappingService");
const ollamaSemaphore = require("./pipeline/ollamaSemaphore");
const ollamaConfig = require("./pipeline/ollamaConfig");
const { render: renderPrompt, DEFAULT_CLASSIFICATION_TEMPLATE } = require("./promptTemplateService");

/**
 * Build the JOB 3 (sentiment analysis) prompt section from the tenant's
 * political config. No hardcoded politician — stays generic when unset.
 */
function buildSentimentSection(tenantContext) {
  // If the tenant provided explicit free-form sentiment instructions, use them.
  if (tenantContext && tenantContext.sentiment_context && tenantContext.sentiment_context.trim()) {
    return tenantContext.sentiment_context.trim();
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
 * @param {string} text
 * @param {number} retryCount
 * @param {object|null} tenantContext
 * @param {{ tenantId?: string, constituency?: string, priority?: 'live'|'routine'|'bulk' }} [opts]
 *        Scheduling hints for the shared Ollama queue: `tenantId`/`constituency`
 *        form the fairness bucket, `priority` lets user-facing work jump ahead of
 *        background churn. All optional — omitted means global bucket / 'routine'.
 */
async function categorizeText(text, retryCount = 1, tenantContext = null, opts = {}) {
  const primaryProvider = process.env.PRIMARY_LLM_PROVIDER || 'ollama';
  const currentProvider = (retryCount === 1) ? primaryProvider : 'github';

  // 1. Ensure Mapping Data is loaded (avoid empty categorization lists)
  await mappingService.waitForLoad();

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
            temperature: 0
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
      sentiment: finalSentiment,
      risk_level: result.risk_level || 'low',
      risk_score: result.risk_score || 10
    };
  } catch (err) {
    console.error(`[LLM] [${currentProvider}] Analysis Failed:`, err.message);

    // Automatic Fallback to GitHub on first error
    if (currentProvider === 'ollama' && retryCount > 0) {
      console.log("[LLM] Local Ollama unavailable. Falling back to GitHub Models...");
      return categorizeText(text, retryCount - 1, tenantContext, opts);
    }

    return null;
  }
}

module.exports = {
  categorizeText,
  buildSentimentSection
};
