const { adaptXPayload } = require('../utils/xLegacyAdapter');
const { responseLooksDoubleEncoded } = require('../utils/textEncoding');
const blugate = require('./blugate');

/**
 * Every X request this service makes.
 *
 * The transport is BluGate: it holds the upstream twitter241 credentials, meters
 * each tenant's usage, and returns the provider payload unchanged — so every
 * parser below still sees exactly the shapes it saw when this service called
 * RapidAPI directly. twitter241 is the same provider this file used before, so
 * nothing downstream had to be re-verified for X.
 *
 * Callers pass `endpoint` ('user-tweets', '/search'); the path is resolved
 * against the BluGate endpoint catalogue, so no provider URL and no API key is
 * spelled out here or at any call site.
 *
 * WHAT WAS REMOVED, AND WHY IT CANNOT COME BACK
 * ---------------------------------------------
 * This function used to read RAPIDAPI_TWITTER_KEY / RAPIDAPI_X_KEY / RAPIDAPI_KEY
 * from the environment and, on a retry, ROTATE to GOOGLE_AI_MODE_RAPIDAPI_KEY.
 * Both are gone:
 *
 *   • A process-wide env key is the same key for every tenant, so one tenant's
 *     scanning spent another's quota. Per-tenant credentials are the entire
 *     point of the gateway.
 *   • Key rotation answered 'this key is exhausted'. BluGate meters quota per
 *     tenant centrally, so there is no second key here to rotate to — a 429 is
 *     now a signal to back off, which the retry below already does.
 *   • It also logged the first ten characters of the live API key on EVERY
 *     request. There is no key here to leak now.
 *
 * `config.forceSecondary` is still accepted and ignored, so the call sites that
 * pass it did not have to change; there is no secondary key to force.
 *
 * Retries are kept: BluGate meters quota, but a 429 or a network blip still
 * benefits from backing off rather than hammering the gateway once per source.
 */

/** The endpoint path a call site asked for, however it expressed it. */
const endpointOf = (config) => {
    if (config.endpoint) return String(config.endpoint);
    // Legacy shape: a full provider URL. Only the path is meaningful now, and
    // the host in it was built from an env var that no longer has a value.
    const raw = String(config.url || '');
    try { return new URL(raw).pathname; } catch (_) { return raw; }
};
const rapidRequestX = async (config, retryCount = 0) => {
    const maxRetries = 2; // Allow up to 2 retries (3 attempts total)
    const baseDelay = 5000; // 5 seconds base delay for 429s
    const endpoint = endpointOf(config);

    try {
        const data = await blugate.callByPath('x', endpoint, config.params || {}, {
            timeout: 90000, // gateway calls can take 25-30s under load
        });
        // The call sites read `response.data` — the axios shape they were written
        // against — so keeping the envelope meant none of them had to change.
        const response = { data, status: 200 };

        /**
         * Every X response passes through here, and only here.
         *
         * This is the file's single outbound call: 12 call sites reach it directly
         * and two more via rapidGet, so this is the one place that can normalise a
         * response for all of them. Doing it at each parse site instead would mean
         * ~55 edits and a new one every time a field is read.
         *
         * Two separate problems, in this order:
         *
         *  1. GARBLED TEXT. The provider intermittently serves a whole response whose
         *     UTF-8 was decoded as Windows-1252. That damage is irreversible — the
         *     1252 gap destroys bytes the Telugu virama needs (see utils/textEncoding)
         *     — so there is nothing to repair downstream. The only fix is to not keep
         *     it: re-request, which comes back clean. Detected on the whole payload
         *     because the provider mangles all of a response or none of it.
         *     Still needed under BluGate: the gateway passes the provider's bytes
         *     through unchanged, so it passes this through too.
         *
         *  2. NEW LAYOUT. From 3 Dec 2026 the search endpoint returns a new shape.
         *     The parsers below read the old one, so an unadapted response yields no
         *     posts at all, silently. adaptXPayload rewrites it in place and leaves
         *     an already-old response untouched.
         */
        if (response.data) {
            if (responseLooksDoubleEncoded(response.data)) {
                if (retryCount < maxRetries) {
                    console.warn(`[BluGate:X] 🔤 Garbled response (UTF-8 read as Windows-1252). Re-requesting... (attempt ${retryCount + 1}/${maxRetries})`);
                    await new Promise(r => setTimeout(r, 1000));
                    return rapidRequestX(config, retryCount + 1);
                }
                // Out of retries. Returned rather than thrown: a garbled response still
                // carries usable ids, counts and timestamps, and the write path protects
                // stored text (preferCleanText keeps a clean copy over a corrupt one).
                console.error('[BluGate:X] 🔤 Response still garbled after retries — text from this batch may be unusable.');
            }
            adaptXPayload(response.data, endpoint);
        }

        return response;
    } catch (error) {
        const status = error.status || error.response?.status;
        const msg = String(error.message || '').toLowerCase();

        // Neither a missing credential nor an endpoint the gateway does not carry
        // will fix itself on a retry. Surfaced immediately rather than burning the
        // backoff budget — and fetchTweetDetail's attempt loop relies on an
        // unsupported endpoint failing fast so it can try the next one.
        if (error.code === 'BLUGATE_NOT_CONFIGURED' || error.code === 'ENDPOINT_UNSUPPORTED') {
            throw error;
        }

        // 429 (Rate Limit) - Always retry with backoff
        if (status === 429 && retryCount < maxRetries) {
            const delay = baseDelay * (retryCount + 1);
            console.warn(`[BluGate:X] ⏳ Rate limited (429). Retrying in ${delay / 1000}s... (attempt ${retryCount + 1}/${maxRetries})`);
            await new Promise(r => setTimeout(r, delay));
            return rapidRequestX(config, retryCount + 1);
        }

        if (status && status !== 200) {
            console.error(`[BluGate:X] ❌ ${endpoint} failed (${status}): ${msg}`);
        }

        throw error;
    }
};
const rapidGet = async (path, params = {}, options = {}) => {
    const cleanPath = String(path || '').replace(/^\/+/, '');
    const response = await rapidRequestX({
        method: 'get',
        endpoint: cleanPath,
        params,
        forceSecondary: options.forceSecondary
    });
    return response.data;
};

const userIdCache = new Map();

