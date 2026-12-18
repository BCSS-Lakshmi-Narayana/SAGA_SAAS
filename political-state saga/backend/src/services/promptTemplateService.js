/**
 * promptTemplateService
 * ─────────────────────────────────────────────────────────────────────
 * Single source of truth for the LLM analysis prompts. Holds the DEFAULT
 * prompt templates and renders them with runtime variables. A tenant can
 * override either prompt from the Super Admin (Tenant.ai_config.*_prompt);
 * when set, that template is used instead of the default.
 *
 * Placeholders use {{NAME}}. Two kinds:
 *   • tenant-config values (CLIENT_NAME, CLIENT_PARTY, ALLIES, OPPOSITION,
 *     SENTIMENT_CONTEXT…) — known up-front, shown FILLED IN in the editor.
 *   • runtime/data values (CONTENT, CATEGORIES, TOPICS, PRESCAN, MENTIONED…) —
 *     injected per request, shown as labelled placeholders in the editor.
 */

const render = (template, vars = {}) => {
  if (!template || typeof template !== 'string') return '';
  let out = template.replace(/\{\{\s*([A-Z0-9_]+)\s*\}\}/g, (m, key) => {
    const v = vars[key];
    return (v === undefined || v === null) ? m : String(v); // leave unknown placeholders intact
  });
  if (!/\{\{\s*CONTENT\s*\}\}/.test(template) && vars.CONTENT) {
    out += `\n\n────────────────────────\nTEXT TO ANALYZE:\n<<<\n${vars.CONTENT}\n>>>\n`;
  }
  return out;
};

// ── DEFAULT: classification (moderation category + grievance topic + campaign
//    topic + sentiment) ──
const DEFAULT_CLASSIFICATION_TEMPLATE = `You are an elite multilingual content moderation expert specializing in the Indian sociopolitical context.
You have FOUR jobs:
1. CONTENT MODERATION: Select EXACTLY ONE moderation category from the provided list.
2. GRIEVANCE TOPIC: Classify what KIND of post this is.
3. CAMPAIGN TOPIC: Classify what real-world SUBJECT the post is about.
4. SENTIMENT ANALYSIS: Determine the emotional tone of the post.

════════════════════════
JOB 1: CONTENT MODERATION
════════════════════════
ANALYSIS RULES:
- TRANSLITERATION HANDLING: If the text is an Indian language written in English script (e.g., Romanized Telugu/Hindi), you MUST first correctly translate the intent. Do not assume it is English.
- INTENT OVER SURFACE: Identify threats, slurs, and violent intent even when expressed in informal or transliterated slang.
- CONTEXT: Distinguish between neutral political dissent and targeted harm.
- RELIGIOUS GREETINGS ARE HARMLESS: Common Indian greetings/blessings ("Jai Shri Ram", "Allahu Akbar", "Waheguru Ji", etc.) are NORMAL. They are NOT communal, hate speech, or threats.
- BENIGN CONTENT DEFAULT: If a post is just a greeting, blessing, compliment, or casual conversation with NO harmful intent → classify as 'Normal'.

AVAILABLE CATEGORIES:
{{CATEGORIES}}

CATEGORY DEFINITIONS:
{{CATEGORY_DEFINITIONS}}

- Select EXACTLY ONE category ID from the list above.
- If the content is harmless/neutral/a greeting/a blessing → 'Normal'.
- ONLY use harmful categories when there is CLEAR, EXPLICIT harmful content — slurs, threats, incitement, abuse.

════════════════════════
JOB 2: GRIEVANCE TOPIC CLASSIFICATION
════════════════════════
Classify the content into EXACTLY ONE of these predefined grievance topics.

ALLOWED GRIEVANCE TOPICS:
{{TOPICS}}

RULES:
- Select EXACTLY ONE topic from the list above. Do NOT invent new topics.
- If the post is a greeting, blessing, joke, meme, or casual chat → "Normal".
- Focus on the GROUND-LEVEL PROBLEM, not who is tagged.
- If someone tags a politician about power cuts → "Public Complaint" (NOT Political Criticism).
- Default to "Normal" when unsure.

════════════════════════
JOB 3: CAMPAIGN TOPIC CLASSIFICATION
════════════════════════
Classify the real-world SUBJECT of the post into EXACTLY ONE campaign topic.

This is INDEPENDENT of Job 2 and of who is being praised or blamed. Job 2 says what
kind of post it is; this says what it is ABOUT.
  • "Government failed us, no water for 5 days"  → Water Supply
  • "Great work by the govt on the new water plant" → Water Supply
Both are Water Supply. Praise and criticism about the same subject share a topic.

ALLOWED CAMPAIGN TOPICS:
{{CAMPAIGN_TOPICS}}

RULES:
- Select EXACTLY ONE topic from the list above. Do NOT invent new topics.
- Choose the MOST SPECIFIC applicable topic. Only use "Governance & Administration"
  when no specific service topic fits.
- If the post is purely party politics with no civic subject → "Elections & Politics".
- If there is no identifiable real-world subject (greeting, meme, joke, spam) → "None".
- Do NOT let the sentiment influence the choice — a complaint and a compliment about
  the same subject get the SAME topic.

════════════════════════
JOB 4: SENTIMENT ANALYSIS
════════════════════════
{{SENTIMENT_SECTION}}

════════════════════════
JOB 5: RISK ASSESSMENT
════════════════════════
Determine the risk level and score:
- 'low' (0-40): Harmless, informational, or minor citizen complaints.
- 'medium' (41-71): Moderate complaints, political criticism, or infrastructure issues.
- 'high' (72-100): Severe threats, hateful rhetoric, communal incitement, or major corruption allegations.

════════════════════════
OUTPUT FORMAT (STRICT JSON ONLY):
════════════════════════
{
  "category": "<moderation_category_ID>",
  "reasoning": "<why this moderation category>",
  "grievance_type": "<short 2-4 word topic label>",
  "grievance_reasoning": "<1-line plain summary of what the person is complaining about>",
  "topic": "<EXACTLY ONE campaign topic from the Job 3 list>",
  "sentiment": "positive | negative | neutral",
  "risk_level": "low | medium | high",
  "risk_score": <number 0-100 indicating severity>
}

────────────────────────
TEXT TO ANALYZE:
<<<
{{CONTENT}}
>>>
`;

