const NewsArticle = require('../models/NewsArticle');
const RssKeyword  = require('../models/RssKeyword');
const RssLanguage = require('../models/RssLanguage');
const RssSeedMeta = require('../models/RssSeedMeta');
const { withTenant } = require('../utils/tenantFilter');
const { newsGate, applyGate } = require('../config/displayGate');
const { buildStanceFilter } = require('../utils/stanceFilter');
const { sentimentAccumulators, readBucket } = require('../utils/stanceAggregation');
const { logHistory } = require('../services/historyLogService');
const { constituencyScopeFor, constituencyMatch } = require('../services/userScopeService');

// Default language BUCKETS seeded once per tenant (English + Telugu, matching
// AP.Blura.Saga). These are empty sections only — NO keywords are ever seeded.
// A tenant adds/deletes both languages and keywords freely at runtime.
const DEFAULT_LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'te', label: 'Telugu' },
];

// Script-based language detection for the one-time keyword seed.
const detectLanguage = (text) => {
  if (/[ఀ-౿]/.test(text)) return 'te'; // Telugu
  if (/[ऀ-ॿ]/.test(text)) return 'hi'; // Devanagari (Hindi)
  return 'en';
};

// News-delete rights. Previously this also carried a hard-coded personal address, which
// granted delete on EVERY tenant's news to one account that no tenant could see or revoke.
// Role is the rule; the env list exists only as a break-glass and is empty by default.
const ADMIN_EMAILS = String(process.env.NEWS_ADMIN_EMAILS || '')
  .split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);

function canDeleteNews(user) {
  if (!user) return false;
  if (['superadmin', 'super_admin'].includes(user.role)) return true;
  return !!user.email && ADMIN_EMAILS.includes(String(user.email).toLowerCase());
}

