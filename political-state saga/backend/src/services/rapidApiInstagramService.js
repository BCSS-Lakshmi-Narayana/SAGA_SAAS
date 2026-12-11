const blugate = require('./blugate');

/**
 * Instagram, routed through BluGate.
 *
 * THE PROVIDER CHANGED WITH THIS MIGRATION
 * ----------------------------------------
 * This service used to call instagram120 directly with a RapidAPI key held in
 * `RAPIDAPI_INSTAGRAM_KEY`. BluGate fronts ig-downloader instead, so two things
 * moved at once:
 *
 *  1. The paths lost their `/api/instagram` prefix here — the gateway's endpoint
 *     map adds it (`pathPrefix`), so a path written with it would be sent twice.
 *  2. The endpoint NAMES line up (/userInfo, /posts, /stories, /mediaByShortcode)
 *     but the response BODIES are the new provider's. The parsers below are the
 *     ones police already runs against ig-downloader, not the instagram120 ones
 *     that used to live here, which is why they read more fields per value.
 *
 * Every endpoint the gateway exposes takes its arguments in a POST body, so the
 * GET/POST distinction in the old call sites collapsed — see `rapidGet`.
 *
 * There is no key pool, no cooldown map and no key health here any more. The
 * credential belongs to the tenant, is held encrypted in its own database and is
 * resolved per request by the gateway client; an unconfigured tenant fails closed
 * rather than borrowing a shared env key.
 */

// ─── Request pacing ────────────────────────────────────────────────────────
// The gateway meters quota, but pacing still keeps one busy source from
// crowding out the rest of a monitor cycle. Process-wide, like the old gap.
let igLastRequestTime = 0;
const IG_MIN_REQUEST_GAP_MS = Number(process.env.RAPIDAPI_IG_MIN_GAP_MS) || 500;

// Normalize an Instagram location object (may live on the post root, in
// `location`, `location_info`, or `place.location`) into our Content schema shape.
const extractInstagramLocation = (post) => {
    if (!post || typeof post !== 'object') return null;
    const candidates = [
        post.location,
        post.location_info,
        post.place?.location,
        post.place
    ].filter((c) => c && typeof c === 'object');

    for (const loc of candidates) {
        const name = loc.name || loc.short_name || loc.title || null;
        if (!name) continue;
        const lat = typeof loc.lat === 'number'
            ? loc.lat
            : (typeof loc.latitude === 'number' ? loc.latitude : null);
        const lng = typeof loc.lng === 'number'
            ? loc.lng
            : (typeof loc.longitude === 'number' ? loc.longitude : null);
        return {
            name,
            address: loc.address || loc.street_address || null,
            city: loc.city || loc.city_name || null,
            country: loc.country || loc.country_name || null,
            lat,
            lng,
            place_id: loc.pk ? String(loc.pk) : (loc.id ? String(loc.id) : null),
            source: 'instagram_post'
        };
    }
    return null;
};

// ─── Core request ──────────────────────────────────────────────────────────
/**
 * One Instagram call through the gateway.
 *
 * Keeps the axios-shaped `{ data }` envelope the call sites below were written
 * against, so only the transport changed and not the eight public methods.
 */
const rapidPost = async (path, data, _retryCount = 0) => {
    const MAX_RETRIES = 2;
    try {
        const gap = Date.now() - igLastRequestTime;
        if (gap < IG_MIN_REQUEST_GAP_MS) {
            await new Promise((r) => setTimeout(r, IG_MIN_REQUEST_GAP_MS - gap));
        }
        igLastRequestTime = Date.now();

        return { data: await blugate.callByPath('instagram', path, data, { timeout: 30000 }), status: 200 };
    } catch (error) {
        // Not transient: no credential for this tenant, or a path the gateway
        // does not expose. Retrying either one just burns the cycle's time, and
        // the endpoint loops below need the failure to come back fast so they
        // can move to the next candidate.
        if (error.code === 'BLUGATE_NOT_CONFIGURED' || error.code === 'ENDPOINT_UNSUPPORTED') throw error;

        const status = error.status || error?.response?.status;
        if (status === 429 && _retryCount < MAX_RETRIES) {
            const waitMs = 2000 * (_retryCount + 1);
            console.warn(`[BluGate:Instagram] 429 on ${path} — backing off ${waitMs / 1000}s`);
            await new Promise((r) => setTimeout(r, waitMs));
            return rapidPost(path, data, _retryCount + 1);
        }
        throw error;
    }
};

// ig-downloader takes its arguments in the body on every endpoint, so a GET is
// expressed as the same POST. Kept as a separate name because call sites still
// distinguish the two and that distinction may return with another provider.
const rapidGet = async (path, params = {}, _retryCount = 0) => rapidPost(path, params, _retryCount);

