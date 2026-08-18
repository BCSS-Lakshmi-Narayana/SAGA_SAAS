const Grievance = require('../models/Grievance');
const Alert = require('../models/Alert');
const Event = require('../models/Event');
const CampaignSuggestion = require('../models/CampaignSuggestion');

const axios = require('axios');
const { normalizePlatforms, sanitizeHashtags } = require('../utils/viralCreative');
const topicSvc = require('./campaignTopicService');
const retrieval = require('./rag/hybridRetrievalService');

const SAGA_TYPE = 'state';

// Posts retrieved per significant topic. Small on purpose: the model needs enough to
// ground one campaign in specifics, and every extra snippet is prompt it must read.
const RETRIEVE_PER_TOPIC = Number(process.env.RAG_PER_TOPIC || 8);
// How many topics get a campaign. Each is one LLM call, so this is also the ceiling on
// how long a Generate takes.
const MAX_TOPICS = Number(process.env.RAG_MAX_TOPICS || 5);
// How long archived ("superseded") suggestions are kept before being pruned. Dismissed
// and converted ones are never pruned — those record a human decision.
const SUGGESTION_RETENTION_DAYS = Number(process.env.SUGGESTION_RETENTION_DAYS || 90);

// Selectable content sources for suggestion generation. "mentions" is the
// social-media mentions feed (stored as grievances — the /grievances page is
// literally named "Mentions" in the nav/RBAC), "alerts" and "events" map to the
// Alert / Event models. Anything not listed is ignored.
const ALL_SOURCES = ['mentions', 'alerts', 'events'];
const normalizeSources = (sources) => {
  const picked = Array.isArray(sources) ? sources.map((s) => String(s).toLowerCase()) : [];
  const valid = picked.filter((s) => ALL_SOURCES.includes(s));
  return valid.length ? [...new Set(valid)] : [...ALL_SOURCES]; // default = all
};

// ── LLM helper ───────────────────────────────────────────────────────────────
// Priority: Ollama (PRIMARY_LLM_PROVIDER=ollama) → OpenAI → Gemini.
// If none is configured throws a 503-safe error — never crashes startup.
// `sched` = { tenantId, constituency, priority } for the shared Ollama queue.
// Campaign suggestions are an on-demand user action, so they default to the
// 'live' lane and jump ahead of routine monitoring / bulk backfills.
async function callLLM(systemPrompt, userPrompt, sched = {}) {
  const provider = process.env.PRIMARY_LLM_PROVIDER || 'ollama';

  if (provider === 'ollama') {
    const ollamaQueue = require('./pipeline/ollamaQueue');
    // Shared config — same server/model as every other LLM path (this used to
    // default to 'llama3.1:latest' and fought the analysis model for VRAM).
    const { BASE_URL: baseURL, MODEL: model } = require('./pipeline/ollamaConfig');
    const timeout = parseInt(process.env.OLLAMA_TIMEOUT_MS || '300000', 10);
    return ollamaQueue.run(async () => {
      const res = await axios.post(`${baseURL}/api/chat`, {
        model,
        stream: false,
        // Constrain decoding to JSON. Asking for it in the prompt is not enough: the
        // 7B model reliably answered a long prompt with a prose summary instead, and
        // the parse then returned nothing at all.
        format: 'json',
        options: { temperature: 0.4 },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }, { timeout });
      return res.data?.message?.content || '';
    }, {
      key: `${sched.tenantId || 'none'}::${sched.constituency || '_tenant'}`,
      priority: sched.priority || 'live',
    });
  }

  if (process.env.OPENAI_API_KEY) {
    const OpenAI = require('openai');
    const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    const res = await client.chat.completions.create({
      model: process.env.OPENAI_MODEL || 'gpt-3.5-turbo',
      temperature: 0.4,
      max_tokens: 1600,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    });
    return res.choices?.[0]?.message?.content || '';
  }

  if (process.env.GEMINI_API_KEY) {
    const { GoogleGenerativeAI } = require('@google/generative-ai');
    const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
    const model = genAI.getGenerativeModel({ model: process.env.GEMINI_MODEL || 'gemini-flash-latest' });
    const result = await model.generateContent(`${systemPrompt}\n\n${userPrompt}`);
    return result.response.text();
  }

  const err = new Error('AI not configured — set PRIMARY_LLM_PROVIDER=ollama or OPENAI_API_KEY or GEMINI_API_KEY');
  err.code = 'AI_NOT_CONFIGURED';
  throw err;
}