// ── GET /api/news ─────────────────────────────────────────────────────────────
exports.getArticles = async (req, res) => {
  try {
    const { page = 1, limit = 20, search, district, category, source_type, language, sentiment, constituency, location } = req.query;

    const EXCLUDED_DOMAINS = ['indianexpress.com', 'news.google.com'];
    const filter = { ...withTenant(req), source_domain: { $nin: EXCLUDED_DOMAINS } };

    if (search) {
      const rx = new RegExp(search, 'i');
      filter.$or = [
        { title: rx }, { title_english: rx }, { summary: rx },
        { summary_english: rx }, { source_name: rx }, { keywords_matched: rx },
      ];
    }
    if (district && district !== 'all')     filter['detected_location.district'] = district;
    if (category && category !== 'all')     filter.category = category;
    if (source_type && source_type !== 'all') filter.source_type = source_type;
    if (language && language !== 'all')     filter.language = language;
    if (sentiment && sentiment !== 'all')   filter['analysis.sentiment'] = sentiment;
    /**
     * Stance filters. Note this is SEPARATE from `sentiment` above: that one is the
     * tone of the article, these are its effect on the client. An article attacking
     * the opposition is sentiment=negative AND stance=supportive, and filtering one
     * by the other is THE ONE RULE being broken.
     */
    Object.assign(filter, buildStanceFilter(req.query, 'analysis'));
    if (constituency && constituency !== 'all') filter['detected_location.constituency'] = constituency;
    // Unified location facet — matches whichever field the pipeline tagged
    // (constituency preferred, district fallback). Uses $and so it can never
    // clobber the free-text search $or above.
    if (location && location !== 'all') {
      filter.$and = [
        ...(filter.$and || []),
        { $or: [
          { 'detected_location.constituency': location },
          { 'detected_location.district': location },
        ] },
      ];
    }

    // Narrow to the constituencies this user was assigned. Via $and because the
    // ?constituency and ?location filters above target the same field, and a
    // plain key would let a user simply ask for a seat they were not given.
    const userMatch = await constituencyMatch(req);
    if (Object.keys(userMatch).length > 0) {
      filter.$and = [...(filter.$and || []), userMatch];
    }

    const pageNum  = Math.max(1, parseInt(page, 10));
    const limitNum = Math.min(50, Math.max(1, parseInt(limit, 10)));
    const skip     = (pageNum - 1) * limitNum;

    // Sentiment tallies across the same filter set MINUS the sentiment facet, so
    // the UI pills show full totals rather than only the currently active slice.
    /**
     * Display gate: an article stays hidden until the pipeline has scored it, so a
     * card never appears blank and then changes.
     *
     * Must come BEFORE sentimentBase/stanceBase are derived from `filter`: those two
     * drive the pill counts, and gating only the list would leave the pills counting
     * articles the list will not show.
     *
     * newsGate() returns null when the gate is off or this tenant's line has not
     * resolved, and applyGate then changes nothing.
     */
    Object.assign(filter, applyGate(filter, newsGate()));

    const sentimentBase = { ...filter };
    delete sentimentBase['analysis.sentiment'];

    /**
     * Stance facet, for the Client Impact chips.
     *
     * Drops the stance filter the same way the block above drops the sentiment one, so
     * an already-filtered reader still sees what the other chips would return instead of
     * zeros. Uses the shared accumulator builder, so these counts cannot drift from the
     * ones the alerts and dashboard screens show.
     */
    const stanceBase = { ...filter };
    delete stanceBase['analysis.stance'];

    const [articles, total, sentimentAgg, stanceAgg] = await Promise.all([
      NewsArticle.find(filter).sort({ published_date: -1 }).skip(skip).limit(limitNum).lean(),
      NewsArticle.countDocuments(filter),
      NewsArticle.aggregate([
        { $match: sentimentBase },
        { $group: { _id: '$analysis.sentiment', count: { $sum: 1 } } },
      ]),
      NewsArticle.aggregate([
        { $match: stanceBase },
        { $group: { _id: null, ...sentimentAccumulators({ prefix: 'analysis', tone: false }) } },
      ]),
    ]);

    const sentiment_counts = { positive: 0, negative: 0, neutral: 0 };
    for (const row of sentimentAgg) {
      if (row._id && sentiment_counts[row._id] !== undefined) sentiment_counts[row._id] = row.count;
    }

    const stanceBucket = readBucket(stanceAgg[0] || {});

    res.json({
      articles,
      pagination: {
        page: pageNum, pages: Math.ceil(total / limitNum), total, limit: limitNum,
        sentiment_counts,
        // Beside sentiment_counts, never replacing it: effect on the client, and how
        // much of this set actually carries a verdict rather than legacy tone.
        stance_counts: { total: stanceBucket.total, ...stanceBucket.stance },
        stance_coverage: stanceBucket.coverage,
      },
      can_delete: canDeleteNews(req.user),
    });
  } catch (err) {
    console.error('[NewsController] getArticles error:', err);
    res.status(500).json({ message: 'Failed to fetch news articles' });
  }
};

// ── GET /api/news/stats ───────────────────────────────────────────────────────
exports.getStats = async (req, res) => {
  try {
    const tenantMatch = withTenant(req);
    const [total, byCategory, byLanguage, bySourceType] = await Promise.all([
      NewsArticle.countDocuments(tenantMatch),
      NewsArticle.aggregate([{ $match: tenantMatch }, { $group: { _id: '$category', count: { $sum: 1 } } }]),
      NewsArticle.aggregate([{ $match: tenantMatch }, { $group: { _id: '$language',  count: { $sum: 1 } } }]),
      NewsArticle.aggregate([{ $match: tenantMatch }, { $group: { _id: '$source_type', count: { $sum: 1 } } }]),
    ]);
    res.json({ total, byCategory, byLanguage, bySourceType });
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch news stats' });
  }
};

