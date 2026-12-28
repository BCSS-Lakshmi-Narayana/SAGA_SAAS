/**
 * Classify `analysis.topic` on grievances that predate the field.
 *
 *   node src/scripts/backfill-grievance-topics.js --dry-run
 *   node src/scripts/backfill-grievance-topics.js --limit 25
 *   node src/scripts/backfill-grievance-topics.js
 *   node src/scripts/backfill-grievance-topics.js --restale   # re-read older taxonomy versions
 *
 * WHY A DEDICATED SCRIPT RATHER THAN RE-RUNNING FULL ANALYSIS
 * ----------------------------------------------------------
 * analyzeContent() would produce the topic, but it also redoes sentiment, stance,
 * beneficiary, risk, forensics and translation — a large multi-job prompt per post, and
 * every one of those fields is ALREADY correct on these documents. Re-running it would
 * cost several times more GPU time and risk overwriting good classifications with a
 * fresh model's differing opinion.
 *
 * So this asks one narrow question — which of the 16 topics is this post about — with a
 * short prompt and constrained JSON decoding. Measured at ~10s/post against the shared
 * Ollama server, so ~500 posts is roughly 90 minutes in the bulk lane.
 *
 * RESUMABLE: `analysis.topic` is the cursor. Posts that classify to nothing usable are
 * stamped with topic:null and the taxonomy version, so they are not retried forever —
 * `--restale` is how you deliberately revisit them after changing the taxonomy.
 */

const mongoose = require('mongoose');
const path = require('path');
const axios = require('axios');
require('dotenv').config({ path: path.join(__dirname, '../../.env') });

const Tenant = require('../models/Tenant');
const Grievance = require('../models/Grievance');
const { runWithTenant } = require('../config/tenantContext');
const { openTenant } = require('../config/tenantConnections');
const { BASE_URL, MODEL } = require('../services/pipeline/ollamaConfig');
const ollamaQueue = require('../services/pipeline/ollamaQueue');
const { CAMPAIGN_TOPICS, TOPIC_TAXONOMY_VERSION, normalizeCampaignTopic } = require('../services/llmService');

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const val = (f, d = null) => { const i = argv.indexOf(f); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };

const DRY_RUN = has('--dry-run');
const RESTALE = has('--restale');
const ONLY_TENANT = val('--tenant');
const DAYS = Number(val('--days', '0')) || 0;
const LIMIT = Number(val('--limit', '0')) || 0;
const BATCH = Math.max(1, Number(val('--batch', '25')) || 25);
const CONCURRENCY = Math.max(1, Number(val('--concurrency', '2')) || 2);

const log = (m) => console.log(`[backfill:topics] ${m}`);

const SYSTEM = `You classify a social-media post into ONE campaign topic.

Allowed topics (use the exact string):
${CAMPAIGN_TOPICS.join(', ')}

Output ONE JSON object: {"topic":"<one of the allowed>"}

Rules:
- Pick the topic the post is ABOUT (the civic or policy subject), not its tone.
- "Elections & Politics" is for party/candidate/campaign talk that names no service issue.
- "None" only for spam, advertising, unintelligible text, or pure personal abuse with no issue.
- Posts may be Telugu, English, or mixed. Classify either way.`;

/**
 * Documents still needing a topic.
 *
 * `analysis.topic: null` covers both the field being absent (every pre-migration
 * document) and an explicit null. Without --restale a post already stamped at the
 * current taxonomy version is left alone, which is what makes re-runs cheap.
 */
const pendingFilter = (tenantId, cutoff) => {
  const base = { tenant_id: tenantId, is_active: { $ne: false } };
  if (cutoff) base.post_date = { $gte: cutoff };
  if (!RESTALE) return { ...base, 'analysis.topic': null, 'analysis.topic_taxonomy_version': null };
  return {
    ...base,
    $or: [
      { 'analysis.topic_taxonomy_version': null },
      { 'analysis.topic_taxonomy_version': { $lt: TOPIC_TAXONOMY_VERSION } },
    ],
  };
};

const textOf = (d) => String(d.content?.text || '').replace(/\s+/g, ' ').trim().slice(0, 600);

/** One classification call. Returns a canonical topic or null — never a guess. */
const classify = async (text, tenantId) => {
  const raw = await ollamaQueue.run(async () => {
    const res = await axios.post(`${BASE_URL}/api/chat`, {
      model: MODEL,
      stream: false,
      format: 'json',                 // prompt-level "return JSON" is not reliable on 7B
      options: { temperature: 0.1 },  // classification, not generation
      messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: text }],
    }, { timeout: parseInt(process.env.OLLAMA_TIMEOUT_MS || '120000', 10) });
    return res.data?.message?.content || '';
  }, {
    key: `${tenantId}::_topics`,
    // Never in front of a user: this is catch-up work on history.
    priority: 'bulk',
  });

  const s = raw.indexOf('{');
  const e = raw.lastIndexOf('}');
  if (s < 0 || e < 0) return null;
  try {
    return normalizeCampaignTopic(JSON.parse(raw.slice(s, e + 1)).topic);
  } catch {
    return null;
  }
};

