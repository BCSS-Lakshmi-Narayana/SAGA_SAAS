const express = require('express');
const router = express.Router();
const superAdminController = require('../controllers/superAdminController');
const superAdminRosterController = require('../controllers/superAdminRosterController');
const tenantDatabaseController = require('../controllers/tenantDatabaseController');

// Service-to-service guard: the Super Admin orchestrator calls these endpoints
// with a shared service key. No tenant/user JWT is involved here.
const serviceKeyAuth = (req, res, next) => {
  const provided = req.headers['x-service-key'];
  const expected = process.env.SUPER_ADMIN_SERVICE_KEY;
  if (!expected) {
    return res.status(500).json({ message: 'SUPER_ADMIN_SERVICE_KEY not configured on this server' });
  }
  const a = Buffer.from(String(provided || ''));
  const b = Buffer.from(String(expected));
  if (!provided || a.length !== b.length || !require('crypto').timingSafeEqual(a, b)) {
    return res.status(403).json({ message: 'Invalid or missing service key' });
  }
  next();
};

router.use(serviceKeyAuth);

// Every route below that names a :tenantId acts on that tenant's data, and that
// data lives in the tenant's own database. These routes are mounted ABOVE
// tenantMiddleware — a super admin arrives without a tenant subdomain — so
// nothing else puts a database in scope, and the tenant models would refuse to
// resolve one.
//
// This is deliberately a router param rather than a helper the handlers call:
// the context has to be established around next(), so that every handler, and
// everything it awaits, runs inside it. A helper that returns after an await
// cannot do that — AsyncLocalStorage.enterWith does not propagate back to the
// caller across the await boundary.
//
// An unresolvable tenant is passed through untouched so each handler still
// answers with its own 404 shape.
const Tenant = require('../models/Tenant');
const { runWithTenant } = require('../config/tenantContext');
const { openTenant } = require('../config/tenantConnections');

router.param('tenantId', async (req, res, next, tenantId) => {
  try {
    // Without the two village blobs (~12k names each for a whole state): loading
    // them on every Super Admin call took seconds, past the proxy's 8s timeout.
    // Nothing reached through this param reads or saves them.
    const tenant = await Tenant.findOne(
      { id: tenantId },
      { 'location_config.assembly_segments.villages': 0, 'location_config.city_to_district_map': 0 },
    );
    if (!tenant) return next();
    req.superAdminTenant = tenant;
    let connection;
    try {
      connection = await openTenant(tenant);
    } catch (error) {
      // A tenant whose database cannot be opened must still be listed, repaired and
      // deleted. Without a scope, anything that needs its data refuses to run.
      console.error(`[superAdminRoutes] ${tenant.slug}: ${error.message}`);
      return next();
    }
    runWithTenant({ tenant, tenantId: tenant.id, connection }, next);
  } catch (error) {
    console.error(`[superAdminRoutes] tenant scope for ${tenantId}:`, error.message);
    next(error);
  }
});

// Tenant Management
router.get('/tenants', superAdminController.getAllTenants);
router.get('/tenants/:tenantId', superAdminController.getTenantDetail);
router.get('/tenants/:tenantId/stats', superAdminController.getTenantStats);
router.get('/tenants/:tenantId/activity', superAdminController.getTenantActivity);
router.put('/tenants/:tenantId', superAdminController.updateTenant);
router.put('/tenants/:tenantId/account', superAdminController.updateTenantPrimaryAccount);
router.put('/tenants/:tenantId/location', superAdminController.updateTenantLocation);

// Tenant BluGate credentials. One API key + client code per tenant, shared by
// every platform, stored encrypted in that tenant's own database. Write-only —
// reads report "set / not set" only, so a key never reaches a browser or a
// proxy log. The test route spends one real gateway call on purpose: a wrong
// key is otherwise found hours later by a monitoring cycle failing quietly.
// Tenant database: its login, size, password change and Compass address.
router.get('/tenants/:tenantId/database', tenantDatabaseController.get);
router.post('/tenants/:tenantId/database/login', tenantDatabaseController.createLogin);
router.post('/tenants/:tenantId/database/rotate-password', tenantDatabaseController.rotatePassword);
router.post('/tenants/:tenantId/database/connection-string', tenantDatabaseController.connectionString);