// ─── Public API Methods ────────────────────────────────────────────────────

/**
 * Fetch latest posts for a given username.
 */
const fetchUserPosts = async (username, maxId = "") => {
    // One endpoint, not three. The old list's other two paths
    // (/user/posts, /media) are not in the gateway's map, so they could only
    // ever return ENDPOINT_UNSUPPORTED.
    const endpoints = [
        { method: 'POST', path: '/posts', data: { username, maxId } }
    ];

    for (const ep of endpoints) {
        try {
            const response = ep.method === 'POST'
                ? await rapidPost(ep.path, ep.data)
                : await rapidGet(ep.path, ep.data);

            if (response?.data) {
                return response.data;
            }
        } catch (error) {
            console.warn(`[Instagram] ⚠️ ${ep.path} failed for ${username}: ${error.message}`);
        }
    }

    console.error(`[Instagram] ❌ All endpoints failed for posts of ${username}`);
    return null;
};

/**
 * Fetch profile information for a given username.
 */
const fetchUserProfile = async (username) => {
    // /userInfo is the richer response; /profile is kept as a fallback because
    // the gateway occasionally returns an empty result for the first.
    const endpoints = [
        { method: 'POST', path: '/userInfo', data: { username } },
        { method: 'POST', path: '/profile', data: { username } }
    ];

    for (const ep of endpoints) {
        try {
            const response = ep.method === 'POST'
                ? await rapidPost(ep.path, ep.data)
                : await rapidGet(ep.path, ep.data);

            if (response?.data) {
                return response.data;
            }
        } catch (error) {
            console.warn(`[Instagram] ⚠️ ${ep.path} failed for ${username}: ${error.message}`);
        }
    }

    console.error(`[Instagram] ❌ All endpoints failed for profile of ${username}`);
    return null;
};

/**
 * Fetch profile information for a given Instagram user id.
 *
 * Providers disagree on what the id field is called, so the variants below are
 * the field NAMES tried against the two profile paths — five bodies, not the
 * sixteen the police saga tries. Under this provider a GET and a POST are the
 * same request, so the GET half of such a list would re-send each body a second
 * time and spend the tenant's quota twice for one answer.
 *
 * Called only by platformIdentityService, and only after a username lookup has
 * already failed, so the cost lands on handle renames rather than every scan.
 */
const fetchUserProfileById = async (userId) => {
    const cleanUserId = String(userId || '').trim();
    if (!cleanUserId) return null;

    const idFields = ['userId', 'user_id', 'id'];
    const endpoints = [
        ...idFields.map((f) => ({ path: '/userInfo', data: { [f]: cleanUserId } })),
        ...idFields.map((f) => ({ path: '/profile', data: { [f]: cleanUserId } }))
    ];

    for (const ep of endpoints) {
        try {
            const response = await rapidPost(ep.path, ep.data);
            if (!response?.data) continue;

            // Structural check, so an "unknown user" envelope is not mistaken
            // for a profile just because the call returned 200.
            const payload = response.data;
            const resultArr = payload.result || payload.results;
            const user = Array.isArray(resultArr)
                ? (resultArr[0]?.user || resultArr[0])
                : (payload.data || payload.user || payload);

            const maybeId = String(user?.pk || user?.pk_id || user?.id || '').trim();
            const maybeHandle = String(user?.username || '').trim();

            if (maybeId || maybeHandle) return payload;
        } catch (error) {
            // A missing credential will fail the same way on every variant.
            if (error.code === 'BLUGATE_NOT_CONFIGURED') throw error;
        }
    }

    return null;
};

/**
 * Fetch stories for a given username.
 * Stories are ephemeral (24h) so we need to poll regularly.
 *
 * NOTE — police disables this entirely. It stays live here because this saga's
 * monitor has a story-ingestion step that runs every cycle, and the gateway does
 * expose /stories and /highlights; turning it off would have removed a working
 * feature under cover of a transport change. If the provider returns nothing the
 * caller's existing empty handling covers it.
 */
const fetchUserStories = async (username) => {
    const endpoints = [
        { method: 'POST', path: '/stories', data: { username } },
        { method: 'POST', path: '/highlights', data: { username } }
    ];

    for (const ep of endpoints) {
        try {
            const response = ep.method === 'POST'
                ? await rapidPost(ep.path, ep.data)
                : await rapidGet(ep.path, ep.data);

            if (response?.data) {
                return response.data;
            }
        } catch (error) {
            console.warn(`[Instagram] ⚠️ ${ep.path} failed for ${username} stories: ${error.message}`);
        }
    }

    return null;
};

/**
 * Fetch detailed information for a specific Instagram post/reel.
 */
