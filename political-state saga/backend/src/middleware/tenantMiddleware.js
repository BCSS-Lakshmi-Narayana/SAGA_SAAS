const { findTenantBySlug, findTenantByDomain } = require('../services/tenantLookupService');

// Resolve the tenant slug from the request host.
//  - Real subdomain (e.g. "acme.politicalsaga.com" -> "acme") always wins.
//  - When there is NO usable subdomain — localhost, a bare IP (IP-based testing),
//    the apex domain, or "www" — fall back to the X-Tenant-Slug header or the
//    DEFAULT_TENANT_SLUG env var. This fallback only fires without a subdomain, so
//    production subdomain requests can never be spoofed via the header.
const hostOf = (req) => (req.headers.host || '').split(':')[0].toLowerCase(); // strip port

const resolveSlugFromHost = (req) => {
  const host = hostOf(req);
  const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  const labels = host.split('.');
  const hasSubdomain = !isIp && labels.length >= 3 && labels[0] !== 'www';
  if (hasSubdomain) return labels[0];
  return req.headers['x-tenant-slug'] || process.env.DEFAULT_TENANT_SLUG || null;
};

// A subdomain label of a hostname ("acme.blurasaga.com", "acme.localhost"), or null.
const subdomainOf = (hostname) => {
  const h = String(hostname || '').toLowerCase();
  if (!h || /^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return null;
  const labels = h.split('.');
  const isLocal = labels[labels.length - 1] === 'localhost';
  if (labels.length < (isLocal ? 2 : 3) || labels[0] === 'www') return null;
  return labels[0];
};

// When the API is called on a bare host (dev :3002 → localhost:8002, or an IP),
// the request host carries no tenant, but the page that made the call does: a
// browser on "acme.localhost:3002" sends Origin "http://acme.localhost:3002".
// That subdomain names the tenant, so a subdomain always opens its own tenant.
// Never consulted when the request host has a subdomain of its own.
const originSlug = (req) => {
  try { return req.headers.origin ? subdomainOf(new URL(req.headers.origin).hostname) : null; } catch (_) { return null; }
};

const tenantMiddleware = async (req, res, next) => {
  try {
    // An explicit domain on the tenant record wins over every convention below.
    // It is the only rule that can name a host the subdomain scheme cannot
    // express — a vanity domain, or plain "localhost" so a developer can switch
    // which tenant local requests land on by editing one column.
    const host = hostOf(req);
    const fromOrigin = subdomainOf(host) ? null : originSlug(req);
    let tenant = host && !fromOrigin ? await findTenantByDomain(host) : null;

    if (!tenant) {
      const slug = fromOrigin || resolveSlugFromHost(req);

      if (!slug) {
        console.log('[tenantMiddleware] No tenant slug resolved from host:', req.headers.host);
        return res.status(400).json({ error: 'Unable to resolve tenant' });
      }

      // Slim + cached: this runs on every request and only needs the tenant's
      // identity, so it must not pull the ~0.5MB location_config blob.
      // See services/tenantLookupService.
      tenant = await findTenantBySlug(slug);

      if (!tenant) {
        console.log('[tenantMiddleware] Tenant not found for slug:', slug, '(host:', req.headers.host + ')');
        return res.status(403).json({ error: 'Tenant not found' });
      }
    }

    // Set tenantId on request (use UUID id, not slug)
    req.tenantId = tenant.id;
    req.tenantSlug = tenant.slug;
    req.tenant = tenant;

    next();
  } catch (error) {
    console.error('[tenantMiddleware] Error:', error.message);
    res.status(500).json({ error: 'Tenant resolution failed' });
  }
};

module.exports = tenantMiddleware;
