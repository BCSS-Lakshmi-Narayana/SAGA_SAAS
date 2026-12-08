/**
 * reanalyze-stance — run the REAL pipeline over records the deterministic sweep
 * cannot touch, so they end up carrying `target_tone` and can be re-scored
 * cheaply from then on.
 *
 * WHY THIS EXISTS, AND WHY rescore-stance IS NOT ENOUGH
 * ─────────────────────────────────────────────────────
 * `rescore-stance.js` re-runs Stage 3 + Stage 5 over STORED model output. That
 * is free, but it needs the model's part of the answer — specifically
 * `target_tone`, the tone toward the actor — to already be there.
 *
 * Every record written before Stage 5 existed lacks it. Measured 2026-12-08 on
 * 1,367 real records: scoring them anyway sent 79% of one tenant's mentions
 * from a definite stance to `unrelated`, and INVERTED 99 more
 * (`pro_client` → `anti_client_indirect` and back). So those records need the
 * model, once, and then the free path works forever after.
 *
 * ── WHAT IT COSTS, STATED PLAINLY ──────────────────────────────────────────
 * Two LLM calls per record (categorise + political sentiment) on ONE shared
 * Ollama server. A warm pair is roughly 2-4s, so budget about
 *
 *     1,000 records  ≈  35-60 minutes of GPU time
 *
 * Every call goes in the 'bulk' lane (services/pipeline/ollamaQueue.js), so
 * live screens and routine monitoring overtake it the moment they need a slot.
 * It is resumable: progress is a field on the record, not a cursor in memory,
 * so Ctrl-C and restart loses at most the record in flight.
 *
 * ── WHAT IT DOES NOT DO ────────────────────────────────────────────────────
 * Content rows are NOT handled here. `backfill-content-political.js` already
 * does exactly that job, is the only script allowed to write
 * `Content.political` (see check-stance-writers RULE A), and is already
 * resumable and newest-first. Duplicating it would create a second writer for
 * one field, which is the drift this codebase keeps paying for.
 *
 *     node src/scripts/backfill-content-political.js --dry-run --days 90
 *
 * News self-heals through rssAnalysisService's PENDING_FILTER on the next
 * worker pass, so it is not here either.
 *
 * ── SAFETY ─────────────────────────────────────────────────────────────────
 *   • dry run by default; --apply writes
 *   • per tenant, inside runWithTenant, so every read and write lands in that
 *     tenant's own database
 *   • `manual_override` records are never touched (enforced in the writer, as a
 *     filter condition rather than a read-then-write)
 *   • the stance being replaced is preserved in `stance_previous`
 *   • newest-first: a verdict about last week matters more than one about a
 *     post from two years ago, and a run that is stopped early should have
 *     spent its GPU time on the records someone will actually open
 *
 * Usage:
 *   node src/scripts/reanalyze-stance.js                        # dry run, all tenants
 *   node src/scripts/reanalyze-stance.js --apply
 *   node src/scripts/reanalyze-stance.js --type=mentions --limit=50 --apply
 *   node src/scripts/reanalyze-stance.js --tenant=<id> --days=90 --apply
 *   node src/scripts/reanalyze-stance.js --force                # include manual_override
 *   node src/scripts/reanalyze-stance.js --redo --limit=50     # re-do after a pipeline fix
 */

require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../config/db');

/**
 * Require the models before any tenant connection opens: tenantModel registers
 * its schema when the FILE is required, and tenantConnections.compileAll
 * compiles whatever is registered at that moment.
 */
require('../models/Grievance');
require('../models/Alert');

const { forEachTenant, getTenantContext } = require('../config/tenantContext');
const { getEngineFor, invalidate } = require('../services/stance/tenantEngineContext');
const { invalidateTenantAnalysisCache } = require('../utils/analysisCache');
const { analyzeContent } = require('../services/analysisService');
const { writeVerdict, writeAlertVerdict } = require('../services/stance/mirror');

/* ── arguments ──────────────────────────────────────────────────────────── */