const fetchInstagramPostDetail = async (shortcode) => {
    const endpoints = [
        { method: 'POST', path: '/mediaByShortcode', data: { shortcode } },
        { method: 'POST', path: '/reels', data: { shortcode } }
    ];

    for (const ep of endpoints) {
        try {
            const response = ep.method === 'POST'
                ? await rapidPost(ep.path, ep.data)
                : await rapidGet(ep.path, ep.data);

            const data = response?.data?.data || response?.data;
            if (!data) continue;

            // Normalize one provider media item into { url, type }.
            // The old code passed `carousel_media` through raw, which gave the
            // alert viewer an array of provider objects with no `url` on them —
            // a multi-image post rendered blank.
            const normApiMedia = (item) => {
                if (!item) return null;
                const isVideo = item.media_type === 2 || Array.isArray(item.video_versions);
                const url = isVideo
                    ? (item.video_versions?.[0]?.url || item.image_versions2?.candidates?.[0]?.url)
                    : item.image_versions2?.candidates?.[0]?.url;
                return url ? { url, type: isVideo ? 'video' : 'photo' } : null;
            };

            let mediaArr = [];
            if (Array.isArray(data.carousel_media) && data.carousel_media.length) {
                mediaArr = data.carousel_media.map(normApiMedia).filter(Boolean);
            } else {
                const single = normApiMedia(data);
                if (single) mediaArr = [single];
            }

            return {
                id: data.id || shortcode,
                text: data.caption?.text || data.text || '',
                author: data.user?.full_name || data.owner?.full_name || 'Instagram User',
                author_handle: data.user?.username || data.owner?.username || 'instagram',
                author_avatar: data.user?.profile_pic_url || data.owner?.profile_pic_url || '',
                created_at: data.taken_at ? new Date(data.taken_at * 1000) : new Date(),
                media: mediaArr,
                location: extractInstagramLocation(data),
                metrics: {
                    likes: data.like_count || 0,
                    comments: data.comment_count || 0,
                    views: data.view_count || data.play_count || data.video_play_count || 0
                }
            };
        } catch (error) {
            console.warn(`[Instagram] ⚠️ Post detail ${ep.path} failed for ${shortcode}: ${error.message}`);
        }
    }

    return null;
};

/**
 * Infer a profile's canonical username from the links endpoint.
 * This helps when the profile endpoints are stale right after a rename.
 */
const inferUsernameFromProfileUrl = async (identifierOrUrl) => {
    const raw = String(identifierOrUrl || '').trim();
    if (!raw) return null;

    const profileUrl = /^https?:\/\//i.test(raw)
        ? raw
        : `https://www.instagram.com/${raw.replace(/^@/, '')}/`;

    try {
        const response = await rapidPost('/links', { url: profileUrl });

        const rows = Array.isArray(response?.data?.result)
            ? response.data.result
            : (Array.isArray(response?.data) ? response.data : []);

        if (!rows.length) return null;

        // Prefer an explicit username from the sourceUrl query param.
        for (const row of rows) {
            const sourceUrl = String(row?.meta?.sourceUrl || '').trim();
            if (!sourceUrl) continue;
            try {
                const u = new URL(sourceUrl);
                const username = String(u.searchParams.get('username') || '').trim().replace(/^@/, '').toLowerCase();
                if (username) return username;
            } catch {
                // ignore a malformed sourceUrl
            }
        }

        // Fallback: the most frequent meta.username value.
        const counts = new Map();
        for (const row of rows) {
            const name = String(row?.meta?.username || '').trim().replace(/^@/, '').toLowerCase();
            if (!name) continue;
            counts.set(name, (counts.get(name) || 0) + 1);
        }

        let best = null;
        let bestCount = 0;
        for (const [name, count] of counts.entries()) {
            if (count > bestCount) {
                best = name;
                bestCount = count;
            }
        }

        return best;
    } catch (error) {
        console.warn(`[Instagram] ⚠️ /links failed for ${profileUrl}: ${error.message}`);
        return null;
    }
};

/**
 * Search Instagram users by query.
 * The provider has no user search — only a direct profile lookup.
 */