/**
 * Pull the user object out of a /user (username lookup) response, whatever
 * shape the provider returns. Returns null when there is no usable user.
 *
 * Shapes seen:
 *   result.data.user.result            (older)
 *   result.data.userResult.result
 *   data.user.result
 *   result.data.user_result            (Dec 2026: rest_id sits BESIDE .result,
 *                                       and screen_name/name moved to .core)
 *   result / top level carrying rest_id directly
 *
 * The returned object always has `rest_id`, plus `screen_name`/`name` copied
 * up from `core` or `legacy` so callers need not know which shape it was.
 */
const extractXUser = (data) => {
    const holder =
        data?.result?.data?.user_result ||
        data?.result?.data?.user ||
        data?.result?.data?.userResult ||
        data?.data?.user_result ||
        data?.data?.user ||
        data?.user_result ||
        data?.user ||
        null;

    let user = holder?.result || null;
    if (!user) {
        if (data?.result?.rest_id) user = data.result;
        else if (data?.rest_id) user = data;
    }
    if (!user || user.__typename === 'UserUnavailable' || user.__typename === 'UserTombstone') return null;

    const restId = user.rest_id || holder?.rest_id;
    if (!restId) return null;

    return {
        ...user,
        rest_id: String(restId),
        screen_name: user.core?.screen_name || user.legacy?.screen_name || user.screen_name,
        name: user.core?.name || user.legacy?.name || user.name,
    };
};

// The provider has moved the timeline under new keys more than once. Fall back to
// the first `instructions` array found within a few levels, so a reshuffle cannot
// silently return zero tweets (ported from the JSP app's X layout fix).
const findInstructionsDeep = (node, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 7) return null;
    if (Array.isArray(node.instructions)) return node.instructions;
    for (const key of Object.keys(node)) {
        const found = findInstructionsDeep(node[key], depth + 1);
        if (found) return found;
    }
    return null;
};

const getTimelineInstructions = (data) => {
    return data?.result?.timeline?.instructions ||
        data?.timeline?.instructions ||
        data?.data?.user?.result?.timeline_response?.timeline?.instructions ||
        data?.data?.search_by_raw_query?.search_timeline?.timeline?.instructions ||
        data?.data?.threaded_conversation_with_injections_v2?.instructions ||
        data?.data?.favoriters_timeline?.timeline?.instructions ||
        findInstructionsDeep(data) ||
        [];
};

const getTimelineEntries = (data) => {
    const instructions = getTimelineInstructions(data);
    const entries = [];
    for (const instruction of instructions) {
        if (Array.isArray(instruction?.entries)) {
            entries.push(...instruction.entries);
        }
        if (Array.isArray(instruction?.moduleItems)) {
            entries.push(...instruction.moduleItems);
        }
    }
    return entries;
};

const extractBottomCursor = (entries = []) => {
    for (const entry of entries) {
        const cursorType = entry?.content?.cursorType || entry?.cursorType;
        const value = entry?.content?.value || entry?.value;
        const entryId = entry?.entryId || entry?.entry_id || '';
        if ((cursorType === 'Bottom' || /cursor-bottom/i.test(String(entryId))) && value) {
            return value;
        }
    }
    return null;
};

const pickBestVideoVariant = (variants = []) => {
    if (!Array.isArray(variants) || variants.length === 0) return null;

    // Prefer HLS, then highest bitrate MP4
    let bestVariant = variants.find(v => v.content_type === 'application/x-mpegURL');
    if (!bestVariant) {
        bestVariant = variants
            .filter(v => v.content_type === 'video/mp4')
            .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
    }
    return bestVariant || null;
};

const getMediaUrlCandidates = (media) => {
    const primary = media?.media_url_https || media?.media_url || media?.url || media?.image_url || media?.image?.url;
    const preview = media?.media_url_https || media?.media_url || media?.preview_image_url || media?.thumbnail_url || media?.image_url || media?.image?.url || primary;
    return { primary, preview };
};

const normalizeMediaItem = (media) => {
    if (!media) return null;

    let type = media.type || media.media_type || 'photo';
    const { primary, preview } = getMediaUrlCandidates(media);
    let url = primary;

    if (!type && media.video_info) type = 'video';

    if (media.type === 'video' || media.type === 'animated_gif' || type === 'video' || type === 'animated_gif') {
        type = media.type || type;

        const variant = pickBestVideoVariant(media.video_info?.variants || []);
        if (variant?.url) {
            url = variant.url;
        } else if (media.video_url) {
            url = media.video_url;
        } else if (media.player_stream_url) {
            url = media.player_stream_url;
        } else if (media.url && media.url !== primary) {
            url = media.url;
        }
    }

    if (!url) return null;

    const result = { type, url, preview: preview || url };
    if (type === 'video' || type === 'animated_gif') {
        result.video_url = url;
    }
    return result;
};

const fetchUserProfile = async (handle) => {
    try {
        const cleanHandle = handle.replace('@', '').trim();
        console.log(`[RapidAPI] Fetching profile for ${cleanHandle}...`);

        const userResponse = await rapidRequestX({
            method: 'get',
            endpoint: '/user',
            params: { username: cleanHandle }
        });

        if (userResponse.data?.errors || userResponse.data?.error) {
            throw new Error(`RapidAPI Error: ${JSON.stringify(userResponse.data.errors || userResponse.data.error)}`);
        }

        const result = extractXUser(userResponse.data);

        if (!result) return null;

        const userId = result.rest_id;
        const freshVerified = result.is_blue_verified || result.legacy?.verified || false;
        const freshImage = result.avatar?.image_url ||
            result.legacy?.profile_image_url_https ||
            result.profile_image_url_https;

        // Update cache
        if (userId) userIdCache.set(cleanHandle, userId);
        userIdCache.set(cleanHandle + '_meta', { isVerified: freshVerified, profileImageUrl: freshImage });

        return {
            id: userId,
            isVerified: freshVerified,
            profileImageUrl: freshImage,
            name: result.name,
            screenName: result.screen_name
        };
    } catch (error) {
        console.warn(`[RapidAPI] Profile fetch failed for ${handle}:`, error.message);
        return null;
    }
};

