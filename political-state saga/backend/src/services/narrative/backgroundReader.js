/**
 * backgroundReader — reads new direct posts a few at a time, in the tenant in scope, so a Narrative
 * Brief finds them already read. Lowest priority: analysis of new posts always goes first.
 */
const { getTenantId } = require('../../config/tenantContext');
const { withTenantId } = require('../../utils/tenantFilter');
const { getEngine } = require('../stance/tenantEngineContext');
const { describeClient } = require('./client');
const { readPosts, DIRECT, VERSION } = require('./postReader');
const { speakerOf } = require('./speakers');
const { tenantRecord } = require('./narrativeBriefService');

const BATCH = Number(process.env.NARRATIVE_READER_BATCH) || 30;
const DAYS = Number(process.env.NARRATIVE_READER_DAYS) || 90; // the longest period the export offers as a button

const readRecentPosts = async (deps = {}) => {
  const tenantId = getTenantId(); if (!tenantId) throw new Error('[narrative] no tenant in scope');
  const since = new Date(Date.now() - DAYS * 86400000);
  const STORES = [
    [require('../../models/Grievance'), 'post_date', 'analysis.stance', (g) => ({ text: g.content?.full_text || g.content?.text, handle: g.posted_by?.handle, name: g.posted_by?.display_name, stance: g.analysis.stance }), 'content.text content.full_text posted_by.display_name posted_by.handle analysis.stance', { is_active: { $ne: false } }],
    [require('../../models/Content'), 'published_at', 'political.stance', (c) => ({ text: c.text, handle: c.author_handle, name: c.author, stance: c.political.stance }), 'text author author_handle political.stance', {}],
    [require('../../models/NewsArticle'), 'published_date', 'analysis.stance', (n) => ({ text: `${n.title}. ${n.summary || ''}`, kind: 'news', handle: n.source_name, name: n.source_name, stance: n.analysis.stance }), 'title summary source_name analysis.stance', {}],
  ];
  const items = [];
  for (const [store, date, stance, view, fields, extra] of STORES) {
    if (items.length >= BATCH) break;
    const rows = await store.find(withTenantId(tenantId, { ...extra, [date]: { $gte: since }, [stance]: { $in: DIRECT }, 'narrative_reading.v': { $ne: VERSION } })).select(`${fields} +narrative_reading`).sort({ [date]: -1 }).limit(BATCH - items.length).lean();
    for (const r of rows) { const v = view(r); items.push({ store, _id: r._id, saved: r.narrative_reading, side: v.stance === 'pro_client' ? 'pos' : 'neg', text: v.text, who: v, eng: 0 }); }
  }
  if (!items.length) return { read: 0, more: false };
  const engine = await getEngine(); const client = describeClient(engine, deps.tenant || await tenantRecord());
  for (const x of items) { const { named } = speakerOf(engine, client, x.who); x.by = named ? x.who.name || '' : ''; x.hide = named ? '' : x.who.name || ''; }
  // A post that never names the client is not used by the brief; mark it, so it is not picked again.
  const named = items.filter((x) => client.names(x.text)); const others = items.filter((x) => !named.includes(x));
  await Promise.all(others.map((x) => x.store.updateOne(withTenantId(tenantId, { _id: x._id }), { $set: { narrative_reading: { v: VERSION, hash: '', side: x.side, kind: 'unnamed', by: 'rule', at: new Date() } } }, { timestamps: false })));
  const r = await readPosts(named, { client, tenantId, priority: 'bulk', until: Date.now() + 5 * 60000, deps });
  if (r.read) console.log(`[NarrativeReader] ${client.short}: ${r.read} posts read`);
  // A full batch means there may be more; stop when the model gives nothing, or it would never end.
  return { ...r, more: items.length >= BATCH && !r.modelDown && (r.read > 0 || others.length > 0) };
};

module.exports = { readRecentPosts };