/** Run `fn` over `items` with a fixed number of workers. */
const pool = async (items, n, fn) => {
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const idx = i; i += 1;
      await fn(items[idx]);
    }
  });
  await Promise.all(workers);
};

const backfillTenant = async (tenant, cutoff) => {
  const tenantId = tenant.id;
  const stats = { scanned: 0, classified: 0, none: 0, empty: 0, failed: 0 };
  const dist = new Map();

  const total = await Grievance.countDocuments(pendingFilter(tenantId, cutoff));
  if (!total) { log(`${tenant.slug || tenantId}: nothing pending`); return { stats, dist }; }

  const target = LIMIT ? Math.min(LIMIT, total) : total;
  log(`${tenant.slug || tenantId}: ${total} pending, processing ${target} (~${((target * 10) / 60 / CONCURRENCY).toFixed(0)} min at ~10s/post x${CONCURRENCY})`);
  if (DRY_RUN) { stats.scanned = target; return { stats, dist }; }

  while (!LIMIT || stats.scanned < LIMIT) {
    const remaining = LIMIT ? LIMIT - stats.scanned : BATCH;
    // Re-query rather than skip: processed documents stop matching the filter, so a
    // growing skip would step over unprocessed ones.
    const batch = await Grievance.find(pendingFilter(tenantId, cutoff))
      .select('id content.text')
      .sort({ post_date: -1 })          // newest first — campaigns are about now
      .limit(Math.min(BATCH, remaining))
      .lean();
    if (!batch.length) break;

    const ops = [];
    await pool(batch, CONCURRENCY, async (doc) => {
      stats.scanned += 1;
      const text = textOf(doc);
      if (!text) {
        // Stamp it so the cursor advances; otherwise this document comes back in every
        // subsequent batch and the loop never terminates.
        ops.push({ updateOne: { filter: { _id: doc._id }, update: { $set: { 'analysis.topic': null, 'analysis.topic_taxonomy_version': TOPIC_TAXONOMY_VERSION } } } });
        stats.empty += 1;
        return;
      }
      let topic;
      try {
        topic = await classify(text, tenantId);
      } catch (err) {
        // Leave it unstamped so a later run retries it — a transient Ollama failure
        // should not permanently mark a post as unclassifiable.
        stats.failed += 1;
        return;
      }
      ops.push({
        updateOne: {
          filter: { _id: doc._id },
          update: { $set: { 'analysis.topic': topic, 'analysis.topic_taxonomy_version': TOPIC_TAXONOMY_VERSION } },
        },
      });
      if (topic) { stats.classified += 1; dist.set(topic, (dist.get(topic) || 0) + 1); } else { stats.none += 1; }
    });

    if (ops.length) await Grievance.bulkWrite(ops, { ordered: false });
    log(`  ${tenant.slug || tenantId}: ${stats.classified} classified, ${stats.none} none, ${stats.empty} empty, ${stats.failed} failed (${stats.scanned}/${target})`);
  }

  return { stats, dist };
};

const main = async () => {
  const cutoff = DAYS ? new Date(Date.now() - DAYS * 86400000) : null;
  log(`taxonomy v${TOPIC_TAXONOMY_VERSION} (${CAMPAIGN_TOPICS.length} topics) model=${MODEL}`);
  log(`window=${DAYS ? `${DAYS}d` : 'all'} dryRun=${DRY_RUN} restale=${RESTALE}${LIMIT ? ` limit=${LIMIT}` : ''} concurrency=${CONCURRENCY}`);

  await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.DB_NAME || undefined });

  const tenants = await Tenant.find(ONLY_TENANT ? { id: ONLY_TENANT } : {}).select('id slug db_name').lean();
  if (!tenants.length) { log('no tenants matched'); await mongoose.disconnect(); return; }

  const totals = { scanned: 0, classified: 0, none: 0, empty: 0, failed: 0 };
  const allDist = new Map();

  // Sequential across tenants: they contend for the same Ollama slots, so running them
  // in parallel would not finish sooner and would make the per-tenant ETA meaningless.
  for (const t of tenants) {
    await runWithTenant({ tenant: t, tenantId: t.id, connection: await openTenant(t) }, async () => {
      const { stats, dist } = await backfillTenant(t, cutoff);
      Object.keys(totals).forEach((k) => { totals[k] += stats[k]; });
      dist.forEach((v, k) => allDist.set(k, (allDist.get(k) || 0) + v));
    });
  }

  log(`ALL DONE — classified ${totals.classified}, none ${totals.none}, empty ${totals.empty}, failed ${totals.failed}`);
  if (allDist.size) {
    log('topic distribution:');
    [...allDist.entries()].sort((a, b) => b[1] - a[1]).forEach(([k, v]) => log(`   ${String(v).padStart(4)}  ${k}`));
  }
  await mongoose.disconnect();
};

main().catch(async (err) => {
  console.error('[backfill:topics] fatal:', err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
