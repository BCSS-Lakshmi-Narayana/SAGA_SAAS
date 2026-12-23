const { v4: uuidv4 } = require('uuid');
const { TwitterApi } = require('twitter-api-v2');
const Source = require('../models/Source');
const Content = require('../models/Content');
const Analysis = require('../models/Analysis');
const Alert = require('../models/Alert');
const Settings = require('../models/Settings');
const Keyword = require('../models/Keyword');
const Comment = require('../models/Comment');
const { analyzeContent, isAnalysisComplete } = require('./analysisService');
const { markAnalysisPending } = require('./analysisRetryService');
// Same builder the backfill uses, so a post classified on arrival and one classified
// months later are stored in exactly the same shape.
const { buildPoliticalBlock } = require('../utils/politicalBlock');
const {
  resolveRiskThresholds, scoreToLevel, applyRelevanceScore, mayEscalateForRelevance,
} = require('../utils/riskThresholds');
// Same location resolver the backfill uses, so a constituency never gets two
// spellings depending on when the post was processed.
const { loadLocationConfig, detectContentLocation } = require('../utils/contentLocation');
const { sendAlertEmail } = require('./emailService');
const { getActiveEvents, autoArchiveEndedEvents, scanEventOnce, shouldPollEvent } = require('./eventMonitorService');
const { checkAndCreateVelocityAlerts, createNewPostAlert, updateEngagementHistory, checkVelocity } = require('./velocityAlertService');
const { queueUrlEnrichment } = require('./urlEnrichmentService');
const rapidApiInstagramService = require('./rapidApiInstagramService');
const { archiveContentMedia, archiveTwitterMedia } = require('./contentS3Service');
const { scheduleTenantPipeline } = require('./pipeline/tenantScheduler');
const tenantContextService = require('./pipeline/tenantContextService');
const { createPipelineLogger } = require('../utils/tenantLogger');

let lastMediaBackfillAt = 0;
const MEDIA_BACKFILL_INTERVAL_MS = 15 * 60 * 1000;

const normalizeInstagramHandle = (value) => {
  if (!value) return value;
  let id = String(value).trim();
  if (/^https?:\/\//i.test(id) || /instagram\.com\//i.test(id)) {
    try {
      const url = new URL(id.startsWith('http') ? id : `https://${id}`);
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts.length > 0) id = parts[0];
    } catch (_) {
      // ignore
    }
  }
  id = id.replace(/^@/, '');
  return id.toLowerCase();
};

const archiveXTweetMedia = async (tweetId, media = [], quotedContent = null) => {
  const normalizedMedia = Array.isArray(media) ? media : [];
  const quoted = quotedContent && typeof quotedContent === 'object' ? { ...quotedContent } : quotedContent;

  if (normalizedMedia.length === 0 && (!quoted?.media || quoted.media.length === 0)) {
    return {
      media: normalizedMedia,
      quoted_content: quoted,
      is_media_archived: false,
      upload_failures: 0
    };
  }

  let archivedMedia = normalizedMedia;
  let archivedQuoted = quoted;
  let uploadFailures = 0;

  try {
    if (normalizedMedia.length > 0) {
      archivedMedia = await archiveTwitterMedia(normalizedMedia, `${tweetId}`);
      uploadFailures += archivedMedia.filter((item) => item?.url && !item?.s3_url).length;
    }

    if (quoted?.media && Array.isArray(quoted.media) && quoted.media.length > 0) {
      const archivedQuotedMedia = await archiveTwitterMedia(
        quoted.media,
        `${tweetId}_quoted_${quoted.author_handle || 'unknown'}`
      );
      uploadFailures += archivedQuotedMedia.filter((item) => item?.url && !item?.s3_url).length;
      archivedQuoted = {
        ...quoted,
        media: archivedQuotedMedia
      };
    }
  } catch (error) {
    console.error(`[Monitor] X media archive failed for ${tweetId}: ${error.message}`);
    return {
      media: normalizedMedia,
      quoted_content: quoted,
      is_media_archived: false,
      upload_failures: normalizedMedia.length
    };
  }

  return {
    media: archivedMedia,
    quoted_content: archivedQuoted,
    is_media_archived: archivedMedia.length > 0 && archivedMedia.every((item) => !!item?.s3_url),
    upload_failures: uploadFailures
  };
};

const hasS3Gaps = (media = []) => {
  if (!Array.isArray(media) || media.length === 0) return false;
  return media.some((item) => {
    const hasSource = Boolean(item?.video_url || item?.url);
    return hasSource && !item?.s3_url;
  });
};

const hasAnyMedia = (media = []) => Array.isArray(media) && media.length > 0;

const hasAnyTwitterMedia = (media = [], quotedContent = null) => {
  const mainHasMedia = hasAnyMedia(media);
  const quotedHasMedia = hasAnyMedia(quotedContent?.media);
  return mainHasMedia || quotedHasMedia;
};

const queueXTweetMediaArchive = ({
  query,
  tweetId,
  media = [],
  quotedContent = null,
  sourceTag = 'x-monitor'
}) => {
  if (!query || !tweetId || !hasAnyTwitterMedia(media, quotedContent)) return;

  archiveXTweetMedia(tweetId, media, quotedContent)
    .then(async (archived) => {
      if (archived.upload_failures > 0) {
        console.warn(`[Monitor] X archive partial failure (${sourceTag}) for ${tweetId}: ${archived.upload_failures} media item(s)`);
      }

      const patch = {
        media: archived.media,
        is_media_archived: archived.is_media_archived
      };

      if (archived.quoted_content) {
        patch.quoted_content = archived.quoted_content;
      }

      await Content.updateOne(query, { $set: patch });
    })
    .catch((error) => {
      console.error(`[Monitor] X media archive background error (${sourceTag}) for ${tweetId}: ${error.message}`);
    });
};

const queueInstagramMediaArchive = ({
  query,
  contentId,
  media = [],
  sourceTag = 'instagram-monitor'
}) => {
  if (!query || !contentId || !hasAnyMedia(media) || !hasS3Gaps(media)) return;

  // Find the correct post/story URL for yt-dlp
  let postUrl = undefined;
  if (media && media.length > 0) {
    // Try to find a valid Instagram post/story URL
    // For posts: https://www.instagram.com/p/{shortcode}/
    // For stories: https://www.instagram.com/stories/{handle}/{contentId}/
    const first = media[0];
    if (first.type === 'video' || first.type === 'reel') {
      // Try to find post_url or fallback to content_url
      postUrl = first.post_url || first.content_url || undefined;
    }
  }
  archiveContentMedia(media, `${contentId}`, {
    useUniqueFileName: true,
    replaceOriginalUrls: false,
    postUrl
  })
    .then(async (archivedMedia) => {
      const uploadFailures = archivedMedia.filter((item) => (item?.url || item?.video_url) && !item?.s3_url).length;
      if (uploadFailures > 0) {
        console.warn(`[Monitor] Instagram archive partial failure (${sourceTag}) for ${contentId}: ${uploadFailures} media item(s)`);
      }

      await Content.updateOne(query, {
        $set: {
          media: archivedMedia,
          is_media_archived: archivedMedia.length > 0 && !hasS3Gaps(archivedMedia)
        }
      });
    })
    .catch((error) => {
      console.error(`[Monitor] Instagram media archive background error (${sourceTag}) for ${contentId}: ${error.message}`);
    });
};

const backfillRecentXMedia = async ({ limit = 200, hours = 24, maxUpdates = 50 } = {}) => {
  try {
    const since = new Date(Date.now() - hours * 60 * 60 * 1000);
    const alerts = await Alert.find({ platform: 'x', created_at: { $gte: since } })
      .sort({ created_at: -1 })
      .limit(limit)
      .lean();

    if (!alerts.length) return 0;

    const cache = new Map();
    let updated = 0;

    for (const alert of alerts) {
      if (updated >= maxUpdates) break;

      const content = await Content.findOne({ id: alert.content_id });
      if (!content) continue;
      if (content.media && content.media.length > 0) continue;

      const source = content.source_id ? await Source.findOne({ id: content.source_id }).lean() : null;
      const handle = content.author_handle || source?.identifier;
      if (!handle) continue;

      if (!cache.has(handle)) {
        const res = await rapidApiXService.fetchUserTweets(handle, 40);
        const tweets = Array.isArray(res) ? res : (res.tweets || []);
        cache.set(handle, tweets);
      }

      const tweets = cache.get(handle) || [];
      const match = tweets.find(t => t.id === content.content_id);
      if (!match || !Array.isArray(match.media) || match.media.length === 0) continue;

      content.media = match.media;
      if (match.quoted_content) content.quoted_content = match.quoted_content;
      content.is_media_archived = false;
      if (match.url_cards && match.url_cards.length > 0) content.url_cards = match.url_cards;
      if (match.is_repost !== undefined) content.is_repost = match.is_repost;

      const isUnknown = (val) => !val || String(val).trim().toLowerCase() === 'unknown' || String(val).trim().toLowerCase() === 'unknown user';

      if (match.original_author && (!isUnknown(match.original_author) || isUnknown(content.original_author))) {
        content.original_author = match.original_author;
      }
      if (match.original_author_name && (!isUnknown(match.original_author_name) || isUnknown(content.original_author_name))) {
        content.original_author_name = match.original_author_name;
      }
      if (match.original_author_avatar) content.original_author_avatar = match.original_author_avatar;
      content.scraped_content = `Media Count: ${match.media.length}`;

      await content.save();
      queueXTweetMediaArchive({
        query: { id: content.id },
        tweetId: match.id || content.content_id,
        media: match.media,
        quotedContent: match.quoted_content,
        sourceTag: 'x-backfill'
      });
      updated++;
    }

    if (updated > 0) {
      //console.log(`[Monitor] Media backfill updated ${updated} X items.`);
    }
    return updated;
  } catch (error) {
    //console.error(`[Monitor] Media backfill failed: ${error.message}`);
    return 0;
  }
};

const backfillRecentInstagramMedia = async ({ limit = 300, hours = 72, maxUpdates = 80 } = {}) => {
  try {
    const since = new Date(Date.now() - hours * 60 * 60 * 1000);
    const docs = await Content.find({
      platform: 'instagram',
      published_at: { $gte: since },
      media: { $exists: true, $ne: [] }
    })
      .sort({ published_at: -1 })
      .limit(limit)
      .lean();

    if (!docs.length) return 0;

    let queued = 0;
    for (const doc of docs) {
      if (queued >= maxUpdates) break;
      const media = Array.isArray(doc.media) ? doc.media : [];
      if (!hasS3Gaps(media)) continue;
      queueInstagramMediaArchive({
        query: { id: doc.id },
        contentId: doc.content_id || doc.id,
        media,
        sourceTag: 'instagram-backfill'
      });
      queued++;
    }
    return queued;
  } catch (_) {
    return 0;
  }
};

