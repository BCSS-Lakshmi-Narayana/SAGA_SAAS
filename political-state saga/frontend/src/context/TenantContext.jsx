import React, { createContext, useContext, useState, useEffect } from 'react';
import { resolveMediaUrl, pageTenantSlug } from '../lib/api';

const TenantContext = createContext();

const getBackendUrl = () => {
  const env = (process.env.REACT_APP_BACKEND_URL || '').trim().replace(/\/+$/, '');
  if (env) {
    // Mixed-content guard: an https page cannot call an http:// backend. When the
    // build was made with REACT_APP_BACKEND_URL=http://localhost:8000 but is served
    // over https (production subdomain), fall back to a same-origin relative URL so
    // nginx proxies /api to the right tenant backend.
    if (typeof window !== 'undefined' && window.location.protocol === 'https:' && env.startsWith('http://')) {
      return '';
    }
    return env;
  }
  if (typeof window === 'undefined') return 'http://localhost:8000';
  const { hostname, port } = window.location;
  const isIP = /^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/.test(hostname);
  if (hostname === 'localhost' || hostname === '127.0.0.1') return 'http://localhost:8000';
  if (isIP || port === '3000') return `http://${hostname}:8000`;
  return ''; // relative — production behind nginx
};

const BACKEND_URL = getBackendUrl();

