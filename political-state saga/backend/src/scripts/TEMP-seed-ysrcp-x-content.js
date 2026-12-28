/**
 * TEMPORARY — delete once the normal monitoring pipeline is seeding this tenant.
 *
 * Seeds a YSRCP tenant with X (Twitter) content so the AI Campaign work has real
 * data to run against. It does NOT classify anything: no Ollama call, no political
 * verdict, no topic. Posts land with `topic: null` and no `political` block, exactly
 * as an unclassified post would, which is what the backfill script is for.
 *
 *   node src/scripts/TEMP-seed-ysrcp-x-content.js --dry-run
 *   node src/scripts/TEMP-seed-ysrcp-x-content.js --target 200
 *   node src/scripts/TEMP-seed-ysrcp-x-content.js --target 200 --days 30
 *
 * Writes to THREE places:
 *   • the control DB — one Tenant record (slug `ysrcp`)
 *   • the tenant DB (state_tenant_ysrcp) — Keyword records
 *   • the tenant DB — Content records
 *
 * Re-runnable: everything is an upsert keyed on the tweet id, so running it twice
 * refreshes engagement counts rather than duplicating posts.
 */

const mongoose = require('mongoose');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
require('dotenv').config({ path: path.join(__dirname, '../../.env') });

const Tenant = require('../models/Tenant');
const Content = require('../models/Content');
const Keyword = require('../models/Keyword');
const { runWithTenant } = require('../config/tenantContext');
const { openTenant, dbNameFor } = require('../config/tenantConnections');
const x = require('../services/rapidApiXService');

// ── args ─────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const val = (f, d) => { const i = argv.indexOf(f); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };

const DRY_RUN = has('--dry-run');
const TARGET = Number(val('--target', '200')) || 200;
const DAYS = Number(val('--days', '30')) || 30;

const log = (m) => console.log(`[seed:ysrcp] ${m}`);

// ── the tenant ───────────────────────────────────────────────────────────────
// Resolved from the database by slug — never invented. The tenant is created in
// Super Admin and carries a uuid id; hardcoding a friendly id here once produced a
// second, orphan "ysrcp" tenant that the Super Admin UI could not see.
const TENANT_SLUG = 'ysrcp';

/**
 * Search terms. Deliberately a mix of English, transliterated and Telugu script,
 * and of party/leader/hashtag forms — a single term returns one slice of the
 * conversation, and the Telugu-script terms are what surface the local complaints
 * the campaign engine is actually meant to find.
 */
const KEYWORDS = [
  { keyword: 'ysrcp', weight: 60 },
  { keyword: 'ycp', weight: 50 },
  { keyword: 'jagan', weight: 70 },
  { keyword: 'jagan mohan reddy', weight: 70 },
  { keyword: 'ys jagan', weight: 70 },
  { keyword: '#ysjagan', weight: 60 },
  { keyword: '#ysrcp', weight: 60 },
  { keyword: 'ysrcp andhra', weight: 50 },
  { keyword: 'జగన్', weight: 70 },
  { keyword: 'వైసీపీ', weight: 60 },
];

const sinceStr = () => {
  const d = new Date(Date.now() - DAYS * 24 * 60 * 60 * 1000);
  return d.toISOString().split('T')[0];
};

/**
 * Map a normalized tweet onto the Content schema.
 *
 * Every field Content marks required is filled from the tweet or a safe literal —
 * a missing author or url would otherwise reject the whole document at validation
 * and lose the post silently.
 */
const toContent = (t, tenantId) => ({
  id: `x_${t.id}`,
  tenant_id: tenantId,
  platform: 'twitter',
  content_id: String(t.id),
  content_url: t.url || `https://x.com/i/status/${t.id}`,
  content_type: 'post',
  text: t.text || '',
  author: t.author || t.author_handle || 'unknown',
  author_handle: t.author_handle || 'unknown',
  author_avatar: t.author_avatar || '',
  published_at: t.created_at ? new Date(t.created_at) : new Date(),
  media: Array.isArray(t.media) ? t.media : [],
  url_cards: Array.isArray(t.url_cards) ? t.url_cards : [],
  engagement: {
    views: Number(t.metrics?.views) || 0,
    likes: Number(t.metrics?.like) || Number(t.metrics?.likes) || 0,
    comments: Number(t.metrics?.reply) || Number(t.metrics?.replies) || 0,
    retweets: Number(t.metrics?.retweet) || Number(t.metrics?.retweets) || 0,
  },
  // political / topic / grievance_type are left unset on purpose — those are what
  // the classification backfill fills in, and seeding them would make unclassified
  // posts look classified.
  //
  // created_at is NOT set here: it belongs to $setOnInsert below, and naming it in
  // both halves of the same update makes Mongo reject the write outright.
});