const fetchUserTweets = async (handle, limit = 20) => {
    try {
        const cleanHandle = handle.replace('@', '').trim();
        console.log(`[RapidAPI] Fetching tweets for ${cleanHandle}...`);

        let userId = userIdCache.get(cleanHandle);

        if (!userId) {
            const userResponse = await rapidRequestX({
                method: 'get',
                endpoint: '/user',
                params: { username: cleanHandle }
            });

            if (userResponse.data?.errors || userResponse.data?.error) {
                const errMsg = JSON.stringify(userResponse.data.errors || userResponse.data.error);
                console.warn(`[RapidAPI] API returned errors for ${cleanHandle}: ${errMsg}`);
                // return null instead of throwing to allow other sources to proceed
                return null;
            }

            const result = extractXUser(userResponse.data);
            if (!result) {
                console.warn(`[RapidAPI] User structure mismatch for ${cleanHandle}. Response:`, JSON.stringify(userResponse.data).substring(0, 500));
            }

            if (!result || !result.rest_id) {
                console.warn(`[RapidAPI] User identification failed for: ${handle}`);
                return [];
            }

            userId = result.rest_id;
            userIdCache.set(cleanHandle, userId);

            const freshVerified = result.is_blue_verified || result.legacy?.verified || false;
            const freshImage = result.avatar?.image_url ||
                result.legacy?.profile_image_url_https ||
                result.profile_image_url_https;
            userIdCache.set(cleanHandle + '_meta', { isVerified: freshVerified, profileImageUrl: freshImage });
        }

        const tweetsResponse = await rapidRequestX({
            method: 'get',
            endpoint: '/user-tweets',
            params: { user: userId, count: limit }
        });

        const timelineEntries = getTimelineInstructions(tweetsResponse.data)
            .find(i => (i.type || i.__typename) === 'TimelineAddEntries')?.entries || [];
        if (!timelineEntries.length) {
            console.warn(`[RapidAPI] No timeline entries for ${cleanHandle}. Top-level keys: ${Object.keys(tweetsResponse.data || {}).join(',')}`);
        }

        // Initialize with cached metadata
        const cachedMeta = userIdCache.get(cleanHandle + '_meta');
        let isVerified = cachedMeta?.isVerified || false;
        let profileImageUrl = cachedMeta?.profileImageUrl || null;

        const tweets = [];
        for (const entry of timelineEntries) {
            const rawTweet = (entry.content?.itemContent || entry.content?.content)?.tweet_results?.result;
            const normalized = normalizeTweet(rawTweet, cleanHandle);
            if (normalized) {
                tweets.push(normalized);
                // Backup metadata extraction
                if (!profileImageUrl && normalized.author_avatar) profileImageUrl = normalized.author_avatar;
                if (normalized.verified !== undefined) isVerified = normalized.verified;
            }
        }

        console.log(`[RapidAPI] Fetched ${timelineEntries.length} entries, processed ${tweets.length} tweets for @${cleanHandle}`);

        return {
            tweets,
            userData: { isVerified, profileImageUrl }
        };


    } catch (error) {
        console.error(`[RapidAPI] Error fetching tweets for ${handle}:`, error.message);
        return { tweets: [], userData: {} }; // Return empty structure on error matches return type
    }
};

const fetchAllUserTweetsSince = async (handle, cutoffDate, maxCount = 200) => {
    const cleanHandle = String(handle || '').replace('@', '').trim();
    const cutoff = cutoffDate instanceof Date ? cutoffDate : new Date(cutoffDate);

    if (!cleanHandle) {
        return { tweets: [], userData: {} };
    }

    try {
        const profile = await fetchUserProfile(cleanHandle);
        const userId = profile?.id || userIdCache.get(cleanHandle);
        if (!userId) {
            throw new Error(`Could not resolve user id for @${cleanHandle}`);
        }

        const tweets = [];
        const seenTweetIds = new Set();
        let cursor = null;
        let page = 0;
        let reachedCutoff = false;
        const maxPages = Math.max(1, Math.ceil(maxCount / 40)) + 2;

        while (!reachedCutoff && tweets.length < maxCount && page < maxPages) {
            page += 1;
            const params = { user: userId, count: Math.min(40, maxCount - tweets.length) };
            if (cursor) params.cursor = cursor;

            const data = await rapidGet('user-tweets', params);
            const entries = getTimelineEntries(data);

            let addedThisPage = 0;
            for (const entry of entries) {
                const rawTweet = (entry?.content?.itemContent || entry?.content?.content)?.tweet_results?.result ||
                    (entry?.item?.itemContent || entry?.item?.content)?.tweet_results?.result ||
                    entry?.tweet_results?.result ||
                    entry?.content?.tweetResult?.result ||
                    null;

                const normalized = normalizeTweet(rawTweet, cleanHandle);
                if (!normalized?.id || seenTweetIds.has(normalized.id)) continue;

                const createdAt = normalized.created_at ? new Date(normalized.created_at) : null;
                if (createdAt && createdAt < cutoff) {
                    reachedCutoff = true;
                    continue;
                }

                seenTweetIds.add(normalized.id);
                tweets.push(normalized);
                addedThisPage += 1;

                if (tweets.length >= maxCount) break;
            }

            cursor = extractBottomCursor(entries);
            if (!cursor || addedThisPage === 0) break;
        }

        return {
            tweets,
            userData: {
                isVerified: !!profile?.isVerified,
                profileImageUrl: profile?.profileImageUrl || null,
                name: profile?.name || null,
                screenName: profile?.screenName || cleanHandle
            }
        };
    } catch (error) {
        console.error(`[RapidAPI] Error fetching all tweets for ${handle}:`, error.message);
        throw error;
    }
};