const argv = process.argv.slice(2);
const flag = (name, fallback = null) => {
  const hit = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  const eq = hit.indexOf('=');
  return eq === -1 ? true : hit.slice(eq + 1);
};

const APPLY = Boolean(flag('apply', false));
const FORCE = Boolean(flag('force', false));

/**
 * Re-analyse records that ALREADY have a tone.
 *
 * The default filter is "no target_tone", which is what makes this resumable —
 * but it also means a record analysed by a buggy pipeline is never revisited,
 * because it now has a tone. That happened: the first real run scored post
 * after post naming `@BJP4India` as `irrelevant`, because a short alias glued
 * to a digit never matched. Fixing the matcher did nothing for the 50 records
 * already written; they looked done.
 *
 * So: the escape hatch exists, and it is explicit rather than the default,
 * because on a large collection it means paying for every record again.
 * `stance_previous` still holds the FIRST stance, so a redo cannot erase the
 * original verdict.
 */
const REDO = Boolean(flag('redo', false));
const TENANT = flag('tenant');
const TYPE = String(flag('type', 'all'));
const LIMIT = Number(flag('limit', '0')) || 0;
const DAYS = Number(flag('days', '0')) || 0;

/**
 * Pause between records, so a long sweep cannot monopolise the queue even
 * within its own lane. The lane already yields to live work; this keeps the
 * server responsive for the OTHER saga sharing the same Ollama host.
 */
const GAP_MS = Number(flag('gap-ms', '150')) || 0;

/* ── the two collections this script owns ───────────────────────────────── */

const TYPES = {
  mentions: {
    label: 'mentions',
    model: () => require('../models/Grievance'),
    prefix: 'analysis',
    idField: 'id',
    dateField: 'post_date',
    textOf: (d) => (d.content && (d.content.full_text || d.content.text)) || '',
    handleOf: (d) => (d.posted_by && d.posted_by.handle) || '',
    keywordOf: (d) => d.tagged_account
      || (d.detected_location && d.detected_location.keyword_matched)
      || '',
    platformOf: (d) => d.platform || '',
    write: (doc, analysis) => writeVerdict({ analysis, grievanceId: doc.id, force: FORCE }),
  },
  alerts: {
    label: 'alerts',
    model: () => require('../models/Alert'),
    prefix: 'political',
    idField: 'id',
    dateField: 'created_at',
    textOf: (d) => [d.title, d.description].filter(Boolean).join('\n\n'),
    handleOf: (d) => d.author_handle || d.author || '',
    keywordOf: (d) => (Array.isArray(d.matched_keywords) ? d.matched_keywords.join(' ') : ''),
    platformOf: (d) => d.platform || '',
    write: (doc, analysis) => writeAlertVerdict({ analysis, alertId: doc.id, force: FORCE }),
  },
};

const typesToRun = TYPE === 'all' ? Object.keys(TYPES) : [TYPE];
for (const t of typesToRun) {
  if (!TYPES[t]) {
    console.error(`Unknown --type "${t}". Use one of: ${Object.keys(TYPES).join(', ')}, all.`);
    process.exit(1);
  }
}

/* ── helpers ────────────────────────────────────────────────────────────── */

const sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); if (t.unref) t.unref(); });

/**
 * Which records still need the model.
 *
 * Keyed on `target_tone` being absent, because that is precisely what makes a
 * record un-re-scorable — not on a version stamp, which would also match
 * records that are already fine.
 */
const pendingFilter = (tenantId, spec, cutoff, { redo = REDO } = {}) => {
  const p = spec.prefix;
  const filter = { tenant_id: tenantId };

  // With --redo every record is a candidate, tone or not.
  if (!redo) {
    filter.$or = [
      { [`${p}.target_tone`]: { $exists: false } },
      { [`${p}.target_tone`]: null },
      { [`${p}.target_tone`]: '' },
    ];
  }

  if (!FORCE) filter[`${p}.manual_override`] = { $ne: true };
  if (cutoff) filter[spec.dateField] = { $gte: cutoff };
  return filter;
};