// ── DELETE /api/news/clear-all ────────────────────────────────────────────────
exports.clearAll = async (req, res) => {
  if (!canDeleteNews(req.user)) {
    return res.status(403).json({ message: 'Not authorized to delete news articles' });
  }
  try {
    // Scoped to this tenant only — never wipe other tenants' news.
    const result = await NewsArticle.deleteMany(withTenant(req));
    res.json({ message: `Deleted ${result.deletedCount} articles`, count: result.deletedCount });
  } catch (err) {
    res.status(500).json({ message: 'Failed to clear articles' });
  }
};

// ── DELETE /api/news/:id ──────────────────────────────────────────────────────
exports.deleteArticle = async (req, res) => {
  if (!canDeleteNews(req.user)) {
    return res.status(403).json({ message: 'Not authorized to delete news articles' });
  }
  try {
    const article = await NewsArticle.findOneAndDelete(withTenant(req, { _id: req.params.id }));
    if (!article) return res.status(404).json({ message: 'Article not found' });
    res.json({ message: 'Article deleted' });
  } catch (err) {
    res.status(500).json({ message: 'Failed to delete article' });
  }
};

// ── GET /api/news/facets ──────────────────────────────────────────────────────
// Filter options derived from THIS tenant's actual articles — never a hardcoded
// district/category list. Locations come from what the pipeline detected in the
// content (constituency, falling back to district); categories come from the
// categories the articles were actually classified into.
exports.getFacets = async (req, res) => {
  try {
    const base = withTenant(req);
    const [constituencies, districts, categories] = await Promise.all([
      NewsArticle.distinct('detected_location.constituency', base),
      NewsArticle.distinct('detected_location.district', base),
      NewsArticle.distinct('category', base),
    ]);

    const clean = (arr) => [...new Set(
      (arr || []).map((s) => String(s || '').trim()).filter(Boolean)
    )].sort((a, b) => a.localeCompare(b));

    // A scoped user must not be offered a location they cannot open — picking one
    // would return an empty list and read as a broken filter rather than a limit.
    const scope = await constituencyScopeFor(req);
    const allowedLocation = (name) => {
      if (scope.unrestricted) return true;
      const key = String(name).trim().toUpperCase();
      return scope.names.some((n) => n.toUpperCase() === key)
        || scope.districts.some((d) => d.name.toUpperCase() === key);
    };

    res.json({
      locations: clean([...constituencies, ...districts]).filter(allowedLocation),
      categories: clean(categories),
    });
  } catch (err) {
    console.error('[NewsController] getFacets error:', err);
    res.status(500).json({ message: 'Failed to load news filters' });
  }
};

// ── POST /api/news/analyze ────────────────────────────────────────────────────
// On-demand enrichment of THIS tenant's un-analysed articles (sentiment via the
// same Ollama pipeline as mentions + dynamic constituency tagging). The
// background worker does this automatically; this lets a user backfill now.
exports.analyzePending = async (req, res) => {
  try {
    const { analyzePendingForTenant } = require('../services/rssAnalysisService');
    const raw = req.body?.limit ?? req.query?.limit ?? 50;
    const limit = Math.min(200, Math.max(1, parseInt(raw, 10) || 50));
    const result = await analyzePendingForTenant(req.tenantId, limit);
    res.json({ success: true, ...result });
  } catch (err) {
    console.error('[NewsController] analyzePending error:', err);
    res.status(500).json({ message: 'Failed to analyse news articles' });
  }
};