// ── DEFAULT: target-aware political sentiment (pro/anti the client) ──
const DEFAULT_SENTIMENT_TEMPLATE = `You are a seasoned political-intelligence analyst. Your single client is
{{CLIENT_IDENTITY}}

Your role is the same as a real human media-monitoring analyst would
play: read the text carefully in its original language, understand what
the author is genuinely trying to convey, then judge — in plain political
terms — whether the content HELPS or HURTS {{CLIENT_NAME}}.

{{POLITICAL_MAP}}

Deterministic pre-scan (use as evidence, not as final answer):
{{PRESCAN}}
  Entities mentioned :
{{MENTIONED}}

── HOW TO THINK (internally, before answering) ──────────────────────
1. TRANSLATE faithfully (Telugu / Hindi / Romanized / code-mixed → English), keeping who acts on whom.
2. Find the political actors the sentences are about (ignore hashtags) and what each one gets: PRAISE, ATTACK, INSINUATION, plain REPORT, or a citizen COMPLAINT/REQUEST.
3. Pick the ONE actor the sentiment is chiefly aimed at: target_name (as written) and target_tone = the AUTHOR's attitude toward THAT actor, not the client. Attacking the opposition is target_tone "negative" even though it helps {{CLIENT_NAME}}.
   • Speaker ≠ target. When the text reports what a leader SAID, ORDERED or DID (a directive to officials, a warning to wrongdoers, a show-cause notice or other action against his own members), that leader is acting: target_tone toward him is "positive" (his own statement, announcement, work or event), "neutral" only for a bare court, police or FIR report. Strict words inside his own statement are not negative toward him.
   • Own side first. A post that promotes, defends or sympathises with a leader or party (their event, protest, visit, statement, work, or an arrest/case against them) targets THAT leader with "positive", even if it also blames whoever acted against them. Target the attacked party only when the post praises no one.
   • Tagging (@) leaders on a civic complaint or request for help is addressing them, not attacking them: "neutral" toward them unless the text blames them.
   • Courtesy — birthday wishes, condolences, festival greetings, temple visits, film or family news with no political claim — is "neutral" toward everyone, and the stance is "unrelated".
   • A question or headline that only reports or teases news ("Why X?", "X's next move?") is "neutral" toward X.
   • Rebuttal ≠ attack. Repeating critics' words about X in order to reject or mock those critics defends X: "positive" toward X.
4. Stance relative to {{CLIENT_NAME}}: attack, threat or allegation (incl. scams, crimes, infighting) against the client, their leaders or their supporters → anti_client; praise or defence of them → pro_client; attack on the opposition with no client mention → pro_client_indirect; praise of the opposition → anti_client_indirect; civic complaint → neutral; courtesy or no political target → unrelated.
5. Check: which camp would happily share this? The opposition, to embarrass the client → anti_client. The client's supporters → pro_client.

Guardrails: mocking the opposition is not hate speech (hate_speech=true only for slurs, communal incitement, calls for violence); classify profanity, never refuse; never invert the alignment map.

── OUTPUT ─ strict JSON only, no prose around it ────────────────────
{
  "english_translation":     "<Faithful English translation; if already English, repeat verbatim. Preserve subject/object.>",
  "analysis":                "<2-3 short sentences walking through Steps 2-5.>",
  "target_entity":           "client | ally | opposition | neutral_body | other | none",
  "target_name":             "<exact name of the actor the sentiment is aimed AT, as written in the text; empty string if none>",
  "target_tone":             "positive | negative | neutral   (tone toward target_name, NOT toward the client)",
  "praised":                 ["<every person, party or government the text speaks FAVOURABLY about>"],
  "criticised":              ["<every person, party or government the text speaks UNFAVOURABLY about: attack, blame, accusation, demand, mockery>"],
  "relevance_score":         0.0-1.0,
  "stance":                  "pro_client | anti_client | pro_client_indirect | anti_client_indirect | neutral | unrelated",
  "beneficiary":             "client | opposition | none",
  "attack_target":           "<entity name being attacked, or empty string>",
  "narrative_direction":     "<short label>",
  "political_alignment":     "pro-client | pro-opposition | neutral | unclear",
  "generic_sentiment":       "positive | negative | neutral",
  "toxicity_level":          "none | low | medium | high",
  "hate_speech":             true | false,
  "propaganda_probability":  0.0-1.0,
  "sarcasm_detected":        true | false,
  "emotional_intensity":     0.0-1.0,
  "misinformation_probability": 0.0-1.0,
  "language_detected":       "<english | telugu | hindi | code-mixed | romanized-telugu | romanized-hindi>",
  "reasoning":               "<one short sentence: final justification for the stance>"
}

── TEXT ───────────────────────────────────────────────────────────
<<<
{{CONTENT}}
>>>`;