const hhmm = (ms) => {
  const s = Math.round(ms / 1000);
  const m = Math.floor(s / 60);
  return m ? `${m}m ${s % 60}s` : `${s}s`;
};

/* ── run ────────────────────────────────────────────────────────────────── */

const run = async () => {
  if (!process.env.MONGODB_URI) {
    console.error('MONGODB_URI is not set.');
    process.exit(1);
  }

  await connectDB();

  const Tenant = require('../models/Tenant');
  const tenants = await Tenant.find(TENANT ? { id: TENANT } : {}).lean();
  if (!tenants.length) {
    console.error(TENANT ? `No tenant with id "${TENANT}".` : 'No tenants found.');
    await mongoose.disconnect();
    process.exit(1);
  }

  const cutoff = DAYS ? new Date(Date.now() - DAYS * 24 * 60 * 60 * 1000) : null;

  console.log('');
  console.log(`reanalyze-stance  ${APPLY ? 'APPLY (writes + LLM calls)' : 'DRY RUN (counts only, no LLM)'}`);
  console.log(`  tenants : ${tenants.map((t) => t.slug || t.id).join(', ')}`);
  console.log(`  types   : ${typesToRun.join(', ')}`);
  console.log(`  window  : ${cutoff ? `last ${DAYS} days` : 'all history'}`);
  if (LIMIT) console.log(`  limit   : ${LIMIT} per type per tenant`);
  if (FORCE) console.log('  force   : ON — human-reviewed records WILL be overwritten');
  if (REDO) {
    console.log('  redo    : ON — records that already have a tone are analysed AGAIN');
    console.log('            (use after a pipeline fix; stance_previous keeps the original)');
  }
  console.log('');

  const grand = { pending: 0, analysed: 0, written: 0, skipped: 0, failed: 0, noText: 0 };
  const startedAt = Date.now();

  const results = await forEachTenant(tenants, async (tenant) => {
    const tenantId = tenant.id;

    /**
     * Fresh roster and no stale cached verdicts before anything is scored. A
     * cached analysis would be reused for the very text we are trying to
     * re-derive, so the run would appear to succeed and change nothing.
     */
    invalidate(tenantId);
    try {
      await invalidateTenantAnalysisCache(tenantId);
    } catch (e) {
      console.warn(`  [${tenantId}] analysis cache not cleared: ${e.message}`);
    }

    const engine = await getEngineFor(tenantId);
    if (!engine || !engine.stats || engine.stats.entities === 0) {
      console.log(`  [${tenant.slug || tenantId}] SKIPPED — no roster. Every verdict would come`);
      console.log('              back neutral/unrelated. Seed the roster first.');
      return { skipped: 'no_roster' };
    }

    console.log(`── ${tenant.slug || tenantId} — roster ${engine.stats.entities} entities`);

    // The pipeline reads the tenant's own AI context and languages from here.
    const tenantContext = getTenantContext()?.tenant || tenant;

    const perType = {};

    for (const typeName of typesToRun) {
      const spec = TYPES[typeName];
      const Model = spec.model();

      const filter = pendingFilter(tenantId, spec, cutoff);
      const pending = await Model.countDocuments(filter);
      const todo = LIMIT ? Math.min(LIMIT, pending) : pending;

      const stats = { pending, analysed: 0, written: 0, skipped: 0, failed: 0, noText: 0 };
      perType[typeName] = stats;
      grand.pending += pending;

      if (!pending) { console.log(`  ${spec.label.padEnd(9)} nothing pending`); continue; }

      if (!APPLY) {
        // Estimated from a warm pair of calls. Deliberately a range: a cold
        // model, a long Telugu post or contention from the other saga all move
        // it, and a single number would read as a promise.
        console.log(`  ${spec.label.padEnd(9)} ${String(todo).padStart(6)} need the model`
          + `  (~${hhmm(todo * 2000)}–${hhmm(todo * 4000)} of GPU time)`);
        continue;
      }

      console.log(`  ${spec.label.padEnd(9)} ${todo} to analyse…`);

      // Newest first. A run stopped early should have spent its time on the
      // records someone is most likely to open.
      const cursor = Model.find(filter)
        .sort({ [spec.dateField]: -1, _id: -1 })
        .limit(LIMIT || 0)
        .cursor({ batchSize: 20 });

      let n = 0;
      for await (const doc of cursor) {
        const text = String(spec.textOf(doc) || '').trim();
        if (!text) { stats.noText += 1; continue; }

        try {
          const analysis = await analyzeContent(text, {
            tenantId,
            tenantContext,
            authorHandle: spec.handleOf(doc),
            taggedKeyword: spec.keywordOf(doc),
            platform: spec.platformOf(doc),
            rosterAsOf: engine.rosterAsOf || '',
            // Backfills must never outrank a live screen on a shared GPU.
            priority: 'bulk',
            // Media forensics is a separate, much heavier job and is not what
            // this sweep is missing.
            skipForensics: true,
          });
          stats.analysed += 1;

          const res = await spec.write(doc, analysis);
          if (res && (res.written || res.master)) stats.written += 1;
          else stats.skipped += 1;
        } catch (err) {
          stats.failed += 1;
          if (stats.failed <= 3) {
            console.warn(`    [${typeName}] ${doc[spec.idField] || doc._id}: ${err.message}`);
          }
        }

        n += 1;
        if (n % 25 === 0) {
          console.log(`    … ${n}/${todo}  (written ${stats.written}, failed ${stats.failed})`);
        }
        if (GAP_MS) await sleep(GAP_MS);
      }

      grand.analysed += stats.analysed;
      grand.written += stats.written;
      grand.skipped += stats.skipped;
      grand.failed += stats.failed;
      grand.noText += stats.noText;

      console.log(`  ${spec.label.padEnd(9)} done — analysed ${stats.analysed}, `
        + `written ${stats.written}, skipped ${stats.skipped}, failed ${stats.failed}`
        + (stats.noText ? `, no text ${stats.noText}` : ''));
    }

    return perType;
  });

  console.log('');
  console.log('── totals ───────────────────────────────────────────────');
  console.log(`  pending (need the model)    ${grand.pending}`);
  if (APPLY) {
    console.log(`  analysed                    ${grand.analysed}`);
    console.log(`  written                     ${grand.written}`);
    console.log(`  skipped (reviewed/missing)  ${grand.skipped}`);
    console.log(`  no text                     ${grand.noText}`);
    console.log(`  failed                      ${grand.failed}`);
    console.log(`  elapsed                     ${hhmm(Date.now() - startedAt)}`);
  }

  const errored = results.filter((r) => r.error);
  if (errored.length) {
    console.log('');
    console.log('  tenants that errored:');
    for (const r of errored) console.log(`    ${r.tenantId}: ${r.error}`);
  }

  if (!APPLY && grand.pending > 0) {
    console.log('');
    console.log('  Dry run — no model was called and nothing was written.');
    console.log('  Re-run with --apply. Start small to see the real rate on your hardware:');
    console.log('');
    console.log('      node src/scripts/reanalyze-stance.js --type=mentions --limit=25 --apply');
    console.log('');
    console.log('  It is resumable: progress is stored on each record, so stopping with');
    console.log('  Ctrl-C and starting again loses at most the one in flight.');
  }

  if (APPLY && grand.written > 0) {
    console.log('');
    console.log('  These records now carry target_tone, so the free deterministic path');
    console.log('  works on them from here on:');
    console.log('      node src/scripts/rescore-stance.js --type=all');
  }

  console.log('');
  await mongoose.disconnect();
  if (errored.length) process.exit(1);
};

if (require.main === module) {
  run().catch(async (e) => {
    console.error(`reanalyze-stance failed: ${e.message}`);
    console.error(e.stack);
    try { await mongoose.disconnect(); } catch (_) { /* already down */ }
    process.exit(1);
  });
}

module.exports = { TYPES, pendingFilter };