router.get('/tenants/:tenantId/blugate', superAdminController.getTenantBlugate);
router.put('/tenants/:tenantId/blugate', superAdminController.updateTenantBlugate);
router.delete('/tenants/:tenantId/blugate', superAdminController.deleteTenantBlugate);
router.post('/tenants/:tenantId/blugate/test/:slug', superAdminController.testTenantBlugate);
// The two parts of the constituency master the bundled map cannot supply:
// mandals/taluks and free-form AC keywords. Everything else on a segment is
// map-derived. Behind the same service-key guard as every route in this file.
router.get('/tenants/:tenantId/segment-vocabulary', superAdminController.listSegmentVocabulary);
router.put('/tenants/:tenantId/segment-vocabulary', superAdminController.updateSegmentVocabulary);
router.get('/tenants/:tenantId/default-prompts', superAdminController.getTenantDefaultPrompts);
router.post('/tenants/:tenantId/branding-upload', superAdminController.uploadTenantBranding);
router.put('/tenants/:tenantId/branding', superAdminController.updateTenantBranding);
router.put('/tenants/:tenantId/status', superAdminController.updateTenantStatus);
router.delete('/tenants/:tenantId', superAdminController.deleteTenant);

/**
 * Political roster — onboarding step 4 (tracker M1.21).
 *
 * All of these sit under :tenantId, so the router param above has already entered the
 * tenant's own database context: `politicalentities` lives in the TENANT database, not the
 * platform one, which is also why these endpoints are here and not in the separate Super
 * Admin service (that service has no tenant-DB access at all).
 *
 * `preview` writes nothing — it is the CLI's --dry-run, and what makes "upload, then edit
 * the parsed fields before saving" possible.
 */
router.get('/tenants/:tenantId/roster', superAdminRosterController.getRoster);
router.put('/tenants/:tenantId/roster/camps', superAdminRosterController.saveCamps);
router.post('/tenants/:tenantId/roster/preview', superAdminRosterController.previewRoster);
router.post('/tenants/:tenantId/roster/commit', superAdminRosterController.commitRoster);
router.post('/tenants/:tenantId/roster/entity', superAdminRosterController.saveEntity);
router.put('/tenants/:tenantId/roster/entity/:key', superAdminRosterController.saveEntity);
router.delete('/tenants/:tenantId/roster/entity/:key', superAdminRosterController.deactivateEntity);

// Onboarding (single-shot create)
router.post('/onboarding/complete', superAdminController.completeOnboarding);

// Tenant Profile Management (monitoring profiles / sources + linked POI).
// Delegates to the same controllers the tenant app uses, scoped to :tenantId.
router.get('/tenants/:tenantId/profiles', superAdminController.listTenantProfiles);
router.get('/tenants/:tenantId/profiles/:id/poi', superAdminController.getTenantProfilePOI);
router.post('/tenants/:tenantId/profiles', superAdminController.createTenantProfile);
router.put('/tenants/:tenantId/profiles/:id', superAdminController.updateTenantProfile);
router.delete('/tenants/:tenantId/profiles/:id', superAdminController.deleteTenantProfile);
router.put('/tenants/:tenantId/profiles/:id/toggle', superAdminController.toggleTenantProfile);
router.post('/tenants/:tenantId/profiles/:id/scan', superAdminController.scanTenantProfile);

// Tenant Keyword Management. Delegates to the same controllers the tenant app
// uses, scoped to :tenantId.
router.get('/tenants/:tenantId/keywords', superAdminController.listTenantKeywords);
router.post('/tenants/:tenantId/keywords', superAdminController.createTenantKeyword);
router.post('/tenants/:tenantId/keywords/scan', superAdminController.scanTenantKeywords);
router.delete('/tenants/:tenantId/keywords/:id', superAdminController.deleteTenantKeyword);

// Tenant Event Management. Delegates to the same eventController the tenant app
// uses, scoped to :tenantId. (eventController reads the event id from :id.)
router.get('/tenants/:tenantId/events', superAdminController.listTenantEvents);
router.post('/tenants/:tenantId/events', superAdminController.createTenantEvent);
router.put('/tenants/:tenantId/events/:id', superAdminController.updateTenantEvent);
router.delete('/tenants/:tenantId/events/:id', superAdminController.deleteTenantEvent);
router.post('/tenants/:tenantId/events/:id/pause', superAdminController.pauseTenantEvent);
router.post('/tenants/:tenantId/events/:id/resume', superAdminController.resumeTenantEvent);
router.post('/tenants/:tenantId/events/:id/archive', superAdminController.archiveTenantEvent);
router.post('/tenants/:tenantId/events/:id/scan', superAdminController.scanTenantEvent);

// Candidate management (STATE product). Delegates to candidateController scoped to :tenantId.
router.get('/tenants/:tenantId/candidates', superAdminController.listTenantCandidates);
router.post('/tenants/:tenantId/candidates', superAdminController.createTenantCandidate);
router.post('/tenants/:tenantId/candidate-photo-upload', superAdminController.uploadTenantCandidatePhoto);
router.post('/tenants/:tenantId/retag-grievances', superAdminController.retagTenantGrievances);
router.put('/tenants/:tenantId/candidates/:candidateId', superAdminController.updateTenantCandidate);
router.put('/tenants/:tenantId/candidates/:candidateId/constituency', superAdminController.setTenantCandidateConstituency);
router.delete('/tenants/:tenantId/candidates/:candidateId', superAdminController.deleteTenantCandidate);