const searchUsers = async (query) => {
    const cleanQuery = String(query || '').trim().replace(/^@/, '');
    if (!cleanQuery) return [];

    try {
        const profileData = await fetchUserProfile(cleanQuery);
        if (profileData) {
            // Response may nest user data under .data, .result[0].user, .user, or at top level
            const resultArr = profileData.result || profileData.results;
            const raw = Array.isArray(resultArr) ? (resultArr[0]?.user || resultArr[0]) : null;
            const user = raw || profileData.data || profileData.user || profileData;
            if (user.username || user.full_name) {
                console.log(`[Instagram] Found user profile: ${user.username}`);
                return [{
                    id: user.pk || user.pk_id || user.id || '',
                    name: user.full_name || user.username || cleanQuery,
                    screen_name: user.username || cleanQuery,
                    description: user.biography || user.bio_text || user.bio || '',
                    profile_image_url: user.profile_pic_url || user.profile_pic_url_hd || user.hd_profile_pic_url_info?.url || '',
                    followers_count: user.follower_count || user.edge_followed_by?.count || 0,
                    following_count: user.following_count || user.edge_follow?.count || 0,
                    posts_count: user.media_count || user.edge_owner_to_timeline_media?.count || 0,
                    verified: user.is_verified || false,
                    platform: 'instagram'
                }];
            }
        }
    } catch (err) {
        console.warn(`[Instagram] Profile lookup failed for '${cleanQuery}':`, err.message);
    }

    return [];
};

/**
 * Search Instagram posts by keyword.
 *
 * The provider has no keyword or hashtag search, so the only thing a query can
 * resolve to is a username. A phrase with spaces or invalid handle characters
 * cannot be one, and asking anyway spends a metered call to be told so.
 */
const searchPosts = async (query, limit = 20) => {
    const rawQuery = String(query || '').trim();
    // Strip the quotes the event monitor wraps around multi-word phrases.
    const unquoted = rawQuery.replace(/^"|"$/g, '').trim();
    const cleanQuery = unquoted.replace(/^#/, '');
    const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 50);
    if (!cleanQuery) return [];

    if (!/^[A-Za-z0-9._]{1,30}$/.test(cleanQuery)) {
        console.log(`[Instagram] Skipping unsupported keyword query "${rawQuery}" — no general search endpoint`);
        return [];
    }

    try {
        const rawPosts = await fetchUserPosts(cleanQuery);
        if (!rawPosts) return [];

        // Response nests posts under .result.edges or .items
        const edges = rawPosts.result?.edges || rawPosts.edges || rawPosts.items || (Array.isArray(rawPosts) ? rawPosts : []);
        if (!Array.isArray(edges) || edges.length === 0) return [];

        const normalized = edges.slice(0, safeLimit).map(p => {
            const node = p.node || p;
            return {
                id: node.id || node.pk || node.code || node.shortcode || '',
                text: node.caption?.text || node.edge_media_to_caption?.edges?.[0]?.node?.text || node.text || '',
                author: node.user?.full_name || node.owner?.full_name || cleanQuery,
                author_handle: node.user?.username || node.owner?.username || cleanQuery,
                author_avatar: node.user?.profile_pic_url || node.owner?.profile_pic_url || '',
                url: (node.shortcode || node.code)
                    ? `https://www.instagram.com/p/${node.shortcode || node.code}/`
                    : '',
                created_at: node.taken_at
                    ? new Date(node.taken_at * 1000).toISOString()
                    : (node.taken_at_timestamp ? new Date(node.taken_at_timestamp * 1000).toISOString() : new Date().toISOString()),
                media: node.image_versions2
                    ? [{ url: node.image_versions2.candidates?.[0]?.url, type: 'photo' }]
                    : (node.display_url ? [{ url: node.display_url, type: 'photo' }]
                    : (node.thumbnail_src ? [{ url: node.thumbnail_src, type: 'photo' }] : [])),
                metrics: {
                    likes: node.like_count || node.edge_liked_by?.count || node.edge_media_preview_like?.count || 0,
                    comments: node.comment_count || node.edge_media_to_comment?.count || 0,
                    views: node.view_count || node.play_count || node.video_view_count || 0
                },
                platform: 'instagram'
            };
        }).filter(p => p.id);

        if (normalized.length > 0) {
            console.log(`[Instagram] Found ${normalized.length} posts for user '${cleanQuery}'`);
        }
        return normalized;
    } catch (err) {
        console.warn(`[Instagram] Posts lookup failed for '${cleanQuery}':`, err.message);
    }

    return [];
};

/**
 * Whether Instagram is usable for the tenant in scope. ASYNC — it reads the
 * tenant's stored BluGate configuration.
 *
 * This replaces `getInstagramRapidApiKeys`, which answered the same question by
 * reading an env var and so gave every tenant the same answer. The authoritative
 * check is the gateway call itself, which fails closed; this only exists so the
 * monitor can skip a scan quietly and the manual-scan endpoints can say why.
 */
const isInstagramConfigured = async () => blugate.isConfigured('instagram');

module.exports = {
    fetchUserPosts,
    fetchUserStories,
    fetchUserProfile,
    fetchUserProfileById,
    inferUsernameFromProfileUrl,
    fetchInstagramPostDetail,
    searchUsers,
    searchPosts,
    isInstagramConfigured,
    extractInstagramLocation
};