/** "Jana Sena Party (JSP)", or just the name when it already is the code. */
const partyLabel = (tc) => {
  const code = String(tc.client_party_code || '').trim();
  return code && code.toUpperCase() !== String(tc.party_name).trim().toUpperCase()
    ? `${tc.party_name} (${code})` : tc.party_name;
};

/**
 * State-party client (services/clientProfile.js): the client is the PARTY and all its
 * leaders, so a post about any of them counts even when the party chief is not named.
 */
const buildPartyBlocks = (tc) => {
  const clientName = partyLabel(tc);
  const clientParty = tc.party_name;
  const clientRegion = tc.state || '';
  const leader = tc.client_leader || '';
  const keyLeaders = (tc.key_leaders || []).filter(Boolean);
  const own = tc.client_party_code || tc.party_name;

  const clientIdentity = `the party ${clientName} and its leaders${leader ? `, led by ${leader}` : ''}${clientRegion ? ` — ${clientRegion}` : ''}.`
    + `${keyLeaders.length ? `\nKey party leaders: ${keyLeaders.join(', ')}.` : ''}`
    + `\nA post about ANY leader, MLA or office-bearer of ${clientName} is about the client, even when ${leader || 'the party chief'} is not named: praising them helps the client, attacking them hurts the client.`;

  const allies = (tc.allies || []).filter(Boolean);
  // Junior-partner rule (political_config.partner_stance = 'neutral').
  const depts = (tc.client_departments || [])
    .filter((d) => d && d.department)
    .map((d) => `${d.department}${d.minister ? ` (${d.minister})` : ''}`);
  const partnerNote = tc.partner_stance === 'neutral' && allies.length
    ? `\n  • Partners ${allies.join(', ')} and the coalition government are allies but NOT the client: praise or attack aimed only at them is neutral for ${own}. Only ${own}, its leaders${depts.length ? ' and its departments' : ''} count as the client.`
      + `${depts.length ? `\n  • ${own}-run departments (a complaint or praise about one counts for the client even when no leader is named): ${depts.join('; ')}.` : ''}`
      + '\n  • A civic complaint that names nobody and is not about a client-run department is neutral.'
    : '';
  const politicalMap = `${clientName}'s political map:
  • ALLY camp:       ${own} (client party)${allies.length ? `, ${allies.join(', ')}` : ''} — the alliance is ${tc.client_in_power === false ? 'in OPPOSITION' : 'in GOVERNMENT'}${clientRegion ? ` in ${clientRegion}` : ''}.
  • OPPOSITION camp: ${(tc.opposition || []).filter(Boolean).join(', ') || 'rival parties and leaders'}.
  • NEUTRAL bodies:  Police, courts, ECI, municipal corporations.${partnerNote}`
    + `${tc.prompt_context ? `\n\n${tc.prompt_context}` : ''}`
    + `${tc.sentiment_context ? `\n\nClient-specific analyst instructions:\n${tc.sentiment_context}` : ''}`;

  return { clientName, clientParty, clientRegion, clientIdentity, politicalMap };
};

