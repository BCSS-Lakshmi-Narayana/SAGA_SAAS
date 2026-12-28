/**
 * Backfill `Content.political` (stance / beneficiary / client_sentiment …) for records
 * that were stored before those fields existed on the schema.
 *
 * WHY THIS EXISTS
 * ---------------
 * analyzeContent() has always returned the target-aware political verdict, but
 * Content never declared the fields, so Mongoose dropped them on write. Every
 * historical post therefore carries only a generic positive/neutral/negative
 * sentiment — which cannot distinguish "negative about us" from "positive about the
 * opposition". The campaign engine groups on exactly that distinction, so it cannot
 * run over history until this has been filled in.
 *
 * THE COST, STATED PLAINLY
 * ------------------------
 * Classification is an LLM call per post. The whole platform shares ONE Ollama server
 * with OLLAMA_MAX_CONCURRENCY (default 2) slots, and a warm political-sentiment call
 * takes roughly 2s — so throughput is on the order of one post per second, i.e.
 *
 *     20,000 posts  ≈  5-6 hours of GPU time, PER TENANT
 *
 * That is why this script:
 *   • runs every call in the 'bulk' lane, so live investigations and routine
 *     monitoring always overtake it (see services/pipeline/ollamaQueue.js);
 *   • processes newest-first, because a campaign about last month matters and one
 *     about two years ago does not;
 *   • takes --days so you can classify the window the campaign engine actually
 *     queries instead of all history;
 *   • is resumable — `political.classified_at` is the cursor, so it can be stopped
 *     with Ctrl-C and restarted without redoing work.
 *
 * Recommendation: do NOT backfill everything. Run --days 90 first; that is the
 * window campaigns are generated from. Older posts can be left unclassified and
 * filled in later, or never.
 *
 * USAGE
 *   node src/scripts/backfill-content-political.js --dry-run --days 90
 *   node src/scripts/backfill-content-political.js --days 90
 *   node src/scripts/backfill-content-political.js --tenant <tenantId> --days 30
 *   node src/scripts/backfill-content-political.js --days 90 --limit 500   # a taste first
 *   node src/scripts/backfill-content-political.js --restale               # re-read old classifier versions
 */

const mongoose = require('mongoose');
const connectDB = require('../config/db');
/**
 * Connect through config/db, never mongoose.connect directly.
 *
 * DB_NAME names the database the Tenant registry lives in, and it is NOT in
 * MONGODB_URI. A script that calls mongoose.connect(MONGODB_URI) on its own
 * lands on the URI's default database, finds no tenants, and prints "no
 * tenants" — which reads as "there is no data" rather than "I opened the wrong
 * database". Six scripts had drifted that way.
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../.env') });

const Tenant = require('../models/Tenant');
const Content = require('../models/Content');
const { runWithTenant } = require('../config/tenantContext');
const { openTenant } = require('../config/tenantConnections');
const { analyzeContent } = require('../services/analysisService');
const ctxSvc = require('../services/pipeline/tenantContextService');
const {
  buildPoliticalBlock, isUsableVerdict, CLASSIFIER_VERSION,
} = require('../utils/politicalBlock');
const { loadLocationConfig, detectContentLocation } = require('../utils/contentLocation');

// ── args ─────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const val = (f, d = null) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};

const DRY_RUN = has('--dry-run');
const RESTALE = has('--restale');
const ONLY_TENANT = val('--tenant');
const DAYS = Number(val('--days', '90')) || 90;
const LIMIT = Number(val('--limit', '0')) || 0; // 0 = no cap
const BATCH = Math.max(1, Number(val('--batch', '50')) || 50);

// Progress is the only reassurance during a multi-hour run.
const log = (msg) => console.log(`[backfill:political] ${msg}`);

/**
 * Posts still needing a verdict.
 *
 * `classified_at: null` covers both "field absent" (pre-migration documents) and an
 * explicit null. With --restale we also re-read anything classified by an older
 * classifier version.
 */
const pendingFilter = (tenantId, cutoff) => {
  const base = {
    tenant_id: tenantId,
    published_at: { $gte: cutoff },
    is_deleted: { $ne: true },
  };
  if (!RESTALE) return { ...base, 'political.classified_at': null };
  return {
    ...base,
    $or: [
      { 'political.classified_at': null },
      { 'political.classifier_version': { $lt: CLASSIFIER_VERSION } },
    ],
  };
};

// The text the classifier reads. Content stores the post body in `text` (required)
// and, where a linked page was fetched, its body in `scraped_content` — there is no
// top-level title/description on this model (those live inside url_cards[]). A post
// with nothing readable is marked done rather than retried forever.
const textOf = (doc) =>
  [doc.text, doc.scraped_content].filter(Boolean).join('\n').trim();

