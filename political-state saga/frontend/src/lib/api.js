import axios from 'axios';

const normalizeBaseUrl = (value) => String(value || '').trim().replace(/\/+$/, '');

const getDefaultBackendUrl = () => {
  const envBackendUrl = normalizeBaseUrl(process.env.REACT_APP_BACKEND_URL);
  if (envBackendUrl) {
    if (typeof window !== 'undefined' && window.location.protocol === 'https:' && envBackendUrl.startsWith('http://')) {
      // Avoid mixed content in browser (https page cannot call http API directly).
      return '';
    }
    return envBackendUrl;
  }

  if (typeof window === 'undefined') return 'http://localhost:8000';

  const { hostname, port } = window.location;
  const isIP = /^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/.test(hostname);

  // Handle local development (localhost or 127.0.0.1)
  if (hostname === 'localhost' || hostname === '127.0.0.1') {
    return 'http://localhost:8000';
  }

  // Accessing via a raw IP (LAN / IP-based testing) or the CRA dev port → backend
  // is on :8000 on the same host.
  if (isIP || port === '3000') {
    return `http://${hostname}:8000`;
  }

  // Production behind a domain + nginx reverse proxy → relative URL (same-origin).
  // Critical for multi-tenant subdomains: each subdomain calls its OWN /api, so the
  // Host header (and therefore the resolved tenant) is preserved.
  return '';
};

export const BACKEND_URL = getDefaultBackendUrl();
const API_URL = `${BACKEND_URL}/api`;

const api = axios.create({
  baseURL: API_URL,
  headers: {
    'ngrok-skip-browser-warning': 'true'
  }
});

// Request interceptor to add token and tenant info
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('token');
    if (token) {
      config.headers['Authorization'] = `Bearer ${token}`;
    }
    // Add tenant slug from localStorage if in dev/localhost
    const tenantSlug = localStorage.getItem('tenantSlug');
    if (tenantSlug) {
      config.headers['X-Tenant-Slug'] = tenantSlug;
    }
    // State‑party product: when a candidate is selected, scope GET reads to it by
    // attaching candidate_id (unless the caller already set one, or opted out via
    // config.skipCandidateScope). Backend read controllers honor it via withCandidate().
    const method = (config.method || 'get').toLowerCase();
    if (method === 'get' && !config.skipCandidateScope) {
      const candidateId = localStorage.getItem('selectedCandidateId');
      if (candidateId) {
        config.params = { ...(config.params || {}) };
        if (config.params.candidate_id === undefined) config.params.candidate_id = candidateId;
      }
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// Response interceptor to handle 401s and stale tenant slugs
api.interceptors.response.use(
  (response) => response,
  (error) => {
    const url = error?.config?.url || '';
    const isUploadRequest = url.includes('/uploads/cloudinary');
    const status = error.response?.status;

    // Stale tenant slug: the cached tenantSlug points to a tenant that no longer
    // exists (e.g. deleted from the super admin dashboard). The backend's
    // tenantMiddleware responds with 403 { error: 'Tenant not found' }. Because
    // the slug is attached to every request (including /auth/login), this would
    // otherwise block login forever. Clear it so the next request falls back to
    // the backend's DEFAULT_TENANT_SLUG and the user can authenticate fresh.
    if (status === 403 && error.response?.data?.error === 'Tenant not found') {
      localStorage.removeItem('tenantSlug');
    }

    if (status === 401 && !isUploadRequest) {
      // Token expired or invalid
      localStorage.removeItem('token');
      window.location.href = '/login';
    }
    return Promise.reject(error);
  }
);

export default api;

// ═══════════════════════════════════════════════════════════════
//          LOCATION EXTRACTION SERVICE
// ═══════════════════════════════════════════════════════════════
const getDefaultLocationServiceUrl = () => {
  const envLocationUrl = normalizeBaseUrl(process.env.REACT_APP_LOCATION_SERVICE_URL);
  if (envLocationUrl) {
    if (typeof window !== 'undefined' && window.location.protocol === 'https:' && envLocationUrl.startsWith('http://')) {
      // Route through Vercel rewrite to avoid mixed-content in production.
      return '/location-api';
    }
    return envLocationUrl;
  }

  if (typeof window === 'undefined') return 'http://localhost:5003';
  const { hostname } = window.location;
  if (hostname === 'localhost' || hostname === '127.0.0.1') return 'http://localhost:5003';
  return '/location-api';
};

const LOCATION_SERVICE_URL = getDefaultLocationServiceUrl();

/**
 * Extract location from a single text using the location model API.
 * @param {string} text - The post/tweet text
 * @returns {Promise<{location_found, city, keyword_matched, lat, lng, confidence}>}
 */
export async function extractLocation(text) {
  try {
    const res = await axios.post(`${BACKEND_URL}/api/location-extraction/extract-location`, { text });
    return res.data;
  } catch (err) {
    console.warn('[LocationService] extract-location failed:', err.message);
    return { location_found: false, city: null, keyword_matched: null, lat: null, lng: null, confidence: null };
  }
}

/**
 * Extract locations from multiple grievance items in batch.
 * Each item should have { id, text } and optionally { user_location, user_bio, hashtags }.
 * Uses the same 3-step cascade as TweetPulse India:
 *   Step 1: user_location → Step 2: text → Step 3: hashtags → user_bio
 * @param {Array<{id: string, text: string, user_location?: string, user_bio?: string, hashtags?: string}>} items
 * @returns {Promise<Object>} Map of id → location result
 */
export async function extractLocationsBatch(items) {
  if (!items || items.length === 0) return {};
  try {
    const res = await axios.post(`${BACKEND_URL}/api/location-extraction/extract-locations-batch`, { items });
    const results = res.data?.results || [];
    const map = {};
    for (const r of results) {
      map[r.id] = r;
    }
    return map;
  } catch (err) {
    console.warn('[LocationService] batch extract failed:', err.message);
    return {};
  }
}
//add
