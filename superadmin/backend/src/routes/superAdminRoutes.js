const express = require('express');
const router = express.Router();
const superAdminController = require('../controllers/superAdminController');
const { protect, authorize } = require('../middleware/authMiddleware');

// Public routes
const { rateLimit } = require('../middleware/rateLimit');
const loginLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 20,
  keyFn: (req) => String((req.body && req.body.email) || '').toLowerCase(),
  message: 'Too many login attempts. Please wait 15 minutes and try again.' });
router.post('/auth/login', loginLimit, superAdminController.loginSuperAdmin);
router.get('/health', superAdminController.getSystemHealth);

// Protected routes - require authentication
router.use(protect);

// From here on the super admin IS signed in, so a 401 can only be one a saga backend gave us (it
// answers 401 for a missing logo file, for example). The browser signs out on any 401, so that
// answer must not reach it as one.
router.use((req, res, next) => {
  const status = res.status.bind(res);
  res.status = (code) => status(code === 401 ? 502 : code);
  next();
});

// Tenant management
const canManage = authorize('manage_political_tenants', 'manage_police_tenants', 'manage_state_tenants');

// Map reference (India geographic library, proxied to the owning product's backend
// per ?product=state|political) — for the onboarding / config map picker
router.get('/map-reference/states', superAdminController.getMapStates);
router.get('/map-reference/states/:slug', superAdminController.getMapState);
router.get('/map-reference/states/:slug/geojson', superAdminController.getMapStateGeojson);
router.get('/map-reference/states/:slug/resolve', superAdminController.resolveMapConstituency);

// States + districts reference list (own DB) — onboarding State/District pickers
router.get('/states-districts', superAdminController.getStatesDistricts);

// Global SMTP Configuration
// Global SMTP carries every tenant's password-reset mail: tenant managers only.
router.get('/settings/smtp', canManage, superAdminController.getSmtpConfig);
router.post('/settings/smtp', canManage, superAdminController.saveSmtpConfig);
router.post('/settings/smtp/test', canManage, superAdminController.testSmtpConnection);

router.get('/tenants', canManage, superAdminController.getAllTenants);
router.post('/tenants', canManage, superAdminController.createTenant);
router.get('/tenants/:tenantId/:type', canManage, superAdminController.getTenantDetail);
router.get('/tenants/:tenantId/:type/stats', canManage, superAdminController.getTenantStats);
router.get('/tenants/:tenantId/:type/activity', canManage, superAdminController.getTenantActivity);
router.put('/tenants/:tenantId/:type', canManage, superAdminController.updateTenant);
router.put('/tenants/:tenantId/:type/account', canManage, superAdminController.updateTenantPrimaryAccount);
router.put('/tenants/:tenantId/:type/location', canManage, superAdminController.updateTenantLocation);
// Mandals/taluks + free-form AC keywords (the operator-entered half of the
// constituency master). Political AND state tenants, unlike /location above.
router.get('/tenants/:tenantId/:type/segment-vocabulary', canManage, superAdminController.listSegmentVocabulary);
router.put('/tenants/:tenantId/:type/segment-vocabulary', canManage, superAdminController.updateSegmentVocabulary);
router.get('/tenants/:tenantId/:type/default-prompts', superAdminController.getTenantDefaultPrompts);
router.post('/tenants/:tenantId/:type/branding-upload', canManage, superAdminController.uploadTenantBranding);
// Read-only image proxy — branding urls are relative to the tenant's saga backend.
router.get('/tenants/:tenantId/:type/branding-asset', superAdminController.getTenantBrandingAsset);
router.put('/tenants/:tenantId/:type/branding', canManage, superAdminController.updateTenantBranding);
router.put('/tenants/:tenantId/:type/status', canManage, superAdminController.updateTenantStatus);
router.delete('/tenants/:tenantId/:type', canManage, superAdminController.deleteTenant);

// Tenant Candidate Management (STATE product — proxied to the state saga backend)
router.get('/tenants/:tenantId/:type/candidates', superAdminController.getTenantCandidates);
router.post('/tenants/:tenantId/:type/candidates', canManage, superAdminController.createTenantCandidate);
router.post('/tenants/:tenantId/:type/candidate-photo-upload', canManage, superAdminController.uploadTenantCandidatePhoto);
router.post('/tenants/:tenantId/:type/retag-grievances', canManage, superAdminController.retagTenantGrievances);
router.put('/tenants/:tenantId/:type/candidates/:candidateId', canManage, superAdminController.updateTenantCandidate);
router.put('/tenants/:tenantId/:type/candidates/:candidateId/constituency', canManage, superAdminController.setTenantCandidateConstituency);
router.delete('/tenants/:tenantId/:type/candidates/:candidateId', canManage, superAdminController.deleteTenantCandidate);