const searchUsers = async (query) => {
    try {
        console.log(`[RapidAPI] Searching users for: ${query}`);
        const cleanQuery = query.replace('@', '').trim();

        const extractUsersFromEntries = (entries) => {
            const users = [];
            for (const entry of entries) {
                const userResult = (entry?.content?.itemContent || entry?.content?.content)?.user_results?.result ||
                    (entry?.content?.itemContent || entry?.content?.content)?.userDisplayType?.user_results?.result ||
                    (entry?.content?.itemContent || entry?.content?.content)?.user_result?.result;

                if (!userResult) continue;
                const legacy = userResult.legacy || {};
                const core = userResult.core || {};
                // API now puts name/screen_name in core, not legacy
                const screenName = core.screen_name || legacy.screen_name || '';
                if (!screenName) continue;

                users.push({
                    id: userResult.rest_id,
                    name: core.name || legacy.name || cleanQuery,
                    screen_name: screenName,
                    description: userResult.profile_bio?.description || legacy.description || '',
                    profile_image_url: userResult.avatar?.image_url || legacy.profile_image_url_https || 'https://abs.twimg.com/sticky/default_profile_images/default_profile_normal.png',
                    followers_count: legacy.followers_count || 0,
                    friends_count: legacy.friends_count || 0,
                    verified: userResult.is_blue_verified || userResult.verification?.verified || legacy.verified || false,
                    platform: 'x'
                });
            }
            return users;
        };

        // Use type: 'People' (the API requires this, not section: 'people')
        try {
            const searchResponse = await rapidRequestX({
                method: 'get',
                endpoint: '/search',
                params: {
                    query: cleanQuery,
                    type: 'People',
                    count: 30
                }
            });

            // Parse search results - handle multiple response structures
            const instructions = getTimelineInstructions(searchResponse.data);
            const entries = instructions.find(i => (i.type || i.__typename) === 'TimelineAddEntries')?.entries ||
                instructions[0]?.entries || [];

            const users = extractUsersFromEntries(entries);

            if (users.length > 0) {
                console.log(`[RapidAPI] Found ${users.length} users matching "${query}"`);
                return users;
            }
        } catch (searchError) {
            console.warn(`[RapidAPI] Search endpoint failed, falling back to exact lookup:`, searchError.message);
        }

        // Fallback: Try exact username lookup
        const response = await rapidRequestX({
            method: 'get',
            endpoint: '/user',
            params: { username: cleanQuery }
        });

        const result = extractXUser(response.data);

        if (result) {
            const legacy = result.legacy || {};
            const core = result.core || {};

            return [{
                id: result.rest_id,
                name: core.name || legacy.name || cleanQuery,
                screen_name: core.screen_name || legacy.screen_name || cleanQuery,
                description: result.profile_bio?.description || legacy.description || '',
                profile_image_url: result.avatar?.image_url || legacy.profile_image_url_https || 'https://abs.twimg.com/sticky/default_profile_images/default_profile_normal.png',
                followers_count: legacy.followers_count || 0,
                friends_count: legacy.friends_count || 0,
                verified: result.is_blue_verified || result.verification?.verified || legacy.verified || false,
                platform: 'x'
            }];
        }

        return [];
    } catch (error) {
        console.warn(`[RapidAPI] User search failed for ${query}:`, error.message);
        return [];
    }
};

const fetchTweetRetweeters = async (tweetId, { count = 200 } = {}) => {
    const key = String(tweetId || '').trim();
    if (!key) return [];

    const attempts = [
        { path: 'retweets', baseParams: { pid: key, count: Math.min(count, 100) } },
        { path: 'retweets', baseParams: { tweet_id: key, count: Math.min(count, 100) } },
        { path: 'retweets', baseParams: { id: key, count: Math.min(count, 100) } },
        { path: 'tweet-retweets', baseParams: { pid: key, count: Math.min(count, 100) } }
    ];

    for (const attempt of attempts) {
        try {
            const retweeters = [];
            const seenHandles = new Set();
            let cursor = null;
            let page = 0;
            const maxPages = Math.max(1, Math.ceil(count / 100));

            while (retweeters.length < count && page < maxPages) {
                page += 1;
                const params = { ...attempt.baseParams };
                if (cursor) params.cursor = cursor;

                const data = await rapidGet(attempt.path, params);
                const entries = getTimelineEntries(data);
                let addedThisPage = 0;

                for (const entry of entries) {
                    const rawUser = (entry?.content?.itemContent || entry?.content?.content)?.user_results?.result ||
                        (entry?.content?.itemContent || entry?.content?.content)?.user_result?.result ||
                        (entry?.item?.itemContent || entry?.item?.content)?.user_results?.result ||
                        entry?.user_results?.result ||
                        entry?.content?.user ||
                        null;

                    const resolved = resolveUser(rawUser);
                    if (!resolved?.screen_name) continue;

                    const handle = String(resolved.screen_name).replace(/^@/, '').trim().toLowerCase();
                    if (!handle || seenHandles.has(handle)) continue;

                    seenHandles.add(handle);
                    retweeters.push({
                        id: resolved.id || null,
                        handle,
                        name: resolved.name || handle,
                        avatar: resolved.profile_image_url_https || null,
                        verified: !!resolved.verified
                    });
                    addedThisPage += 1;

                    if (retweeters.length >= count) break;
                }

                cursor = extractBottomCursor(entries);
                if (!cursor || addedThisPage === 0) break;
            }

            if (retweeters.length > 0) {
                return retweeters;
            }
        } catch (error) {
            console.warn(`[RapidAPI] Retweeter fetch attempt failed for tweet ${key} via ${attempt.path}:`, error.message);
        }
    }

    return [];
};

const resolveUser = (userResult) => {
    if (!userResult) return null;

    // Handle UserUnavailable / Tombstone
    if (userResult.__typename === 'UserUnavailable' || userResult.__typename === 'UserTombstone') {
        return null;
    }

    // Step 1: Deep Unwrapping Loop
    // This finds the "User" object (which contains legacy/core) if we pass it a wrapper or a Tweet
    let raw = userResult;
    for (let i = 0; i < 6; i++) {
        if (!raw || typeof raw !== 'object') break;

        // Common wrappers
        if (raw.result && typeof raw.result === 'object') raw = raw.result;
        else if (raw.user_results?.result) raw = raw.user_results.result;
        else if (raw.core?.user_results?.result) raw = raw.core.user_results.result;
        else if (raw.author_results?.result) raw = raw.author_results.result; // Seen in some v2 APIs
        else if (raw.user && typeof raw.user === 'object' && (raw.user.id || raw.user.rest_id)) raw = raw.user;
        else if (raw.data?.user) raw = raw.data.user;
        else if (raw.core && typeof raw.core === 'object' && (raw.core.screen_name || raw.core.name)) break;
        else break;
    }

    // Secondary unwrapping for TweetWithVisibilityResults style
    if (raw && (raw.__typename === 'UserWithVisibilityResults' || raw.__typename === 'User') && raw.user) {
        raw = raw.user;
    }

    if (!raw) return null;

    // Step 2: Extract core/legacy fields
    // Some APIs put 'core' and 'legacy' inside another 'core' or 'result'
    const legacy = raw.legacy || raw.core?.legacy || {};
    const core = raw.core || {};

    // Prioritize core (new API structure / Mathematical unicode names) then legacy then top-level
    const name = core.name || legacy.name || raw.name || core.screen_name || legacy.screen_name || raw.screen_name || 'Unknown User';
    const screen_name = core.screen_name || legacy.screen_name || raw.screen_name || 'unknown';

    // Avatar resolution with multiple fallbacks
    const avatar = core.avatar?.image_url ||
        legacy.profile_image_url_https ||
        raw.avatar?.image_url ||
        raw.profile_image_url_https ||
        'https://abs.twimg.com/sticky/default_profile_images/default_profile_normal.png';

    const verified = core.is_blue_verified || legacy.verified || raw.is_blue_verified || raw.verified || false;

    if (!screen_name || screen_name === 'unknown') {
        // Log locally if we can't find a handle in a non-null object
        if (raw.id_str || raw.rest_id) {
            console.warn('[RapidAPI] Could not resolve screen_name for user ID:', raw.rest_id || raw.id_str);
        }
        return null;
    }

    return {
        name: name,
        screen_name: screen_name,
        profile_image_url_https: avatar,
        verified,
        location: legacy.location || raw.location || '',
        description: legacy.description || raw.description || '',
        id: raw.rest_id || raw.id_str || raw.id
    };
};

