const NewsArticle = require('../models/NewsArticle');
const RssKeyword  = require('../models/RssKeyword');
const { withTenant } = require('../utils/tenantFilter');

const CONFIG_KEYWORDS = [
  // Bandi Sanjay
  'bandi sanjay',
  'bandi sanjay kumar',
  'బండి సంజయ్',
  'बंडी संजय',

  // Bandi Bhageerath
  'bandi bhageerath',
  'బండి భగీరథ్',
  'बंडी भगीरथ',

  // POCSO
  'pocso',
  'pocso act',
  'pocso case',
  'protection of children from sexual offences',
  'పోక్సో',
  'పోక్సో చట్టం',
  'पॉक्सो',
  'पॉक्सो एक्ट',
];

const ADMIN_EMAILS = ['sreenu@gmail.com'];

function canDeleteNews(user) {
  if (!user) return false;
  if (ADMIN_EMAILS.includes(user.email)) return true;
  if (['superadmin', 'super_admin'].includes(user.role)) return true;
  return false;
}

// ── GET /api/news ─────────────────────────────────────────────────────────────
exports.getArticles = async (req, res) => {
  try {
    const { page = 1, limit = 20, search, district, category, source_type, language } = req.query;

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

    const pageNum  = Math.max(1, parseInt(page, 10));
    const limitNum = Math.min(50, Math.max(1, parseInt(limit, 10)));
    const skip     = (pageNum - 1) * limitNum;

    const [articles, total] = await Promise.all([
      NewsArticle.find(filter).sort({ published_date: -1 }).skip(skip).limit(limitNum).lean(),
      NewsArticle.countDocuments(filter),
    ]);

    res.json({
      articles,
      pagination: { page: pageNum, pages: Math.ceil(total / limitNum), total, limit: limitNum },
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

// ── GET /api/news/keywords ────────────────────────────────────────────────────
exports.getKeywords = async (req, res) => {
  try {
    // Seed any config keywords not yet in DB — for THIS tenant.
    const existing = await RssKeyword.find(withTenant(req), { keyword: 1 }).lean();
    const existingSet = new Set(existing.map(k => k.keyword));
    const toInsert = CONFIG_KEYWORDS
      .filter(kw => !existingSet.has(kw))
      .map(kw => ({ tenant_id: req.tenantId, keyword: kw, is_active: true, source: 'config' }));
    if (toInsert.length > 0) {
      await RssKeyword.insertMany(toInsert, { ordered: false }).catch(() => {});
    }
    const keywords = await RssKeyword.find(withTenant(req)).sort({ source: 1, keyword: 1 }).lean();
    res.json(keywords);
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch RSS keywords' });
  }
};

// ── POST /api/news/keywords ───────────────────────────────────────────────────
exports.addKeyword = async (req, res) => {
  const { keyword } = req.body;
  if (!keyword || !keyword.trim()) {
    return res.status(400).json({ message: 'Keyword is required' });
  }
  try {
    const kw = await RssKeyword.create({
      tenant_id: req.tenantId,
      keyword:   keyword.trim().toLowerCase(),
      is_active: true,
      source:    'user',
      added_by:  req.user?.email || '',
    });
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
    res.json({ message: 'Keyword deleted' });
  } catch (err) {
    res.status(500).json({ message: 'Failed to delete keyword' });
  }
};