// Booth-level ECI roll import for a tenant's constituency (staged: create →
// parts → commit). Proxied to whichever saga owns this tenant's data.
router.get('/tenants/:tenantId/:type/booth-imports', superAdminController.getTenantBoothImports);
router.post('/tenants/:tenantId/:type/booth-imports', canManage, superAdminController.createTenantBoothImport);
router.get('/tenants/:tenantId/:type/booth-imports/:importId', superAdminController.getTenantBoothImport);
router.post('/tenants/:tenantId/:type/booth-imports/:importId/parts', canManage, superAdminController.uploadTenantBoothParts);
router.post('/tenants/:tenantId/:type/booth-imports/:importId/commit', canManage, superAdminController.commitTenantBoothImport);
router.delete('/tenants/:tenantId/:type/booth-imports/:importId', canManage, superAdminController.abortTenantBoothImport);
router.put('/tenants/:tenantId/:type/booth-imports/:importId/year', canManage, superAdminController.setTenantBoothImportYear);

// Tenant Profile Management (proxied to the tenant's Saga backend)
router.get('/tenants/:tenantId/:type/profiles', superAdminController.getTenantProfiles);
router.get('/tenants/:tenantId/:type/profiles/:profileId/poi', superAdminController.getTenantProfilePOI);
router.post('/tenants/:tenantId/:type/profiles', canManage, superAdminController.createTenantProfile);
router.put('/tenants/:tenantId/:type/profiles/:profileId', canManage, superAdminController.updateTenantProfile);
router.delete('/tenants/:tenantId/:type/profiles/:profileId', canManage, superAdminController.deleteTenantProfile);
router.put('/tenants/:tenantId/:type/profiles/:profileId/toggle', canManage, superAdminController.toggleTenantProfile);
router.post('/tenants/:tenantId/:type/profiles/:profileId/scan', canManage, superAdminController.scanTenantProfile);

// Tenant Keyword Management (proxied to the tenant's Saga backend)
router.get('/tenants/:tenantId/:type/keywords', superAdminController.getTenantKeywords);
router.post('/tenants/:tenantId/:type/keywords', canManage, superAdminController.createTenantKeyword);
router.post('/tenants/:tenantId/:type/keywords/scan', canManage, superAdminController.scanTenantKeywords);
router.delete('/tenants/:tenantId/:type/keywords/:keywordId', canManage, superAdminController.deleteTenantKeyword);

// Tenant Stance-Roster Management (proxied to the political-state saga).
// The roster drives every stance verdict, so writes need manage permission; the
// commit endpoint is also what flips onboarding.roster_set, and therefore what
// turns roster-based analysis on for the tenant.
router.get('/tenants/:tenantId/:type/roster', superAdminController.getTenantRoster);
router.put('/tenants/:tenantId/:type/roster/camps', canManage, superAdminController.saveTenantRosterCamps);
router.post('/tenants/:tenantId/:type/roster/preview', canManage, superAdminController.previewTenantRoster);
router.post('/tenants/:tenantId/:type/roster/commit', canManage, superAdminController.commitTenantRoster);
router.post('/tenants/:tenantId/:type/roster/entity', canManage, superAdminController.saveTenantRosterEntity);
router.put('/tenants/:tenantId/:type/roster/entity/:key', canManage, superAdminController.saveTenantRosterEntity);
router.delete('/tenants/:tenantId/:type/roster/entity/:key', canManage, superAdminController.deleteTenantRosterEntity);

// Tenant Event Management (proxied to the tenant's Saga backend)
router.get('/tenants/:tenantId/:type/events', superAdminController.getTenantEvents);
router.post('/tenants/:tenantId/:type/events', canManage, superAdminController.createTenantEvent);
router.put('/tenants/:tenantId/:type/events/:eventId', canManage, superAdminController.updateTenantEvent);
router.delete('/tenants/:tenantId/:type/events/:eventId', canManage, superAdminController.deleteTenantEvent);
router.post('/tenants/:tenantId/:type/events/:eventId/:action', canManage, superAdminController.eventActionTenantEvent);