/**
 * Unifies normalization of a raw tweet result from any RapidAPI endpoint into a standard format.
 * Handles: full text (note tweets), media, quoted content, reposts/retweets, and robust author resolution.
 */
/**
 * X's newer reply format carries a post's text, date and counts under `details`
 * and `counts`, media under `media_entities` and a quoted post under
 * `quotedPostResults`, with only `lang` left in `legacy`. Map that onto the
 * `legacy` shape everything below was written against, so one adapter keeps every
 * X path working (profile timelines returned zero posts without it).
 * A post already in the old shape is returned unchanged.
 */
const legacyFromDetails = (tweet) => {
    if (!tweet || typeof tweet !== 'object' || !tweet.details || tweet.legacy?.full_text) return tweet;
    const d = tweet.details;
    const c = tweet.counts || {};
    const media = (tweet.media_entities || []).map((m) => {
        const info = m.media_results?.result?.media_info || {};
        const variants = Array.isArray(info.variants) ? info.variants : [];
        return {
            id_str: m.id_str,
            media_key: m.media_results?.result?.media_id || m.id_str,
            media_url_https: info.original_img_url || info.preview_image?.original_img_url,
            url: m.url,
            display_url: m.display_url,
            expanded_url: m.expanded_url,
            type: variants.length ? (info.__typename === 'ApiGif' ? 'animated_gif' : 'video') : 'photo',
            video_info: variants.length
                ? { duration_millis: info.duration_millis, variants: variants.map((v) => ({ ...v, bitrate: v.bitrate ?? v.bit_rate })) }
                : undefined,
        };
    });
    const quoted = tweet.quotedPostResults?.result || tweet.quoted_tweet_results?.result;
    const permalink = tweet.legacy?.quoted_status_permalink;
    return {
        ...tweet,
        legacy: {
            ...(tweet.legacy || {}),
            id_str: tweet.rest_id || tweet.id,
            full_text: d.full_text || '',
            created_at: d.created_at_ms ? new Date(Number(d.created_at_ms)).toUTCString() : undefined,
            favorite_count: c.favorite_count || 0,
            retweet_count: c.retweet_count || 0,
            reply_count: c.reply_count || 0,
            quote_count: c.quote_count || 0,
            bookmark_count: c.bookmark_count || 0,
            entities: {
                hashtags: d.hashtag_entities || [],
                user_mentions: tweet.mention_entities || [],
                urls: tweet.url_entities || [],
                media,
            },
            extended_entities: media.length ? { media } : undefined,
            is_quote_status: Boolean(quoted),
            quoted_status_result: quoted ? { result: legacyFromDetails(quoted) } : undefined,
            quoted_status_permalink: permalink ? { ...permalink, url: permalink.url || permalink.expanded } : undefined,
        },
    };
};

