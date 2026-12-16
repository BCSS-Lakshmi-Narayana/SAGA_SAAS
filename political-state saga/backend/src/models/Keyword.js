const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

const tenantModel = require('./tenantModel');
const keywordSchema = new mongoose.Schema({
  id: {
    type: String,
    default: uuidv4,
    unique: true
  },
  tenant_id: {
    type: String,
    required: true,
    index: true
  },
  // State‑party product: candidate this belongs to (optional; scoped beneath tenant_id).
  candidate_id: { type: String, default: null, index: true },
  keyword: {
    type: String,
    required: true
  },
  /**
   * What kind of thing this row matches (ported from the clone's Keyword.kind).
   *
   * DELIBERATELY TWO VALUES, NOT THREE (tracker D11). The clone's enum also carried
   * 'handle', which made this collection a second home for monitored accounts. In this app
   * accounts live in `Source`, which already owns the things a handle needs and a keyword
   * does not: platform credentials, a fetch cursor and `last_fetched_at`. Two collections
   * both claiming to be the list of accounts we monitor is how one of them silently stops
   * being fetched.
   *
   * Attribution — WHICH LEADER a handle belongs to — is a third thing again, and lives on
   * `PoliticalEntity.handles[]` with its verification evidence.
   *
   * If you are porting clone code that reads `kind: 'handle'`, repoint it at `Source`.
   */
  kind: {
    type: String,
    enum: ['keyword', 'hashtag'],
    default: 'keyword',
    index: true
  },
  category: {
    type: String,
    enum: ['violence', 'threat', 'hate', 'other'],
    required: true
  },
  /**
   * Monitoring language, from THIS TENANT'S configured list
   * (`state_config.monitoring_languages`, which Super Admin owns).
   *
   * The original ['en','hi','te','all'] could only ever be a guess at every client
   * at once. Tenants are per-state and native-script keywords are where the
   * coverage actually is — an English-only keyword set misses most of what is
   * posted. 'all' stays permitted: a keyword may deliberately span languages.
   */
  language: {
    type: String,
    // No enum: the permitted set is this tenant's `monitoring_languages`, checked
    // at the API boundary. A fourteen-code list here was the same for every
    // client and disagreed with both NewsArticle's and Event's.
    trim: true,
    lowercase: true,
    default: 'en'
  },
  /**
   * Scope within the tenant. Null + is_party_wide:true means "monitor everywhere";
   * a constituency name narrows it to one AC, which is how a candidate-level keyword set
   * stays out of the party-wide feed.
   */
  constituency: { type: String, default: null, index: true },
  is_party_wide: { type: Boolean, default: false },
  /** Who added it — a candidate's own keyword vs one the party desk pushed down. */
  owner_user_id: { type: String, default: null },
  is_active: {
    type: Boolean,
    default: true
  },
  weight: {
    type: Number,
    default: 50
  },
  created_at: {
    type: Date,
    default: Date.now
  }
});

/**
 * Keyword uniqueness is PER TENANT (not global) — two tenants may use the same keyword.
 *
 * ⚠ THE UNIQUE KEY WIDENED. It was { tenant_id, keyword }, which is wrong once `kind` and
 * `constituency` exist: that index forbids the SAME word as both a keyword and a hashtag,
 * and forbids one tenant tracking "water shortage" in two constituencies — the exact two
 * things those fields were added for. The key is now the full scope.
 *
 * `constituency: null` participates in the index as a value, so one party-wide row and one
 * per-constituency row with the same text coexist, which is intended.
 *
 * New tenants get this from syncIndexes() at provision time. EXISTING tenant databases
 * still carry the old two-field index and must be migrated:
 *     node src/scripts/migrate-keyword-kind-scope-index.js --dry-run
 * Until that runs, inserting a second row with the same text in a different constituency
 * fails with E11000 on the old index.
 */
keywordSchema.index(
  { tenant_id: 1, keyword: 1, kind: 1, constituency: 1 },
  { unique: true, name: 'uniq_keyword_per_scope' }
);
keywordSchema.index({ tenant_id: 1, category: 1 }); // tenant + category filter
// The collection pipeline's read: active keywords of one kind for a tenant.
keywordSchema.index({ tenant_id: 1, kind: 1, is_active: 1 });
// Candidate dashboards: this AC's keywords plus the party-wide ones.
keywordSchema.index({ tenant_id: 1, is_party_wide: 1, constituency: 1 });

module.exports = tenantModel('Keyword', keywordSchema);