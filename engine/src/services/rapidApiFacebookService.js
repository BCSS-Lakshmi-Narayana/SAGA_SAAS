const axios = require('axios');

const FACEBOOK_DEFAULT_HOST = 'facebook-scraper3.p.rapidapi.com';

// Simple in-memory throttling + key rotation to handle RapidAPI 429s gracefully.
const fbState = {
    keys: null,
    keyIndex: 0,
    cooldownUntilByKey: new Map(),
    lastCooldownLogAt: 0,
    // Cache page_id resolution so we don't repeatedly call /search/pages for the same URL/slug
    pageIdCache: new Map()
};

const isNumericId = (value) => /^\d+$/.test(String(value || '').trim());

const isProbablyFacebookUrl = (value) => {
    const v = String(value || '').trim();
    if (!v) return false;
    return /^https?:\/\//i.test(v) || /facebook\.com\//i.test(v) || /fb\.me\//i.test(v) || /m\.facebook\.com\//i.test(v);
};

const extractFacebookEntityToken = (value) => {
    const input = String(value || '').trim();
    if (!input) return null;

    // Clean malformed characters (trailing #, ?, etc.)
    const cleaned = input.replace(/[#?&]+$/, '').trim();
    if (!cleaned) return null;

    // If it's numeric already, treat it as a token/id.
    if (isNumericId(cleaned)) return cleaned;

    // Try parse as URL.
    if (isProbablyFacebookUrl(cleaned)) {
        try {
            const url = new URL(cleaned.startsWith('http') ? cleaned : `https://${cleaned}`);
            const pathname = url.pathname || '';

            // profile.php?id=123
            if (/profile\.php/i.test(pathname)) {
                const id = url.searchParams.get('id');
                if (id) return id;
            }

            // /pages/<name>/<id>
            const pagesMatch = pathname.match(/^\/pages\/(?:[^\/]+)\/([^\/]+)/i);
            if (pagesMatch?.[1]) return pagesMatch[1];

            // /<slug>
            const first = pathname.split('/').filter(Boolean)[0];
            if (first) return first.replace(/[#?&]+$/, '');
        } catch {
            // Fall through
        }
    }

    // Otherwise treat as slug — clean trailing junk
    return cleaned.replace(/[#?&]+$/, '');
};

const normalizeFacebookUrlForMatch = (value) => {
    const input = String(value || '').trim();
    if (!input) return '';
    try {
        const url = new URL(input.startsWith('http') ? input : `https://${input}`);
        const host = url.hostname.replace(/^m\./i, '').replace(/^www\./i, 'www.');
        const path = (url.pathname || '').replace(/\/+$/, '');
        // Keep scheme+host+path only (ignore query/hash) so we can match canonical URLs.
        return `https://${host}${path}`.toLowerCase();
    } catch {
        return input.replace(/\/+$/, '').toLowerCase();
    }
};

const getCachedResolvedPageId = (cacheKey) => {
    const v = fbState.pageIdCache.get(cacheKey);
    if (!v) return null;
    if (Date.now() > v.expiresAt) {
        fbState.pageIdCache.delete(cacheKey);
        return null;
    }
    return v.id;
};

const setCachedResolvedPageId = (cacheKey, id) => {
    if (!cacheKey || !id) return;
    // 6 hours TTL
    fbState.pageIdCache.set(cacheKey, { id, expiresAt: Date.now() + 6 * 60 * 60 * 1000 });
};

const getFacebookRapidApiHost = () => {
    return process.env.RAPIDAPI_FACEBOOK_HOST || FACEBOOK_DEFAULT_HOST;
};

const parseFacebookRapidApiKeys = () => {
    // Priority:
    // 1) RAPIDAPI_FACEBOOK_KEYS (comma-separated)
    // 2) RAPIDAPI_FACEBOOK_KEY (may also be comma-separated)
    // 3) RAPIDAPI_KEY (legacy/shared)
    const multi = (process.env.RAPIDAPI_FACEBOOK_KEYS || '').split(',').map(s => s.trim()).filter(Boolean);
    if (multi.length > 0) return multi;
    const single = (process.env.RAPIDAPI_FACEBOOK_KEY || '').split(',').map(s => s.trim()).filter(Boolean);
    if (single.length > 0) return single;
    if (process.env.RAPIDAPI_KEY) return [process.env.RAPIDAPI_KEY.trim()];
    return [];
};

const getCooldownSeconds = () => {
    const v = Number(process.env.RAPIDAPI_FACEBOOK_COOLDOWN_SECONDS);
    return Number.isFinite(v) && v > 0 ? v : 90;
};

const pickUsableKey = async () => {
    if (!fbState.keys) fbState.keys = parseFacebookRapidApiKeys();
    if (!fbState.keys || fbState.keys.length === 0) {
        throw new Error('Facebook RapidAPI key is not configured (set RAPIDAPI_FACEBOOK_KEY or RAPIDAPI_FACEBOOK_KEYS, or RAPIDAPI_KEY)');
    }

    const now = Date.now();
    const n = fbState.keys.length;

    for (let i = 0; i < n; i++) {
        const idx = (fbState.keyIndex + i) % n;
        const key = fbState.keys[idx];
        const until = fbState.cooldownUntilByKey.get(key) || 0;
        if (now >= until) {
            fbState.keyIndex = idx;
            return key;
        }
    }

    // All keys are cooling down — wait for the shortest cooldown instead of skipping
    const nextReady = Math.min(...fbState.keys.map(k => fbState.cooldownUntilByKey.get(k) || 0));
    const waitMs = Math.max(1000, nextReady - now);
    const secondsLeft = Math.ceil(waitMs / 1000);

    console.warn(`[Facebook] ⏸️ All keys cooling down — waiting ${secondsLeft}s for key recovery`);
    await new Promise(r => setTimeout(r, waitMs));

    // After waiting, pick the now-available key
    for (let i = 0; i < n; i++) {
        const idx = (fbState.keyIndex + i) % n;
        const key = fbState.keys[idx];
        const until = fbState.cooldownUntilByKey.get(key) || 0;
        if (Date.now() >= until) {
            fbState.keyIndex = idx;
            return key;
        }
    }

    // Still no key available (shouldn't happen) — throw as last resort
    const err = new Error('Facebook RapidAPI in cooldown (429)');
    err.code = 'FB_RAPIDAPI_COOLDOWN';
    err.retryAfterSeconds = 1;
    throw err;
};

const markKeyRateLimited = (key, retryAfterSeconds) => {
    const seconds = Math.max(1, Number(retryAfterSeconds) || getCooldownSeconds());
    fbState.cooldownUntilByKey.set(key, Date.now() + seconds * 1000);

    // Rotate to next key for the next attempt.
    if (fbState.keys && fbState.keys.length > 1) {
        fbState.keyIndex = (fbState.keyIndex + 1) % fbState.keys.length;
    }

    console.warn(`[Facebook] RapidAPI 429. Cooling down key for ${seconds}s.`);
};

const rapidGet = async (path, params, _attempt = 0, customApiKey = null) => {
    const key = customApiKey || await pickUsableKey();
    const host = getFacebookRapidApiHost();
    try {
        return await axios.get(`https://${host}${path}`, {
            params,
            headers: {
                'x-rapidapi-key': key,
                'x-rapidapi-host': host
            },
            timeout: 20000
        });
    } catch (error) {
        const status = error?.response?.status;
        const msg = String(error?.response?.data?.message || '').toLowerCase();

        if (status === 429) {
            const ra = error?.response?.headers?.['retry-after'];
            if (!customApiKey) {
                markKeyRateLimited(key, ra);
            }
            // Retry with next key (pickUsableKey will wait if all are cooling)
            if (_attempt < 3 && !customApiKey) {
                console.warn(`[Facebook] 429 on ${path} — rotating key and retrying (attempt ${_attempt + 1}/3)`);
                return rapidGet(path, params, _attempt + 1, customApiKey);
            }
        }

        // 403 "not subscribed" — permanently skip this key and retry with next
        if (status === 403 && msg.includes('not subscribed') && _attempt < 3 && !customApiKey) {
            console.warn(`[Facebook] Key ${key.substring(0, 8)}... not subscribed. Trying next key.`);
            markKeyRateLimited(key, 86400); // cooldown for 24h
            return rapidGet(path, params, _attempt + 1, customApiKey);
        }

        throw error;
    }
};

// NOTE: headers are now handled in rapidGet(), so we can rotate keys and cooldown on 429.

const resolveUsablePageId = async (pageIdOrUrl, options = {}) => {
    const input = String(pageIdOrUrl || '').trim();
    if (!input) return null;
    if (isNumericId(input)) return input;

    const cacheKey = `resolve:${input}`;
    const cached = getCachedResolvedPageId(cacheKey);
    if (cached) return cached;

    const token = extractFacebookEntityToken(input);
    if (!token) {
        console.warn(`[Facebook] resolveUsablePageId: Could not extract token from "${input}"`);
        return null;
    }

    // If token itself is numeric, return it.
    if (isNumericId(token)) {
        setCachedResolvedPageId(cacheKey, token);
        return token;
    }

    // Search by slug/token and pick the first match that has an id.
    const results = await searchPages(token, options);
    let best = null;
    if (isProbablyFacebookUrl(input)) {
        const wanted = normalizeFacebookUrlForMatch(input);
        best = (results || []).find((r) => r?.url && normalizeFacebookUrlForMatch(r.url) === wanted);
    }
    best = best || (results || []).find((r) => r?.id) || (results || [])[0];
    const id = best?.id;
    if (id) {
        setCachedResolvedPageId(cacheKey, id);
    } else {
        console.warn(`[Facebook] resolveUsablePageId: Search for "${token}" returned no usable page ID (${(results || []).length} results)`);
        // Cache the failure for a shorter time (30min) so we don't keep searching
        fbState.pageIdCache.set(cacheKey, { id: null, expiresAt: Date.now() + 30 * 60 * 1000 });
    }
    return id || null;
};

const fetchPageDetails = async (pageIdOrUrl, options = {}) => {
    try {
        // The current RapidAPI provider we use exposes /search/pages and /page/posts.
        // It does NOT expose /page/info, so we resolve basic page details via search.
        const input = String(pageIdOrUrl || '').trim();
        if (!input) return null;

        const token = extractFacebookEntityToken(input);
        if (!token) return null;

        const results = await searchPages(token, options);
        let best = null;
        if (isProbablyFacebookUrl(input)) {
            const wanted = normalizeFacebookUrlForMatch(input);
            best = (results || []).find((r) => r?.url && normalizeFacebookUrlForMatch(r.url) === wanted);
        }
        best = best || (results || []).find((r) => r?.id) || (results || [])[0];
        if (!best) {
            // Preserve the original numeric id if provider cannot resolve metadata.
            if (isNumericId(input)) {
                return { id: input, name: null, image: null, url: null, is_verified: null };
            }
            return null;
        }

        return {
            name: best.name || null,
            id: best.id || null,
            image: best.profile_image_url || null,
            url: best.url || null,
            is_verified: best.verified ?? null,
            about: best.description || null,
            followers: best.followers_count || 0,
            likes: best.likes_count || 0
        };
    } catch (error) {
        if (options?.throwOnCooldown && (error?.code === 'FB_RAPIDAPI_COOLDOWN' || error?.response?.status === 429)) {
            throw error;
        }
        if (error?.code === 'FB_RAPIDAPI_COOLDOWN') return null;
        console.error(`[Facebook] Error fetching page details for ${pageIdOrUrl}:`, error.message);
        return null;
    }
};

const fetchPagePosts = async (pageIdOrUrl, limit = 10, pageName = null, options = {}) => {
    try {
        const input = String(pageIdOrUrl || '').trim();

        const fetchRaw = async (params) => {
            // Provider requires `page_id` (numeric Facebook ID). `page_url` is not supported.
            const response = await rapidGet('/page/posts', { ...params, depth: 1, limit }, 0, options.customApiKey);
            return response.data?.results || response.data?.posts || [];
        };

        // Always attempt with a numeric page_id.
        // - If input is numeric: use directly.
        // - Else: resolve via /search/pages -> facebook_id.
        const resolvedId = isNumericId(input) ? input : await resolveUsablePageId(input, options);
        if (!resolvedId) {
            console.warn(`[Facebook] fetchPagePosts: Could not resolve page ID for "${input}" — returning empty`);
            return [];
        }

        const rawPosts = await fetchRaw({ page_id: resolvedId });

        const safeRawPosts = Array.isArray(rawPosts) ? rawPosts : [];

        // Map to standard format
        return safeRawPosts.slice(0, limit).map(post => ({
            id: post.post_id || post.id,
            text: post.text || post.message || post.caption || '',
            url: post.url || post.post_url,
            created_at: (() => {
                const dateValue = post.time || post.timestamp || post.created_time;
                if (!dateValue) return null;
                if (typeof dateValue === 'number') {
                    // Provider returns unix seconds
                    const ms = dateValue < 1e12 ? dateValue * 1000 : dateValue;
                    const d = new Date(ms);
                    return isNaN(d) ? null : d;
                }
                const d = new Date(dateValue);
                return isNaN(d) ? null : d;
            })(),
            author_id: post.author?.id || post.owner_id || post.user_id || post.from?.id || resolvedId,
            // Provider returns an `author` object
            author_name: post.author?.name || post.owner_name || post.author_name || post.page_name || post.name || post.from?.name || post.user?.name || pageName || pageIdOrUrl,
            type: post.type || 'post',
            media: (() => {
                const m = [];
                if (post.album_preview && Array.isArray(post.album_preview)) {
                    m.push(...post.album_preview.map(a => a?.url || a).filter(Boolean));
                }
                if (Array.isArray(post.images) && post.images.length > 0) {
                    m.push(...post.images);
                }
                if (post.full_picture) m.push(post.full_picture);
                if (post.picture) m.push(post.picture);
                if (post.image) m.push(post.image);
                if (post.video) m.push(post.video);
                if (post.video_thumbnail) m.push(post.video_thumbnail);
                if (post.source) m.push(post.source);
                // Deduplicate
                return [...new Set(m.filter(Boolean))];
            })(),
            engagement: {
                likes: post.likes || post.reactions?.likes || post.reactions_count || post.reaction_count || 0,
                comments: post.comments || post.comments_count || post.comment_count || 0,
                shares: post.shares || post.shares_count || post.share_count || post.reshare_count || 0,
                views: post.views || post.view_count || 0
            }
        }));

    } catch (error) {
        if (options?.throwOnCooldown && (error?.code === 'FB_RAPIDAPI_COOLDOWN' || error?.response?.status === 429)) {
            throw error;
        }
        if (error?.code === 'FB_RAPIDAPI_COOLDOWN') return null;
        console.error(`[Facebook] Error fetching posts for ${pageIdOrUrl}:`, error.message);
        return null;
    }
};

const fetchPostComments = async (postId, limit = 20, options = {}) => {
    try {
        const response = await rapidGet('/post/comments', { post_id: postId });

        const rawComments = response.data?.results || response.data?.comments || [];
        
        return rawComments.slice(0, limit).map(comment => ({
            id: comment.comment_id || comment.id,
            text: comment.text || comment.message || '',
            author_id: comment.owner_id || comment.author_id,
            author_name: comment.owner_name || comment.author_name || 'Unknown',
            author_image: comment.owner_pic || comment.author_pic,
            created_at: (() => {
                const dateValue = comment.time || comment.timestamp || comment.created_time;
                if (!dateValue) return null;
                if (typeof dateValue === 'number') {
                    const ms = dateValue < 1e12 ? dateValue * 1000 : dateValue;
                    const d = new Date(ms);
                    return isNaN(d) ? null : d;
                }
                const d = new Date(dateValue);
                return isNaN(d) ? null : d;
            })(),
            likes: comment.likes || 0,
            replies_count: comment.replies || 0
        }));

    } catch (error) {
        if (options?.throwOnCooldown && (error?.code === 'FB_RAPIDAPI_COOLDOWN' || error?.response?.status === 429)) {
            throw error;
        }
        if (error.response?.status === 404) return [];
        if (error?.code === 'FB_RAPIDAPI_COOLDOWN') return [];
        console.error(`[Facebook] Error fetching comments for ${postId}:`, error.message);
        return [];
    }
};

// Search for Facebook pages
const searchPages = async (query, options = {}) => {
    try {
        const response = await rapidGet('/search/pages', { query, limit: 20 }, 0, options.customApiKey);

        const rawResults = response.data?.results || response.data?.pages || response.data || [];
        
        const pages = rawResults.map(page => ({
            // Provider returns `facebook_id` + `profile_url` + `image` object
            id: page.facebook_id || page.page_id || page.id,
            name: page.name || page.title || 'Unknown Page',
            screen_name: page.username || page.screen_name || page.facebook_id || page.page_id || page.id,
            description: page.about || page.description || '',
            profile_image_url: page.image?.uri || page.image || page.profile_pic || page.picture || '',
            followers_count: page.followers_count || page.followers || 0,
            likes_count: page.likes_count || page.likes || 0,
            verified: page.is_verified || false,
            url: page.profile_url || page.url || `https://facebook.com/${page.facebook_id || page.page_id || page.id}`,
            platform: 'facebook'
        }));

        // Enrich with follower counts from /page/details (search endpoint doesn't return them)
        // Sequential to avoid 429 rate limits
        for (const page of pages.slice(0, 10)) {
            try {
                const detailRes = await rapidGet('/page/details', { url: page.url });
                const d = detailRes.data?.results || detailRes.data || {};
                if (d.followers) page.followers_count = d.followers;
                if (d.likes) page.likes_count = d.likes;
                if (d.intro && !page.description) page.description = d.intro;
            } catch (_) { /* keep existing 0 */ }
        }

        return pages;

    } catch (error) {
        if (options?.throwOnCooldown && (error?.code === 'FB_RAPIDAPI_COOLDOWN' || error?.response?.status === 429)) {
            throw error;
        }
        if (error?.code === 'FB_RAPIDAPI_COOLDOWN') return [];
        console.error(`[Facebook] Error searching pages:`, error.message);
        return [];
    }
};

// Normalize a raw Facebook post into standard format
const normalizeRawPost = (post) => {
    // Safe date parsing — API returns `timestamp` as Unix seconds
    let createdAt = null;
    try {
        const dateValue = post.timestamp || post.time || post.created_time;
        if (dateValue) {
            const parsedDate = typeof dateValue === 'number'
                ? new Date(dateValue < 1e12 ? dateValue * 1000 : dateValue)
                : new Date(dateValue);
            if (!isNaN(parsedDate)) {
                createdAt = parsedDate;
            }
        }
    } catch (e) {
        // Invalid date, skip
    }

    // Extract media URLs
    const media = [];
    if (post.album_preview && Array.isArray(post.album_preview)) {
        media.push(...post.album_preview.map(a => a?.url || a).filter(Boolean));
    }
    if (Array.isArray(post.images) && post.images.length > 0) {
        media.push(...post.images);
    }
    if (post.full_picture) media.push(post.full_picture);
    if (post.picture) media.push(post.picture);
    if (post.image) media.push(post.image);
    if (post.video) media.push(post.video);
    if (post.video_thumbnail) media.push(post.video_thumbnail);
    if (post.source) media.push(post.source);
    // Deduplicate
    const seen = new Set();
    const dedupedMedia = media.filter(u => { if (!u || seen.has(u)) return false; seen.add(u); return true; });

    // Author is an object: { id, name, url, profile_picture_url }
    const authorObj = (typeof post.author === 'object' && post.author) ? post.author : null;
    const authorName =
        authorObj?.name ||
        post.author_title ||
        post.owner_name ||
        post.author_name ||
        post.page_name ||
        (typeof post.author === 'string' ? post.author : null) ||
        'Facebook User';

    const authorHandle = authorObj?.id || post.owner_id || post.page_id || post.user_id || authorName;
    const authorAvatar = authorObj?.profile_picture_url || post.owner_pic || post.author_pic || '';
    const authorUrl = authorObj?.url || '';

    return {
        id: post.post_id || post.id,
        text: post.message || post.text || post.caption || '',
        created_at: createdAt,
        media: dedupedMedia,
        author: authorName,
        author_handle: authorHandle,
        author_avatar: authorAvatar,
        author_url: authorUrl,
        url: post.url || post.post_url || `https://facebook.com/${post.post_id || post.id}`,
        metrics: {
            likes: post.reactions_count || post.reaction_count || post.likes || 0,
            comments: post.comments_count || post.comment_count || post.comments || 0,
            shares: post.reshare_count || post.shares_count || post.shares || 0,
            views: post.views || post.view_count || 0
        },
        platform: 'facebook'
    };
};

// Search for Facebook posts — parallel recent + country requests, merge & deduplicate
const searchPosts = async (query, limit = 50, options = {}) => {
    try {
        const country = process.env.RAPIDAPI_FACEBOOK_COUNTRY || 'IN';

        // Three parallel requests for maximum coverage:
        // 1) recent_posts=1 — freshest results
        // 2) country-filtered — region-relevant results
        // 3) recent_posts=1 + country — combined filter
        const [recentRes, countryRes, comboRes] = await Promise.allSettled([
            rapidGet('/search/posts', { query, limit: 50, recent_posts: 1 }),
            rapidGet('/search/posts', { query, limit: 50, country }),
            rapidGet('/search/posts', { query, limit: 50, recent_posts: 1, country })
        ]);

        const extract = (res) => res.status === 'fulfilled'
            ? (res.value?.data?.results || res.value?.data?.posts || [])
            : [];

        // Merge all results, deduplicate by post_id
        const seen = new Set();
        const allRaw = [];
        for (const post of [...extract(comboRes), ...extract(countryRes), ...extract(recentRes)]) {
            const pid = post.post_id || post.id;
            if (!pid || seen.has(pid)) continue;
            seen.add(pid);
            if (!(post.message || post.text || '').trim()) continue;
            allRaw.push(post);
        }

        return allRaw.map(normalizeRawPost).sort((a, b) => {
            const timeA = a.created_at ? a.created_at.getTime() : 0;
            const timeB = b.created_at ? b.created_at.getTime() : 0;
            return timeB - timeA; // newest first
        }).slice(0, limit);

    } catch (error) {
        if (options?.throwOnCooldown && (error?.code === 'FB_RAPIDAPI_COOLDOWN' || error?.response?.status === 429)) {
            throw error;
        }
        if (error?.code === 'FB_RAPIDAPI_COOLDOWN') return [];
        console.error(`[Facebook] Error searching posts:`, error.message);
        return [];
    }
};

module.exports = {
    fetchPageDetails,
    fetchPagePosts,
    fetchPostComments,
    searchPages,
    searchPosts
};