const normalizeTweet = (tweetResult, fallbackHandle = 'unknown') => {
    if (!tweetResult) return null;

    let tweet = tweetResult;
    // Unwrap generic wrappers
    for (let i = 0; i < 6; i++) {
        if (!tweet || typeof tweet !== 'object') break;

        if (tweet.result) tweet = tweet.result;
        else if (tweet.tweet) tweet = tweet.tweet;
        else if (tweet.tweetResult) tweet = tweet.tweetResult;
        else if (tweet.tweet_results?.result) tweet = tweet.tweet_results.result;
        else if (tweet.data && typeof tweet.data === 'object') tweet = tweet.data;
        else if (tweet.__typename === 'TweetWithVisibilityResults' && tweet.tweet) tweet = tweet.tweet;
        else break;
    }

    if (tweet.__typename === 'TweetUnavailable' || tweet.__typename === 'TweetTombstone') {
        return null;
    }

    tweet = legacyFromDetails(tweet);
    const legacy = tweet.legacy;
    if (!legacy) return null;

    // Helper to extract user raw from various possible locations in a tweet object
    const extractUserRaw = (obj) => {
        if (!obj) return null;
        return obj.core?.user_results?.result ||
            obj.user_results?.result ||
            obj.author ||
            obj.user ||
            obj.result?.user_results?.result ||
            obj.result?.user ||
            obj.author_results?.result ||
            obj.result?.author_results?.result ||
            (obj.legacy || obj.screen_name || obj.core ? obj : null);
    };

    // Recursively resolve author to handle nested retweets
    const resolveAuthorRecursive = (obj) => {
        if (!obj) return null;
        const resolved = resolveUser(extractUserRaw(obj));

        // Check for nested retweet structure
        let retweet = obj.retweeted_status_result?.result ||
            obj.result?.retweeted_status_result?.result ||
            obj.legacy?.retweeted_status_result?.result;

        if (retweet) {
            const nested = resolveAuthorRecursive(retweet);
            // Prioritize original author if successfully resolved
            if (nested && nested.screen_name !== 'unknown') return nested;
        }
        return resolved;
    };

    // 1. Resolve Main Author
    const mainUser = resolveAuthorRecursive(tweet) || {
        name: fallbackHandle,
        screen_name: fallbackHandle,
        profile_image_url_https: 'https://abs.twimg.com/sticky/default_profile_images/default_profile_normal.png',
        verified: false
    };


    // 2. Handle Reposts / Retweets
    let retweetResult = legacy.retweeted_status_result?.result;
    if (retweetResult && retweetResult.result) retweetResult = retweetResult.result;
    if (retweetResult && retweetResult.tweet) retweetResult = retweetResult.tweet;

    const isRepost = !!retweetResult;
    let targetLegacy = legacy;
    let originalAuthor = null;
    let originalAuthorName = null;
    let originalAuthorAvatar = null;

    if (isRepost && retweetResult.legacy) {
        targetLegacy = retweetResult.legacy;

        let origUserRaw = retweetResult.core?.user_results?.result ||
            retweetResult.author ||
            retweetResult.user;

        const origUser = resolveUser(origUserRaw);
        if (origUser) {
            originalAuthor = origUser.screen_name;
            originalAuthorName = origUser.name;
            originalAuthorAvatar = origUser.profile_image_url_https;
        }
    }

    // 3. Extract Text (Handling Note Tweets / Long Posts)
    const targetNoteTweet = retweetResult?.note_tweet || tweet.note_tweet;
    const noteTweetText = targetNoteTweet?.note_tweet_results?.result?.text;
    let fullText = noteTweetText || targetLegacy.full_text || targetLegacy.text || '';

    // 4. Extract Quotes
    let quotedContent = null;
    let rawQuote = retweetResult?.quoted_status_result?.result ||
        retweetResult?.legacy?.quoted_status_result?.result ||
        tweet.quoted_status_result?.result ||
        tweet.quoted_status_result ||
        legacy.quoted_status_result?.result ||
        legacy.quoted_status_result;

    if (rawQuote) {
        // Handle wrappers for Quote
        let unwrappedQuote = rawQuote;
        for (let i = 0; i < 5; i++) {
            if (unwrappedQuote.result) unwrappedQuote = unwrappedQuote.result;
            else if (unwrappedQuote.tweet) unwrappedQuote = unwrappedQuote.tweet;
            else if (unwrappedQuote.tweet_results?.result) unwrappedQuote = unwrappedQuote.tweet_results.result;
            else if (unwrappedQuote.__typename === 'TweetWithVisibilityResults' && unwrappedQuote.tweet) unwrappedQuote = unwrappedQuote.tweet;
            else break;
        }

        // Check if the quote itself is a retweet, and if so, use the original tweet
        let targetQuote = unwrappedQuote;
        const qRetweetResult = unwrappedQuote.retweeted_status_result?.result ||
            unwrappedQuote.legacy?.retweeted_status_result?.result;

        if (qRetweetResult) {
            let unwrappedOrig = qRetweetResult;
            for (let i = 0; i < 3; i++) {
                if (unwrappedOrig.result) unwrappedOrig = unwrappedOrig.result;
                else if (unwrappedOrig.tweet) unwrappedOrig = unwrappedOrig.tweet;
                else break;
            }
            if (unwrappedOrig && unwrappedOrig.legacy) {
                targetQuote = unwrappedOrig;
            }
        }

        if (targetQuote.legacy) {
            const qLegacy = targetQuote.legacy;
            const qUser = resolveUser(extractUserRaw(targetQuote)) || {
                name: 'Unknown',
                screen_name: 'unknown',
                profile_image_url_https: 'https://abs.twimg.com/sticky/default_profile_images/default_profile_normal.png'
            };

            const qNoteTweet = targetQuote.note_tweet;
            let qText = qNoteTweet?.note_tweet_results?.result?.text || qLegacy.full_text || qLegacy.text || '';

            const qEntities = qLegacy.extended_entities || qLegacy.entities;
            const qMediaRaw = (qEntities?.media || []);
            const qMedia = qMediaRaw.map(normalizeMediaItem).filter(Boolean);

            quotedContent = {
                text: qText,
                author_name: qUser.name,
                author_handle: qUser.screen_name,
                profile_image_url: qUser.profile_image_url_https,
                media: qMedia,
                created_at: qLegacy.created_at ? new Date(qLegacy.created_at) : null
            };
        }
    }

    // NEW FALLBACK: Extract handle from permalink URL if quoted data is missing or incomplete
    if ((!quotedContent || quotedContent.author_handle === 'unknown') && (targetLegacy.is_quote_status || tweet.is_quote_status)) {
        const permalink = targetLegacy.quoted_status_permalink || tweet.quoted_status_permalink;
        if (permalink) {
            const urlStr = permalink.expanded || permalink.url || permalink.display || '';
            let authorHandle = null;

            if (urlStr) {
                const parts = urlStr.split('/').filter(Boolean);
                const xIndex = parts.findIndex(p => p.includes('twitter.com') || p.includes('x.com'));
                if (xIndex !== -1 && parts[xIndex + 1]) {
                    authorHandle = parts[xIndex + 1].split('?')[0];
                }
            }

            if (authorHandle && authorHandle !== 'status' && authorHandle !== 'i') {
                if (!quotedContent) {
                    quotedContent = {
                        text: '',
                        author_name: authorHandle,
                        author_handle: authorHandle,
                        profile_image_url: 'https://abs.twimg.com/sticky/default_profile_images/default_profile_normal.png',
                        media: [],
                        created_at: null
                    };
                } else if (quotedContent.author_handle === 'unknown') {
                    quotedContent.author_handle = authorHandle;
                    if (quotedContent.author_name === 'Unknown') quotedContent.author_name = authorHandle;
                }
            }
        }
    }

    // 5. Extract Media
    const rawMediaMap = new Map();
    const addMediaItems = (items) => {
        if (!Array.isArray(items)) return;
        items.forEach(m => {
            const key = m.media_key || m.id_str || m.media_url_https || m.media_url || m.url;
            if (key) rawMediaMap.set(key, m);
        });
    };

    if (targetLegacy.extended_entities?.media) addMediaItems(targetLegacy.extended_entities.media);
    else if (targetLegacy.entities?.media) addMediaItems(targetLegacy.entities.media);

    if (targetNoteTweet?.note_tweet_results?.result?.media?.inline_media) {
        addMediaItems(targetNoteTweet.note_tweet_results.result.media.inline_media);
    }

    // Fallback search in high level buckets
    if (tweet.extended_entities?.media) addMediaItems(tweet.extended_entities.media);

    const media = Array.from(rawMediaMap.values()).map(normalizeMediaItem).filter(Boolean);

    // 6. Extract URL Cards
    const urlCards = [];
    const urlEntities = targetLegacy.entities?.urls || [];
    for (const urlEntity of urlEntities) {
        if (urlEntity.expanded_url && !urlEntity.expanded_url.includes('twitter.com') && !urlEntity.expanded_url.includes('x.com')) {
            urlCards.push({
                url: urlEntity.url,
                expanded_url: urlEntity.unwound_url || urlEntity.expanded_url,
                display_url: urlEntity.display_url,
                title: urlEntity.title,
                description: urlEntity.description,
                image: urlEntity.images?.[0]?.url || urlEntity.image
            });
        }
    }

    // 7. Clean Text
    let cleanText = fullText;
    const urlsToRemove = [];
    if (targetLegacy.extended_entities?.media) targetLegacy.extended_entities.media.forEach(m => urlsToRemove.push(m.url));
    if (targetLegacy.quoted_status_permalink?.url) urlsToRemove.push(targetLegacy.quoted_status_permalink.url);
    urlsToRemove.forEach(u => { if (u) cleanText = cleanText.replace(u, ''); });
    cleanText = cleanText.trim();

    return {
        id: targetLegacy.id_str,
        text: cleanText || fullText,
        url: `https://x.com/${mainUser.screen_name}/status/${targetLegacy.id_str}`,
        created_at: targetLegacy.created_at ? new Date(targetLegacy.created_at) : null,
        media,
        url_cards: urlCards,
        is_repost: isRepost,
        author: mainUser.name,
        author_handle: mainUser.screen_name,
        author_avatar: mainUser.profile_image_url_https,
        author_location: mainUser.location,
        author_bio: mainUser.description,
        verified: mainUser.verified,
        original_author: originalAuthor,

        original_author_name: originalAuthorName,
        original_author_avatar: originalAuthorAvatar,
        quoted_content: quotedContent,
        raw_data: tweetResult,
        metrics: {
            like: (targetLegacy.favorite_count || 0).toString(),
            retweet: (targetLegacy.retweet_count || 0).toString(),
            reply: (targetLegacy.reply_count || 0).toString(),
            views: (tweet.views?.count || 0).toString(),
            quote: (targetLegacy.quote_count || 0).toString()
        }
    };
};