// Booth-level roll import (STATE product). Staged upload of a constituency's ECI
// roll: summary creates the session, part files stream in as batches, commit
// flips it live atomically. See boothImportController for the full flow.
router.get('/tenants/:tenantId/booth-imports', superAdminController.listTenantBoothImports);
router.post('/tenants/:tenantId/booth-imports', superAdminController.createTenantBoothImport);
router.get('/tenants/:tenantId/booth-imports/:importId', superAdminController.getTenantBoothImport);
router.post('/tenants/:tenantId/booth-imports/:importId/parts', superAdminController.uploadTenantBoothParts);
router.post('/tenants/:tenantId/booth-imports/:importId/commit', superAdminController.commitTenantBoothImport);
router.delete('/tenants/:tenantId/booth-imports/:importId', superAdminController.abortTenantBoothImport);
// Rolls are retained per year; this labels one imported before roll_year existed.
router.put('/tenants/:tenantId/booth-imports/:importId/year', superAdminController.setTenantBoothImportYear);

// Tenant Grievance Management (POLITICAL). Config = monitored "mention handles"
// (GrievanceSource); the rest are read-only analytics for the grievance visuals.
// Delegates to the same grievanceController the tenant app uses (id read from :id).
router.get('/tenants/:tenantId/grievance-sources', superAdminController.listTenantGrievanceSources);
router.post('/tenants/:tenantId/grievance-sources', superAdminController.createTenantGrievanceSource);
router.put('/tenants/:tenantId/grievance-sources/:id', superAdminController.updateTenantGrievanceSource);
router.delete('/tenants/:tenantId/grievance-sources/:id', superAdminController.deleteTenantGrievanceSource);
router.get('/tenants/:tenantId/grievance-stats', superAdminController.getTenantGrievanceStats);
router.get('/tenants/:tenantId/grievance-dashboard', superAdminController.getTenantGrievanceDashboard);
router.get('/tenants/:tenantId/grievance-sentiment', superAdminController.getTenantGrievanceSentiment);
router.get('/tenants/:tenantId/grievance-categories', superAdminController.getTenantGrievanceCategories);

// Tenant Threshold / Configuration Management. Delegates to the same settings &
// alert-threshold controllers the tenant app uses (api_config + viral thresholds).
router.get('/tenants/:tenantId/settings', superAdminController.getTenantSettings);
router.put('/tenants/:tenantId/settings', superAdminController.updateTenantSettings);
router.get('/tenants/:tenantId/alert-thresholds', superAdminController.getTenantAlertThresholds);
router.put('/tenants/:tenantId/alert-thresholds/bulk', superAdminController.updateTenantAlertThresholds);

// Tenant Access Management. Delegates to the same rbac/auth controllers the tenant
// app uses (users + page/feature permissions), scoped to :tenantId.
router.get('/tenants/:tenantId/access-pages', superAdminController.getTenantAccessPages);
router.get('/tenants/:tenantId/users', superAdminController.listTenantUsers);
router.post('/tenants/:tenantId/users', superAdminController.createTenantUser);
router.put('/tenants/:tenantId/users/:userId', superAdminController.updateTenantUser);
router.delete('/tenants/:tenantId/users/:userId', superAdminController.deleteTenantUser);
router.get('/tenants/:tenantId/users/:userId/permissions', superAdminController.getTenantUserPermissions);
router.put('/tenants/:tenantId/users/:userId/permissions', superAdminController.updateTenantUserPermissions);

// Viral Campaign requests (cross-tenant). The orchestrator lists all tenants' requests
// to validate them, and updates review fields (status / money / offer type / link).
router.get('/viral-campaigns', superAdminController.listAllViralCampaigns);
router.post('/tenants/:tenantId/viral-campaigns', superAdminController.createViralCampaignForTenant);
router.put('/viral-campaigns/:id', superAdminController.updateViralCampaignAdmin);

// AI Campaign Suggestions (cross-tenant). Generated on demand from a tenant's own
// grievances + alerts; the orchestrator lists, triggers generation, and updates status.
router.get('/campaign-suggestions', superAdminController.listAllCampaignSuggestions);
router.post('/tenants/:tenantId/campaign-suggestions/generate', superAdminController.generateCampaignSuggestions);
router.put('/campaign-suggestions/:id', superAdminController.updateCampaignSuggestion);

module.exports = router;
