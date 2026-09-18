const mongoose = require('mongoose');
const tenantModel = require('./tenantModel');

/**
 * Reddit content fetched through the Unified API and stored HERE.
 *
 * The Reddit service holds no database of its own — it is a stateless read
 * gateway — so without this collection nothing fetched from Reddit would
 * survive the response that carried it. Everything the tool shows is read back
 * from here.
 *
 * Posts, comments, subreddits and users share one collection discriminated by
 * `kind`. They are fetched together by the same searches, are almost always
 * listed together, and splitting them would cost four collections per tenant
 * against the cluster's cap for no query the compound indexes below cannot
 * already answer.
 */
const redditContentSchema = new mongoose.Schema({
  tenant_id: {
    type: String,
    required: true,
    index: true,
  },

  kind: {
    type: String,
    required: true,
    enum: ['post', 'comment', 'subreddit', 'user'],
    index: true,
  },

  // Reddit's own id (t3_… for posts, t1_… for comments, the name for a
  // subreddit or user). Unique per tenant per kind.
  content_id: { type: String, required: true },

  // Which transport produced it. RSS results carry less detail than OAuth ones
  // — notably no score or comment count — so the UI needs to know which it is
  // rather than showing a missing field as a zero.
  transport: { type: String, enum: ['oauth', 'rss'], default: 'oauth', index: true },

  subreddit: { type: String, index: true },
  title: String,
  text: String,
  author: {
    username: String,
    id: String,
  },
  url: String,
  permalink: String,

  created_at: { type: Date, index: true },
  score: Number,
  upvote_ratio: Number,
  num_comments: Number,
  media: [mongoose.Schema.Types.Mixed],

  // Comments only.
  post_id: { type: String, index: true },
  parent_id: String,

  // Subreddits and users only.
  subscribers: Number,
  link_karma: Number,
  comment_karma: Number,
  over18: Boolean,

  // What we were looking for when this arrived — lets an analyst re-find
  // everything a given monitoring query brought in.
  query_context: {
    query: String,
    keywords: [String],
    operation: String,
  },

  // Event-monitoring signal, present only on RSS event results.
  event_signal: mongoose.Schema.Types.Mixed,

  fetched_at: { type: Date, default: Date.now, index: true },
  fetched_by: String,
}, {
  timestamps: true,
  collection: 'reddit_content',
});

// One copy of a given Reddit object per tenant, per kind. A post and a comment
// can never collide because `kind` is part of the key.
redditContentSchema.index({ tenant_id: 1, kind: 1, content_id: 1 }, { unique: true });

// The list view and the common filters.
redditContentSchema.index({ tenant_id: 1, kind: 1, created_at: -1 });
redditContentSchema.index({ tenant_id: 1, subreddit: 1, created_at: -1 });
redditContentSchema.index({ tenant_id: 1, 'author.username': 1, created_at: -1 });
redditContentSchema.index({ tenant_id: 1, fetched_at: -1 });
redditContentSchema.index({ tenant_id: 1, 'query_context.keywords': 1 });

redditContentSchema.index({ title: 'text', text: 'text' });

module.exports = tenantModel('RedditContent', redditContentSchema);
