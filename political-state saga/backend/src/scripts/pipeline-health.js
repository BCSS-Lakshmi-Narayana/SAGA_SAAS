#!/usr/bin/env node
/**
 * READ-ONLY pipeline health per tenant: is content being fetched, analysed, located
 * and given a stance? WRITES NOTHING (count / aggregate only). No secret is printed.
 *
 *     node src/scripts/pipeline-health.js                     all tenants, last 24h
 *     node src/scripts/pipeline-health.js --tenant jsp --hours 6
 *
 * Per stream (mentions = grievances, posts = contents, news = newsarticles):
 *   fetched in window, analysis status (complete / pending / failed / legacy-none),
 *   top pending reasons, stance spread, stance source, located %, needs-review.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const { openTenant, dbNameFor, isPerTenant } = require('../config/tenantConnections');

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : null;
};
const ONLY = arg('--tenant');
const HOURS = Number(arg('--hours')) || 24;

const STREAMS = [
  { label: 'mentions', col: 'grievances', date: 'created_at', platform: '$platform',
    stance: '$analysis.stance', source: '$analysis.stance_source', review: '$analysis.needs_review',
    located: { 'detected_location.constituency': { $nin: [null, ''] } } },
  { label: 'posts', col: 'contents', date: 'created_at', platform: '$platform',
    stance: '$political.stance', source: '$political.stance_source', review: '$political.needs_review',
    located: { 'detected_location.constituency': { $nin: [null, ''] } } },
  { label: 'news', col: 'newsarticles', date: 'scraped_at', platform: 'rss',
    stance: '$analysis.stance', source: '$analysis.stance_source', review: '$analysis.needs_review',
    located: { 'detected_location.constituency': { $nin: [null, ''] } } },
];

const pct = (n, d) => (d ? `${Math.round((n / d) * 100)}%` : '-');
const spread = (rows) => rows.map((r) => `${r._id ?? 'none'} ${r.n}`).join(' · ') || '-';

(async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set');
  await mongoose.connect(uri, process.env.DB_NAME ? { dbName: process.env.DB_NAME } : undefined);
  const Tenant = require('../models/Tenant');

  const base = process.env.OLLAMA_BASE_URL || '';
  console.log(`\nLLM model=${process.env.OLLAMA_MODEL || '(code default)'}  host=${!base ? 'localhost (default)' : /localhost|127\.0\.0\.1/.test(base) ? 'localhost' : 'remote'}`);
  console.log(`window = last ${HOURS}h   mode=${isPerTenant() ? 'per-tenant' : 'shared'}\n`);

  const since = new Date(Date.now() - HOURS * 3600 * 1000);
  const filter = ONLY ? { $or: [{ slug: ONLY }, { id: ONLY }] } : {};
  const tenants = await Tenant.find(filter).select('id slug type status db_name').lean();

  for (const t of tenants) {
    console.log(`TENANT ${t.slug} (${t.type}, ${t.status})${isPerTenant() ? `  db=${dbNameFor(t)}` : ''}`);
    const db = (await openTenant(t)).db;

    for (const s of STREAMS) {
      const c = db.collection(s.col);
      const scope = { tenant_id: t.id, [s.date]: { $gte: since } };
      const total = await c.countDocuments(scope);
      const ever = await c.countDocuments({ tenant_id: t.id });
      if (!total) { console.log(`  ${s.label.padEnd(9)} 0 in window (${ever} ever)`); continue; }

      const agg = (pipeline) => c.aggregate([{ $match: scope }, ...pipeline]).toArray();
      const by = (expr) => agg([{ $group: { _id: expr, n: { $sum: 1 } } }, { $sort: { n: -1 } }]);
      const [status, platforms, stance, source, reasons] = await Promise.all([
        by('$analysis_status'),
        typeof s.platform === 'string' && s.platform.startsWith('$') ? by(s.platform) : Promise.resolve([{ _id: s.platform, n: total }]),
        agg([{ $match: { analysis_status: { $ne: 'pending' } } }, { $group: { _id: s.stance, n: { $sum: 1 } } }, { $sort: { n: -1 } }]),
        by(s.source),
        agg([{ $match: { analysis_status: { $in: ['pending', 'failed'] } } },
          { $group: { _id: '$analysis_error', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 3 }]),
      ]);
      const located = await c.countDocuments({ ...scope, ...s.located });
      const review = await c.countDocuments({ ...scope, [s.review.slice(1)]: true });
      const st = Object.fromEntries(status.map((r) => [r._id ?? 'none', r.n]));
      const pending = (st.pending || 0) + (st.failed || 0);

      console.log(`  ${s.label.padEnd(9)} ${total} in window (${ever} ever)   by platform: ${spread(platforms)}`);
      console.log(`  ${''.padEnd(9)} analysis  complete ${st.complete || 0} · pending ${st.pending || 0} · failed ${st.failed || 0} · legacy/none ${st.none || 0}   ${pending ? 'WARN' : 'ok'}`);
      if (reasons.length) console.log(`  ${''.padEnd(9)} why pending: ${spread(reasons)}`);
      console.log(`  ${''.padEnd(9)} stance    ${spread(stance)}`);
      console.log(`  ${''.padEnd(9)} source    ${spread(source)}`);
      console.log(`  ${''.padEnd(9)} located   ${located}/${total} (${pct(located, total)})   needs review ${review}`);
    }
    const alerts = await db.collection('alerts').countDocuments({ tenant_id: t.id, created_at: { $gte: since } });
    console.log(`  alerts    ${alerts} in window\n`);
  }
  await mongoose.disconnect();
})().catch(async (err) => {
  console.error(`pipeline-health failed: ${err.message}`);
  try { await mongoose.disconnect(); } catch (_) { /* ignore */ }
  process.exit(1);
});