const backfillTenant = async (tenant, cutoff) => {
  const tenantId = tenant.id;
  let scanned = 0;
  let classified = 0;
  let skippedEmpty = 0;
  let failed = 0;

  // One context lookup per tenant rather than per post — it is the same for all of
  // them and it is what tells the classifier who "the client" is.
  const tenantContext = await ctxSvc.getContext(tenantId).catch(() => null);
  // Likewise the AC/village index. Null when the tenant has no location config, in
  // which case every post is stored with location_found:false rather than guessed.
  const locCfg = await loadLocationConfig(tenantId);
  if (!locCfg) log(`${tenant.slug || tenantId}: no location config — constituency will be blank`);

  const total = await Content.countDocuments(pendingFilter(tenantId, cutoff));
  if (!total) { log(`${tenant.slug || tenantId}: nothing pending`); return { scanned, classified, skippedEmpty, failed }; }

  const target = LIMIT ? Math.min(LIMIT, total) : total;
  const hours = (target / 3600).toFixed(1);
  log(`${tenant.slug || tenantId}: ${total} pending, processing ${target} (~${hours}h at ~1/s)`);
  if (DRY_RUN) return { scanned: target, classified: 0, skippedEmpty: 0, failed: 0 };

  while (!LIMIT || classified + skippedEmpty + failed < LIMIT) {
    // Re-query rather than paginate with skip: each batch's documents stop matching
    // the filter once written, so a growing skip would step over unprocessed posts.
    const remaining = LIMIT ? LIMIT - (classified + skippedEmpty + failed) : BATCH;
    const batch = await Content.find(pendingFilter(tenantId, cutoff))
      .sort({ published_at: -1 })         // newest first — recent posts are what campaigns use
      .limit(Math.min(BATCH, remaining))
      .lean();
    if (!batch.length) break;

    for (const doc of batch) {
      scanned += 1;
      const text = textOf(doc);

      if (!text) {
        // Nothing to classify. Stamp it so the cursor advances instead of returning
        // this same document on every subsequent batch — an infinite loop otherwise.
        await Content.updateOne(
          { _id: doc._id },
          { $set: { political: { classified_at: new Date(), classifier_version: CLASSIFIER_VERSION, provider: 'skipped_empty' } } }
        );
        skippedEmpty += 1;
        continue;
      }

      try {
        const result = await analyzeContent(text, {
          platform: doc.platform || '',
          skipForensics: true,          // risk/policy mapping was already done on ingest
          tenantId,
          tenantContext,
          // Content carries no per-document constituency, so the whole tenant shares
          // one fairness bucket here. That is correct for a backfill — it is bulk
          // priority and must not claim several buckets' worth of turns.
          constituency: tenantContext?.constituency || null,
          // Never in front of a user. This is the whole reason the lane exists.
          priority: 'bulk',
        });

        if (!isUsableVerdict(result)) {
          // No stance came back — leave it unstamped so a later run retries it.
          failed += 1;
          continue;
        }

        // Same three writes the live path makes (monitorService's contentPatch), so
        // a post classified here is indistinguishable from one classified on arrival.
        // Only resolve location for posts that lack it — re-running the matcher over
        // already-located posts would repeat its Telugu translation calls for nothing.
        const location = doc.detected_location?.location_found
          ? undefined
          : await detectContentLocation(text, locCfg);

        await Content.updateOne(
          { _id: doc._id },
          {
            $set: {
              grievance_type: result.grievance_type || 'Normal',
              topic: result.topic || null,
              topic_taxonomy_version: result.topic_taxonomy_version || null,
              political: buildPoliticalBlock(result),
              ...(location ? { detected_location: location } : {}),
            },
          }
        );
        classified += 1;
      } catch (err) {
        failed += 1;
        log(`  ${doc.id || doc._id}: ${err.message}`);
      }

      if ((classified + failed) % 100 === 0 && classified + failed > 0) {
        log(`  ${tenant.slug || tenantId}: ${classified} classified, ${failed} failed, ${skippedEmpty} empty`);
      }
    }
  }

  log(`${tenant.slug || tenantId}: done — ${classified} classified, ${failed} failed, ${skippedEmpty} empty`);
  return { scanned, classified, skippedEmpty, failed };
};

const main = async () => {
  const cutoff = new Date(Date.now() - DAYS * 24 * 60 * 60 * 1000);
  log(`window=${DAYS}d (since ${cutoff.toISOString().slice(0, 10)}) dryRun=${DRY_RUN} restale=${RESTALE}${LIMIT ? ` limit=${LIMIT}` : ''}`);

  await connectDB();

  const tenantQuery = ONLY_TENANT ? { id: ONLY_TENANT } : {};
  const tenants = await Tenant.find(tenantQuery).select('id slug type db_name').lean();
  if (!tenants.length) { log('no tenants matched'); await mongoose.disconnect(); return; }

  const totals = { scanned: 0, classified: 0, skippedEmpty: 0, failed: 0 };

  // Strictly sequential across tenants. They all contend for the same 2 Ollama slots,
  // so running them in parallel would not finish sooner — it would only spread the
  // contention and make the per-tenant ETA meaningless.
  for (const t of tenants) {
    // Content is a tenantModel: it resolves its collection from the tenant in
    // AsyncLocalStorage. Without this wrapper every query would fail closed.
    await runWithTenant({ tenant: t, tenantId: t.id, connection: await openTenant(t) }, async () => {
      const r = await backfillTenant(t, cutoff);
      Object.keys(totals).forEach((k) => { totals[k] += r[k]; });
    });
  }

  log(`ALL DONE — scanned ${totals.scanned}, classified ${totals.classified}, failed ${totals.failed}, empty ${totals.skippedEmpty}`);
  await mongoose.disconnect();
};

main().catch(async (err) => {
  console.error('[backfill:political] fatal:', err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