const main = async () => {
  log(`target=${TARGET} window=${DAYS}d dryRun=${DRY_RUN}`);
  await mongoose.connect(process.env.MONGODB_URI);

  // 1 ── resolve the tenant that Super Admin already created. This script never
  //      creates one: a tenant invented here would live only in this database and
  //      would be invisible to the Super Admin UI, which is exactly the confusion
  //      that produced an orphan on the wrong cluster last time.
  const tenant = await Tenant.findOne({ slug: TENANT_SLUG }).lean();
  if (!tenant) {
    log(`no tenant with slug "${TENANT_SLUG}" in ${mongoose.connection.name} — create it in Super Admin first, then re-run.`);
    await mongoose.disconnect();
    return;
  }
  log(`tenant: ${tenant.slug} (id=${tenant.id}) → db ${dbNameFor(tenant)}`);

  // 2 ── fetch FIRST, before touching the tenant DB. A search that returns nothing
  //      (expired key, rate limit) should not leave a half-seeded tenant behind.
  const since = sinceStr();
  const byId = new Map();
  for (const k of KEYWORDS) {
    if (byId.size >= TARGET) break;
    try {
      const tweets = await x.searchTweets(k.keyword, since);
      let added = 0;
      for (const t of tweets) {
        if (!t?.id || !t?.text) continue;
        if (byId.has(t.id)) continue;      // same tweet surfaces under several terms
        byId.set(t.id, t);
        added += 1;
      }
      log(`"${k.keyword}" → ${tweets.length} returned, ${added} new (total ${byId.size})`);
    } catch (err) {
      log(`"${k.keyword}" FAILED: ${err.message}`);
    }
  }

  const posts = [...byId.values()].slice(0, TARGET);
  log(`collected ${posts.length} unique posts`);
  if (!posts.length) {
    log('nothing fetched — leaving the database untouched');
    await mongoose.disconnect();
    return;
  }

  if (DRY_RUN) {
    log('DRY RUN — sample of what would be written:');
    posts.slice(0, 3).forEach((t) => log(`  ${t.created_at} @${t.author_handle}: ${String(t.text).replace(/\s+/g, ' ').slice(0, 90)}`));
    const langs = posts.filter((t) => /[ఀ-౿]/.test(t.text || '')).length;
    log(`  ${langs}/${posts.length} contain Telugu script`);
    await mongoose.disconnect();
    return;
  }

  // 3 ── keywords + content (tenant DB). Content and Keyword are tenantModels, so
  //      they resolve their collection from the tenant in AsyncLocalStorage —
  //      without this wrapper every write fails closed.
  await runWithTenant({ tenant, tenantId: tenant.id, connection: await openTenant(tenant) }, async () => {
    let kw = 0;
    for (const k of KEYWORDS) {
      await Keyword.updateOne(
        { tenant_id: tenant.id, keyword: k.keyword },
        { $setOnInsert: { id: uuidv4(), tenant_id: tenant.id, keyword: k.keyword, weight: k.weight, category: 'political', is_active: true } },
        { upsert: true }
      );
      kw += 1;
    }
    log(`keywords upserted: ${kw}`);

    let written = 0;
    let failed = 0;
    for (const t of posts) {
      const doc = toContent(t, tenant.id);
      try {
        // Upsert on the natural key so a re-run refreshes engagement instead of
        // colliding with the unique {platform, content_id} index.
        await Content.updateOne(
          { platform: doc.platform, content_id: doc.content_id },
          { $set: doc, $setOnInsert: { created_at: new Date() } },
          { upsert: true }
        );
        written += 1;
      } catch (err) {
        failed += 1;
        if (failed <= 3) log(`  write failed for ${doc.content_id}: ${err.message}`);
      }
    }
    log(`content upserted: ${written}, failed: ${failed}`);

    const total = await Content.countDocuments({ tenant_id: tenant.id, platform: 'twitter' });
    log(`tenant now holds ${total} twitter posts`);
  });

  await mongoose.disconnect();
  log('done');
};

main().catch(async (err) => {
  console.error('[seed:ysrcp] fatal:', err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
