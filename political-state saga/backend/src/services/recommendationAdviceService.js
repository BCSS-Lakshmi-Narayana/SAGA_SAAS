/**
 * recommendationAdviceService — turns a finding into advice worth reading
 * (tracker T4.4).
 *
 * The recommendation engine that produces findings is deterministic: it scans
 * issues, districts and outlets, scores each on measured numbers, and ranks
 * them. That part stays deterministic, because every figure is auditable and
 * drillable.
 *
 * What it cannot do is say anything specific about what to DO. The action line
 * is one of a handful of hand-written sentences, so the diagnosis changes daily
 * while the advice never does — "brief the department and answer the
 * complaints" — even when the engine has already worked out that the criticism
 * is about one scheme, concentrated in two districts, and that the opposition
 * posted three times while we said nothing.
 *
 * This hands that evidence to the model and asks for the action ONLY. Nothing
 * else about a brief becomes generated: every number, count, ranking and link
 * still comes from the database.
 *
 * ── THE CACHE IS KEYED BY TENANT ───────────────────────────────────────────
 * The original cached advice in one module-level Map keyed on the finding's own
 * numbers. Two tenants can produce findings with identical shapes — same kind,
 * same topic label, same counts — from completely different posts about
 * different parties. A text-only key would serve one tenant's advice, naming
 * one tenant's scheme and opposition, inside the other tenant's brief. So the
 * tenant id is part of every key.
 *
 * ── PINNED TO THE LOCAL MODEL ──────────────────────────────────────────────
 * The prompt carries verbatim posts. The provider default allows falling back
 * to a hosted model, which would send that content to a third party with
 * nothing on the page changing to say so. This advice runs on the local model
 * or it does not run, and the written template takes over.
 *
 * ── OFF BY DEFAULT ─────────────────────────────────────────────────────────
 * The written templates are vetted; generated advice is not. A model asked for
 * an action has produced lines no one would want in front of a client. So this
 * ships disabled and is turned on deliberately, per deployment.
 *
 * Failure is expected and handled throughout: if the model is down, slow, or
 * returns something unusable, the caller keeps the sentence it already had.
 */

const { withForcedProvider } = require('./llmProvider');
const { getTenantId } = require('../config/tenantContext');

const num = (name, fallback) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

/**
 * Per-call ceiling. Generous, because a call that overruns the page budget
 * below still completes in the background and warms the cache for next time;
 * abandoning it early would waste the work entirely.
 */
const TIMEOUT_MS = num('ADVICE_TIMEOUT_MS', 45000);

/**
 * How long the PAGE waits. Whatever has arrived by then is used; the rest keep
 * running and are picked up on the next request. This is the number that
 * decides how fast the brief loads.
 */
const BUDGET_MS = num('ADVICE_BUDGET_MS', 12000);

/** Only the findings a reader will actually get to deserve a model call. */
const MAX_FINDINGS = num('ADVICE_MAX', 8);

/** Lower is steadier wording run to run; higher reads less like a template. */
const TEMPERATURE = Number.isFinite(Number(process.env.ADVICE_TEMPERATURE))
  ? Number(process.env.ADVICE_TEMPERATURE) : 0.3;

const MAX_TOKENS = num('ADVICE_MAX_TOKENS', 160);

/** Reject a reply that is obviously not one instruction. */
const MIN_CHARS = num('ADVICE_MIN_CHARS', 15);
const MAX_CHARS = num('ADVICE_MAX_CHARS', 400);

const ENABLED = String(process.env.ADVICE_ENABLED ?? 'false').toLowerCase() === 'true';

/** Consecutive empty rounds before generation pauses, and for how long. */
const BREAKER_AFTER = num('ADVICE_BREAKER_AFTER', 2);
const BREAKER_MINUTES = num('ADVICE_BREAKER_MINUTES', 10);

/* ── circuit breaker ────────────────────────────────────────────────────── */

/**
 * Deliberately GLOBAL, not per tenant.
 *
 * What fails here is the model endpoint, and that endpoint is shared by every
 * tenant in the process. A per-tenant breaker would make each tenant discover
 * the same outage separately, paying a full page budget each time, which is the
 * cost this exists to avoid. The trade is that one tenant's failures pause
 * generation for the others — acceptable, because the fallback is a vetted
 * sentence rather than a broken page.
 */