export const TenantProvider = ({ children }) => {
  const [tenant, setTenant] = useState(() => {
    try {
      const cached = localStorage.getItem('cachedTenantBranding');
      return cached ? JSON.parse(cached) : null;
    } catch (_) {
      return null;
    }
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Apply branding variables as soon as tenant state is available (from cache or server)
  useEffect(() => {
    if (!tenant) return;
    const branding = tenant.branding || {};
    applyCSSVariables(branding);
    // The tab shows exactly the Application Name set in Super Admin (or the
    // tenant name), and the tenant's own image: a dedicated favicon if one was
    // uploaded, else the same picture the login page shows (navbar logo, then
    // the map-page portrait). Relative /uploads paths resolve to the backend.
    const title = String(branding.app_name || tenant.name || '').trim();
    const icon = resolveMediaUrl(branding.favicon_url || branding.logo_url || branding.politician_photo_url || '');
    updateDocumentTitle(title);
    updateFavicon(icon);
    if (branding.primary_color) {
      const tc = document.querySelector("meta[name='theme-color']");
      if (tc) tc.setAttribute('content', branding.primary_color);
    }
    // index.html applies these before React loads on the next visit.
    try {
      localStorage.setItem('tenantHeadBranding', JSON.stringify({
        host: window.location.host, title, icon, color: branding.primary_color || '',
      }));
    } catch (_) { /* storage full or blocked: first paint stays generic */ }
  }, [tenant]);

  const fetchTenantConfig = async (isRefetch = false, allowSlugFallback = true) => {
    if (!isRefetch && !tenant) setLoading(true);
    try {
      const token = localStorage.getItem('token');
      const tenantSlug = localStorage.getItem('tenantSlug');

      // Use public endpoint if no token (login page), protected endpoint if authenticated
      const endpoint = token
        ? `${BACKEND_URL}/api/tenant/config`
        : `${BACKEND_URL}/api/tenant/public-config`;

      const headers = token
        ? { 'Authorization': `Bearer ${token}` }
        : {};

      // On localhost the slug header names the tenant; the backend rejects a
      // token whose tenant differs from it.
      if (tenantSlug) {
        headers['X-Tenant-Slug'] = tenantSlug;
      }

      const response = await fetch(endpoint, { headers });

      if (!response.ok) {
        // Stale tenant slug: the cached slug points to a tenant that no longer
        // exists (e.g. deleted from super admin). Clear it and retry once so the
        // backend resolves the DEFAULT_TENANT_SLUG instead of staying broken.
        // Never on a tenant subdomain: that would open a different tenant there.
        if (response.status === 403 && tenantSlug && allowSlugFallback && !pageTenantSlug()) {
          localStorage.removeItem('tenantSlug');
          localStorage.removeItem('cachedTenantBranding');
          return fetchTenantConfig(isRefetch, false);
        }
        throw new Error(`Failed to fetch tenant config: ${response.statusText}`);
      }

      const data = await response.json();
      setTenant(data);

      // Store tenant slug for API requests
      if (data.slug) {
        localStorage.setItem('tenantSlug', data.slug);
      }

      // Cache tenant branding for instant styling on reload
      localStorage.setItem('cachedTenantBranding', JSON.stringify(data));
    } catch (err) {
      console.error('Error fetching tenant config:', err);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // Fetch tenant config on mount
    fetchTenantConfig();

    // Refetch when token changes (login/logout) - custom event
    const handleTokenChange = () => {
      console.log('[TenantContext] Token changed event fired, clearing old data and refetching...');
      // Clear old tenant data immediately to prevent showing stale branding
      localStorage.removeItem('cachedTenantBranding');
      setTenant(null);
      setLoading(true);
      setError(null);
      // Now fetch fresh data
      fetchTenantConfig();
    };

    // Listen for custom token change event
    window.addEventListener('tokenChanged', handleTokenChange);

    // Also listen for storage changes (cross-tab)
    const handleStorageChange = (e) => {
      if (e.key === 'token') {
        console.log('[TenantContext] Storage token changed (cross-tab), refetching...');
        fetchTenantConfig();
      }
    };
    window.addEventListener('storage', handleStorageChange);

    return () => {
      window.removeEventListener('tokenChanged', handleTokenChange);
      window.removeEventListener('storage', handleStorageChange);
    };
  }, []);

  const applyCSSVariables = (branding) => {
    const root = document.documentElement;
    if (branding.primary_color) root.style.setProperty('--primary-color', branding.primary_color);
    if (branding.secondary_color) root.style.setProperty('--secondary-color', branding.secondary_color);
    if (branding.accent_color) root.style.setProperty('--accent-color', branding.accent_color);
    if (branding.logo_url) root.style.setProperty('--logo-url', `url(${branding.logo_url})`);
  };

  const updateDocumentTitle = (appName) => {
    if (appName) {
      document.title = appName;
      const meta = document.querySelector("meta[name='application-name']");
      if (meta) meta.setAttribute('content', appName);
      const apple = document.querySelector("meta[name='apple-mobile-web-app-title']");
      if (apple) apple.setAttribute('content', appName);
    }
  };

  const updateFavicon = (faviconUrl) => {
    if (!faviconUrl) return;
    for (const rel of ['icon', 'apple-touch-icon']) {
      let link = document.querySelector(`link[rel='${rel}']`);
      if (!link) {
        link = document.createElement('link');
        link.rel = rel;
        document.head.appendChild(link);
      }
      link.href = faviconUrl;
    }
  };

  const value = {
    tenant,
    loading,
    error,
    refetchConfig: () => fetchTenantConfig(true),
    // Convenience getters for political saga
    get politicianName() {
      return tenant?.political_config?.politician_name || 'Leader';
    },
    get partyName() {
      return tenant?.political_config?.party_name || 'Party';
    },
    get constituency() {
      return tenant?.political_config?.constituency || 'Constituency';
    },
    get state() {
      return tenant?.political_config?.state || 'State';
    },
    get locationKeywords() {
      return tenant?.political_config?.location_keywords || [];
    },
    get appName() {
      return tenant?.branding?.app_name || tenant?.name || 'Political Watch';
    },
    get slug() {
      return tenant?.slug || 'default';
    },
    get primaryColor() {
      return tenant?.branding?.primary_color || '#1E40AF';
    },
    get secondaryColor() {
      return tenant?.branding?.secondary_color || '#475569';
    },
    get accentColor() {
      return tenant?.branding?.accent_color || '#3B82F6';
    },
    get logoUrl() {
      return tenant?.branding?.logo_url || '';
    },
    get politicianPhotoUrl() {
      return tenant?.branding?.politician_photo_url || '';
    },
    get faviconUrl() {
      const b = tenant?.branding || {};
      return resolveMediaUrl(b.favicon_url || b.logo_url || b.politician_photo_url || '');
    },
    get locationConfig() {
      return tenant?.location_config || {};
    },
    get reportConfig() {
      return tenant?.report_config || {};
    },
    get featureFlags() {
      return tenant?.feature_flags || {};
    }
  };

  return (
    <TenantContext.Provider value={value}>
      {children}
    </TenantContext.Provider>
  );
};

export const useTenant = () => {
  const context = useContext(TenantContext);
  if (!context) {
    throw new Error('useTenant must be used within TenantProvider');
  }
  return context;
};