const tally = (arr) => {
  const m = new Map();
  arr.filter(Boolean).forEach((k) => m.set(k, (m.get(k) || 0) + 1));
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
};

const clampScore = (v) => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
const PRIORITIES = ['low', 'medium', 'high', 'critical'];

/**
 * Undo HTML escaping in model output.
 *
 * The model returned the title "Elections &amp; Politics", which was stored verbatim and
 * rendered literally as "Elections &amp; Politics" on the influencer's screen — React
 * escapes on output, so an entity that arrives already-encoded is shown as its own
 * source text. Decoding here fixes it once, at the boundary, rather than in each of the
 * several places this text is displayed.
 */
const decodeEntities = (v) => String(v == null ? '' : v)
  .replace(/&amp;/gi, '&')
  .replace(/&lt;/gi, '<')
  .replace(/&gt;/gi, '>')
  .replace(/&quot;/gi, '"')
  .replace(/&#0?39;|&apos;/gi, "'")
  .replace(/&nbsp;/gi, ' ');

/** Title-case a topic into a usable fallback campaign name. */
const titleFromTopic = (unit) => {
  const topic = String(unit?.topic || '').trim();
  if (!topic) return 'Awareness campaign';
  return unit?.intent === 'counter' ? `Setting the record straight on ${topic}` : `Our record on ${topic}`;
};

/**
 * A title must be a campaign name, not the bucket it came from.
 *
 * The model kept echoing the issue label it was handed ("Elections & Politics"), which
 * reads as a database category on a poster and tells an influencer nothing about what
 * they are being asked to post.
 */
const pickTitle = (raw, unit) => {
  const title = decodeEntities(raw).trim().replace(/\s+/g, ' ');
  const topic = String(unit?.topic || '').trim().toLowerCase();
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (!title || (topic && norm(title) === norm(topic))) return titleFromTopic(unit);
  return title.slice(0, 200);
};

/**
 * Hashtags must never be empty — the influencer's post needs them and an empty array
 * renders as nothing at all. When the model omits them, build tags from the campaign's
 * own topic rather than shipping a post with none.
 */
const pickHashtags = (raw, unit) => {
  const tags = sanitizeHashtags(raw).slice(0, 8);
  if (tags.length) return tags;
  const fromTopic = String(unit?.topic || '').replace(/&/g, ' and ').replace(/[^A-Za-z0-9 ]/g, '').split(/\s+/)
    .filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('');
  return fromTopic ? [fromTopic] : [];
};

// ── scoring, from counts rather than from the model ──────────────────────────
// A unit is { topic, intent, posts, anti, pro, refs } as built from Stage A.

/** Size of this issue relative to the largest in the window, floored at 20. */
const scoreImpact = (unit, maxPosts) => {
  if (!unit?.posts || !maxPosts) return 40;
  return clampScore(Math.max(20, Math.round((unit.posts / maxPosts) * 100)));
};

/**
 * How lopsided the conversation is, in the direction that matters.
 *
 * For a counter-campaign, urgency rises with the share of criticism; for an amplify, with
 * the share of support. An evenly split topic is genuinely less time-sensitive than a
 * one-sided pile-on, which is what this encodes.
 */
const scoreUrgency = (unit) => {
  const anti = Number(unit?.anti) || 0;
  const pro = Number(unit?.pro) || 0;
  const total = anti + pro;
  if (!total) return 50;
  const share = unit?.intent === 'counter' ? anti / total : pro / total;
  return clampScore(Math.round(share * 100));
};

/** Combined band, so the badge agrees with the two numbers beside it. */
const derivePriority = (unit, maxPosts) => {
  const s = (scoreImpact(unit, maxPosts) + scoreUrgency(unit)) / 2;
  if (s >= 80) return 'critical';
  if (s >= 60) return 'high';
  if (s >= 35) return 'medium';
  return 'low';
};

/**
 * Generate ranked campaign suggestions from THIS tenant's recent content.
 * Sources are selectable — any of "mentions" (grievances), "alerts", "events";
 * default is all three. Everything is filtered by tenant_id (strict isolation).
 */
async function generateForTenant(tenantId, { days = 7, sources, generatedBy = '', generatedByRole = '' } = {}) {
  if (!tenantId) throw new Error('tenantId is required');
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const picked = normalizeSources(sources);
  const useMentions = picked.includes('mentions');
  const useAlerts = picked.includes('alerts');
  const useEvents = picked.includes('events');

  // Only query the collections the operator selected — an unselected source
  // contributes nothing to the analysis.
  const [grievances, alerts, events] = await Promise.all([
    useMentions
      ? Grievance.find({ tenant_id: tenantId, created_at: { $gte: cutoff }, is_active: true })
          // id/url/posted_by are selected so a suggestion can name the exact posts it
          // was built from, not just how many were in the pool.
          .select('id url posted_by.handle content.text analysis.sentiment analysis.category analysis.grievance_type analysis.risk_level platform priority created_at')
          .sort({ created_at: -1 }).limit(300).lean()
      : [],
    useAlerts
      ? Alert.find({ tenant_id: tenantId, created_at: { $gte: cutoff } })
          .select('id title complaint_text priority alert_type threat_details.intent platform created_at')
          .sort({ created_at: -1 }).limit(200).lean()
      : [],
    useEvents
      ? Event.find({ tenant_id: tenantId, created_at: { $gte: cutoff } })
          .select('id name description location keywords platforms status created_at')
          .sort({ created_at: -1 }).limit(150).lean()
      : [],
  ]);

  // The pool this run reasoned over. Logged because "why did it suggest that?" is
  // unanswerable after the fact without knowing how much it actually looked at.
  console.log(`[campaignSuggestions] tenant=${tenantId} window=${days}d pool: ${grievances.length} mentions, ${alerts.length} alerts, ${events.length} events`);

  if (!grievances.length && !alerts.length && !events.length) {
    // Nothing to analyse. Archive rather than delete: an empty window (a narrower date
    // range, a quiet week) is not a reason to destroy the last good batch.
    await CampaignSuggestion.updateMany(
      { tenant_id: tenantId, status: 'new' },
      { $set: { status: 'superseded' } },
    );
    return [];
  }

  const eventKeywords = events.flatMap((e) => (Array.isArray(e.keywords) ? e.keywords.map((k) => k?.keyword) : []));

  // Compact, privacy-light signal for the LLM.
  const topics = tally([
    ...grievances.map((g) => g.analysis?.category || g.analysis?.grievance_type).filter(Boolean),
    ...alerts.map((a) => a.threat_details?.intent || a.alert_type).filter(Boolean),
    ...eventKeywords.filter(Boolean),
  ]).slice(0, 12);
  const platforms = tally([
    ...grievances.map((g) => g.platform).filter(Boolean),
    ...alerts.map((a) => a.platform).filter(Boolean),
    ...events.flatMap((e) => (Array.isArray(e.platforms) ? e.platforms : [])).filter(Boolean),
  ]).slice(0, 6).map(([p]) => p);
  /**
   * The evidence the model reasons over.
   *
   * This used to be "the 40 newest posts". That is recency, not relevance: in a busy
   * window the 40 newest are whatever happened this morning, so a real issue running all
   * month could be invisible while a single noisy thread filled the prompt. It also does
   * not scale — the pool is capped at 300 mentions, so past that the model literally
   * never sees most of the corpus.
   *
   * Now it is two stages:
   *   A. group the window by topic and stance in the database (no LLM, no text) to find
   *      which issues are actually significant;
   *   B. hybrid-retrieve the most relevant posts INSIDE each of those topics.
   *
   * So the model receives a few posts per real issue rather than a recency sample of
   * everything, and the number of posts in the window stops mattering.
   *
   * Retrieval covers mentions only — alerts and events are small, already summarised,
   * and are appended whole.
   */
  const units = [];
  const retrievalMeta = { used: false, topics: [], mode: null, reason: '', grouping: null };

  const asRef = (d, topic) => ({
    kind: 'mention', ref_id: d.id || '', text: d.content?.text,
    platform: d.platform || '', url: d.url || '',
    author: d.posted_by?.handle || '', sentiment: d.analysis?.sentiment || '',
    stance: d.analysis?.stance || '', topic, at: d.post_date || d.created_at,
  });

  if (useMentions) {
    try {
      const stage = await topicSvc.getSignificantTopics({
        tenantId,
        days,
        // Low floor: this runs on whatever window the operator picked, which may be 24
        // hours. The batch-level guard is that a topic with too few posts is dropped.
        minPosts: Math.max(2, Math.floor(grievances.length / 50)),
        topN: MAX_TOPICS,
        source: 'grievance',
      });

      // Stage A reports which vocabulary it grouped on; the hard topic filter below is
      // only valid for the campaign taxonomy.
      const usingTopicTaxonomy = stage.grouping?.field === 'analysis.topic';
      retrievalMeta.grouping = stage.grouping || null;

      for (const t of stage.topics) {
        // The topic name plus its own vocabulary is the query. Using the grievance types
        // seen inside the group keeps the query in the corpus's own words rather than
        // the taxonomy's, which matters when the label is as blunt as "Public Complaint".
        const query = [t.topic, ...(t.grievance_types || []).slice(0, 3)].filter(Boolean).join(' ');
        const res = await retrieval.retrieve(Grievance, {
          tenantId, query, k: RETRIEVE_PER_TOPIC, since: stage.window.since, until: stage.window.until,
          // Scope retrieval to the group Stage A actually counted — but ONLY when the
          // grouping used analysis.topic. If it fell back to grievance_type (corpus not
          // yet backfilled), filtering on analysis.topic would match nothing and every
          // topic would come back with zero evidence.
          topics: usingTopicTaxonomy ? [t.topic] : undefined,
          // The same stance filter Stage A counted with. Without it the evidence set can
          // include posts Stage A deliberately excluded — an 'unrelated' post retrieved
          // as the justification for a campaign the counts never supported.
          stances: topicSvc.CAMPAIGNABLE_STANCES,
        });
        retrievalMeta.mode = retrievalMeta.mode || res.mode;
        retrievalMeta.topics.push({ topic: t.topic, intent: t.intent, posts: t.posts, retrieved: res.docs.length });
        const refs = res.docs.map((d) => asRef(d, t.topic)).filter((r) => r.text);
        if (refs.length) units.push({ topic: t.topic, intent: t.intent, posts: t.posts, anti: t.anti, pro: t.pro, refs });
      }
      retrievalMeta.used = units.length > 0;
    } catch (err) {
      // Retrieval is an optimisation over the recency path, not a prerequisite. If the
      // embedder or the aggregation fails, generation still runs on recent posts.
      retrievalMeta.reason = err.message;
      console.warn(`[campaignSuggestions] retrieval unavailable, using recency: ${err.message}`);
    }
  }

  if (!units.length) {
    // Fallback: one unit over the most recent posts, so a tenant with no classified
    // topics (or a failed retrieval) still gets suggestions rather than an empty page.
    retrievalMeta.reason = retrievalMeta.reason || 'no significant topics — using recent posts';
    const refs = grievances.map((g) => asRef(g, '')).filter((r) => r.text).slice(0, RETRIEVE_PER_TOPIC * 2);
    if (refs.length) units.push({ topic: 'Recent activity', intent: 'counter', posts: grievances.length, anti: 0, pro: 0, refs });
  }

  // Alerts and events are few and already summarised, so they form one extra unit
  // rather than being retrieved over.
  const otherRefs = [
    ...alerts.map((a) => ({
      kind: 'alert', ref_id: a.id || '', text: a.complaint_text || a.title,
      platform: a.platform || '', url: '', author: '', sentiment: '', stance: '', topic: 'Alerts & events', at: a.created_at,
    })),
    ...events.map((e) => ({
      kind: 'event', ref_id: e.id || '', text: [e.name, e.description].filter(Boolean).join(' — '),
      platform: '', url: '', author: '', sentiment: '', stance: '', topic: 'Alerts & events', at: e.created_at,
    })),
  ].filter((r) => r.text).slice(0, RETRIEVE_PER_TOPIC * 2);
  if (otherRefs.length) {
    units.push({ topic: 'Alerts & events', intent: 'counter', posts: otherRefs.length, anti: 0, pro: 0, refs: otherRefs });
  }

  // Number each unit's refs LOCALLY (1..n within the unit). The model only ever sees one
  // topic's posts at a time, so a small local numbering is what it can actually cite
  // accurately — a global 1..48 list is what it previously mis-cited or ignored.
  units.forEach((u) => {
    u.refs = u.refs
      .slice(0, RETRIEVE_PER_TOPIC * 2)
      .map((r, i) => ({ ...r, ref: i + 1, text: String(r.text).replace(/\s+/g, ' ').trim().slice(0, 200) }));
  });

  const samples = units.flatMap((u) => u.refs.map((r) => r.text));

  /**
   * ONE CALL PER TOPIC, not one call for everything.
   *
   * The all-at-once prompt did not survive contact with the 7B model this platform
   * runs: given ~40 mixed samples and a nested schema it answered with a prose
   * summary, then with a sentiment tally, then with an array of strings — all of
   * which parse to zero suggestions, which is why the page silently kept showing the
   * previous batch. Splitting by topic makes each prompt ~1.5KB with one issue and
   * ~8 posts in it, and the model produces the right object reliably.
   *
   * It is also better retrieval hygiene: a suggestion can only cite posts from its own
   * topic, so `source_refs` are correct by construction rather than by trust.
   */
  const SYSTEM_ONE =
`You are a political campaign strategist. Output ONE JSON object, nothing else.

SHAPE:
{"title":"","summary":"","brief":"","sentiment":"positive|negative|neutral|mixed","intent":"amplify|counter","suggested_message":"","suggested_news":[""],"suggested_hashtags":[""],"source_refs":[1,2],"target_platforms":["X","Facebook"],"recommended_niche":"","rationale":""}

RULES:
- title: a CAMPAIGN NAME, 3-8 words, that a person would recognise on a poster. It must NOT be the bare issue name you were given, and must NOT describe sentiment. Good: "Four More Seats, One Clear Mandate", "Pension Arrears Cleared in Kadapa". Bad: "Elections & Politics", "Corruption", "Counter Negative Sentiment".
- summary: one or two sentences on what the posts actually say. INTERNAL — the client reads this, not the creator.
- brief: 4-6 sentences addressed to the CONTENT CREATOR who will post this. Cover, in plain language: what the campaign is about, the angle to take, the tone to use, and one thing to avoid. Write it as instructions to a person. Do NOT mention post counts, sentiment splits, "amplify", "counter", or any internal analysis — the creator is external and must not be shown our monitoring data.
- suggested_message: 1-3 sentences of finished copy to publish, referencing a concrete detail from the posts (a place, scheme, number, claim). NEVER generic lines like "committed to transparency", "serving with integrity", "promoting positive change".
- suggested_hashtags: 3-5 tags, REQUIRED, never empty, no leading '#'. Make them specific to this campaign, not generic party tags alone.
- intent "counter" answers criticism; "amplify" boosts praise.
- suggested_news: 2-4 SHORT FACTUAL talking points drawn from the posts — things a spokesperson could say out loud. NEVER URLs, links, or "https://..." of any kind; you cannot know a real link and a made-up one is a lie.
- source_refs: the ref numbers you actually used. At least one. Required.
- target_platforms from exactly: Instagram, X, YouTube, Facebook.
- Use only the given posts. Invent nothing — no names, numbers, dates or links that are not in the posts.
- Write plain text. Never write HTML entities such as &amp; — use a real "&".`;

  /**
   * Phrases that make a post publishable-looking but meaningless — copy that would fit
   * any party, in any state, on any day. Listing them in the prompt reduces them but does
   * not eliminate them on a 7B model, so the output is checked and regenerated once.
   *
   * Matched on the CAPTION only: a summary may legitimately describe a party as claiming
   * commitment to transparency; the post itself saying it is the failure mode.
   */
  const BOILERPLATE = [
    /committed to (transparency|accountability|serving|providing|improving)/i,
    /with integrity(\s+and\s+\w+)?/i,
    /dedicated to serving/i,
    /promoting positive change/i,
    /(join|let'?s) (us|together) (in )?(promoting|building|working)/i,
    /for the betterment of/i,
    /we (strive|aim) to/i,
  ];
  const isBoilerplate = (text) => {
    const t = String(text || '');
    if (t.trim().length < 20) return true;
    return BOILERPLATE.some((r) => r.test(t));
  };

  const generateOne = async (u) => {
    const user =
`Issue: "${u.topic}" — ${u.posts} posts in the last ${days} days, ${u.anti} critical of us, ${u.pro} supportive. Recommended intent: ${u.intent}.

Posts:
${u.refs.map((r) => `[${r.ref}] (${r.stance || r.kind}) ${r.text}`).join('\n')}

Write ONE campaign for this issue as a single JSON object in the shape given. No other text.`;

    const ask = async (extra) => {
      const raw = await callLLM(SYSTEM_ONE, extra ? `${user}\n\n${extra}` : user, { tenantId });
      const s = raw.indexOf('{');
      const e = raw.lastIndexOf('}');
      if (s < 0 || e < 0) return null;
      const obj = JSON.parse(raw.slice(s, e + 1));
      // A bare object is what we asked for, but accept a one-element wrapper too rather
      // than discarding an otherwise good answer over its packaging.
      const one = Array.isArray(obj?.suggestions) ? obj.suggestions[0] : obj;
      if (!one || typeof one !== 'object' || Array.isArray(one) || !one.title) return null;
      return one;
    };

    try {
      let one = await ask();
      if (!one) return null;

      // One retry, quoting the offending line back. Cheap next to the value of not
      // shipping a post that says nothing — and bounded, so a model that simply cannot
      // do better costs one extra call rather than a loop.
      if (isBoilerplate(one.suggested_message)) {
        console.log(`[campaignSuggestions] "${u.topic}": generic copy, retrying once`);
        const retry = await ask(
          `Your previous suggested_message was rejected as generic:\n"${String(one.suggested_message).slice(0, 200)}"\n`
          + 'Rewrite it so it could ONLY have been written about these specific posts: name the person, place, scheme, number or claim they mention. Do not use "committed to", "with integrity", "dedicated to serving", or "positive change".',
        );
        // Keep the retry only if it is actually better; otherwise the first answer stands.
        if (retry && !isBoilerplate(retry.suggested_message)) one = retry;
      }

      return { ...one, __unit: u };
    } catch (err) {
      console.warn(`[campaignSuggestions] topic "${u.topic}" failed: ${err.message}`);
      return null;
    }
  };

  // Concurrent: the Ollama queue already limits how many actually run at once, so this
  // just stops six topics from being six serial round-trips.
  const parsed = (await Promise.all(units.map(generateOne))).filter(Boolean);
  console.log(`[campaignSuggestions] ${parsed.length}/${units.length} topics produced a campaign`);

  const topTopicNames = topics.slice(0, 6).map(([t]) => t);
  const evidence = {
    grievance_count: grievances.length,
    alert_count: alerts.length,
    event_count: events.length,
    sources: picked,
    top_topics: topTopicNames,
    sample_texts: samples.slice(0, 5),
    // How the evidence was chosen. Stored so a suggestion can be read months later
    // knowing whether it was grounded in retrieved posts or in a recency fallback —
    // the two are not equally trustworthy and the card should not imply they are.
    retrieval: {
      used: retrievalMeta.used,
      mode: retrievalMeta.mode ? `${retrievalMeta.mode.dense}/${retrievalMeta.mode.lexical}` : '',
      topics_considered: retrievalMeta.topics.map((t) => t.topic),
      // Which vocabulary the topics came from. A card grouped on the coarse fallback is
      // not the same quality of claim as one grouped on the campaign taxonomy.
      taxonomy: retrievalMeta.grouping?.taxonomy || '',
      note: retrievalMeta.reason || '',
    },
  };

  /**
   * Resolve the refs a suggestion cited back to the real posts.
   *
   * Anything unrecognised is dropped rather than guessed — a hallucinated ref should
   * show as "no sources cited", which is honest, instead of silently pointing the
   * operator at an unrelated post.
   */
  const resolveSources = (refs, unit) => {
    // Resolve against the unit's OWN refs. Each topic was numbered 1..n independently,
    // so a global index would map "ref 3" to whichever topic happened to be third — a
    // silent mis-attribution that is worse than citing nothing.
    const index = new Map((unit?.refs || []).map((r) => [r.ref, r]));
    const seen = new Set();
    const cited = (Array.isArray(refs) ? refs : [])
      .map((n) => index.get(Number(n)))
      .filter((r) => r && !seen.has(r.ref) && seen.add(r.ref));
    // If the model cited nothing usable, fall back to the top retrieved posts for this
    // topic. They ARE what the suggestion was generated from — the model simply failed
    // to say so — and showing them beats showing an empty list.
    const list = cited.length ? cited : (unit?.refs || []).slice(0, 3);
    return list.slice(0, 8).map(({ kind, ref_id, platform, url, author, sentiment, text, at }) => ({
      kind, ref_id, platform, url, author, sentiment, text, at,
    }));
  };

  // Denominator for the impact score: the biggest topic this run considered.
  const maxTopicPosts = Math.max(1, ...units.map((u) => Number(u.posts) || 0));

  const docs = parsed.slice(0, 8).map((s) => ({
    tenant_id: tenantId,
    type: SAGA_TYPE,
    // The issue this campaign is about, straight from Stage A. Stored so the brief and
    // the card can name it without re-deriving it from the title.
    topic: s.__unit?.topic || '',
    title: pickTitle(s.title, s.__unit),
    summary: decodeEntities(s.summary).slice(0, 1500),
    // The creator-facing brief. Kept separate from `summary` because they have different
    // audiences: summary is our own read of the conversation, brief is instructions to an
    // outside person who must never see our monitoring numbers.
    brief: decodeEntities(s.brief).slice(0, 2000),
    sentiment: ['positive', 'negative', 'neutral', 'mixed'].includes(s.sentiment) ? s.sentiment : 'mixed',
    /**
     * Intent comes from the COUNTS, not from the model.
     *
     * Stage A already decides this by comparing how many posts in the topic are critical
     * of the client against how many are supportive — an arithmetic fact about the
     * window. Asked to decide it as well, the 7B model returned "amplify" for all six
     * topics including Corruption (43 critical vs 25 supportive), and then wrote a
     * DEFENCE as the message: a counter-campaign mislabelled as amplification, which
     * routes it to the wrong reviewer and the wrong influencer brief.
     *
     * The model chooses what to SAY. The database decides which direction.
     */
    intent: s.__unit?.intent === 'counter' || s.__unit?.intent === 'amplify'
      ? s.__unit.intent
      : (s.intent === 'counter' ? 'counter' : 'amplify'),
    /**
     * Impact and urgency are computed, not asked for.
     *
     * The model returned 0 for both on most topics, which rendered as "Impact 0 ·
     * Urgency 0" — a number that looks broken and, when it was non-zero, was an
     * unfounded guess anyway. Both are now derived from the same aggregation that chose
     * the topic:
     *   impact  = how big this issue is next to the biggest issue in the window
     *   urgency = how one-sided it is (a 43-to-25 pile-on needs answering sooner than
     *             an evenly split conversation)
     * Floored rather than allowed to reach 0: a topic that cleared Stage A's minimum is
     * by definition not zero-impact.
     */
    impact_score: scoreImpact(s.__unit, maxTopicPosts),
    urgency_score: scoreUrgency(s.__unit),
    // Derived too, NOT taken from the model. Keeping the model's value here produced a
    // card badged "high" beside "Impact 20 · Urgency 72" — a badge contradicting the two
    // numbers printed next to it, which makes both untrustworthy.
    priority: derivePriority(s.__unit, maxTopicPosts),
    suggested_message: decodeEntities(s.suggested_message).slice(0, 2000),
    /**
     * Talking points — facts to work into the post, never links.
     *
     * The model was emitting placeholder URLs ("https://example.com/news/…") because the
     * field is called suggested_news. It has no way to know a real URL, so every one of
     * those was fabricated and shown to the operator as if it were a source. Anything
     * URL-shaped is dropped here as well as being forbidden in the prompt, because a
     * fabricated citation is worse than no citation.
     */
    suggested_news: Array.isArray(s.suggested_news)
      ? s.suggested_news
          .map((x) => decodeEntities(x).trim())
          .filter((x) => x && !/https?:\/\/|www\.|example\.com/i.test(x))
          .map((x) => x.slice(0, 300))
          .slice(0, 6)
      : [],
    suggested_hashtags: pickHashtags(s.suggested_hashtags, s.__unit),
    // Canonicalised, because both candidate sources are lowercase: the model echoes the
    // `active_platforms` we hand it, and the fallback is that same observed list.
    target_platforms: (() => {
      const named = normalizePlatforms(s.target_platforms);
      return named.length ? named.slice(0, 8) : normalizePlatforms(platforms);
    })(),
    recommended_niche: String(s.recommended_niche || '').slice(0, 120),
    rationale: String(s.rationale || '').slice(0, 1000),
    // Batch-wide counts plus the posts THIS suggestion actually cited.
    evidence: {
      ...evidence,
      // Scale of the issue, so a reviewer sees "169 posts, 115 supportive" rather than
      // only the batch-wide pool size.
      topic_posts: Number(s.__unit?.posts) || 0,
      topic_anti: Number(s.__unit?.anti) || 0,
      topic_pro: Number(s.__unit?.pro) || 0,
      source_posts: resolveSources(s.source_refs, s.__unit),
    },
    status: 'new',
    generated_by: generatedBy,
    generated_by_role: generatedByRole,
    history: [{ action: 'generated', by: generatedBy, role: generatedByRole, note: `${picked.join(', ')} · ${days}d`, at: new Date() }],
    generated_at: new Date(),
  }));

  // Replace this tenant's existing "new" suggestions; never touch dismissed/converted.
  //
  // Insert BEFORE deleting, and delete only the batch we saw going in. Deleting first
  // meant any failed insert — a schema mismatch, a dropped connection — wiped the
  // previous batch and left the page empty with nothing to fall back on. Likewise, a
  // run that parses nothing keeps the old suggestions rather than clearing the screen.
  if (!docs.length) {
    return CampaignSuggestion.find({ tenant_id: tenantId, status: 'new' })
      .sort({ impact_score: -1, urgency_score: -1 }).lean();
  }

  const superseded = (await CampaignSuggestion
    .find({ tenant_id: tenantId, status: 'new' }).select('id').lean()).map((d) => d.id);

  await CampaignSuggestion.insertMany(docs);
  if (superseded.length) {
    // ARCHIVE, do not delete. Pressing Generate twice used to destroy the first run
    // outright — including suggestions the operator was still considering, and any
    // chance of comparing one run against the next.
    await CampaignSuggestion.updateMany(
      { tenant_id: tenantId, status: 'new', id: { $in: superseded } },
      { $set: { status: 'superseded' } },
    );
  }

  // Bounded history. Without this, a tenant generating daily accumulates suggestions
  // forever; with it, the archive covers the window anyone would actually look back
  // over. Only 'superseded' is pruned — a dismissal or a conversion is a decision
  // someone made and is kept regardless of age.
  const retentionCutoff = new Date(Date.now() - SUGGESTION_RETENTION_DAYS * 86400000);
  await CampaignSuggestion.deleteMany({
    tenant_id: tenantId,
    status: 'superseded',
    generated_at: { $lt: retentionCutoff },
  }).catch((err) => console.warn(`[campaignSuggestions] retention prune skipped: ${err.message}`));

  return CampaignSuggestion.find({ tenant_id: tenantId, status: 'new' })
    .sort({ impact_score: -1, urgency_score: -1 }).lean();
}

module.exports = { generateForTenant };