// Tenant database: login, size, password change, Compass address (proxied to the Saga backend).
// Managers only, reading included: this is where a tenant's data can be opened directly.
router.get('/tenants/:tenantId/:type/database', canManage, superAdminController.tenantDatabase);
router.post('/tenants/:tenantId/:type/database/:action', canManage, superAdminController.tenantDatabase);

// Tenant BluGate credentials (proxied to the tenant's Saga backend).
// One API key + client code per tenant, shared by every platform, stored in the
// tenant's own database. Write-only — reads report "set / not set" only.
router.get('/tenants/:tenantId/:type/blugate', superAdminController.getTenantBlugate);
router.put('/tenants/:tenantId/:type/blugate', canManage, superAdminController.updateTenantBlugate);
router.delete('/tenants/:tenantId/:type/blugate', canManage, superAdminController.deleteTenantBlugate);
router.post('/tenants/:tenantId/:type/blugate/test/:slug', canManage, superAdminController.testTenantBlugate);

// Tenant Grievance Management (proxied to the tenant's Saga backend)
// Config = "mention handles" CRUD; analytics is read-only and type-aware.
router.get('/tenants/:tenantId/:type/grievance-analytics', superAdminController.getTenantGrievanceAnalytics);
router.get('/tenants/:tenantId/:type/grievance-sources', superAdminController.getTenantGrievanceSources);
router.post('/tenants/:tenantId/:type/grievance-sources', canManage, superAdminController.createTenantGrievanceSource);
router.put('/tenants/:tenantId/:type/grievance-sources/:sourceId', canManage, superAdminController.updateTenantGrievanceSource);
router.delete('/tenants/:tenantId/:type/grievance-sources/:sourceId', canManage, superAdminController.deleteTenantGrievanceSource);

// Tenant Report-Template Management (proxied to the tenant's Saga backend)
// Legal-notice report templates selected during escalation report generation.
router.get('/tenants/:tenantId/:type/templates', superAdminController.getTenantTemplates);
router.get('/tenants/:tenantId/:type/templates/:templateId', superAdminController.getTenantTemplate);
router.post('/tenants/:tenantId/:type/templates/parse', canManage, superAdminController.parseTenantTemplate);
router.post('/tenants/:tenantId/:type/templates', canManage, superAdminController.createTenantTemplate);
router.put('/tenants/:tenantId/:type/templates/:templateId/content', canManage, superAdminController.updateTenantTemplateContent);
router.put('/tenants/:tenantId/:type/templates/:templateId/default', canManage, superAdminController.setTenantTemplateDefault);
router.delete('/tenants/:tenantId/:type/templates/:templateId', canManage, superAdminController.deleteTenantTemplate);

// Tenant Policy-Mapping Management / Policy Manager (proxied to the tenant's Saga backend)
// Category → legal sections + platform policies; drives tenant-scoped analysis.
router.get('/tenants/:tenantId/:type/policies', superAdminController.getTenantPolicies);
router.post('/tenants/:tenantId/:type/policies', canManage, superAdminController.createTenantPolicy);
router.put('/tenants/:tenantId/:type/policies/:policyId', canManage, superAdminController.updateTenantPolicy);
router.delete('/tenants/:tenantId/:type/policies/:policyId', canManage, superAdminController.deleteTenantPolicy);

// Tenant Threshold / Configuration Management (proxied to the tenant's Saga backend)
router.get('/tenants/:tenantId/:type/settings', superAdminController.getTenantSettings);
router.put('/tenants/:tenantId/:type/settings', canManage, superAdminController.updateTenantSettings);
router.get('/tenants/:tenantId/:type/alert-thresholds', superAdminController.getTenantAlertThresholds);
router.put('/tenants/:tenantId/:type/alert-thresholds/bulk', canManage, superAdminController.updateTenantAlertThresholds);

// Tenant Access Management (proxied to the tenant's Saga backend)
router.get('/tenants/:tenantId/:type/access-pages', superAdminController.getTenantAccessPages);
router.get('/tenants/:tenantId/:type/users', superAdminController.getTenantUsers);
router.post('/tenants/:tenantId/:type/users', canManage, superAdminController.createTenantUser);
router.put('/tenants/:tenantId/:type/users/:userId', canManage, superAdminController.updateTenantUser);
router.delete('/tenants/:tenantId/:type/users/:userId', canManage, superAdminController.deleteTenantUser);
router.get('/tenants/:tenantId/:type/users/:userId/permissions', superAdminController.getTenantUserPermissions);
router.put('/tenants/:tenantId/:type/users/:userId/permissions', canManage, superAdminController.updateTenantUserPermissions);

module.exports = router;