let consecutiveFailures = 0;
let breakerUntil = 0;
const breakerOpen = () => Date.now() < breakerUntil;

/* ── cache ──────────────────────────────────────────────────────────────── */

const cache = new Map();
const CACHE_TTL_MS = num('ADVICE_CACHE_MINUTES', 15) * 60 * 1000;
const CACHE_MAX = num('ADVICE_CACHE_MAX', 300);

/**
 * Regenerating identical advice on every page load wastes GPU time and makes
 * the page slower for no gain, so it is cached against the finding's own
 * numbers: the key changes only when the finding materially changes.
 *
 * The tenant id leads the key. See the note at the top of this file.
 */
const keyFor = (r, tenantId) => [
  String(tenantId || '_none'),
  r.kind,
  r.topic || r.headline,
  r.evidence?.anti ?? r.evidence?.adverse ?? r.evidence?.hostile ?? '',
  r.evidence?.pro ?? '',
  (r.themes || []).map((t) => t.term).join('|'),
].join('::');

const readCache = (k) => {
  const hit = cache.get(k);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) { cache.delete(k); return null; }
  return hit.value;
};

const writeCache = (k, value) => {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(k, { value, at: Date.now() });
};

/** Drop one tenant's cached advice, or all of it. */
const invalidateAdviceCache = (tenantId) => {
  if (tenantId === undefined || tenantId === null) { cache.clear(); return; }
  const prefix = `${String(tenantId)}::`;
  for (const k of [...cache.keys()]) if (k.startsWith(prefix)) cache.delete(k);
};

/* ── prompt ─────────────────────────────────────────────────────────────── */

/** Trim a post to something worth sending without blowing the context. */
const snippet = (t, n = 220) => String(t || '').replace(/\s+/g, ' ').slice(0, n);

/**
 * The reader is the client's own office, so the prompt asks for an instruction
 * they can act on this week — not analysis, which the card already shows above
 * the action line.
 *
 * Every name in here comes from `ctx`, which the caller fills from the TENANT's
 * configuration. Nothing about any particular client is written into this file.
 */
const buildPrompt = (r, ctx = {}) => {
  const ev = r.evidence || {};
  const themes = (r.themes || []).map((t) => `${t.term} (in ${t.posts} posts)`).join(', ');
  const quotes = (r.quotes || []).map((q, i) => `${i + 1}. "${snippet(q)}"`).join('\n');

  const principal = ctx.principal_title || 'The head of our party';
  const where = ctx.state ? ` of ${ctx.state}` : '';
  const party = ctx.party ? `Our party is ${ctx.party}.` : '';

  return `${principal}${where} is reading this. ${party}
You are their chief of staff writing the single line of advice under a finding.

A monitoring system found this in the last ${ctx.days || 7} days. Every figure is measured, not estimated.

FINDING: ${r.headline}
${r.detail || ''}
${themes ? `WORDS RECURRING IN THE CRITICISM: ${themes}` : ''}
${ev.pro !== undefined ? `SUPPORTIVE: ${ev.pro}   OPPOSING: ${ev.anti}` : ''}
${ev.opposition !== undefined ? `OPPOSITION POSTED: ${ev.opposition}   WE POSTED: ${ev.ours}` : ''}
${ctx.districts ? `CONCENTRATED IN: ${ctx.districts}` : ''}
${quotes ? `WHAT PEOPLE ACTUALLY WROTE:\n${quotes}` : ''}

Write the single action the office should take this week.

Rules:
- The principal is the reader. NEVER say "brief the leader", "inform" or "advise" them — they already know, they are looking at it. Write what THEY should order.
- Name the actual grievance from the quotes above, not the topic label. If a post names a scheme, a machine, a scandal or an amount, use it.
- One or two sentences, under 40 words. Plain English. Start with a verb.
- Do not repeat the numbers; they are on screen directly above your sentence.
- Invent nothing. Every fact must come from the evidence above.
- If the evidence is too thin for a specific action, say what to establish first.

Reply with EXACTLY one JSON object, no markdown:
{"action": "your sentence"}`;
};