// ── one-time per-tenant bootstrap helpers ────────────────────────────────────
// Seed the shipped starter set into an EMPTY set exactly once per tenant,
// guarded by a persistent RssSeedMeta marker. After this runs, keywords and
// languages are fully DB-managed: deleting one never brings it back, because the
// defaults are never merged in again. This replaces the old behaviour where the
// config list was re-seeded on every fetch, so deleted keywords kept reappearing
// at the end of the list.
async function ensureLanguagesSeeded(req) {
  const already = await RssSeedMeta.findOne(withTenant(req, { scope: 'languages' })).lean();
  if (already) return;
  const count = await RssLanguage.countDocuments(withTenant(req));
  if (count === 0) {
    const now = Date.now();
    const docs = DEFAULT_LANGUAGES.map((l, i) => ({
      tenant_id: req.tenantId,
      code: l.code,
      label: l.label,
      is_active: true,
      created_at: new Date(now + i), // preserve intended ordering
    }));
    await RssLanguage.insertMany(docs, { ordered: false }).catch(() => {});
  }
  await RssSeedMeta.updateOne(
    withTenant(req, { scope: 'languages' }),
    { $setOnInsert: { created_at: new Date() } },
    { upsert: true }
  ).catch(() => {});
}

// Keywords are FULLY DYNAMIC and per-tenant — NOTHING is ever auto-seeded, so a
// tenant that has added no keywords sees an empty list. An earlier build seeded a
// hardcoded starter list (source:'config'), which was wrong for a multi-tenant
// product: every tenant got the same irrelevant keywords (a previous
// deployment's leftovers). This purges any such auto-seeded defaults exactly
// once per tenant, and backfills a language on any older user keyword that
// predates the language field. It never adds anything.
async function purgeSeededKeywordsOnce(req) {
  const done = await RssSeedMeta.findOne(withTenant(req, { scope: 'config_purged' })).lean();
  if (done) return;
  // Remove every auto-seeded default; keep only what the tenant actually added.
  await RssKeyword.deleteMany(withTenant(req, { source: 'config' })).catch(() => {});
  // Backfill a language on any remaining (user-added) keyword that lacks one, so
  // it still lands in a language section.
  const missing = await RssKeyword.find(
    withTenant(req, { $or: [{ language: { $exists: false } }, { language: null }, { language: '' }] })
  ).select('keyword').lean();
  if (missing.length) {
    const ops = missing.map((m) => ({
      updateOne: { filter: { _id: m._id }, update: { $set: { language: detectLanguage(m.keyword) } } },
    }));
    await RssKeyword.bulkWrite(ops, { ordered: false }).catch(() => {});
  }
  await RssSeedMeta.updateOne(
    withTenant(req, { scope: 'config_purged' }),
    { $setOnInsert: { created_at: new Date() } },
    { upsert: true }
  ).catch(() => {});
}

// ── GET /api/news/keywords ────────────────────────────────────────────────────
exports.getKeywords = async (req, res) => {
  try {
    await ensureLanguagesSeeded(req);    // empty English/Telugu buckets only
    await purgeSeededKeywordsOnce(req);  // drop any legacy auto-seeded defaults
    const keywords = await RssKeyword.find(withTenant(req)).sort({ created_at: 1, keyword: 1 }).lean();
    res.json(keywords);
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch RSS keywords' });
  }
};

// ── POST /api/news/keywords ───────────────────────────────────────────────────
exports.addKeyword = async (req, res) => {
  const { keyword, language } = req.body;
  if (!keyword || !keyword.trim()) {
    return res.status(400).json({ message: 'Keyword is required' });
  }
  try {
    await ensureLanguagesSeeded(req);
    // File under a language that actually exists for this tenant. Honour an
    // explicit valid code; otherwise fall back to the first available language.
    let lang = String(language || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    if (lang) {
      const known = await RssLanguage.findOne(withTenant(req, { code: lang })).lean();
      if (!known) lang = '';
    }
    if (!lang) {
      const [first] = await RssLanguage.find(withTenant(req)).sort({ created_at: 1 }).limit(1).lean();
      lang = first?.code || 'en';
    }
    const kw = await RssKeyword.create({
      tenant_id: req.tenantId,
      keyword:   keyword.trim().toLowerCase(),
      language:  lang,
      is_active: true,
      source:    'user',
      added_by:  req.user?.email || '',
    });
    logHistory(req, { module: 'rss_keywords', action: 'create', recordId: kw._id, recordLabel: kw.keyword, changes: { keyword: kw.keyword, language: kw.language } });
    res.status(201).json(kw);
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ message: 'Keyword already exists' });
    }
    res.status(500).json({ message: 'Failed to add keyword' });
  }
};