// Helper to extract and fetch URL content
const extractAndFetchUrlContent = async (text) => {
  try {
    const urlRegex = /(https?:\/\/[^\s]+)/g;
    const urls = text.match(urlRegex);

    if (!urls || urls.length === 0) return '';

    let scrapedText = '';
    for (const url of urls.slice(0, 2)) {
      try {
        if (url.includes('youtube.com') || url.includes('twitter.com') || url.includes('x.com')) continue;

        const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
        if (!response.ok) continue;

        const html = await response.text();

        // Simple regex extraction
        const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
        const title = titleMatch ? titleMatch[1].trim() : '';

        const descMatch = html.match(/<meta\s+name=["']description["']\s+content=["']([^"']+)["']/i) ||
          html.match(/<meta\s+content=["']([^"']+)["']\s+name=["']description["']/i);
        const description = descMatch ? descMatch[1].trim() : '';

        if (title || description) {
          scrapedText += ` [Link Content: ${title} - ${description}]`;
        }
      } catch (err) {
        // Ignore fetch errors
        //console.log(`Failed to fetch URL ${url}: ${err.message}`);
      }
    }
    return scrapedText;
  } catch (error) {
    //console.error('Error in URL extraction:', error);
    return '';
  }
};

// `apiKey` is gone from the signature: the credential is the tenant's, resolved
// per request by the gateway, so there is nothing for a caller to pass down.
const monitorYoutubeSource = async (source) => {
  try {
    const youtube = require('./youtube.service').buildYouTubeClient();

    // Get latest videos
    const response = await youtube.search.list({
      part: 'snippet',
      channelId: source.identifier,
      order: 'date',
      maxResults: 10,
      type: 'video'
    });

    const newContent = [];
    const items = response.data.items || [];

    for (const item of items) {
      const videoId = item.id.videoId;

      // Check if exists
      const existing = await Content.findOne({ content_id: videoId });
      if (existing) continue;

      // Get video details
      const videoResponse = await youtube.videos.list({
        part: 'snippet,statistics',
        id: videoId
      });

      if (!videoResponse.data.items || videoResponse.data.items.length === 0) continue;

      const videoData = videoResponse.data.items[0];
      const snippet = videoData.snippet;
      const stats = videoData.statistics;

      const baseText = `${snippet.title} ${snippet.description}`;
      const scrapedContent = await extractAndFetchUrlContent(baseText);

      const content = new Content({
        // Pending until analysed: if the process stops before the analysis below
        // runs (a deploy, a crash), the retry sweep still finds it.
        analysis_status: 'pending',
        analysis_last_attempt_at: new Date(),
        source_id: source.id,
        tenant_id: source.tenant_id,
        candidate_id: source.candidate_id || null,
        platform: 'youtube',
        content_id: videoId,
        content_url: `https://www.youtube.com/watch?v=${videoId}`,
        text: baseText + scrapedContent,
        scraped_content: scrapedContent,
        media: [{
          url: `https://www.youtube.com/watch?v=${videoId}`,
          type: 'video'
        }],
        author: snippet.channelTitle,
        author_handle: source.identifier,
        published_at: new Date(snippet.publishedAt),
        engagement: {
          views: parseInt(stats.viewCount || 0),
          likes: parseInt(stats.likeCount || 0),
          comments: parseInt(stats.commentCount || 0)
        }
      });

      await content.save();
      newContent.push(content);
      //console.log(`New YouTube video: ${videoId} from ${source.display_name}`);
    }

    // Update last checked
    await Source.findOneAndUpdate({ id: source.id }, { last_checked: new Date() });

    return newContent;
  } catch (error) {
    //console.error(`Error monitoring YouTube source ${source.display_name}: ${error.message}`);
    return [];
  }
};

// Match content against configured keywords and return matched keyword objects
const matchConfiguredKeywords = async (contentText = '', tenantKeywords = null) => {
  try {
    if (!contentText || typeof contentText !== 'string') return [];

    // Use pre-fetched tenant keywords when available to avoid cross-tenant contamination
    const keywords = tenantKeywords
      ? (Array.isArray(tenantKeywords) ? tenantKeywords : await Keyword.find({ is_active: true }).lean())
      : await Keyword.find({ is_active: true }).lean();
    if (!keywords || keywords.length === 0) return [];

    const matched = [];
    const matchedKeywordIds = new Set(); // Track matched keywords to avoid duplicates

    // Check each keyword for a match
    for (const kw of keywords) {
      if (matchedKeywordIds.has(kw.id)) continue; // Skip if already matched

      const keyword = String(kw.keyword).trim();
      // Check for non-Latin scripts: Devanagari (Hindi), Telugu, Tamil, Kannada, Malayalam
      const isNonLatin = /[ऀ-ॿఀ-౿஀-௿ಀ-೿ഀ-ൿ]/.test(keyword);

      let isMatch = false;

      if (isNonLatin) {
        // For non-Latin scripts (Telugu, Hindi, etc.), use simple substring matching
        // as word boundaries don't work reliably
        isMatch = contentText.includes(keyword);
      } else {
        // For Latin scripts, use word-boundary matching
        const escapedKeyword = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const patterns = [
          new RegExp(`\\b${escapedKeyword}\\b`, 'i'),        // Whole word match
          new RegExp(`#${escapedKeyword}`, 'i'),             // Hashtag
          new RegExp(`@${escapedKeyword}`, 'i')              // @mention
        ];
        isMatch = patterns.some(p => p.test(contentText));
      }

      if (isMatch) {
        matched.push({
          keyword_id: kw.id,
          keyword: kw.keyword,
          category: kw.category,
          language: kw.language,
          weight: kw.weight
        });
        matchedKeywordIds.add(kw.id);
      }
    }

    return matched;
  } catch (error) {
    console.error('[Monitor] Keyword matching error:', error.message);
    return [];
  }
};

const xApiService = require('./xApiService');
const rapidApiXService = require('./rapidApiXService');
const rapidApiFacebookService = require('./rapidApiFacebookService');
const { scrapeProfile, getHealthyAccount } = require('./scraperService');

const monitorXSource = async (source, options = {}) => {
  try {
    let tweets = [];
    // Asks the tenant's own BluGate configuration, not an env var. The old
    // `!!process.env.RAPIDAPI_KEY` was the same answer for every tenant, so a
    // tenant with no credentials of its own still took this branch and spent
    // whichever key happened to be in the environment.
    const useRapidApi = await rapidApiXService.isXConfigured();
    const useOfficialApi = !!process.env.X_BEARER_TOKEN;

    let userData = null;

    if (useRapidApi) {
      //console.log(`[Monitor] Using RapidAPI (Twttr) for ${source.display_name}`);
      const result = await rapidApiXService.fetchUserTweets(source.identifier, options.limit || 40);

      // Handle both array/object returns for safety
      if (Array.isArray(result)) {
        tweets = result;
      } else {
        tweets = result.tweets || [];
        userData = result.userData;

        if (userData) {
          const updates = {};
          // Update verification status if different
          if (userData.isVerified !== undefined && source.is_verified !== userData.isVerified) {
            updates.is_verified = userData.isVerified;
          }
          // Update profile image if availalble and different
          if (userData.profileImageUrl && source.profile_image_url !== userData.profileImageUrl) {
            updates.profile_image_url = userData.profileImageUrl;
          }

          if (Object.keys(updates).length > 0) {
            await Source.updateOne({ id: source.id }, updates);
            //console.log(`[Monitor] Updated metadata for ${source.identifier}:`, Object.keys(updates).join(', '));
          }
        }
      }
    } else if (useOfficialApi) {
      //console.log(`[Monitor] Using Official X API for ${source.display_name}`);
      tweets = await xApiService.fetchUserTweets(source.identifier);
    }

    // Fallback or legacy path if API fails or not configured
    if (!tweets || tweets.length === 0) {
      // Corrected Logic: Check if NO API is configured
      if (!useRapidApi && !useOfficialApi) {
        //console.log(`[Monitor] API not configured, falling back to scraper for ${source.display_name}`);
        const account = await getHealthyAccount();
        if (account) {
          tweets = await scrapeProfile(source.identifier, account);
        } else {
          //console.warn('No healthy Twitter accounts available for scraping.');
        }
      } else {
        // console.log(`[Monitor] API active but returned no data (Rate Limit or empty). Skipping scraper fallback per policy.`);
      }
    }

    // Update last checked - do this AFTER fetching but BEFORE early returns to confirm poll success
    await Source.findOneAndUpdate({ id: source.id }, { last_checked: new Date() });

    if (!tweets || tweets.length === 0) return [];

    const lookbackDays = options.days || 1;
    const cutoff = Date.now() - (lookbackDays * 24 * 60 * 60 * 1000);
    tweets = tweets.filter(t => {
      const created = t.created_at ? new Date(t.created_at).getTime() : NaN;
      return Number.isFinite(created) ? created >= cutoff : true;
    });

    if (!tweets || tweets.length === 0) return [];

    const newContent = [];

    for (const tweet of tweets) {
      // Check if exists
      const existing = await Content.findOne({ content_id: tweet.id });
      if (existing) {
        const incomingMedia = Array.isArray(tweet.media) ? tweet.media : [];
        const incomingCards = Array.isArray(tweet.url_cards) ? tweet.url_cards : [];
        const existingMedia = Array.isArray(existing.media) ? existing.media : [];
        const existingQuoted = existing.quoted_content || null;
        const incomingQuoted = tweet.quoted_content || null;

        // Keep already-archived media to avoid replacing it with raw URLs on each poll.
        const preserveArchivedMainMedia =
          existing.is_media_archived === true &&
          existingMedia.length > 0 &&
          !hasS3Gaps(existingMedia);
        const mediaForSave = incomingMedia.length > 0
          ? (preserveArchivedMainMedia ? existingMedia : incomingMedia)
          : existingMedia;

        const preserveArchivedQuotedMedia =
          Array.isArray(existingQuoted?.media) &&
          existingQuoted.media.length > 0 &&
          !hasS3Gaps(existingQuoted.media);
        const quotedForSave = incomingQuoted
          ? (preserveArchivedQuotedMedia ? { ...incomingQuoted, media: existingQuoted.media } : incomingQuoted)
          : existingQuoted;

        const archiveMainCandidates = incomingMedia.length > 0 ? incomingMedia : existingMedia;
        const archiveQuotedCandidates = incomingQuoted || existingQuoted;
        const needsArchive =
          hasAnyTwitterMedia(archiveMainCandidates, archiveQuotedCandidates) &&
          (hasS3Gaps(mediaForSave) || hasS3Gaps(quotedForSave?.media));

        const shouldUpdate =
          (incomingMedia.length > 0 && (!existing.media || existing.media.length === 0)) ||
          (!existing.quoted_content && quotedForSave) ||
          (incomingCards.length > 0 && (!existing.url_cards || existing.url_cards.length === 0)) ||
          (!existing.original_author && tweet.original_author) ||
          (!existing.original_author_name && tweet.original_author_name) ||
          (!existing.original_author_avatar && tweet.original_author_avatar) ||
          (tweet.is_repost !== undefined && existing.is_repost !== tweet.is_repost);

        if (shouldUpdate || true) { // Always update metrics if found
          const newEngagement = {
            likes: parseInt(tweet.metrics?.like || tweet.metrics?.likes) || 0,
            retweets: parseInt(tweet.metrics?.retweet || tweet.metrics?.retweets) || 0,
            replies: parseInt(tweet.metrics?.reply || tweet.metrics?.replies) || 0,
            views: parseInt(tweet.metrics?.view || tweet.metrics?.views) || 0
          };

          const updatedDoc = await Content.findOneAndUpdate(
            { id: existing.id },
            {
              $set: {
                text: tweet.text || existing.text,
                quoted_content: quotedForSave || existing.quoted_content,
                media: incomingMedia.length > 0 ? incomingMedia : existing.media,
                // Safeguard against 'Unknown' overwriting valid quoted_content
                quoted_content: (tweet.quoted_content && (tweet.quoted_content.author_name !== 'Unknown' || !existing.quoted_content))
                  ? tweet.quoted_content : existing.quoted_content,

                url_cards: incomingCards.length > 0 ? incomingCards : existing.url_cards,
                is_repost: tweet.is_repost ?? existing.is_repost,

                // Safeguard against 'Unknown' overwriting valid original_author info
                original_author: (tweet.original_author && (tweet.original_author !== 'unknown' || !existing.original_author))
                  ? tweet.original_author : existing.original_author,
                original_author_name: (tweet.original_author_name && (tweet.original_author_name !== 'Unknown' || !existing.original_author_name))
                  ? tweet.original_author_name : existing.original_author_name,

                original_author_avatar: tweet.original_author_avatar || existing.original_author_avatar,
                media: mediaForSave,
                is_media_archived: mediaForSave.length > 0 ? !hasS3Gaps(mediaForSave) : existing.is_media_archived,
                scraped_content: mediaForSave.length > 0 ? `Media Count: ${mediaForSave.length}` : existing.scraped_content,
                engagement: newEngagement,
                raw_data: tweet.raw_data || existing.raw_data
              },
              $push: {
                engagement_history: {
                  $each: [{
                    timestamp: new Date(),
                    ...newEngagement
                  }],
                  $slice: -50
                }
              }
            },
            { new: true }
          );
          //console.log(`[Monitor] Updated metrics/meta for ${tweet.id} from ${source.display_name}`);

          // Add to newContent so it gets checked for velocity alerts
          // We attach a flag 'is_update' so analysis service can skip re-analysis if needed
          updatedDoc.is_update = true;
          newContent.push(updatedDoc);

          if (needsArchive) {
            queueXTweetMediaArchive({
              query: { id: existing.id },
              tweetId: tweet.id,
              media: archiveMainCandidates,
              quotedContent: archiveQuotedCandidates,
              sourceTag: 'x-update'
            });
          }
        }
        continue;
      }

      const incomingMedia = Array.isArray(tweet.media) ? tweet.media : [];
      const incomingQuoted = tweet.quoted_content || null;
      const shouldArchive = hasAnyTwitterMedia(incomingMedia, incomingQuoted);

      const content = new Content({
        // Pending until analysed: if the process stops before the analysis below
        // runs (a deploy, a crash), the retry sweep still finds it.
        analysis_status: 'pending',
        analysis_last_attempt_at: new Date(),
        source_id: source.id,
        tenant_id: source.tenant_id,
        candidate_id: source.candidate_id || null,
        platform: 'x',
        content_id: tweet.id,
        content_url: tweet.url,
        text: tweet.text,
        scraped_content: incomingMedia.length > 0 ? `Media Count: ${incomingMedia.length}` : '',
        media: incomingMedia,
        is_media_archived: false,
        is_repost: tweet.is_repost || false,
        original_author: tweet.original_author,
        original_author_name: tweet.original_author_name,
        original_author_avatar: tweet.original_author_avatar,
        quoted_content: incomingQuoted,
        url_cards: tweet.url_cards || [],
        author: source.display_name,
        author_handle: source.identifier,
        published_at: new Date(tweet.created_at),
        engagement: {
          likes: parseInt(tweet.metrics.like) || 0,
          retweets: parseInt(tweet.metrics.retweet) || 0,
          replies: parseInt(tweet.metrics.reply) || 0,
          views: parseInt(tweet.metrics.views) || 0
        }
      });

      await content.save();
      newContent.push(content);

      if (shouldArchive) {
        queueXTweetMediaArchive({
          query: { id: content.id },
          tweetId: tweet.id,
          media: incomingMedia,
          quotedContent: incomingQuoted,
          sourceTag: 'x-create'
        });
      }
      //console.log(`New X post: ${tweet.id} from ${source.display_name}`);
    }

    // Queue background URL card enrichment for new content
    if (newContent.length > 0) {
      const contentIds = newContent.map(c => c.id);
      queueUrlEnrichment(contentIds);
    }

    return newContent;
  } catch (error) {
    console.error(`Error monitoring X source ${source.display_name}: ${error.message}`);
    return [];
  }
};

const monitorInstagramSource = async (source, accessToken) => {
  try {
    // Reads the tenant's stored BluGate config, not an env var — so a tenant
    // without credentials is skipped while the others in the cycle still run.
    if (!(await rapidApiInstagramService.isInstagramConfigured())) {
      console.warn('[Instagram Monitor] ⚠️ Instagram not configured for this tenant via BluGate. Skipping scan.');
      await Source.findOneAndUpdate({ id: source.id }, { last_checked: new Date() });
      return [];
    }

    // ─── Handle Normalization ──────────────────────────────────────────────
    const normalizeHandle = (value) => {
      let str = String(value || '').trim();
      if (str.includes('instagram.com/')) {
        try {
          if (!str.startsWith('http')) str = 'https://' + str;
          const urlObj = new URL(str);
          const segments = urlObj.pathname.split('/').filter(Boolean);
          if (segments.length > 0) return segments[0].toLowerCase();
        } catch (e) { /* fallback */ }
      }
      return str.replace(/^@/, '').toLowerCase();
    };

    const handle = normalizeHandle(source.identifier || source.display_name);
    if (!handle) {
      //console.warn(`[Instagram Monitor] ⚠️ No valid handle for source ${source.display_name}`);
      return [];
    }

    //console.log(`[Instagram Monitor] 🔍 Starting scan for @${handle} (${source.display_name})`);

    // ─── Utility Helpers ───────────────────────────────────────────────────
    const toJsDate = (value) => {
      if (!value) return new Date();
      if (value instanceof Date) return value;
      if (typeof value === 'number') {
        const ms = value < 1e12 ? value * 1000 : value;
        const d = new Date(ms);
        return isNaN(d) ? new Date() : d;
      }
      const d = new Date(value);
      return isNaN(d) ? new Date() : d;
    };

    const pickFirst = (...values) => values.find(v => v !== undefined && v !== null && v !== '');
    const asArray = (value) => (Array.isArray(value) ? value : []);
    const INSTAGRAM_VIDEO_EXT_RE = /\.(mp4|webm|m3u8|mov)(\?|$)/i;

    const unwrapStoryNode = (item) => {
      if (!item || typeof item !== 'object') return item;
      let current = item;
      let depth = 0;

      while (depth < 6) {
        const next = current?.node || current?.media || current?.story || current?.item || current?.data || null;
        if (!next || next === current || typeof next !== 'object') break;
        current = next;
        depth += 1;
      }

      return current;
    };

    const pickBestVideoVariantUrl = (variants = []) => {
      const normalized = variants
        .map((variant) => {
          if (typeof variant === 'string') return { url: variant, contentType: '' };
          if (!variant || typeof variant !== 'object') return null;
          return {
            ...variant,
            url: variant.url || variant.src,
            contentType: variant.content_type || variant.mime_type || variant.type || ''
          };
        })
        .filter((variant) => typeof variant?.url === 'string' && variant.url.trim());

      if (!normalized.length) return null;

      const mp4Only = normalized.filter((variant) => {
        const contentType = String(variant.contentType || '').toLowerCase();
        return !contentType || contentType.includes('mp4');
      });

      const selectable = mp4Only.length > 0 ? mp4Only : normalized;
      selectable.sort((a, b) => Number(b.bitrate || b.bandwidth || 0) - Number(a.bitrate || a.bandwidth || 0));
      return selectable[0]?.url || null;
    };

    // ─── Profile Extraction (deep fallbacks for different API shapes) ─────
    const extractProfile = (raw) => {
      if (!raw) return null;
      const data = raw?.data?.data || raw?.data || raw?.result || raw;
      const user =
        data?.user ||
        data?.data?.user ||
        data?.user_info?.user ||
        data?.userInfo ||
        data?.profile ||
        data?.result?.user ||
        data?.result?.data?.user ||
        data?.graphql?.user ||
        null;

      if (!user) return null;

      const username = pickFirst(user.username, user.user?.username, user.handle);
      const fullName = pickFirst(user.full_name, user.name, user.fullName, user.user?.full_name);
      const profilePic = pickFirst(
        user.profile_pic_url_hd,
        user.profile_pic_url,
        user.profile_pic,
        user.avatar,
        user.user?.profile_pic_url
      );
      const followers = pickFirst(
        user.edge_followed_by?.count,
        user.follower_count,
        user.followers,
        user.followers_count
      );
      const posts = pickFirst(
        user.edge_owner_to_timeline_media?.count,
        user.media_count,
        user.posts_count,
        user.post_count
      );
      const verified = pickFirst(user.is_verified, user.isVerified);
      const bio = pickFirst(user.biography, user.bio, user.description, '');

      return { username, fullName, profilePic, followers, posts, verified, bio };
    };

    // ─── Post Extraction (handles 10+ different API response shapes) ──────
    const extractPosts = (raw) => {
      if (!raw) return [];
      const data = raw?.data?.data || raw?.data || raw?.result || raw;
      const candidates = [
        data?.edges,
        data?.user?.edge_owner_to_timeline_media?.edges,
        data?.data?.user?.edge_owner_to_timeline_media?.edges,
        data?.edge_owner_to_timeline_media?.edges,
        data?.graphql?.user?.edge_owner_to_timeline_media?.edges,
        data?.items,
        data?.data?.items,
        data?.posts,
        data?.data?.posts,
        data?.results,
        data?.data?.results,
        data?.feed?.items,
        data?.media?.items
      ];
      const list = candidates.find(Array.isArray) || [];
      return list.map(item => item?.node || item).filter(Boolean);
    };

    // ─── Story Extraction (handles various API response shapes) ───────────
    const extractStories = (raw) => {
      if (!raw) return [];
      const data = raw?.data?.data || raw?.data || raw?.result || raw;

      const extracted = [];
      const appendCandidates = (input) => {
        asArray(input).forEach((entry) => {
          const unwrapped = unwrapStoryNode(entry);
          if (Array.isArray(unwrapped?.items)) {
            unwrapped.items.forEach((nestedEntry) => extracted.push(unwrapStoryNode(nestedEntry)));
            return;
          }
          extracted.push(unwrapped);
        });
      };

      if (Array.isArray(data)) {
        appendCandidates(data);
      } else {
        const candidates = [
          data?.reel?.items,
          data?.reel_media?.items,
          data?.reels_media?.[0]?.items,
          data?.story?.items,
          data?.story_items,
          data?.stories,
          data?.items,
          data?.data?.stories,
          data?.data?.items,
          data?.data?.reel?.items,
          data?.user?.reel?.items,
          data?.highlights,
          data?.data?.highlights
        ];

        candidates.forEach(appendCandidates);
        asArray(data?.reels_media).forEach((reel) => appendCandidates(reel?.items));
      }

      return extracted.filter(Boolean);
    };

    // ─── Media Normalization ───────────────────────────────────────────────
    const normalizeMediaItem = (item) => {
      if (!item) return null;

      if (typeof item === 'string') {
        const rawUrl = item.trim();
        if (!rawUrl) return null;
        const isVideoUrl = INSTAGRAM_VIDEO_EXT_RE.test(rawUrl);
        return {
          type: isVideoUrl ? 'video' : 'photo',
          url: rawUrl,
          preview: rawUrl
        };
      }

      const normalizedItem = unwrapStoryNode(item);
      const videoVersions = [
        ...asArray(normalizedItem?.video_versions),
        ...asArray(normalizedItem?.videoVersions),
        ...asArray(normalizedItem?.video_resources),
        ...asArray(normalizedItem?.variants)
      ];

      const bestVariantUrl = pickBestVideoVariantUrl(videoVersions);
      const directVideoUrl = pickFirst(
        normalizedItem?.video_url,
        normalizedItem?.videoUrl,
        normalizedItem?.video?.url,
        normalizedItem?.play_url,
        bestVariantUrl
      );

      const imageCandidates = [
        normalizedItem?.preview,
        normalizedItem?.preview_image_url,
        normalizedItem?.thumbnail_url,
        normalizedItem?.thumbnail_src,
        normalizedItem?.display_url,
        normalizedItem?.image_url,
        normalizedItem?.cover_frame_url,
        ...asArray(normalizedItem?.image_versions2?.candidates).map((candidate) => candidate?.url),
        ...asArray(normalizedItem?.image_versions).map((candidate) => candidate?.url),
        ...asArray(normalizedItem?.display_resources).map((resource) => resource?.src)
      ];

      const imageUrl = pickFirst(
        ...imageCandidates,
        normalizedItem?.url
      );

      const mediaType = String(normalizedItem?.type || normalizedItem?.media_type || '').toLowerCase();
      const isVideo = !!(
        normalizedItem?.is_video ||
        mediaType === 'video' ||
        mediaType === 'animated_gif' ||
        mediaType === '2' ||
        directVideoUrl ||
        videoVersions.length > 0 ||
        (typeof normalizedItem?.url === 'string' && INSTAGRAM_VIDEO_EXT_RE.test(normalizedItem.url))
      );

      const url = isVideo ? pickFirst(directVideoUrl, imageUrl) : imageUrl;
      if (!url) return null;

      const preview = pickFirst(imageUrl, url, directVideoUrl);
      return { type: isVideo ? 'video' : 'photo', url, preview };
    };

    const normalizeMedia = (node) => {
      const normalizedNode = unwrapStoryNode(node);
      const children = (
        normalizedNode?.edge_sidecar_to_children?.edges ||
        normalizedNode?.carousel_media ||
        normalizedNode?.carousel ||
        []
      );

      if (Array.isArray(children) && children.length > 0) {
        return children
          .map(child => normalizeMediaItem(unwrapStoryNode(child)))
          .filter(Boolean);
      }

      const single = normalizeMediaItem(normalizedNode);
      return single ? [single] : [];
    };

    const hasUsableMedia = (mediaItems = []) => (
      Array.isArray(mediaItems) &&
      mediaItems.some((mediaItem) => typeof mediaItem?.url === 'string' && mediaItem.url.trim())
    );

    // ─── STEP 1: Fetch Profile (with fallback to cached data) ─────────────
    let profile = null;
    let profileFetchFailed = false;

    try {
      const profileRaw = await rapidApiInstagramService.fetchUserProfile(handle);
      profile = extractProfile(profileRaw);
      if (profile) {
        //console.log(`[Instagram Monitor] ✅ Profile fetched: ${profile.fullName || profile.username || handle}`);
      }
    } catch (profileErr) {
      profileFetchFailed = true;
      //console.warn(`[Instagram Monitor] ⚠️ Profile fetch failed for @${handle}: ${profileErr.message}. Using cached data.`);
    }

    // Update source metadata from fresh profile (or keep existing)
    if (profile) {
      const set = {};
      const push = {};

      if (profile.fullName && profile.fullName !== source.display_name) set.display_name = profile.fullName;
      if (profile.profilePic && profile.profilePic !== source.profile_image_url) set.profile_image_url = profile.profilePic;
      if (profile.verified !== undefined && profile.verified !== null) set.is_verified = profile.verified;

      if (profile.followers || profile.posts) {
        const existingStats = source.statistics || {};
        set.statistics = {
          ...existingStats,
          subscriber_count: Number(profile.followers) || existingStats.subscriber_count || 0,
          video_count: Number(profile.posts) || existingStats.video_count || 0,
          view_count: existingStats.view_count || 0
        };

        push.history = {
          date: new Date(),
          subscriber_count: Number(profile.followers) || 0,
          video_count: Number(profile.posts) || 0,
          view_count: existingStats.view_count || 0
        };
      }

      const update = {};
      if (Object.keys(set).length > 0) update.$set = set;
      if (Object.keys(push).length > 0) update.$push = push;
      if (Object.keys(update).length > 0) {
        await Source.findOneAndUpdate({ id: source.id }, update);
        //console.log(`[Instagram Monitor] 📝 Updated source metadata for @${handle}`);
      }
    }

    // ─── STEP 2: Fetch Posts (with fallback — continue even if profile failed) ──
    let posts = [];
    let postsFetchFailed = false;

    try {
      const postsRaw = await rapidApiInstagramService.fetchUserPosts(handle);
      posts = extractPosts(postsRaw);
      //console.log(`[Instagram Monitor] 📦 Extracted ${posts.length} posts for @${handle}`);
    } catch (postsErr) {
      postsFetchFailed = true;
      //console.error(`[Instagram Monitor] ❌ Posts fetch failed for @${handle}: ${postsErr.message}`);
    }

    // If both profile and posts failed, something is seriously wrong with this source
    if (profileFetchFailed && postsFetchFailed) {
      //console.error(`[Instagram Monitor] 🚨 Complete API failure for @${handle}. All API keys may be exhausted. Will retry next cycle.`);
      // Still update last_checked so we don't hammer a broken source
      await Source.findOneAndUpdate({ id: source.id }, { last_checked: new Date() });
      return [];
    }

    if (!posts || posts.length === 0) {
      //console.log(`[Instagram Monitor] ℹ️ No posts found for @${handle} (may be private or empty)`);
      await Source.findOneAndUpdate({ id: source.id }, { last_checked: new Date() });
      return [];
    }

    // ─── STEP 3: Process Each Post (with per-post error isolation) ────────
    const newContent = [];
    let processedCount = 0;
    let updatedCount = 0;
    let errorCount = 0;

    for (const post of posts) {
      try {
        const shortcode = pickFirst(post.shortcode, post.code);
        const contentId = String(pickFirst(post.id, post.pk, post.media_id, shortcode));
        if (!contentId) continue;

        let content = await Content.findOne({ platform: 'instagram', content_id: contentId });

        const caption =
          pickFirst(
            post.edge_media_to_caption?.edges?.[0]?.node?.text,
            post.caption?.text,
            post.text,
            post.caption_text,
            ''
          ) || '';

        // Safe date parsing with fallback
        let createdAt;
        try {
          createdAt = toJsDate(pickFirst(post.taken_at_timestamp, post.taken_at, post.created_time, post.timestamp, post.created_at));
        } catch (dateErr) {
          createdAt = new Date();
          //console.warn(`[Instagram Monitor] ⚠️ Date parse failed for post ${contentId}, using now()`);
        }

        const media = normalizeMedia(post);
        const contentUrl = pickFirst(
          post.permalink,
          shortcode ? `https://www.instagram.com/p/${shortcode}/` : null,
          post.url
        );

        // Engagement extraction with deep fallbacks
        const likes = Number(pickFirst(post.edge_media_preview_like?.count, post.edge_liked_by?.count, post.likes?.count, post.like_count, 0)) || 0;
        const comments = Number(pickFirst(post.edge_media_to_comment?.count, post.comment_count, post.comments?.count, 0)) || 0;
        const views = Number(
          pickFirst(
            post.video_view_count,
            post.view_count,
            post.play_count,
            post.video_play_count,
            post.clips_view_count,
            post.media?.view_count,
            post.statistics?.view_count,
            post.reel_play_count,
            post.reel_view_count,
            0
          )
        ) || 0;

        if (content) {
          const existingMedia = Array.isArray(content.media) ? content.media : [];
          const preserveArchivedMedia = content.is_media_archived === true &&
            existingMedia.length > 0 &&
            !hasS3Gaps(existingMedia);
          const mediaForSave = media.length > 0
            ? (preserveArchivedMedia ? existingMedia : media)
            : existingMedia;
          const needsArchive = hasS3Gaps(mediaForSave);

          // ── UPDATE existing content (metrics refresh, like X monitoring) ──
          const newEngagement = { likes, comments, views, retweets: 0 };

          const updatedDoc = await Content.findOneAndUpdate(
            { id: content.id },
            {
              $set: {
                text: caption || content.text,
                media: mediaForSave,
                is_media_archived: mediaForSave.length > 0 ? !hasS3Gaps(mediaForSave) : content.is_media_archived,
                engagement: newEngagement,
                author: profile?.fullName || content.author || source.display_name,
                author_handle: handle || content.author_handle || source.identifier
              },
              $push: {
                engagement_history: {
                  $each: [{
                    timestamp: new Date(),
                    likes,
                    comments,
                    views
                  }],
                  $slice: -50 // Keep last 50 history entries
                }
              }
            },
            { new: true }
          );

          if (updatedDoc) {
            // Safeguard Author Updates (Separate Update)
            const isUnknown = (val) => !val || String(val).trim().toLowerCase() === 'unknown' || String(val).trim().toLowerCase() === 'unknown user';
            const newAuthor = profile?.fullName || source.display_name;
            const newHandle = handle || source.identifier;

            if (!isUnknown(newAuthor) || isUnknown(updatedDoc.author)) {
              await Content.updateOne({ id: content.id }, { $set: { author: newAuthor || content.author } });
            }
            if (!isUnknown(newHandle) || isUnknown(updatedDoc.author_handle)) {
              await Content.updateOne({ id: content.id }, { $set: { author_handle: newHandle || content.author_handle } });
            }

            updatedDoc.is_update = true;
            newContent.push(updatedDoc);
            updatedCount++;

            if (needsArchive) {
              queueInstagramMediaArchive({
                query: { id: content.id },
                contentId,
                media: mediaForSave,
                sourceTag: 'instagram-update'
              });
            }
          }
        } else {
          // ── CREATE new content ────────────────────────────────────────────
          content = new Content({
            // Pending until analysed: if the process stops before the analysis below
            // runs (a deploy, a crash), the retry sweep still finds it.
            analysis_status: 'pending',
            analysis_last_attempt_at: new Date(),
            source_id: source.id,
            tenant_id: source.tenant_id,
            candidate_id: source.candidate_id || null,
            platform: 'instagram',
            content_id: contentId,
            content_url: contentUrl || `https://www.instagram.com/p/${shortcode || contentId}/`,
            text: caption || 'Instagram post',
            scraped_content: media.length > 0 ? `Media Count: ${media.length}` : '',
            media,
            author: profile?.fullName || source.display_name,
            author_handle: handle || source.identifier,
            published_at: createdAt,
            engagement: {
              likes,
              comments,
              views,
              retweets: 0
            }
          });
          await content.save();
          newContent.push(content);
          processedCount++;
          //console.log(`[Instagram Monitor] 🆕 New post: ${contentId} from @${handle}`);

          queueInstagramMediaArchive({
            query: { id: content.id },
            contentId,
            media,
            sourceTag: 'instagram-create'
          });
        }
      } catch (postErr) {
        errorCount++;
        //console.error(`[Instagram Monitor] ⚠️ Error processing post: ${postErr.message}`);
        // Continue processing remaining posts
      }
    }

    // ─── STEP 4: Fetch Stories (ephemeral, 24h content) ────────────────
    let storiesCount = 0;
    try {
      const storiesRaw = await rapidApiInstagramService.fetchUserStories(handle);
      const stories = extractStories(storiesRaw);
      //console.log(`[Instagram Monitor] 📖 Extracted ${stories.length} stories for @${handle}`);

      for (const story of stories) {
        try {
          const storyId = String(pickFirst(story.id, story.pk, story.story_id, story.media_id));
          if (!storyId) continue;

          const caption = pickFirst(story.caption?.text, story.text, '') || '';
          let createdAt;
          try {
            createdAt = toJsDate(pickFirst(story.taken_at, story.taken_at_timestamp, story.timestamp, story.created_at));
          } catch (dateErr) {
            createdAt = new Date();
          }

          const media = normalizeMedia(story);
          const storyUrl = pickFirst(
            story.story_url,
            story.url,
            `https://www.instagram.com/stories/${handle}/${storyId}/`
          );

          const expiresAt = story.expiring_at
            ? toJsDate(story.expiring_at)
            : new Date(createdAt.getTime() + 24 * 60 * 60 * 1000); // 24h from creation

          // Check if story already exists and repair only when media was missing earlier.
          const existingStory = await Content.findOne({
            platform: 'instagram',
            content_id: storyId,
            content_type: 'story'
          });

          if (existingStory) {
            const existingHasMedia = hasUsableMedia(existingStory.media);
            const incomingHasMedia = hasUsableMedia(media);
            const existingMedia = Array.isArray(existingStory.media) ? existingStory.media : [];
            const preserveArchivedMedia = existingStory.is_media_archived === true &&
              existingMedia.length > 0 &&
              !hasS3Gaps(existingMedia);
            const mediaForSave = incomingHasMedia
              ? (preserveArchivedMedia ? existingMedia : media)
              : existingMedia;
            const needsArchive = hasS3Gaps(mediaForSave);

            if ((!existingHasMedia && incomingHasMedia) || (incomingHasMedia && !preserveArchivedMedia)) {
              existingStory.media = mediaForSave;
              existingStory.content_url = storyUrl || existingStory.content_url;
              existingStory.scraped_content = `Story expires: ${expiresAt.toISOString()}`;
              existingStory.is_media_archived = mediaForSave.length > 0 ? !hasS3Gaps(mediaForSave) : existingStory.is_media_archived;
              if ((!existingStory.text || existingStory.text === 'Instagram Story') && caption) {
                existingStory.text = caption;
              }
              await existingStory.save();
              updatedCount++;
              //console.log(`[Instagram Monitor] 🔧 Repaired story media: ${storyId} from @${handle}`);
            }

            if (needsArchive) {
              queueInstagramMediaArchive({
                query: { id: existingStory.id },
                contentId: storyId,
                media: mediaForSave,
                sourceTag: 'instagram-story-update'
              });
            }

            continue;
          }

          const storyContent = new Content({
            // Pending until analysed: if the process stops before the analysis below
            // runs (a deploy, a crash), the retry sweep still finds it.
            analysis_status: 'pending',
            analysis_last_attempt_at: new Date(),
            source_id: source.id,
            tenant_id: source.tenant_id,
            candidate_id: source.candidate_id || null,
            platform: 'instagram',
            content_type: 'story',
            content_id: storyId,
            content_url: storyUrl,
            text: caption || 'Instagram Story',
            scraped_content: `Story expires: ${expiresAt.toISOString()}`,
            media,
            author: profile?.fullName || source.display_name,
            author_handle: handle || source.identifier,
            published_at: createdAt,
            engagement: {
              likes: 0,
              comments: 0,
              views: Number(pickFirst(story.view_count, story.viewer_count, story.seen_count, 0)) || 0,
              retweets: 0
            }
          });
          await storyContent.save();
          newContent.push(storyContent);
          storiesCount++;
          //console.log(`[Instagram Monitor] 📖 New story: ${storyId} from @${handle}`);

          queueInstagramMediaArchive({
            query: { id: storyContent.id },
            contentId: storyId,
            media,
            sourceTag: 'instagram-story-create'
          });
        } catch (storyErr) {
          //console.warn(`[Instagram Monitor] ⚠️ Error processing story: ${storyErr.message}`);
        }
      }
    } catch (storiesErr) {
      //console.warn(`[Instagram Monitor] ⚠️ Stories fetch failed for @${handle}: ${storiesErr.message}`);
      // Stories are optional, continue without them
    }

    // ─── STEP 5: Update source last_checked ──────────────────────────────
    await Source.findOneAndUpdate({ id: source.id }, { last_checked: new Date() });

    //console.log(`[Instagram Monitor] ✅ Scan complete for @${handle}: ${processedCount} new posts, ${storiesCount} stories, ${updatedCount} updated, ${errorCount} errors`);
    return newContent;

  } catch (error) {
    //console.error(`[Instagram Monitor] ❌ Fatal error monitoring ${source.display_name}: ${error.message}`);
    // Always update last_checked to prevent hammering a broken source
    try {
      await Source.findOneAndUpdate({ id: source.id }, { last_checked: new Date() });
    } catch (_) { /* ignore */ }
    return [];
  }
};

const monitorFacebookSource = async (source, accessToken, options = {}) => {
  try {
    const pageUrl = source.identifier;
    let details = await rapidApiFacebookService.fetchPageDetails(pageUrl, { throwOnCooldown: !!options.throwOnCooldown });
    if (details) {
      const updates = {};
      if (details.name && details.name !== source.display_name) updates.display_name = details.name;
      if (details.image && details.image !== source.profile_image_url) updates.profile_image_url = details.image;

      // Update stats
      if (details.followers || details.likes) {
        updates.statistics = {
          ...source.statistics,
          subscriber_count: details.followers || source.statistics.subscriber_count,
          view_count: details.likes || source.statistics.view_count
        };

        // Track history
        if (!source.history) source.history = [];
        source.history.push({
          date: new Date(),
          subscriber_count: details.followers || 0,
          view_count: details.likes || 0
        });
      }

      if (Object.keys(updates).length > 0) {
        await Source.findOneAndUpdate({ id: source.id }, updates);
        //console.log(`[Monitor] Updated profile info for ${source.display_name}`);
      }
    }

    // 2. Fetch Posts - prefer numeric id from details when available, else use the stored page URL
    const pageKey = details?.id || pageUrl;
    let posts = await rapidApiFacebookService.fetchPagePosts(pageKey, 10, source.display_name, { throwOnCooldown: !!options.throwOnCooldown });
    if (!posts || posts.length === 0) {
      // fallback: try the URL form (covers cases where pageKey is numeric but API expects URL)
      posts = await rapidApiFacebookService.fetchPagePosts(pageUrl, 10, source.display_name, { throwOnCooldown: !!options.throwOnCooldown });
    }
    const newContent = [];

    for (const post of posts) {
      let content = await Content.findOne({ content_id: post.id });

      const toJsDate = (value) => {
        if (!value) return new Date();
        if (value instanceof Date) return value;
        if (typeof value === 'number') {
          const ms = value < 1e12 ? value * 1000 : value;
          const d = new Date(ms);
          return isNaN(d) ? new Date() : d;
        }
        const d = new Date(value);
        return isNaN(d) ? new Date() : d;
      };

      if (content) {
        // Update existing content engagement
        if (!Array.isArray(content.engagement_history)) content.engagement_history = [];
        content.engagement = {
          likes: post.engagement.likes,
          comments: post.engagement.comments,
          views: post.engagement.views,
          retweets: post.engagement.shares // mapping shares to retweets
        };
        content.engagement_history.push({
          timestamp: new Date(),
          likes: post.engagement.likes,
          comments: post.engagement.comments,
          views: post.engagement.views
        });
        await content.save();
      } else {
        // Create new content
        // 'photo', not 'image' — Content.media.type is an enum of
        // ['photo','video','animated_gif'] (X's vocabulary, which the other
        // platforms already follow). Emitting 'image' failed schema validation, and
        // because the Facebook catch swallowed it, every Facebook post was silently
        // dropped and the source never recorded a scan.
        const mediaItems = Array.isArray(post.media)
          ? post.media.map(m => ({
            url: m,
            type: (String(m).toLowerCase().includes('video') || String(m).toLowerCase().includes('.mp4')) ? 'video' : 'photo'
          }))
          : [];

        content = new Content({
          // Pending until analysed: if the process stops before the analysis below
          // runs (a deploy, a crash), the retry sweep still finds it.
          analysis_status: 'pending',
          analysis_last_attempt_at: new Date(),
          source_id: source.id,
          tenant_id: source.tenant_id,
          candidate_id: source.candidate_id || null,
          platform: 'facebook',
          content_id: post.id,
          content_url: post.url,
          text: post.text,
          scraped_content: post.media.map(m => m).join(', '), // formatting media 
          media: mediaItems,
          author: post.author_name,
          author_handle: source.identifier,
          published_at: toJsDate(post.created_at),
          engagement: {
            likes: post.engagement.likes,
            comments: post.engagement.comments,
            views: post.engagement.views,
            retweets: post.engagement.shares
          }
        });
        await content.save();
        newContent.push(content);
      }

      // 3. Fetch Comments for this post
      if (post.engagement.comments > 0) {
        const comments = await rapidApiFacebookService.fetchPostComments(post.id, 20, { throwOnCooldown: !!options.throwOnCooldown });
        for (const c of comments) {
          const existingComment = await Comment.findOne({ tenant_id: source.tenant_id, comment_id: c.id });
          if (!existingComment) {
            const newComment = new Comment({
              tenant_id: source.tenant_id,
              content_id: content.id,
              video_id: post.id, // Using post_id as video_id
              comment_id: c.id,
              author_channel_id: c.author_id || 'unknown',
              author_display_name: c.author_name,
              author_profile_image: c.author_image,
              text: c.text,
              like_count: c.likes,
              published_at: new Date(c.created_at)
            });
            await newComment.save();
            // TODO: Analyze comment risk?
          }
        }
      }
    }

    // Update source last_checked
    await Source.findOneAndUpdate({ id: source.id }, { last_checked: new Date() });

    return newContent;

  } catch (error) {
    if (options.throwOnCooldown && rapidApiFacebookService.isFacebookRateLimited(error)) {
      throw error;
    }
    // Was silenced, which made a failing Facebook source indistinguishable from one
    // with no new posts: it returned [] and never set last_checked, so the UI showed
    // "Never" forever with nothing logged anywhere.
    console.error(`[Monitor] Facebook source ${source.identifier} failed: ${error.message}`, error.stack?.split('\n')[1]?.trim());
    return [];
  }
};

/**
 * Score floor a velocity priority is allowed to impose on an alert.
 *
 * Derived from the tenant thresholds rather than the literals 80/45 this used to
 * carry, and gated on stance: reach is not harm, so a supportive or unrelated post
 * going viral is held below the high floor instead of being scored as a threat
 * (M1.16 / R8).
 */
const velocityFloorFor = (priority, content, settings) => {
  const t = resolveRiskThresholds(settings);
  const canEscalate = mayEscalateForRelevance(content?.political?.stance);
  if (priority === 'HIGH') return canEscalate ? t.high : t.high - 1;
  if (priority === 'MEDIUM') return t.medium + 5;
  return 0;
};

const scanSourceOnce = async (source, options = {}) => {
  if (!source) throw new Error('Source is required');

  // Per-tenant context. A manual scan (Sources "Scan now", YouTube sync) passes none,
  // so it is loaded here: without it the post was analysed with no client profile.
  const ctx = options.context
    || (source.tenant_id ? await tenantContextService.getContext(source.tenant_id).catch(() => null) : null);
  const settings = ctx?.settings || await Settings.findOne({ id: 'global_settings' });
  if (!settings) throw new Error('Settings not found');

  const fbAccessToken = settings.facebook_access_token || process.env.FACEBOOK_ACCESS_TOKEN;

  // THE PLATFORM KEYS USED TO BE COPIED INTO process.env HERE.
  // ---------------------------------------------------------
  // Six writes lived here — YOUTUBE_API_KEY, RAPIDAPI_KEY and
  // RAPIDAPI_INSTAGRAM_KEY/_KEYS/_HOST — taking each tenant's own credentials
  // out of its settings document and into process-wide globals. Up to three
  // tenants are scanned CONCURRENTLY (tenantWorkerPool), so whichever one
  // reached this line last owned the environment for all of them: tenant A's
  // scan could be billed to tenant B's key, and a tenant with no key of its own
  // silently inherited the previous tenant's.
  //
  // Nothing reads those variables for x, instagram, facebook or youtube any
  // more. The credential is resolved per request from the tenant's own BluGate
  // configuration, inside the tenant scope the pipeline already establishes, so
  // there is nowhere for it to leak to.
  //
  // X_BEARER_TOKEN is no longer written either: the official-X fallback uses only the
  // server's own env value, never one tenant's token for every tenant.

  // Tenant keywords when context is present; else legacy global keywords.
  const keywords = ctx?.keywords ? ctx.keywords : await Keyword.find({ is_active: true });

  let newContent = [];
  // `options` is NOT passed on: this call read
  // `monitorYoutubeSource(source, youtubeApiKey, options)` against a two-argument
  // function, so the third argument has always been dropped and the YouTube
  // monitor has never honoured a scan option. Left as it behaves rather than
  // quietly wired up — threading options in would change what a scan fetches.
  if (source.platform === 'youtube' && await require('./youtube.service').isYoutubeConfigured()) {
    newContent = await monitorYoutubeSource(source);
  } else if (source.platform === 'x') {
    newContent = await monitorXSource(source, options);
  } else if (source.platform === 'instagram') {
    const normalized = normalizeInstagramHandle(source.identifier);
    if (normalized && normalized !== source.identifier) {
      source.identifier = normalized;
      await Source.findOneAndUpdate({ id: source.id }, { identifier: normalized });
    }
    newContent = await monitorInstagramSource(source, fbAccessToken, options);
  } else if (source.platform === 'facebook') {
    newContent = await monitorFacebookSource(source, fbAccessToken, { ...options, throwOnCooldown: !!options.throwOnCooldown });
  }

  for (const content of newContent) {
    // 1. Unified Analysis (Returns Data, updates Content).
    // `is_update` = a stored post whose engagement this poll only refreshed. It is
    // re-analysed only if its earlier analysis never completed; re-running the LLM on
    // every poll re-scored the whole feed every 2 minutes (P11, as fixed in the clones).
    const needsAnalysis = !content.is_update || content.analysis_status === 'pending';
    const analysis = needsAnalysis
      ? await performFullAnalysis(content, settings, keywords, { skipAlert: true, tenantContext: ctx?.aiContext || null, tenantId: content.tenant_id || source.tenant_id })
      : undefined;

    // Incomplete analysis (null) or an engagement-only refresh: no new alert. A pending
    // post gets its alert from the retry sweep; an analysed one already has its alert.
    if (analysis === null || !needsAnalysis) {
      if (content.engagement) await updateEngagementHistory(content.id, content.engagement);
      continue;
    }

    // 2. Velocity Check (Returns Data if viral)
    const velocity = await checkVelocity(content, settings);

    // 3. Consolidated Alert Creation
    // We always create ONE alert per post (User Requirement).
    // Priority: Critical Risk > Viral High > High Risk > Viral Medium > Medium Risk > Low Risk

    let alertType = 'ai_risk'; // Default
    let finalRiskLevel = analysis?.content_risk_level || 'low';
    let titlePrefix = '';
    let description = '';
    let viralPriority = null;

    // Determine Alert Type & Level
    if (velocity) {
      alertType = 'velocity';
      viralPriority = velocity.highestPriority.priority;
      titlePrefix = `🔥 VIRAL: `;

      /**
       * Logic: Viral High overrides Low/Medium Risk. Critical Risk overrides Viral.
       *
       * Gated on stance. Engagement velocity says "a lot of people saw this", not
       * "this harms the client" — so a supportive post going viral used to be filed
       * `high` risk and pushed into the escalation queue. It still becomes an alert
       * (alertType stays 'velocity' either way); it just is not called a threat.
       */
      if (mayEscalateForRelevance(content.political?.stance)) {
        if (viralPriority === 'HIGH' && finalRiskLevel !== 'critical') finalRiskLevel = 'high';
        if (viralPriority === 'MEDIUM' && finalRiskLevel === 'low') finalRiskLevel = 'medium';
      } else if (viralPriority === 'HIGH' || viralPriority === 'MEDIUM') {
        console.log(`[Monitor] Viral ${viralPriority} not escalated for ${content.content_id}: `
          + `stance=${content.political?.stance || 'unknown'} is not a threat to the client`);
      }
    } else if (analysis?.is_keyword_match) {
      alertType = 'keyword_risk';
    }

    // Build Title
    const intent = analysis?.intent || 'Unknown';
    const intentStr = (intent !== 'Neutral' && intent !== 'Unknown' && intent !== 'Normal' && intent !== 'Monitor') ? intent + ' - ' : '';
    let title = `${titlePrefix}${finalRiskLevel.toUpperCase()} Risk: ${intentStr}${content.author}`;

    // Build Description
    const parts = [];
    if (velocity) {
      parts.push(`**Viral Status:** ${velocity.highestPriority.priority} (${velocity.triggeredMetrics.map(m => m.metric).join(', ')})`);
    }

    if (analysis?.detailedDescription) {
      parts.push(analysis.detailedDescription);
    } else if (analysis?.reasons?.length > 0) {
      parts.push(`**Analysis:**\n${analysis.reasons.map(r => `• ${r}`).join('\n')}`);
    } else {
      parts.push(`**Analysis:** ${analysis?.explanation || 'Routine content analysis complete.'}`);
    }
    description = parts.join('\n\n');

    // Create Final Alert Object
    const alertData = {
      content_id: content.id,
      tenant_id: content.tenant_id || source?.tenant_id,
      analysis_id: analysis?.analysis_id, // Link to Analysis Doc
      alert_type: alertType,
      risk_level: finalRiskLevel,
      priority: viralPriority || 'LOW',
      published_at: content.published_at || null,
      title: title,
      description: description,
      classification_explanation: analysis?.explanation || '',
      threat_details: {
        intent: analysis?.intent || 'Monitor',
        reasons: analysis?.reasons || [],
        highlights: analysis?.highlights || [],
        // Velocity floors from the tenant's thresholds, not literals (M1.16 / R8).
        risk_score: Math.max(
          Number(analysis?.risk_score) || 0,
          velocity ? velocityFloorFor(velocity.highestPriority.priority, content) : 0
        ),
        violated_policies: analysis?.violated_policies || [],
        legal_sections: analysis?.legal_sections || []
      },
      velocity_data: velocity ? {
        metric: velocity.triggeredMetrics.map(m => m.metric).join(', '),
        current_value: Math.max(...velocity.triggeredMetrics.map(m => m.value)),
        previous_value: 0,
        velocity: Math.max(...velocity.triggeredMetrics.map(m => m.value)),
        time_window_minutes: velocity.threshold.time_window_minutes,
        threshold_triggered: velocity.highestPriority.thresholdTriggered,
        post_age_minutes: Math.round(velocity.postAgeMinutes),
        triggered_metrics: velocity.triggeredMetrics
      } : undefined,
      violated_policies: analysis?.violated_policies || [],
      legal_sections: analysis?.legal_sections || [],
      llm_analysis: analysis?.llm_analysis || null,
      content_url: content.content_url,
      platform: content.platform,
      author: content.author,
      author_handle: content.author_handle,
      content_ref_id: content.id,
      source_category: source?.category || null,
      matched_keywords: await matchConfiguredKeywords(description || content.text, keywords),
      matched_keywords_normalized: [], // deprecated, use matched_keywords instead
      // The stance verdict for the post, so an alert can be read through
      // labels.js / lib/sentiment.js without a second lookup. Undefined when the
      // post was never politically classified (RULE 2 handles that case).
      // Where the post happened, so the alert joins the per-constituency
      // rollups. Copied, never re-matched — see Alert.detected_location.
      detected_location: content.detected_location || undefined,
      political: content.political || undefined,
    };

    // Check for existing alert to avoid duplicates
    // Actually user wants "no need to raise again new alert", implies updating or just created once.
    // Since this is "New Content" loop, it's usually the first time we see it.
    // But scan might run multiple times.
    let existingAlert = await Alert.findOne({ content_id: content.id });

    if (existingAlert) {
      // Update if upgrading to Viral or Higher Risk
      /* Skipping update logic for simplicity as requested "new post fetched... analyzed... alert" flow usually implies fresh content */
      //console.log(`[Monitor] Alert already exists for ${content.id}, skipping duplicate creation.`);
    } else {
      const newAlert = new Alert(alertData);
      await newAlert.save();
      //console.log(`[Monitor] Unified Alert Created: ${newAlert.id} | ${title}`);

      // Send Email
      if (settings.enable_email_alerts && settings.alert_emails?.length > 0) {
        const emailData = {
          risk_level: finalRiskLevel,
          platform: content.platform,
          author: content.author,
          content_url: content.content_url,
          description: description,
          triggered_keywords: analysis?.triggered_keywords || [],
          created_at: newAlert.created_at
        };
        await sendAlertEmail(settings.smtp_config, settings.alert_emails, emailData);
      }
    }

    // Update engagement history
    if (content.engagement) {
      await updateEngagementHistory(content.id, content.engagement);
    }
  }

  return { scanned: newContent.length, ingested: newContent.length };
};

const toContentRiskLevel = (analysisRiskLevel) => {
  const v = String(analysisRiskLevel || '').toLowerCase();
  if (v === 'high' || v === 'critical') return 'high';
  if (v === 'medium') return 'medium';
  return 'low';
};

const toAlertRiskLevel = (analysisRiskLevel) => {
  const v = String(analysisRiskLevel || '').toLowerCase();
  if (v === 'high' || v === 'critical') return 'high';
  if (v === 'medium') return 'medium';
  if (v === 'low') return 'low';
  return null;
};

const performFullAnalysis = async (content, settings, keywords, options = {}) => {
  try {
    // One resolver for the whole pipeline, so analysisService and velocityAlertService
    // cannot disagree with this path about what 'high' means (M1.16 / R8).
    const thresholds = resolveRiskThresholds(settings);

    //console.log(`[Analysis] Analyzing content ${content.content_id}...`);
    const textToAnalyze = (content.text || '') + ' ' + (content.scraped_content || '');
    //console.log(`[Analysis] Text sample: ${textToAnalyze.substring(0, 50)}...`);
    //console.log(`[Analysis] Active Keywords for matching: ${keywords.length}`);

    // --- Layer 1: Explicit User Keyword Matching ---
    const matchedKeywords = [];
    let keywordRiskScore = 0;

    // Normalize text for matching
    const normalize = (str) => String(str || '').toLowerCase().trim();
    const normalizedText = normalize(textToAnalyze);

    keywords.forEach(k => {
      if (!k.keyword) return;
      const keyLog = normalize(k.keyword);
      // Simple inclusion check, can be enhanced to regex if needed
      if (normalizedText.includes(keyLog)) {
        matchedKeywords.push({
          keyword: k.keyword,
          weight: k.weight || 50,
          category: k.category || 'other'
        });
        // Take the highest weight found
        if ((k.weight || 50) > keywordRiskScore) {
          keywordRiskScore = k.weight || 50;
        }
      }
    });

    if (matchedKeywords.length > 0) {
      //console.log(`[Analysis] Layer 1 Match: Found ${matchedKeywords.length} keywords.`);
    }

    // --- Layer 2: Local ML Analysis ---
    const analysisId = uuidv4();
    const analysisData = await analyzeContent(textToAnalyze, {
      platform: content.platform,
      content_id: content.content_id,
      media_urls: content.media ? content.media.map(m => m.url) : [],
      content: content,
      analysisId: analysisId,
      tenantContext: options.tenantContext || null,
      // Background monitoring — 'routine' lane, bucketed per tenant so one
      // tenant's scan volume can never starve another's.
      tenantId: options.tenantId || options.tenant_id || null,
      priority: options.priority || 'routine',
      // This path already loaded Settings; pass the resolved floors through so the
      // stance risk elevation inside analyzeContent uses the TENANT's high/medium
      // instead of falling back to defaults (M1.16 / R8).
      riskThresholds: thresholds,
    });

    // Complete-or-pending (as in the clones): an incomplete analysis is never saved as
    // a verdict. The post stays pending, gets no alert, and the retry sweep re-runs it.
    if (!isAnalysisComplete(analysisData)) {
      await markAnalysisPending(Content, { id: content.id },
        (analysisData?.analysis_incomplete_reasons || []).join(',') || analysisData?.explanation || 'incomplete');
      return null;
    }

    // --- Layer 3: Hybrid Merging ---
    // Merge Keywords into analysis data
    if (matchedKeywords.length > 0) {
      // 1. Merge Triggers
      const existingTriggers = new Set(analysisData.triggered_keywords || []);
      matchedKeywords.forEach(m => {
        if (!existingTriggers.has(m.keyword)) {
          analysisData.triggered_keywords.push(m.keyword);
        }
      });

      // 2. Merge Evidence (Custom Evidence)
      // We construct 'custom_evidence' compatible with our previous logic
      if (!analysisData.custom_evidence) analysisData.custom_evidence = [];
      matchedKeywords.forEach(m => {
        analysisData.custom_evidence.push({
          keyword: m.keyword,
          weight: m.weight,
          category: m.category,
          context: 'User Keyword Match'
        });
      });

      /**
       * 3. Let the matched keyword's weight raise the score — but a keyword match
       *    means "this concerns the client", NOT "this endangers the client". This
       *    used to overwrite the score outright, so a SUPPORTIVE post mentioning a
       *    high-weight tracked term was filed `high` risk and landed in the
       *    escalation queue. applyRelevanceScore holds such a bump below the high
       *    floor for pro-client/neutral/unrelated stances (M1.16 / R8).
       */
      const bumped = applyRelevanceScore(
        analysisData.risk_score, keywordRiskScore, analysisData.stance, thresholds
      );
      if (bumped.capped) {
        console.log(`[Analysis] Keyword weight ${keywordRiskScore} held below the high `
          + `floor for ${content.content_id}: stance=${analysisData.stance} is not a threat`);
      }
      analysisData.risk_score = bumped.score;

      // 4. Derive the level from the score with the tenant's own thresholds.
      analysisData.risk_level = scoreToLevel(analysisData.risk_score, thresholds);
    }

    console.log(`[Analysis] Final Result for ${content.content_id}: Score=${analysisData.risk_score}, Level=${analysisData.risk_level}`);
    if ((analysisData.triggered_keywords || []).length > 0) {
      //console.log(`[Analysis] Final Keyword Triggers: ${analysisData.triggered_keywords.join(', ')}`);
    }
    const rLevel = String(analysisData.risk_level || '').toLowerCase();

    // FORCE-FIX: Check for Medium risk with low/zero score
    if (rLevel === 'medium' && (analysisData.risk_score || 0) < 30) {
      //console.log(`[Monitor] Boosting 0% Medium score to 35% for ${content.content_id}`);
      analysisData.risk_score = 35;
    }

    if ((rLevel === 'high' || rLevel === 'critical') && (analysisData.risk_score || 0) < 60) {
      //console.log(`[Monitor] Boosting low High score to 65% for ${content.content_id}`);
      analysisData.risk_score = 65;
    }

    const analysis = new Analysis({
      id: analysisId,
      content_id: content.id,
      tenant_id: content.tenant_id,
      risk_score: Math.round(analysisData.risk_score || 0),
      risk_level: toContentRiskLevel(analysisData.risk_level),
      intent: analysisData.intent || 'unknown',
      explanation: analysisData.explanation,
      sentiment: 'neutral',

      // REQUIRED FIELDS (Mapped from Risk Score or specific intent)
      violence_score: (analysisData.intent === 'Violence' ? Math.round((analysisData.risk_score || 0) * 10) : 0) || 0,
      threat_score: (analysisData.intent === 'Threat' ? Math.round((analysisData.risk_score || 0) * 10) : 0) || 0,
      hate_score: (analysisData.intent === 'Hate_Speech' ? Math.round((analysisData.risk_score || 0) * 10) : 0) || 0,

      triggered_keywords: analysisData.triggered_keywords || [],
      legal_sections: analysisData.legal_sections || [],
      violated_policies: analysisData.violated_policies || [],
      reasons: analysisData.reasons || [],
      highlights: analysisData.triggered_keywords || [],
      confidence: 0,
      language: 'en',
      llm_analysis: analysisData.llm_analysis || null, // Save rich LLM data
      forensic_results: analysisData.forensic_results || null
    });
    await analysis.save();

    // Persist derived intelligence back onto the content record for dashboard/reporting.
    const normalizeText = (value) => String(value || '')
      .normalize('NFKC')
      .replace(/[\u200B-\u200D\u2060\uFE0F]/g, '')
      .replace(/\s+/g, ' ')
      .toLowerCase()
      .trim();

    const textNormalized = normalizeText(content.text || '');
    const customEvidence = Array.isArray(analysisData.custom_evidence) ? analysisData.custom_evidence : [];
    const aiEvidence = Array.isArray(analysisData.ai_evidence) ? analysisData.ai_evidence : [];
    const filteredCustomEvidence = customEvidence.filter(e => {
      const keyword = String(e.keyword || '').trim();
      if (!keyword) return false;
      if (keyword.toLowerCase().startsWith('[ai]')) return true;
      if (!textNormalized) return true;
      return textNormalized.includes(normalizeText(keyword));
    });
    const riskEvidence = [...filteredCustomEvidence, ...aiEvidence];
    const uniqueRiskFactors = [];
    const seenRiskKeywords = new Set();
    for (const e of riskEvidence) {
      const key = String(e.keyword || '').trim().toLowerCase();
      if (!key || seenRiskKeywords.has(key)) continue;
      seenRiskKeywords.add(key);
      uniqueRiskFactors.push({
        keyword: e.keyword,
        weight: e.weight ?? 10,
        category: e.category || 'other',
        context: e.context || ''
      });
    }

    // Both write paths below persist the SAME field set — build it once so the
    // fallback can never drift from the primary the way it did before, when the
    // political block existed on the analysis result but on neither write.
    const contentPatch = {
      risk_score: analysisData.risk_score ?? 0,
      risk_level: toContentRiskLevel(analysisData.risk_level),
      threat_intent: analysisData.intent || 'Neutral',  // Save intent (e.g., Violence, Political)
      threat_reasons: analysisData.reasons || [],       // Save reasons (The "Why")
      risk_factors: uniqueRiskFactors,
      sentiment: analysisData.sentiment || 'neutral',
      // Resolved against this tenant's own AC/village index. The campaign engine
      // filters on detected_location.constituency, so a post without it can only
      // ever appear in a tenant-wide campaign, never a constituency-scoped one.
      // Config is cached per tenant inside grievanceService, so this is not a
      // per-post lookup.
      detected_location: await detectContentLocation(
        textToAnalyze,
        await loadLocationConfig(options.tenantId || options.tenant_id || null)
      ),
      grievance_type: analysisData.grievance_type || 'Normal',
      // Null rather than a default: the campaign aggregation must be able to tell
      // "no subject" from "not classified yet", and a defaulted value would file
      // unclassifiable posts under a real topic.
      topic: analysisData.topic || null,
      topic_taxonomy_version: analysisData.topic_taxonomy_version || null,
      political: buildPoliticalBlock(analysisData),
      analysis_status: 'complete',
      analysis_error: null,
      analysis_completed_at: new Date(),
      analysis_last_attempt_at: new Date(),
    };

    const updateQuery = { id: content.id };
    console.log(`[Monitor] Updating Content with query:`, updateQuery);
    const updateResult = await Content.findOneAndUpdate(
      updateQuery,
      contentPatch,
      { new: true }
    );
    if (!updateResult) {
      console.log(`[Monitor] WARNING: Content update returned null! Query:`, updateQuery);
      // Try fallback to content_id
      console.log(`[Monitor] Trying fallback update by content_id: ${content.content_id}`);
      await Content.findOneAndUpdate(
        { content_id: content.content_id, platform: content.platform },
        contentPatch
      );
    } else {
      console.log(`[Monitor] Content updated successfully. New Score: ${updateResult.risk_score}`);
    }

    // Manual propagation for in-memory object (used by subsequent velocity/newpost alerts)
    content.risk_score = analysisData.risk_score ?? 0;
    content.risk_level = toContentRiskLevel(analysisData.risk_level);
    content.threat_intent = analysisData.intent || 'Neutral';
    content.threat_reasons = analysisData.reasons || [];
    content.risk_factors = uniqueRiskFactors;
    content.sentiment = analysisData.sentiment || 'neutral';
    content.violated_policies = analysisData.violated_policies || [];
    content.legal_sections = analysisData.legal_sections || [];
    // Needed by the velocity/new-post alert builders further down: they decide
    // whether a viral post may be escalated, and that depends on its stance.
    content.political = contentPatch.political;

    const alertRiskLevel = toAlertRiskLevel(analysisData.risk_level);
    if (!alertRiskLevel) return false;

    const hasKeywordMatch = filteredCustomEvidence.length > 0;
    const hasAiMatch = aiEvidence.length > 0;
    const hasPolicyViolation = (analysisData.violated_policies || []).length > 0;
    const hasLegalViolation = (analysisData.legal_sections || []).length > 0;
    const hasTriggeredKeywords = (analysisData.triggered_keywords || []).length > 0;
    // AI rated medium/high/critical even without populating specific evidence arrays
    const hasElevatedRiskLevel = alertRiskLevel === 'medium' || alertRiskLevel === 'high';

    // FILTER: Skip only truly irrelevant content — no keyword match AND no risk signal of any kind.
    // A non-low AI risk_level is itself a risk signal.
    if (!hasKeywordMatch && !hasAiMatch && !hasPolicyViolation && !hasLegalViolation && !hasTriggeredKeywords && !hasElevatedRiskLevel) {
      console.log(`[Monitor] Skipping alert for ${content.content_id}: no keyword match and no risk signals`);
      return false;
    }

    let existingAlert = await Alert.findOne({
      content_id: content.id,
      alert_type: { $in: ['keyword_risk', 'ai_risk', null, undefined] }
    });

    // Second, if not found, check if alert exists for this *Tweet ID* (platform ID) via lookup
    // OR via content_url (strong secondary signal for Tweets)
    if (!existingAlert) {
      const sameContents = await Content.find({
        $or: [
          { content_id: content.content_id, platform: content.platform },
          { content_url: content.content_url } // Backup check
        ]
      });
      const sameContentIds = sameContents.map(c => c.id);

      // Also check explicitly by content_url on Alert if schema supports it (it does)
      const orConditions = [
        { content_id: { $in: sameContentIds } },
        { content_url: content.content_url }
      ];

      existingAlert = await Alert.findOne({
        $or: orConditions,
        alert_type: { $in: ['keyword_risk', 'ai_risk', null, undefined] }
      });
    }

    if (existingAlert) {
      console.log(`[Analysis] Alert already exists for ${content.content_id} (AlertID: ${existingAlert.id}), skipping...`);
      return false;
    }

    // Build detailed description with reasons
    const reasons = analysisData.reasons || [];
    const intent = analysisData.intent || 'Unknown';
    const highlights = analysisData.highlights || [];

    let detailedDescription = '';

    // Add intent information
    if (intent && intent !== 'Neutral' && intent !== 'Unknown') {
      detailedDescription += `**Intent Detected:** ${intent}\n\n`;
    }

    // Add structured reasons (Expert Logic, Local Context, etc)
    if (reasons.length > 0) {
      reasons.forEach(reason => {
        // Skip duplicated entries that we show in specific sections below
        if (reason.startsWith('Legal: ') || reason.startsWith('Policy: ')) return;
        detailedDescription += `• ${reason}\n`;
      });
      detailedDescription += '\n';
    }

    // Explicitly Add Legal and Policy Sections if present in analysisData
    if (analysisData.legal_sections?.length > 0) {
      detailedDescription += `**Indian Laws Violated:**\n`;
      analysisData.legal_sections.forEach(l => {
        detailedDescription += `• ${l.act} ${l.section}${l.description ? ': ' + l.description : ''}\n`;
      });
      detailedDescription += '\n';
    }

    if (analysisData.violated_policies?.length > 0) {
      detailedDescription += `**Platform Policies Violated:**\n`;
      analysisData.violated_policies.forEach(p => {
        detailedDescription += `• ${p.policy_name} (${content.platform})\n`;
      });
      detailedDescription += '\n';
    }

    // Add highlighted dangerous phrases
    if (highlights.length > 0) {
      detailedDescription += `**Flagged terms:** ${highlights.join(', ')}\n\n`;
    }

    // Add risk score
    detailedDescription += `**Risk Score:** ${analysisData.risk_score || 0}%`;

    // Fallback if no details
    if (!detailedDescription.trim()) {
      detailedDescription = analysisData.explanation || 'Threat content detected by AI analysis.';
    }

    if (!options.skipAlert) {
      const alert = new Alert({
        content_id: content.id,
        // Required by the schema. Missing here, every post that reached the retry
        // sweep failed validation and ended as `failed` after 6 attempts.
        tenant_id: options.tenantId || content.tenant_id,
        candidate_id: content.candidate_id || null,
        // Where the post happened — see Alert.detected_location. Undefined (not
        // an empty object) when the post was never placed, so the schema default
        // leaves `location_found: false` rather than asserting a blank location.
        detected_location: content.detected_location || undefined,
        analysis_id: analysis.id,
        alert_type: hasKeywordMatch ? 'keyword_risk' : 'ai_risk',
        risk_level: alertRiskLevel,
        published_at: content.published_at || null,
        title: `${alertRiskLevel.toUpperCase()} Risk: ${intent !== 'Neutral' && intent !== 'Unknown' && intent !== 'Normal' && intent !== 'Monitor' ? intent + ' - ' : ''}${content.author}`,
        description: detailedDescription,
        threat_details: {
          intent: analysisData.intent || analysisData.violated_policies?.[0]?.policy_name || analysisData.violated_policies?.[0]?.name || 'Generic Risk',
          reasons: analysisData.reasons && analysisData.reasons.length > 0 ? analysisData.reasons : [
            ...(analysisData.violated_policies || []).map(p => p.policy_name || p.name),
            ...(analysisData.legal_sections || []).map(l => l.act + ' ' + l.section),
            ...(analysisData.explanation ? analysisData.explanation.split(' | ') : [])
          ].filter(Boolean),
          highlights: analysisData.triggered_keywords || [],
          risk_score: analysisData.risk_score || 0,
          confidence: 0
        },
        violated_policies: analysisData.violated_policies || [],
        legal_sections: analysisData.legal_sections || [],
        complaint_text: analysisData.complaint_text || '',
        classification_explanation: analysisData.explanation || '',
        content_url: content.content_url,
        platform: content.platform,
        author: content.author,
        author_handle: content.author_handle,
        llm_analysis: analysisData.llm_analysis || null
      });

      await alert.save();
    }

    // 4. Analysis record already created above (Line 1452)

    // Return the enriched data object for Alert Construction
    return {
      ...analysisData,
      analysis_id: analysis.id,
      content_risk_level: toContentRiskLevel(analysisData.risk_level),
      risk_score: analysisData.risk_score ?? 0,
      uniqueRiskFactors: uniqueRiskFactors,
      violated_policies: analysisData.violated_policies || [],
      legal_sections: analysisData.legal_sections || [],
      intent: analysisData.intent,
      reasons: analysisData.reasons,
      highlights: analysisData.highlights,
      explanation: analysisData.explanation,
      detailedDescription: detailedDescription
    };
  } catch (error) {
    console.error(`Error analyzing content ${content.id}:`, error);
    // Queued for retry instead of aborting the whole source loop (same as the clones).
    await markAnalysisPending(Content, { id: content.id }, `error: ${error.message}`);
    return null;
  }
};


/**
 * Retry-sweep entry (analysisRetryService) for ONE pending post, inside its tenant scope.
 * skipAlert:false so a post that completes on retry gets its alert from the same
 * risk-signal path. True only when the analysis completed.
 */
const reanalyseContent = async (id, opts = {}) => {
  const content = await Content.findOne({ id });
  if (!content) return false;
  const tctx = content.tenant_id ? await tenantContextService.getContext(content.tenant_id) : null;
  const settings = tctx?.settings || await Settings.findOne({ id: 'global_settings' });
  // Thrown, not returned: the sweep then counts an attempt, so this cannot loop forever.
  if (!settings) throw new Error('tenant settings not found');
  const keywords = tctx?.keywords || await Keyword.find({ is_active: true });
  const analysis = await performFullAnalysis(content, settings, keywords, {
    skipAlert: false, tenantContext: tctx?.aiContext || null, tenantId: content.tenant_id,
    priority: opts.priority,
  });
  return analysis !== null;
};

const rescanContent = async (tenantId) => {
  try {
    //console.log("Starting retroactive content scan...");
    if (!tenantId) throw new Error("tenantId is required for rescanContent");

    // Per-tenant settings/keywords/content — keeps the rescan fully tenant-isolated.
    const settings = await Settings.findOne({ tenant_id: tenantId });
    if (!settings) throw new Error("Settings not found");

    const keywords = await Keyword.find({ tenant_id: tenantId, is_active: true });

    // Tenant AI context so re-analysis frames the LLM around THIS tenant's politician.
    const tctx = await tenantContextService.getContext(tenantId);
    const aiContext = tctx?.aiContext || null;

    const yesterday = new Date(new Date().getTime() - (24 * 60 * 60 * 1000));
    const recentContent = await Content.find({ tenant_id: tenantId, created_at: { $gte: yesterday } });

    //console.log(`Found ${recentContent.length} items to rescan.`);

    let alertCount = 0;
    for (const content of recentContent) {
      // Look up source for category
      const contentSource = content.source_id ? await Source.findOne({ tenant_id: tenantId, id: content.source_id }).select('category').lean() : null;
      // Unified Analysis
      const analysis = await performFullAnalysis(content, settings, keywords, { skipAlert: true, tenantContext: aiContext, tenantId });
      if (analysis === null) continue; // incomplete: left pending for the retry sweep
      const velocity = await checkVelocity(content, settings);

      let alertType = 'ai_risk';
      let finalRiskLevel = analysis?.content_risk_level || 'low';
      let viralPriority = null;

      if (velocity) {
        alertType = 'velocity';
        viralPriority = velocity.highestPriority.priority;
        if (viralPriority === 'HIGH' && finalRiskLevel !== 'critical') finalRiskLevel = 'high';
        if (viralPriority === 'MEDIUM' && finalRiskLevel === 'low') finalRiskLevel = 'medium';
      } else if (analysis?.is_keyword_match) {
        alertType = 'keyword_risk';
      }

      const alertData = {
        content_id: content.id,
        analysis_id: analysis?.analysis_id,
        alert_type: alertType,
        risk_level: finalRiskLevel,
        priority: viralPriority || 'LOW',
        published_at: content.published_at || null,
        title: (() => {
          const scanIntent = analysis?.intent || 'Unknown';
          const scanIntentStr = (scanIntent !== 'Neutral' && scanIntent !== 'Unknown' && scanIntent !== 'Normal' && scanIntent !== 'Monitor') ? scanIntent + ' - ' : '';
          return `${(viralPriority ? '🔥 VIRAL: ' : '')}${finalRiskLevel.toUpperCase()} Risk: ${scanIntentStr}${content.author}`;
        })(),
        description: (() => {
          const parts = [];
          if (velocity) {
            parts.push(`**Viral Status:** ${velocity.highestPriority.priority} (${velocity.triggeredMetrics.map(m => m.metric).join(', ')})`);
          }
          if (analysis?.detailedDescription) {
            parts.push(analysis.detailedDescription);
          } else {
            parts.push(analysis?.explanation || 'Rescan analysis.');
          }
          return parts.join('\n\n');
        })(),
        threat_details: {
          reasons: analysis?.reasons || [],
          // Tenant thresholds, stance-gated — same rule as the live scan path.
          risk_score: Math.max(
            Number(analysis?.risk_score) || 0,
            velocity ? velocityFloorFor(viralPriority, content, settings) : 0
          ),
        },
        violated_policies: analysis?.violated_policies || [],
        legal_sections: analysis?.legal_sections || [],
        content_url: content.content_url,
        platform: content.platform,
        author: content.author,
        content_ref_id: content.id,
        tenant_id: tenantId,
        source_category: contentSource?.category || null,
        matched_keywords: await matchConfiguredKeywords(content.text || content.scraped_content, keywords),
        matched_keywords_normalized: [], // deprecated, use matched_keywords instead
        // Where the post happened, so the alert joins the per-constituency
        // rollups. Copied, never re-matched — see Alert.detected_location.
        detected_location: content.detected_location || undefined,
        // Stance verdict, so a rescan-produced alert reads like any other.
        political: content.political || undefined,
      };

      let existingAlert = await Alert.findOne({ tenant_id: tenantId, content_id: content.id });
      if (!existingAlert && (finalRiskLevel !== 'low' || velocity)) {
        await new Alert(alertData).save();
        alertCount++;
      }
    }

    return { scanned: recentContent.length, alerts_triggered: alertCount };

  } catch (error) {
    //console.error("Rescan failed:", error);
    throw error;
  }
};

/**
 * Monitor ONE tenant: scan only that tenant's active sources, with that tenant's
 * settings + keywords + AI context. Each source error is isolated. Returns a summary.
 */
// Per-tenant, per-platform, per-category last-scan timers (in-memory; reset on
// restart so every category is due immediately after a restart). Keyed:
// tenantId -> platform -> category -> epochMs.
const tenantCategoryTimers = new Map();

const MONITOR_PLATFORMS = ['x', 'youtube', 'instagram', 'facebook'];
const MONITOR_CATEGORIES = ['political', 'communal', 'trouble_makers', 'defamation', 'narcotics', 'history_sheeters', 'others'];

/**
 * Monitor ONE tenant: scan only that tenant's active sources using that tenant's
 * own settings + keywords + AI context (via tenantContextService), HONORING the
 * per-platform/per-category monitoring frequency matrix and the monitoring/events
 * on-off switches from settings.api_config — so every fetch follows the tenant's
 * configured frequencies (matching the police saga). A source is only scanned
 * when its (platform, category) bucket is due per
 * settings.api_config.monitoring.frequencies[platform][category] (minutes).
 * Content/alerts are tenant-tagged by source.tenant_id inside scanSourceOnce.
 */
const monitorTenant = async (tenant) => {
  const log = createPipelineLogger('monitor', tenant);
  const ctx = await tenantContextService.getContext(tenant.id);
  if (!ctx) { log.warn('no context (tenant missing?)'); return; }

  const settings = ctx.settings || {};
  const now = Date.now();
  let ingested = 0;
  let errors = 0;
  const scannedCats = [];

  // ── Source monitoring (respects per-tenant monitoring on/off + frequencies) ──
  if (settings.api_config?.monitoring?.enabled !== false) {
    if (!tenantCategoryTimers.has(tenant.id)) tenantCategoryTimers.set(tenant.id, {});
    const timers = tenantCategoryTimers.get(tenant.id);
    const priorityOrder = { high: 3, medium: 2, low: 1 };
    const CONCURRENCY = Math.max(1, Number(process.env.MONITOR_SOURCE_CONCURRENCY) || 5);
    const allSources = ctx.sources || [];

    // Platforms run CONCURRENTLY. They share no state, so serialising them meant a
    // single slow platform (X, which is first) starved every platform behind it —
    // Instagram and Facebook were never reached at all when X had a slow source.
    await Promise.allSettled(MONITOR_PLATFORMS.map(async (platform) => {
      const frequencies = settings.api_config?.monitoring?.frequencies?.[platform] || {};
      if (!timers[platform]) timers[platform] = {};

      // A category is "due" when more than its configured interval (minutes) has
      // elapsed since it was last scanned for this platform.
      const dueCategories = MONITOR_CATEGORIES.filter((cat) => {
        const intervalMs = (frequencies[cat] || 60) * 60 * 1000;
        return now - (timers[platform][cat] || 0) >= intervalMs;
      });
      if (dueCategories.length === 0) return;

      const platSources = allSources.filter((s) => s.platform === platform);

      for (const cat of dueCategories) {
        const intervalMs = (frequencies[cat] || 60) * 60 * 1000;
        const catSources = platSources.filter((s) => {
          const c = (s.category || 'unknown').toLowerCase().trim();
          const eff = MONITOR_CATEGORIES.includes(c) ? c : 'others';
          return eff === cat;
        });
        if (catSources.length === 0) {
          timers[platform][cat] = Date.now(); // nothing to do — hold off until next interval
          continue;
        }

        // Skip sources scanned within this interval. The category timer is in-memory,
        // so a restart makes every category due again; without this, a restart
        // re-scanned sources that were already fresh — burning LLM capacity while
        // sources that had never completed stayed at the back of the queue.
        const lastCheckedMs = (s) => (s.last_checked ? new Date(s.last_checked).getTime() : 0);
        const dueSources = catSources.filter((s) => now - lastCheckedMs(s) >= intervalMs);
        if (dueSources.length === 0) {
          // All fresh: due again when the OLDEST source is. Setting it to now pushed the
          // next scan a full interval past every restart.
          timers[platform][cat] = Math.min(...catSources.map(lastCheckedMs));
          continue;
        }

        dueSources.sort((a, b) => (priorityOrder[b.priority] || 2) - (priorityOrder[a.priority] || 2));

        let failed = 0;
        for (let i = 0; i < dueSources.length; i += CONCURRENCY) {
          const batch = dueSources.slice(i, i + CONCURRENCY);
          await Promise.allSettled(batch.map(async (source) => {
            // Honor "Pause" instantly: re-check is_active (tenant-scoped) against DB.
            const currentSource = await Source.findOne({ tenant_id: tenant.id, id: source.id }).lean();
            if (!currentSource || !currentSource.is_active) return;
            try {
              const res = await scanSourceOnce(source, { context: ctx });
              ingested += res?.ingested || 0;
            } catch (err) {
              errors += 1;
              failed += 1;
              log.error(`source ${source.identifier || source.display_name} scan failed`, err);
            }
          }));
        }

        // Advance the timer only AFTER the scan, and only if nothing failed.
        // Setting it up-front recorded a category as scanned even when the job was
        // killed part-way, locking the sources it never reached out for a full
        // interval. Per-source last_checked (above) stops this re-scanning whatever
        // did succeed.
        if (failed === 0) timers[platform][cat] = Date.now();
        scannedCats.push(`${platform}:${cat}`);
      }
    }));
  }

  // ── Per-tenant active events (respects events on/off + per-platform intervals) ──
  try {
    if (settings.api_config?.events?.enabled !== false) {
      const activeEvents = await getActiveEvents(tenant.id);
      for (const event of activeEvents) {
        // Explicit per-event interval wins; otherwise use the smallest configured
        // events interval across the event's platforms (settings.api_config.events).
        let pollMinutes = event.polling_interval_minutes;
        if (!pollMinutes) {
          const evtPlatforms = event.platforms && event.platforms.length > 0
            ? event.platforms
            : ['x', 'instagram', 'facebook', 'youtube'];
          const intervals = evtPlatforms.map((p) => settings?.api_config?.events?.[p] || 60);
          pollMinutes = Math.min(...intervals);
        }
        if (!shouldPollEvent(event, pollMinutes)) continue;
        await scanEventOnce({ event, settings, context: ctx });
      }
    }
  } catch (err) {
    log.error('event scan failed', err);
  }

  if (scannedCats.length > 0 || ingested > 0) {
    log.summary({ categories: scannedCats.length, ingested, errors });
  }
  return { ingested, errors, categories: scannedCats.length };
};

/**
 * Auxiliary global maintenance (media backfill + ended-event archive). These are
 * cross-tenant maintenance tasks, not the per-tenant content path, so they run on a
 * light separate interval.
 */
const startAuxMonitorTasks = () => {
  const AUX_INTERVAL_MS = 5 * 60 * 1000;
  const runAux = async () => {
    try {
      // These were "cross-tenant" only in the sense that they swept one shared
      // database. The events and media they maintain belong to individual
      // tenants, so the sweep now runs once per tenant, in that tenant's scope.
      const { forEachTenant } = require('../config/tenantContext');
      const { getActiveTenants } = require('./pipeline/tenantScheduler');
      // Only the interval is decided out here. Whether a platform is usable is
      // a per-tenant question now, and this code runs BEFORE forEachTenant, so
      // there is no tenant in scope to ask — the check moved inside the sweep.
      const dueForBackfill = Date.now() - lastMediaBackfillAt > MEDIA_BACKFILL_INTERVAL_MS;
      if (dueForBackfill) lastMediaBackfillAt = Date.now();

      await forEachTenant(await getActiveTenants(), async () => {
        await autoArchiveEndedEvents();
        if (!dueForBackfill) return;
        // Each platform gated on its own credentials: a tenant that has X but
        // not Instagram should still get its X media backfilled.
        if (await rapidApiXService.isXConfigured()) await backfillRecentXMedia();
        if (await rapidApiInstagramService.isInstagramConfigured()) await backfillRecentInstagramMedia();
      });
    } catch (err) {
      console.error('[Monitor Aux] tick failed:', err.message);
    }
  };
  setTimeout(runAux, 60 * 1000);
  setInterval(runAux, AUX_INTERVAL_MS);
};

/**
 * Start tenant-aware monitoring: one job per active tenant per tick, run in parallel
 * (bounded by TENANT_CONCURRENCY) and fully isolated. Replaces the old single global loop.
 */
const startMonitoring = async () => {
  const intervalMs = Math.max(30000, (Number(process.env.MONITOR_INTERVAL_MIN) || 2) * 60 * 1000);
  // No hard timeout on monitor jobs — the per-tenant lock in tenantWorkerPool
  // already skips the next tick if this tenant is still running. A premature
  // timeout would release the lock while LLM calls are still active, causing
  // double-processing. Use a generous dead-hang guard (30 min) only to recover
  // from true network freezes. Override via TENANT_JOB_TIMEOUT_MS env.
  const jobTimeoutMs = Number(process.env.TENANT_JOB_TIMEOUT_MS) || 30 * 60 * 1000;
  scheduleTenantPipeline({
    name: 'monitor',
    intervalMs,
    startDelayMs: 15000,
    jobFn: monitorTenant,
    timeoutMs: jobTimeoutMs,
  });
  startAuxMonitorTasks();
  console.log(`[Monitor] Tenant-aware monitoring started (interval=${intervalMs / 60000}m, tenant-concurrency=${process.env.TENANT_CONCURRENCY || 3})`);
};

module.exports = {
  startMonitoring,
  monitorTenant,
  performFullAnalysis,
  reanalyseContent,
  rescanContent,
  scanSourceOnce,
  __private: {
    monitorXSource,
    monitorInstagramSource,
    archiveXTweetMedia,
    queueXTweetMediaArchive,
    hasS3Gaps,
    queueInstagramMediaArchive,
    backfillRecentInstagramMedia
  }
};