/* ── generation ─────────────────────────────────────────────────────────── */

/** One finding to one action sentence, or null if the model cannot help. */
const adviseOne = async (r, ctx = {}) => {
  const tenantId = ctx.tenantId || getTenantId();
  const key = keyFor(r, tenantId);
  const cached = readCache(key);
  if (cached) return cached;

  try {
    const { chatJson } = require('./llmGateway');
    const out = await withForcedProvider('ollama', () => chatJson({
      prompt: buildPrompt(r, ctx),
      temperature: TEMPERATURE,
      maxTokens: MAX_TOKENS,
      timeoutMs: TIMEOUT_MS,
      tenantId,
    }));
    const action = String(out?.action || '').trim();
    // Guard against an empty reply, a refusal, or the model returning an essay.
    if (!action || action.length < MIN_CHARS || action.length > MAX_CHARS) return null;
    writeCache(key, action);
    return action;
  } catch (err) {
    console.warn(`[advice] ${r.kind}: ${err.message}`);
    return null;
  }
};

/**
 * Rewrites the `action` on the highest-impact findings, in parallel, and leaves
 * the rest with their template sentence. Never throws and never rejects: a
 * dashboard must render even when the model is unavailable.
 *
 * Returns the same array, with `action_source` marking which came from the
 * model — so the page can be honest about what is generated and what is not.
 */
const adviseAll = async (recommendations, ctx = {}) => {
  const list = Array.isArray(recommendations) ? recommendations : [];
  if (!list.length) return list;

  if (!ENABLED || breakerOpen()) {
    for (const r of list) r.action_source = 'template';
    return list;
  }

  const targets = list.slice(0, MAX_FINDINGS);

  // Each job runs to completion regardless — it writes to the cache when it
  // lands, so a slow first load pays for a fast second one.
  const jobs = targets.map((r) => adviseOne(r, ctx).catch(() => null));

  let expired = false;
  let timer = null;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => { expired = true; resolve(null); }, BUDGET_MS);
    if (timer.unref) timer.unref();
  });

  // The page waits BUDGET_MS for them collectively, not per call.
  const settled = await Promise.race([Promise.all(jobs), deadline]);
  if (timer) clearTimeout(timer);

  const actions = settled || await Promise.all(
    // Budget blown: take only what has already resolved, leave the rest running.
    jobs.map((j) => Promise.race([j, Promise.resolve(undefined)])),
  );

  actions.forEach((action, i) => {
    if (action) {
      targets[i].action = action;
      targets[i].action_source = 'model';
    } else {
      targets[i].action_source = 'template';
    }
  });
  for (const r of list.slice(MAX_FINDINGS)) r.action_source = 'template';

  const produced = actions.filter(Boolean).length;
  if (produced > 0) {
    consecutiveFailures = 0;
  } else {
    consecutiveFailures += 1;
    if (consecutiveFailures >= BREAKER_AFTER) {
      breakerUntil = Date.now() + BREAKER_MINUTES * 60 * 1000;
      consecutiveFailures = 0;
      console.warn(`[advice] no advice produced ${BREAKER_AFTER}x — pausing generation for `
        + `${BREAKER_MINUTES}m so briefs stay fast. It resumes on its own; check the model `
        + 'endpoint is reachable and fast enough.');
    }
  }
  if (expired && produced > 0) {
    console.info('[advice] page budget reached; the rest will be ready next load');
  }

  return list;
};

/** Inspect state without generating. Used by the tenancy verifier. */
const adviceStats = () => ({
  enabled: ENABLED,
  breaker_open: breakerOpen(),
  breaker_until: breakerUntil ? new Date(breakerUntil).toISOString() : null,
  cached: cache.size,
  cache_ttl_ms: CACHE_TTL_MS,
  budget_ms: BUDGET_MS,
  max_findings: MAX_FINDINGS,
});

module.exports = {
  adviseAll,
  adviseOne,
  buildPrompt,
  keyFor,
  invalidateAdviceCache,
  adviceStats,
  ENABLED,
};
