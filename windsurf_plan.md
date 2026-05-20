# SAGA Multi-Tenant SaaS Implementation Plan

Implement a JWT-based multi-tenant SaaS platform with single-domain access, separate product databases (`political-saas`, `police-saas`), `tenant_id` on every document, a standalone Super Admin panel, dynamic tenant branding, and a 6-phase rollout from foundation to Go Viral stubs.

## Architecture Confirmed

| Decision | Value |
|---|---|
| **Tenant Resolution** | JWT payload (`tenantId` claim) |
| **Domain Strategy** | Single domain `saga.in` for all tenants |
| **Database Strategy** | One DB per product: `political-saas`, `police-saas`; tenant-scoped via `tenant_id` field |
| **Super Admin** | Standalone application with its own DB (`saga_admin`) |
| **Frontend** | Single React SPA with dynamic theming via TenantContext |
| **Security** | 4-layer: JWT signature → Tenant validation → User-tenant consistency → Query scoping |

## Current Codebase State

- **Political Saga**: Single-tenant, hardcoded for Bandi Sanjay (`politicalEntities.js`, `politicalSentimentService.js`, `politicalContextService.js`)
- **Police Saga**: Separate codebase in `police saga/` folder
- **Auth**: JWT-based but stores only `user_id`, no `tenant_id`
- **Settings**: Global singleton (`id: 'global_settings'`), not per-tenant
- **User Model**: Has `role` enum but no `tenant_id` field
- **Models**: 43+ models, none have `tenant_id`
- **Middleware**: `authMiddleware.js` (protect/authorize) exists, no tenant resolution

## 6-Phase Implementation Roadmap

### Phase 1: Foundation (Weeks 1-2)
- Create `Tenant`, `SuperAdmin`, `Influencer`, `ViralCampaign` models
- Add `tenant_id` to all 43+ existing models + compound indexes
- Modify `User` model: add `tenant_id`, `tenant_admin` role
- Modify `Settings` model: per-tenant instead of global singleton
- Create `jwtMiddleware.js`: verify JWT + extract `tenantId` from payload
- Create `tenantValidationMiddleware.js`: verify tenant exists and is active
- Create `tenantScopingMiddleware.js`: auto-inject `tenant_id` into all queries
- Create `superAdminController.js` + `superAdminRoutes.js` (login stub)
- Create migration script: backfill `tenant_id: 'bsk'` for all existing data
- Frontend: `TenantContext.jsx`, `useTenant.js`, wrap `App.js`

### Phase 2: Super Admin Panel (Weeks 3-4)
- Complete super admin controller: `listTenants`, `createTenant`, `getTenantDetail`, `updateTenant`, `updateTenantStatus`
- 5-step onboarding wizard frontend
- Tenant creation service: creates Tenant + User (admin) + Settings + Keywords atomically
- SMTP configuration for credential emails
- Frontend pages: `SuperAdminLogin`, `SuperAdminLayout`, `TenantList`, `TenantOnboard`, `TenantDetail`

### Phase 3: Tenant Branding & Bootstrap (Week 5)
- `PUT /api/tenant/branding` endpoint
- Frontend applies CSS variables, document.title, logo from tenant config
- `/api/tenant/config` public endpoint for pre-login branding

### Phase 4: First-Login Experience (Week 6)
- `BrandingWizard` component for first-login customization
- `TutorialOverlay` system with dismissible per-page tutorials
- Tutorial state persistence per user

### Phase 5: Dynamic Config Cleanup (Weeks 7-8)
- Replace hardcoded BSK references in `politicalEntities.js`, `politicalContextService.js`, `politicalSentimentService.js` with tenant config
- Refactor AI prompts to use `tenant.political_config.ai_context`
- Frontend: replace all hardcoded politician/party names with `useTenant()`
- Verify isolation: create second tenant, confirm no data leakage

### Phase 6: Go Viral Stubs (Week 8)
- Stub endpoints: `POST/GET /api/viral-campaigns`, `PUT /api/viral-campaigns/:id/assign` → 501
- Frontend "Go Viral" menu item with "Coming Soon" placeholder

## Key Technical Decisions

1. **JWT Structure**: `{ userId, tenantId, role, iat, exp }` — `tenantId` binds user to tenant permanently
2. **Query Scoping Pattern**: All queries must include `{ tenant_id: req.tenantId }`; middleware auto-injects via mongoose plugin
3. **Tenant Config Caching**: Cache tenant config in Redis/memory for 5 minutes to avoid DB lookups on every request
4. **Super Admin Isolation**: Super admin users have `role: 'superadmin'` and NO `tenant_id`; they access a separate DB (`saga_admin`)
5. **Police Saga**: Will be implemented after Political Saga is fully multi-tenant; reuse patterns but separate backend

## Files to Create/Modify (Phase 1 Scope)

**New Models:**
- `backend/src/models/Tenant.js`
- `backend/src/models/SuperAdmin.js`
- `backend/src/models/Influencer.js`
- `backend/src/models/ViralCampaign.js`

**Modified Models (add `tenant_id`):**
- `backend/src/models/User.js`
- `backend/src/models/Settings.js`
- `backend/src/models/Alert.js`
- `backend/src/models/Content.js`
- `backend/src/models/Grievance.js`
- `backend/src/models/Keyword.js`
- `backend/src/models/Report.js`
- `backend/src/models/Event.js`
- `backend/src/models/POI.js`
- `backend/src/models/Analysis.js`
- `backend/src/models/Source.js`
- `backend/src/models/AuditLog.js`
- `backend/src/models/TempContent.js`
- All remaining 30+ models

**New Middleware:**
- `backend/src/middleware/jwtMiddleware.js`
- `backend/src/middleware/tenantValidationMiddleware.js`
- `backend/src/middleware/tenantScopingMiddleware.js`

**New Controllers/Routes:**
- `backend/src/controllers/superAdminController.js`
- `backend/src/routes/superAdminRoutes.js`
- `backend/src/routes/tenantRoutes.js`

**New Scripts:**
- `backend/src/scripts/migrate-add-tenant-id.js`

**Frontend New:**
- `frontend/src/context/TenantContext.jsx`
- `frontend/src/hooks/useTenant.js`

## Verification Checklist (Post-Implementation)

- [ ] Login returns JWT with `tenantId` claim
- [ ] All API queries scoped to `tenant_id` from JWT
- [ ] Cross-tenant data access returns 403
- [ ] Super admin can create tenant via wizard
- [ ] New tenant login shows correct branding
- [ ] Existing BSK data migrated with `tenant_id: 'bsk'`
- [ ] Second political tenant sees only its own data
- [ ] No hardcoded BSK references in tenant-scoped responses

---

**Status**: Plan confirmed and saved. Waiting for user's signal to begin Phase 1 implementation.