const searchTweets = async (query, since = null) => {
    try {
        let sinceDate = since;
        if (!sinceDate) {
            const weekAgo = new Date();
            weekAgo.setDate(weekAgo.getDate() - 7);
            sinceDate = weekAgo.toISOString().split('T')[0];
        }

        console.log(`[RapidAPI] Searching tweets for: ${query} since:${sinceDate}`);

        // Try Top results first (more relevant), then Latest if empty
        const extractTweets = (responseData) => {
            const instructions = getTimelineInstructions(responseData);
            const entries = instructions.find(i => (i.type || i.__typename) === 'TimelineAddEntries')?.entries ||
                instructions[0]?.entries || [];
            const tweets = [];
            for (const entry of entries) {
                // Standard tweet entry
                const rawTweet = (entry.content?.itemContent || entry.content?.content)?.tweet_results?.result;
                if (rawTweet) {
                    const normalized = normalizeTweet(rawTweet);
                    if (normalized && !tweets.some(t => t.id === normalized.id)) {
                        tweets.push(normalized);
                    }
                }
                // Module entries (Top search returns user modules + tweet modules)
                if (entry.content?.items) {
                    for (const item of entry.content.items) {
                        const nestedTweet = (item?.item?.itemContent || item?.item?.content)?.tweet_results?.result;
                        if (nestedTweet) {
                            const normalized = normalizeTweet(nestedTweet);
                            if (normalized && !tweets.some(t => t.id === normalized.id)) {
                                tweets.push(normalized);
                            }
                        }
                    }
                }
            }
            return tweets;
        };

        // Try Top results first for better relevance
        const response = await rapidRequestX({
            method: 'get',
            endpoint: '/search',
            params: { query: `${query} since:${sinceDate}`, type: 'Top', count: 40 }
        });

        let tweets = extractTweets(response.data);

        // If Top returned too few, also try Latest
        if (tweets.length < 5) {
            try {
                const latestResp = await rapidRequestX({
                    method: 'get',
                    endpoint: '/search',
                    params: { query: `${query} since:${sinceDate}`, type: 'Latest', count: 40 }
                });
                const latestTweets = extractTweets(latestResp.data);
                for (const t of latestTweets) {
                    if (!tweets.some(existing => existing.id === t.id)) {
                        tweets.push(t);
                    }
                }
            } catch {
                // Latest failed, use what we have from Top
            }
        }

        // If still empty, try without date filter
        if (tweets.length === 0) {
            try {
                const noDateResp = await rapidRequestX({
                    method: 'get',
                    endpoint: '/search',
                    params: { query, type: 'Top', count: 40 }
                });
                tweets = extractTweets(noDateResp.data);
            } catch {
                // All attempts failed
            }
        }

        console.log(`[RapidAPI] Found ${tweets.length} tweets for "${query}"`);
        return tweets;
    } catch (error) {
        console.error('[RapidAPI] Search Tweets Error:', error.message);
        return [];
    }
};


const fs = require('fs');
const path = require('path');

