/**
 * One adapter per analysed collection. The pipeline is generic; each target
 * says what text to send, which districts scope it, and how to store a result.
 */

const { v4: uuidv4 } = require('uuid');
const Content = require('../../models/Content');
const Comment = require('../../models/Comment');
const Analysis = require('../../models/Analysis');
const store = require('./sentiment.store');
const { raiseContentAlert } = require('./sentiment.alerts');
const { buildTextWithTranscript } = require('../mediaTranscriptUtils');

const districtsOf = (doc) => (Array.isArray(doc.districts) ? doc.districts.filter(Boolean) : []);

// Bounded parallelism for text preparation (video transcription is slow).
const mapLimit = async (list, limit, fn) => {
  const out = new Array(list.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await fn(list[i], i);
    }
  });
  await Promise.all(workers);
  return out;
};

const content = {
  name: 'content',
  Model: Content,
  select: 'id tenant_id text scraped_content media districts platform source_id content_id content_url author author_handle published_at engagement created_at analysis_attempts analysis_retries',
  // Only monitored-source posts are analysed; event (keyword-search) content is fetch-only.
  claimFilter: { source_id: { $exists: true, $nin: [null, ''] } },

  async prepare(docs) {
    return mapLimit(docs, 2, async (doc) => {
      const base = `${doc.text || ''} ${doc.scraped_content || ''}`.trim();
      let text = base;
      try {
        text = await buildTextWithTranscript({
          text: base,
          media: Array.isArray(doc.media) ? doc.media : [],
          transcribeFn: (url) => require('../videoTranscriptionService').transcribeVideoUrl(url),
          tenantId: doc.tenant_id,
        });
      } catch (err) {
        console.warn(`[Sentiment] transcript failed for content ${doc.id}: ${err.message}`);
      }
      return { ref: doc.id, text, districts: districtsOf(doc), platform: doc.platform };
    });
  },

  /** Upsert the one Analysis row, finalise the content, then alert. */
  async persist(doc, token, mapped, { settings }) {
    // Only the current claim holder may write; a superseded worker stops here.
    const owned = await Content.exists({ tenant_id: doc.tenant_id, id: doc.id, analysis_claim_token: token });
    if (!owned) return { stored: false };

    const analysis = await Analysis.findOneAndUpdate(
      { tenant_id: doc.tenant_id, content_id: doc.id },
      {
        $set: { ...mapped.analysisFields, districts: districtsOf(doc) },
        $setOnInsert: { id: uuidv4() },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    ).select('id').lean();

    const stored = await store.markDone(Content, doc.tenant_id, token, doc.id, mapped.contentFields);
    if (!stored) return { stored: false };

    await raiseContentAlert(doc, mapped, { analysisId: analysis.id, settings })
      .catch((err) => console.warn(`[Sentiment] alert failed for content ${doc.id}: ${err.message}`));
    return { stored: true };
  },
};

const comment = {
  name: 'comment',
  Model: Comment,
  select: 'id tenant_id text content_id created_at analysis_attempts analysis_retries',

  // Comments carry no districts; they inherit their parent post's.
  async prepare(docs) {
    const parentIds = [...new Set(docs.map((d) => d.content_id).filter(Boolean))];
    const parents = parentIds.length
      ? await Content.find({ id: { $in: parentIds } }).select('id districts').lean()
      : [];
    const districtsById = new Map(parents.map((p) => [p.id, districtsOf(p)]));
    return docs.map((doc) => ({
      ref: doc.id,
      text: doc.text || '',
      districts: districtsById.get(doc.content_id) || [],
      platform: 'youtube',
    }));
  },

  async persist(doc, token, mapped) {
    const stored = await store.markDone(Comment, doc.tenant_id, token, doc.id, {
      sentiment: mapped.sentiment,
      threat_score: mapped.risk_score,
      is_threat: mapped.risk_level !== 'low',
    });
    return { stored };
  },
};

// Order matters: monitored content first, then comments.
const TARGETS = [content, comment];

module.exports = { TARGETS, content, comment, mapLimit };
