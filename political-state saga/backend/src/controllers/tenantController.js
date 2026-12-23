const Tenant = require('../models/Tenant');
const { constituencyScopeFor } = require('../services/userScopeService');
const { normalizeConstituencyKey } = require('../services/mlaReferenceService');

/**
 * Narrow the geography this response advertises to the seats the requesting user
 * was assigned in Access Management.
 *
 * The frontend derives its whole geographic picture from location_config —
 * lib/tenantScope.getTenantScope feeds the maps, the constituency pickers, the
 * per-segment breakdowns and the dashboards. Trimming the config here is
 * therefore what makes a user's assignment visible everywhere at once, instead
 * of every screen having to re-implement the rule. The tenant's identity
 * (state, level, selected seat) is left intact — only the lists narrow.
 */
const scopeLocationConfig = async (req, locationConfig) => {
  const scope = await constituencyScopeFor(req);
  if (scope.unrestricted) return locationConfig;

  const inScope = (name) => scope.keys.has(normalizeConstituencyKey(name));
  const districtNames = new Set(scope.districts.map((d) => d.name.toUpperCase()));

  return {
    ...locationConfig,
    districts: (locationConfig.districts || []).filter((d) => districtNames.has(String(d).toUpperCase())),
    constituencies: (locationConfig.constituencies || []).filter(inScope),
    assembly_segments: (locationConfig.assembly_segments || []).filter((s) => s && inScope(s.name)),
    // Says so explicitly, because the client cannot tell a narrowed list from a
    // tenant's own full one. The maps need the difference: they clip their
    // polygons to this list, and doing that unconditionally would silently drop
    // any seat whose map-data spelling differs from the config's — shrinking an
    // unrestricted admin's map instead of scoping a sub-user's.
    scoped_to_user: true,
  };
};

const getTenantConfig = async (req, res) => {
  try {
    if (!req.tenantId) {
      return res.status(400).json({ message: 'No tenant ID found' });
    }

    // The two location-tagging blobs (per-AC village vocabulary, ~15k strings,
    // and the village→district map, ~15k keys) are ~0.5MB combined and are
    // server-side tagging inputs — no client code reads them. Excluding them
    // keeps assembly_segments[].name/.district (which ConstituencyMap does use)
    // while taking this query from ~6s to ~150ms and shrinking the app-load
    // payload by roughly half a megabyte.
    const tenant = await Tenant.findOne(
      { id: req.tenantId },
      { 'location_config.assembly_segments.villages': 0, 'location_config.city_to_district_map': 0 },
    ).lean();
    if (!tenant) {
      return res.status(404).json({ message: 'Tenant not found' });
    }

    // Unauthenticated (login / forgot / reset pages): identity and branding only.
    // The AI context, keywords, location vocabulary and feature flags are not
    // for anyone who can reach the login page.
    if (!req.user) {
      const pc = tenant.political_config || {};
      const sc = tenant.state_config || {};
      return res.json({
        id: tenant.id,
        slug: tenant.slug,
        name: tenant.name || 'Your App',
        type: tenant.type,
        branding: tenant.branding || {},
        political_config: {
          politician_name: pc.politician_name, party_name: pc.party_name,
          constituency: pc.constituency, state: pc.state,
        },
        state_config: { party_name: sc.party_name, state: sc.state },
        public: true,
      });
    }

    res.json({
      id: tenant.id,
      slug: tenant.slug,
      name: tenant.name || 'Your App',
      type: tenant.type,
      branding: tenant.branding || {},
      political_config: tenant.political_config || {},
      police_config: tenant.police_config || {},
      state_config: tenant.state_config || {},
      location_config: await scopeLocationConfig(req, tenant.location_config || {}),
      report_config: tenant.report_config || {},
      feature_flags: tenant.feature_flags || {}
    });
  } catch (error) {
    console.error('[getTenantConfig] ERROR:', error.message);
    res.status(500).json({ message: error.message });
  }
};

// NOTE: Tenant-facing branding customization was removed — branding is now
// configured centrally from the Super Admin. getTenantConfig remains so the app
// can still DISPLAY the configured branding (logo, app name, colors, etc.).

module.exports = { getTenantConfig };