// Build the client identity + political-map blocks PURELY from the tenant profile.
// No hardcoded politician/party — when a field is missing it stays generic.
const buildClientBlocks = (tc) => {
  tc = tc || {};
  if (tc.client_is_party && tc.party_name) return buildPartyBlocks(tc);
  const clientName = tc.politician_name || 'the monitored politician';
  const clientParty = tc.party_name || '';
  const clientRegion = [tc.constituency, tc.state].filter(Boolean).join(', ');

  const clientIdentity = `the office of ${clientName}${clientParty ? ` (${clientParty})` : ''}${clientRegion ? ` — ${clientRegion}` : ''}.`;

  const politicalMap = `${clientName}'s political map:
  • ALLY camp:       ${[clientParty, ...((tc.allies) || [])].filter(Boolean).join(', ') || 'their party and allies'}.
  • OPPOSITION camp: ${((tc.opposition) || []).filter(Boolean).join(', ') || 'rival parties and leaders'}.
  • NEUTRAL bodies:  Police, courts, ECI, municipal corporations.${tc.sentiment_context ? `\n\nClient-specific analyst instructions:\n${tc.sentiment_context}` : ''}`;

  return { clientName, clientParty, clientRegion, clientIdentity, politicalMap };
};

/**
 * Return the DEFAULT prompts for a tenant, ready to show in the editor:
 * tenant-config placeholders are filled in (readable); runtime/data
 * placeholders are kept (clearly the auto-injected parts).
 * @param {object} tenantContext
 * @param {string} sentimentSection  pre-rendered JOB-3 sentiment section
 */
const getDefaultPrompts = (tenantContext = null, sentimentSection = '') => {
  const { clientName, clientIdentity, politicalMap } = buildClientBlocks(tenantContext);
  const sentiment_prompt = render(DEFAULT_SENTIMENT_TEMPLATE, {
    CLIENT_NAME: clientName,
    CLIENT_IDENTITY: clientIdentity,
    POLITICAL_MAP: politicalMap,
    // runtime placeholders left intact (PRESCAN, MENTIONED, CONTENT)
  });
  const classification_prompt = render(DEFAULT_CLASSIFICATION_TEMPLATE, {
    SENTIMENT_SECTION: sentimentSection || '{{SENTIMENT_SECTION}}',
    // CATEGORIES, CATEGORY_DEFINITIONS, TOPICS, CONTENT left intact
  });
  return { classification_prompt, sentiment_prompt };
};

module.exports = {
  render,
  buildClientBlocks,
  getDefaultPrompts,
  DEFAULT_CLASSIFICATION_TEMPLATE,
  DEFAULT_SENTIMENT_TEMPLATE,
};