const fetchTweetDetail = async (tweetId, options = {}) => {
    const log = (msg) => console.log(`[Investigation] ${msg}`);
    const key = String(tweetId || '').trim();
    if (!key) {
        log('Error: Empty tweet ID provided');
        return null;
    }

    try {
        log(`Fetching details for tweet ${key}...`);

        const endpointAttempts = [
            { path: '/tweet-v2', params: { pid: key } },
            { path: '/tweet', params: { pid: key } },
            { path: '/tweet-details', params: { tweet_id: key } },
            { path: '/tweet', params: { id: key } },
            { path: '/tweet-details', params: { id: key } },
            { path: '/tweet', params: { tweet_id: key } }
        ];

        let tweetData = null;

        for (const attempt of endpointAttempts) {
            try {
                const response = await rapidRequestX({
                    method: 'get',
                    endpoint: attempt.path,
                    params: attempt.params,
                    forceSecondary: options.forceSecondary
                });

                // DEBUG: Log keys to see structure
                if (response.data) {
                    const topKeys = Object.keys(response.data);
                    log(`Response keys for ${attempt.path}: ${topKeys.join(', ')}`);
                    if (response.data.result) log(`Result keys: ${Object.keys(response.data.result).join(', ')}`);
                }

                // Robust extraction based on known twitter241 and related schemas
                let result = response.data?.result || response.data?.data || response.data;

                // Aggressive unwrapping for deeply nested RapidAPI structures
                for (let i = 0; i < 6; i++) {
                    if (!result || typeof result !== 'object') break;
                    if (result.tweetResult) result = result.tweetResult;
                    else if (result.tweet) result = result.tweet;
                    else if (result.result) result = result.result;
                    else if (result.tweet_results?.result) result = result.tweet_results.result;
                    else if (result.data && typeof result.data === 'object') result = result.data;
                    else break;
                }

                // Check if we found valid data
                if (result && (result.legacy || result.data?.legacy || result.rest_id)) {
                    tweetData = result;
                    log(`Successfully fetched tweet ${key} via ${attempt.path}`);
                    break;
                } else if (result) {
                    log(`Found data for ${attempt.path} but it lacked legacy/rest_id. Keys: ${Object.keys(result).join(', ')}`);
                }
            } catch (e) {
                // Only log if it's not a 404
                if (e.response?.status !== 404) {
                    log(`Attempt error for ${attempt.path}: ${e.response?.status || e.message}`);
                }
            }
        }

        // 2. Search Fallback (if no direct fetch worked)
        if (!tweetData) {
            try {
                const searchQuery = `url:\"/status/${key}\"`;
                log(`Direct fetch failed for ${key}, trying search fallback with query: ${searchQuery}...`);
                // Search for the ID directly which is very reliable for many APIs
                const searchRes = await rapidRequestX({
                    method: 'get',
                    endpoint: '/search',
                    params: { query: searchQuery, type: 'Latest', count: 10 },
                    forceSecondary: options.forceSecondary
                });

                const instructions = getTimelineInstructions(searchRes.data);

                const entries = instructions.find(i => (i.type || i.__typename) === 'TimelineAddEntries')?.entries ||
                    instructions[0]?.entries || [];

                const processEntry = (entry) => {
                    let result = (entry.content?.itemContent || entry.content?.content)?.tweet_results?.result;
                    if (!result) return null;

                    // Unwrap TweetWithVisibilityResults
                    if (result.__typename === 'TweetWithVisibilityResults' && result.tweet) {
                        result = result.tweet;
                    }

                    // 1. Check top-level ID
                    if (result.rest_id === key || result.legacy?.id_str === key || result.id_str === key) {
                        return result;
                    }

                    // 2. Check Quoted Status
                    let quote = result.quoted_status_result?.result || result.quoted_status_result;
                    if (quote) {
                        if (quote.result || quote.tweet) quote = quote.result || quote.tweet;
                        if (quote.__typename === 'TweetWithVisibilityResults' && quote.tweet) quote = quote.tweet;

                        if (quote.rest_id === key || quote.legacy?.id_str === key || quote.id_str === key) {
                            log(`Found tweet ${key} INSIDE quoted_status_result`);
                            return quote;
                        }
                    }

                    // 3. Check Retweeted Status
                    let retweet = result.legacy?.retweeted_status_result?.result || result.legacy?.retweeted_status_result;
                    if (retweet) {
                        if (retweet.result || retweet.tweet) retweet = retweet.result || retweet.tweet;
                        if (retweet.__typename === 'TweetWithVisibilityResults' && retweet.tweet) retweet = retweet.tweet;

                        if (retweet.rest_id === key || retweet.legacy?.id_str === key || retweet.id_str === key) {
                            log(`Found tweet ${key} INSIDE retweeted_status_result`);
                            return retweet;
                        }
                    }

                    return null;
                };

                for (const entry of entries) {
                    tweetData = processEntry(entry);
                    if (tweetData) break;
                }

                // If still not found, try a broader search for the ID as a string
                if (!tweetData) {
                    log(`Specific URL search failed for ${key}, trying keyword search fallback (count: 20)...`);
                    const broadRes = await rapidRequestX({
                        method: 'get',
                        endpoint: '/search',
                        params: { query: key, type: 'Latest', count: 20 },
                        forceSecondary: options.forceSecondary
                    });

                    const broadInstructions = getTimelineInstructions(broadRes.data);

                    const broadEntries = broadInstructions.find(i => (i.type || i.__typename) === 'TimelineAddEntries')?.entries ||
                        broadInstructions[0]?.entries || [];

                    for (const entry of broadEntries) {
                        tweetData = processEntry(entry);
                        if (tweetData) break;
                    }
                }
            } catch (e) {
                log(`Search fallback failed for ${key}: ${e.response?.status || e.message}`);
            }
        }

        // The third fallback used to be "run the whole flow again on the secondary
        // RapidAPI key". Removed with the key rotation itself: under BluGate there
        // is one credential per tenant and the gateway meters it, so re-running
        // every endpoint attempt a second time would spend that tenant's quota
        // twice to ask questions already answered.

        if (!tweetData) return null;

        const normalized = normalizeTweet(tweetData);
        return normalized;

    } catch (error) {
        console.error(`[RapidAPI] Final Fetch Tweet Detail Error for ${tweetId}:`, error.message);
        return null;
    }
};

/**
 * Can X be scanned for the tenant in scope?
 *
 * monitorService used to answer this with `!!process.env.RAPIDAPI_KEY`, which is
 * the wrong question once credentials are per tenant: it answers for the whole
 * process, so a tenant with no key of its own looked configured because some
 * other tenant's key was in the environment — and the scan then failed per
 * source instead of being skipped once.
 */
const isXConfigured = () => blugate.isConfigured('x');

module.exports = {
    rapidGet,
    isXConfigured,
    fetchUserTweets,
    fetchAllUserTweetsSince,
    fetchTweetRetweeters,
    searchUsers,
    searchTweets,
    fetchUserProfile,
    fetchTweetDetail,
    normalizeTweet,
    extractXUser
};