// ── PATCH /api/news/keywords/:id ─────────────────────────────────────────────
exports.toggleKeyword = async (req, res) => {
  try {
    const kw = await RssKeyword.findOne(withTenant(req, { _id: req.params.id }));
    if (!kw) return res.status(404).json({ message: 'Keyword not found' });
    kw.is_active = !kw.is_active;
    await kw.save();
    logHistory(req, { module: 'rss_keywords', action: 'update', recordId: kw._id, recordLabel: kw.keyword, changes: { is_active: kw.is_active } });
    res.json(kw);
  } catch (err) {
    res.status(500).json({ message: 'Failed to toggle keyword' });
  }
};

// ── DELETE /api/news/keywords/:id ─────────────────────────────────────────────
exports.deleteKeyword = async (req, res) => {
  try {
    const kw = await RssKeyword.findOneAndDelete(withTenant(req, { _id: req.params.id }));
    if (!kw) return res.status(404).json({ message: 'Keyword not found' });
    logHistory(req, { module: 'rss_keywords', action: 'delete', recordId: kw._id, recordLabel: kw.keyword, changes: { keyword: kw.keyword } });
    res.json({ message: 'Keyword deleted' });
  } catch (err) {
    res.status(500).json({ message: 'Failed to delete keyword' });
  }
};

// ── GET /api/news/languages ───────────────────────────────────────────────────
// The set of language buckets the keyword UI renders — fully DB-managed and
// tenant-scoped, seeded once with English/Telugu/Hindi then freely editable.
exports.getLanguages = async (req, res) => {
  try {
    await ensureLanguagesSeeded(req);
    const languages = await RssLanguage.find(withTenant(req)).sort({ created_at: 1 }).lean();
    res.json(languages);
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch languages' });
  }
};

// ── POST /api/news/languages ──────────────────────────────────────────────────
exports.addLanguage = async (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name) {
    return res.status(400).json({ message: 'Language name is required' });
  }
  try {
    // The code is the identifier stored on each keyword, so it must be stable,
    // lowercase and space-free. Use an explicit code if given, else derive one.
    let code = String(req.body.code || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!code) code = name.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12);
    if (!code) {
      return res.status(400).json({ message: 'Could not derive a language code — please provide one (e.g. "hi").' });
    }
    const existing = await RssLanguage.findOne(withTenant(req, { code })).lean();
    if (existing) {
      return res.status(409).json({ message: 'A language with this code already exists' });
    }
    const lang = await RssLanguage.create({
      tenant_id: req.tenantId,
      code,
      label: name,
      is_active: true,
    });
    res.status(201).json(lang);
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ message: 'A language with this code already exists' });
    }
    res.status(500).json({ message: 'Failed to add language' });
  }
};

// ── DELETE /api/news/languages/:code ──────────────────────────────────────────
exports.deleteLanguage = async (req, res) => {
  try {
    const code = String(req.params.code || '').trim().toLowerCase();
    if (!code) {
      return res.status(400).json({ message: 'Language code is required' });
    }
    const lang = await RssLanguage.findOneAndDelete(withTenant(req, { code }));
    if (!lang) return res.status(404).json({ message: 'Language not found' });
    // Cascade: remove this tenant's keywords filed under the language so none
    // are orphaned under a bucket that no longer exists.
    const del = await RssKeyword.deleteMany(withTenant(req, { language: code }));
    res.json({ message: 'Language deleted', keywordsRemoved: del.deletedCount || 0 });
  } catch (err) {
    res.status(500).json({ message: 'Failed to delete language' });
  }
};
