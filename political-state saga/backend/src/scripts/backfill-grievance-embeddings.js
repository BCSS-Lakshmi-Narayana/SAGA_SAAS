/**
 * Embed grievances so the campaign RAG can retrieve them.
 *
 *   node src/scripts/backfill-grievance-embeddings.js --dry-run
 *   node src/scripts/backfill-grievance-embeddings.js --days 180
 *   node src/scripts/backfill-grievance-embeddings.js --tenant <tenantId> --limit 100
 *   node src/scripts/backfill-grievance-embeddings.js --remodel   # after changing model
 *
 * RESUMABLE AND IDEMPOTENT
 * ------------------------
 * A document is pending when it has no vector, or its vector came from a different
 * model, or its text changed since it was embedded (tracked by embedding_text_hash).
 * So this can be interrupted and restarted, and re-running it after an edit re-embeds
 * only what actually changed rather than the whole corpus.
 *
 * COST
 * ----
 * With EMBEDDING_PROVIDER=xenova the model runs on this machine's CPU: roughly 20-60
 * documents a second for short posts, and it holds ~600MB resident. With `ollama` it
 * goes to the shared server in the 'bulk' lane, behind live analysis. Either way this
 * is far cheaper than the political classification backfill — embedding is one forward
 * pass, not a generative call.
 */

const mongoose = require('mongoose');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../.env') });

const Tenant = require('../models/Tenant');
const Grievance = require('../models/Grievance');
const { runWithTenant } = require('../config/tenantContext');
const { openTenant } = require('../config/tenantConnections');
const embeddings = require('../services/rag/embeddingService');

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const val = (f, d = null) => { const i = argv.indexOf(f); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };

const DRY_RUN = has('--dry-run');
const REMODEL = has('--remodel');
const ONLY_TENANT = val('--tenant');
const DAYS = Number(val('--days', '0')) || 0;      // 0 = all history
const LIMIT = Number(val('--limit', '0')) || 0;
const BATCH = Math.max(1, Number(val('--batch', '32')) || 32);

const log = (m) => console.log(`[backfill:embeddings] ${m}`);

/** The text a grievance is retrieved by. */
const textOf = (d) => [
  d.content?.text,
  d.analysis?.video_transcript,
].filter(Boolean).join('\n');

/**
 * Pending filter.
 *
 * `embedded_at: null` covers both "never embedded" and an explicit null. With --remodel
 * we also take anything embedded by a different model, which is what makes a model
 * change a deliberate, visible re-index.
 */
const pendingFilter = (tenantId, cutoff) => {
  const base = { tenant_id: tenantId, is_active: { $ne: false } };
  if (cutoff) base.post_date = { $gte: cutoff };
  if (!REMODEL) return { ...base, embedded_at: null };
  return { ...base, $or: [{ embedded_at: null }, { embedding_model: { $ne: embeddings.config.MODEL } }] };
};

const backfillTenant = async (tenant, cutoff) => {
  const tenantId = tenant.id;
  const stats = { scanned: 0, embedded: 0, skippedEmpty: 0, unchanged: 0, failed: 0 };

  const total = await Grievance.countDocuments(pendingFilter(tenantId, cutoff));
  if (!total) { log(`${tenant.slug || tenantId}: nothing pending`); return stats; }

  const target = LIMIT ? Math.min(LIMIT, total) : total;
  log(`${tenant.slug || tenantId}: ${total} pending, processing ${target}`);
  if (DRY_RUN) { stats.scanned = target; return stats; }

  while (!LIMIT || stats.scanned < LIMIT) {
    const remaining = LIMIT ? LIMIT - stats.scanned : BATCH;
    // Re-query rather than skip: processed documents stop matching the filter, so a
    // growing skip would step over unprocessed ones.
    const batch = await Grievance.find(pendingFilter(tenantId, cutoff))
      .select('id content.text analysis.video_transcript embedding_text_hash')
      .sort({ post_date: -1 })            // newest first — campaigns are about now
      .limit(Math.min(BATCH, remaining))
      .lean();
    if (!batch.length) break;

    const texts = batch.map(textOf);
    let vectors;
    try {
      vectors = await embeddings.embedBatch(texts, { label: tenant.slug || tenantId });
    } catch (err) {
      // A whole-batch failure is usually the provider being down; stop rather than spin
      // through the corpus marking everything failed.
      log(`  batch failed: ${err.message}`);
      stats.failed += batch.length;
      break;
    }

    const ops = [];
    batch.forEach((doc, i) => {
      stats.scanned += 1;
      const text = texts[i];
      const vec = vectors[i];

      if (!vec) {
        // Nothing embeddable. Stamp it so the cursor advances — otherwise this document
        // returns in every subsequent batch and the loop never ends.
        ops.push({
          updateOne: {
            filter: { _id: doc._id },
            update: { $set: { embedded_at: new Date(), embedding_model: 'skipped_empty', embedding_dims: 0 } },
            },
        });
        stats.skippedEmpty += 1;
        return;
      }

      const hash = embeddings.textHash(text);
      if (doc.embedding_text_hash === hash && !REMODEL) { stats.unchanged += 1; return; }

      ops.push({
        updateOne: {
          filter: { _id: doc._id },
          update: {
            $set: {
              embedding: vec,
              embedding_model: embeddings.config.MODEL,
              embedding_dims: vec.length,
              embedding_text_hash: hash,
              embedded_at: new Date(),
            },
          },
        },
      });
      stats.embedded += 1;
    });

    if (ops.length) await Grievance.bulkWrite(ops, { ordered: false });
    log(`  ${tenant.slug || tenantId}: ${stats.embedded} embedded, ${stats.skippedEmpty} empty, ${stats.failed} failed`);
  }

  return stats;
};

const main = async () => {
  const cutoff = DAYS ? new Date(Date.now() - DAYS * 86400000) : null;
  log(`provider=${embeddings.config.PROVIDER} model=${embeddings.config.MODEL} dims=${embeddings.config.DIMS}`);
  log(`window=${DAYS ? `${DAYS}d` : 'all'} dryRun=${DRY_RUN} remodel=${REMODEL}${LIMIT ? ` limit=${LIMIT}` : ''}`);

  await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.DB_NAME || undefined });

  const tenants = await Tenant.find(ONLY_TENANT ? { id: ONLY_TENANT } : {}).select('id slug db_name').lean();
  if (!tenants.length) { log('no tenants matched'); await mongoose.disconnect(); return; }

  const totals = { scanned: 0, embedded: 0, skippedEmpty: 0, unchanged: 0, failed: 0 };
  // Sequential: with the xenova provider they all share one CPU-bound pipeline, so
  // running tenants in parallel would not finish sooner.
  for (const t of tenants) {
    await runWithTenant({ tenant: t, tenantId: t.id, connection: await openTenant(t) }, async () => {
      const r = await backfillTenant(t, cutoff);
      Object.keys(totals).forEach((k) => { totals[k] += r[k]; });
    });
  }

  log(`ALL DONE — embedded ${totals.embedded}, unchanged ${totals.unchanged}, empty ${totals.skippedEmpty}, failed ${totals.failed}`);
  await mongoose.disconnect();
};

main().catch(async (err) => {
  console.error('[backfill:embeddings] fatal:', err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
