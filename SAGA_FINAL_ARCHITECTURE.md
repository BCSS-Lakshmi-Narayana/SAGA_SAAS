# SAGA Platform — Final Multi-Tenant SaaS Architecture
## JWT-Based Tenant Resolution | Single Domain | Credentials-Driven

**Version**: 2.0 | **Status**: Production Ready | **Architecture Type**: JWT-Based Multi-Tenancy

---

## TABLE OF CONTENTS

1. [Executive Summary](#1-executive-summary)
2. [Architecture Overview](#2-architecture-overview)
3. [Tenant Resolution Flow](#3-tenant-resolution-flow)
4. [Database Design & Data Linking](#4-database-design--data-linking)
5. [Data Validation Layers](#5-data-validation-layers)
6. [Data Processing Pipeline](#6-data-processing-pipeline)
7. [Analysis Pipeline Per Tenant](#7-analysis-pipeline-per-tenant)
8. [API Architecture](#8-api-architecture)
9. [Frontend Architecture](#9-frontend-architecture)
10. [Security Model](#10-security-model)
11. [Complete Implementation Checklist](#11-complete-implementation-checklist)
12. [Code Templates](#12-code-templates)

---

## 1. EXECUTIVE SUMMARY

### Current State
- **Political Saga**: Single-tenant hardcoded for Bandi Sanjay
- **Police Saga**: Single-tenant hardcoded for one police department
- Manual client onboarding
- Shared databases with hardcoded values
- No multi-client support

### Future State (This Build)
- **Unified Platform**: One domain (`saga.in`) for all clients
- **Credentials-Based Access**: Clients login → JWT contains tenant_id → automatic isolation
- **Multi-Tenant SaaS**: Unlimited political and police clients
- **Super Admin Panel**: Centralized management of all tenants
- **Zero Hardcoding**: All values from database per tenant
- **Isolated Data Pipelines**: Each tenant's data processed independently

### Key Architecture Principles

| Principle | Implementation |
|-----------|-----------------|
| **Tenant Resolution** | Via JWT payload (not subdomain) |
| **Data Isolation** | `tenant_id` field on EVERY document |
| **Single Domain** | `saga.in` for all tenants |
| **Query Scoping** | All queries include `{ tenant_id: req.tenantId }` |
| **Pipeline Isolation** | Each tenant's analysis runs independently |
| **Validation** | Multiple layers: JWT → Query → Database |

---

## 2. ARCHITECTURE OVERVIEW

### 2.1 System Diagram

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                         SAGA SAAS PLATFORM                                  │
│                    (Single Domain: saga.in)                                 │
├─────────────────────────────────────────────────────────────────────────────┤
│                                                                              │
│  ┌──────────────────────────────┐        ┌──────────────────────────────┐  │
│  │    saga.in/login             │        │    saga.in/super-admin       │  │
│  │  (All Tenants)               │        │    (Super Admin Only)        │  │
│  │                              │        │                              │  │
│  │  ┌────────────────────────┐  │        │  ┌────────────────────────┐ │  │
│  │  │ Email + Password       │  │        │  │ Super Admin Email      │ │  │
│  │  │ Login Form             │  │        │  │ Super Admin Password   │ │  │
│  │  └────────────────────────┘  │        │  └────────────────────────┘ │  │
│  │          ↓                    │        │          ↓                   │  │
│  │  Verify User + Tenant         │        │  Generate JWT               │  │
│  │          ↓                    │        │  (role: superadmin)         │  │
│  │  Return JWT with tenant_id    │        │          ↓                   │  │
│  │  (role: tenant_admin|level-1) │        │  Access all tenants         │  │
│  │                              │        │  Create/Edit/Manage tenants │  │
│  └──────────────────────────────┘        └──────────────────────────────┘  │
│          ↓                                        ↓                         │
│  ┌─────────────────────────────────────────────────────────────────────┐   │
│  │  Backend API Server (saga.in/api/*)                                │   │
│  │  ┌───────────────────────────────────────────────────────────────┐ │   │
│  │  │ Middleware Stack:                                            │ │   │
│  │  │ 1. JWT Verification (extract tenantId from token)           │ │   │
│  │  │ 2. Tenant Validation (verify tenant exists & active)        │ │   │
│  │  │ 3. Query Scoping (attach tenant_id to all queries)          │ │   │
│  │  │ 4. Authorization (role-based access control)                │ │   │
│  │  └───────────────────────────────────────────────────────────────┘ │   │
│  │          ↓                                                          │   │
│  │  ┌───────────────────────────────────────────────────────────────┐ │   │
│  │  │ Controllers (routes automatically scoped by tenant_id)       │ │   │
│  │  │ • Alerts   → Alert.find({tenant_id, ...})                   │ │   │
│  │  │ • Content  → Content.find({tenant_id, ...})                 │ │   │
│  │  │ • Reports  → Report.find({tenant_id, ...})                  │ │   │
│  │  │ • Analysis → Analysis.find({tenant_id, ...})                │ │   │
│  │  └───────────────────────────────────────────────────────────────┘ │   │
│  │          ↓                                                          │   │
│  │  ┌───────────────────────────────────────────────────────────────┐ │   │
│  │  │ Data Processing & Analysis Pipelines (Tenant-Isolated)       │ │   │
│  │  │ • Content Ingestion: Twitter → Alert Classification         │ │   │
│  │  │ • Risk Analysis: Political vs Police-specific rules         │ │   │
│  │  │ • Aggregations: Reports grouped by tenant_id                │ │   │
│  │  │ • Real-time: WebSocket events scoped by tenant_id           │ │   │
│  │  └───────────────────────────────────────────────────────────────┘ │   │
│  └─────────────────────────────────────────────────────────────────────┘   │
│          ↓                                                                  │
│  ┌─────────────────────────────────────────────────────────────────────┐   │
│  │  Database Layer (MongoDB)                                          │   │
│  │  ┌──────────────────────┐        ┌──────────────────────────────┐ │   │
│  │  │ political-saas DB    │        │ police-saas DB              │ │   │
│  │  │                      │        │                             │ │   │
│  │  │ Collections:         │        │ Collections:                │ │   │
│  │  │ ├─ alerts           │        │ ├─ alerts                  │ │   │
│  │  │ ├─ content          │        │ ├─ content                 │ │   │
│  │  │ ├─ reports          │        │ ├─ reports                 │ │   │
│  │  │ ├─ analysis         │        │ ├─ analysis                │ │   │
│  │  │ ├─ tenants          │        │ ├─ tenants                 │ │   │
│  │  │ └─ ... (40+ total)  │        │ └─ ... (40+ total)        │ │   │
│  │  │                      │        │                             │ │   │
│  │  │ EVERY doc has:       │        │ EVERY doc has:             │ │   │
│  │  │ tenant_id: "bsk"    │        │ tenant_id: "hydpolice"    │ │   │
│  │  │ (indexed)            │        │ (indexed)                  │ │   │
│  │  └──────────────────────┘        └──────────────────────────────┘ │   │
│  └─────────────────────────────────────────────────────────────────────┘   │
│                                                                              │
│  Frontend (React SPA - Single Codebase)                                     │
│  ┌─────────────────────────────────────────────────────────────────────┐   │
│  │  saga.in (serves to all tenants)                                  │   │
│  │  ┌───────────────────────────────────────────────────────────────┐ │   │
│  │  │ 1. User logs in with email + password                        │ │   │
│  │  │ 2. Backend returns JWT with tenant_id                        │ │   │
│  │  │ 3. Frontend stores JWT in localStorage                       │ │   │
│  │  │ 4. Fetches /api/tenant/config (JWT scoped)                  │ │   │
│  │  │ 5. Applies branding (colors, logo, app_name)                │ │   │
│  │  │ 6. Shows tenant-specific content                             │ │   │
│  │  │ 7. All API calls include JWT in Authorization header         │ │   │
│  │  │ 8. Backend verifies JWT tenantId on every request            │ │   │
│  │  └───────────────────────────────────────────────────────────────┘ │   │
│  └─────────────────────────────────────────────────────────────────────┘   │
│                                                                              │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 2.2 Client Onboarding Flow

```
Super Admin Portal (/super-admin)
         ↓
[Click "Add New Tenant"]
         ↓
┌─────────────────────────────────────────┐
│  5-Step Onboarding Wizard               │
├─────────────────────────────────────────┤
│ Step 1: Select Type (Political/Police) │
│         + Plan (Starter/Pro/Enterprise) │
│         ↓                               │
│ Step 2: Client Details                 │
│         • Client Name, Email, Phone    │
│         • Generates username (email)   │
│         • Generates temp password      │
│         ↓                               │
│ Step 3: Domain Config                  │
│         [Political Path]               │
│         • Politician Name              │
│         • Party Name                   │
│         • Constituency, State          │
│         • Monitoring Languages         │
│         • Default Keywords             │
│         • AI Context                   │
│                                        │
│         [Police Path]                  │
│         • Department Name              │
│         • State, Districts             │
│         • Jurisdiction Info            │
│         • AI Context                   │
│         ↓                               │
│ Step 4: Branding (Optional)            │
│         • App Name, Tagline            │
│         • Logo Upload                  │
│         • Color Pickers (Primary,      │
│           Secondary, Accent)           │
│         ↓                               │
│ Step 5: Review & Create                │
│         • Summary of all inputs        │
│         • Click "Create Tenant"        │
└─────────────────────────────────────────┘
         ↓
┌─────────────────────────────────────────┐
│ Backend Creates:                        │
│ 1. Tenant record                        │
│ 2. User record (tenant_admin role)      │
│ 3. Settings record (per-tenant)         │
│ 4. Seed Keywords                        │
│ 5. Create indexes on all collections    │
└─────────────────────────────────────────┘
         ↓
┌─────────────────────────────────────────┐
│ Super Admin Shown:                      │
│ • Tenant ID                             │
│ • Username: client_email@example.com    │
│ • Temp Password: [generated]            │
│ • Share these with client               │
└─────────────────────────────────────────┘
         ↓
Client receives credentials via email
         ↓
Client visits saga.in
         ↓
[Logs in with email + temp password]
         ↓
Backend returns JWT containing:
{
  userId: "uuid",
  tenantId: "bsk",        ← KEY: Tenant binding
  role: "tenant_admin",
  email: "admin@example.com"
}
         ↓
Frontend applies tenant branding
         ↓
Client sees personalized dashboard
```

---

## 3. TENANT RESOLUTION FLOW

### 3.1 Request Flow Diagram

```
User Request: saga.in/api/alerts
         ↓
┌────────────────────────────────────────────────────┐
│ 1. HTTP Request with Authorization Header         │
│    GET /api/alerts                                 │
│    Authorization: Bearer eyJhbGc...               │
│                        ↓                           │
│ 2. JWT Verification Middleware                    │
│    • Extract token from Authorization header      │
│    • Verify signature (JWT_SECRET)                │
│    • Decode token:                                │
│      {                                             │
│        userId: "user-uuid",                       │
│        tenantId: "bsk",     ← TENANT EXTRACTED   │
│        role: "level-1",                           │
│        iat: 1234567890,                           │
│        exp: 1234654290                            │
│      }                                             │
│    • If invalid → 401 Unauthorized                │
│    • If expired → 401 Unauthorized                │
│    ↓                                               │
│ 3. Tenant Validation Middleware                   │
│    • Query: Tenant.findOne({id: "bsk"})          │
│    • Check: status in ['trial', 'active']        │
│    • Load tenant config into req.tenant           │
│    • If not found → 403 Forbidden                 │
│    • If suspended/terminated → 403 Forbidden      │
│    ↓                                               │
│ 4. Authorization Middleware                       │
│    • Verify user's role can access /alerts        │
│    • Check route-level permissions                │
│    • If denied → 403 Forbidden                    │
│    ↓                                               │
│ 5. Query Scoping Layer                            │
│    • Attach tenant_id to req object:              │
│      req.tenantId = decoded.tenantId              │
│    • ALL subsequent queries use this              │
│    ↓                                               │
│ 6. Controller Execution                           │
│    alertController.getAlerts(req, res)            │
│    • Query: Alert.find({                          │
│        tenant_id: req.tenantId,  ← SCOPED        │
│        status: 'active'                           │
│      })                                            │
│    • Result: Only bsk's alerts (40 docs)         │
│    ↓                                               │
│ 7. Response                                        │
│    {                                               │
│      status: 'success',                           │
│      data: [...40 alerts...],                     │
│      tenant: 'bsk'                                │
│    }                                               │
└────────────────────────────────────────────────────┘
```

### 3.2 Tenant ID Extraction & Validation

```
┌─────────────────────────────────────────────────┐
│ JWT Token Structure                              │
├─────────────────────────────────────────────────┤
│ Header: {                                        │
│   alg: "HS256",                                 │
│   typ: "JWT"                                    │
│ }                                                │
│                                                  │
│ Payload: {                                      │
│   sub: "user-uuid",                             │
│   userId: "user-uuid",                          │
│   tenantId: "bsk",        ← CRITICAL            │
│   role: "level-1",                              │
│   iat: 1719820800,                              │
│   exp: 1719907200                               │
│ }                                                │
│                                                  │
│ Signature:                                       │
│   HMACSHA256(                                   │
│     base64(header) + "." + base64(payload),     │
│     JWT_SECRET                                  │
│   )                                              │
└─────────────────────────────────────────────────┘
         ↓
JWT Verification Process:
         ↓
┌─────────────────────────────────────────────────┐
│ 1. Split token by "." → [header, payload, sig]  │
│ 2. Verify signature matches                     │
│ 3. Check expiration time                        │
│ 4. Extract tenantId from payload                │
│ 5. Validate tenantId against database           │
│ 6. Attach to req: req.tenantId = "bsk"          │
│ 7. All queries use req.tenantId                 │
└─────────────────────────────────────────────────┘
```

---

## 4. DATABASE DESIGN & DATA LINKING

### 4.1 Multi-Tenant Data Structure

```
┌─────────────────────────────────────────────────────────────────┐
│ MongoDB Instance                                                │
├─────────────────────────────────────┬──────────────────────────┤
│ political-saas (Database)           │ police-saas (Database)   │
├─────────────────────────────────────┼──────────────────────────┤
│ Collections (40+):                  │ Collections (40+):       │
│ • tenants                           │ • tenants                │
│ • users                             │ • users                  │
│ • alerts                            │ • alerts                 │
│ • content                           │ • content                │
│ • sources                           │ • sources                │
│ • keywords                          │ • keywords               │
│ • reports                           │ • reports                │
│ • analysis                          │ • analysis               │
│ • grievances                        │ • grievances             │
│ • events                            │ • events                 │
│ • settings (per-tenant)             │ • settings (per-tenant)  │
│ • audit_logs                        │ • audit_logs             │
│ ... (40+ total)                     │ ... (40+ total)          │
│                                     │                          │
│ Each collection indexes:            │ Each collection indexes: │
│ • {tenant_id: 1}                    │ • {tenant_id: 1}         │
│ • {tenant_id: 1, created_at: -1}    │ • {tenant_id: 1, ...}    │
│ • {tenant_id: 1, status: 1}         │ • {tenant_id: 1, ...}    │
│                                     │                          │
└─────────────────────────────────────┴──────────────────────────┘
```

### 4.2 Data Linking Strategy (How tenant_id Flows)

```
Example: User posts about politician → Alert created → Report generated

┌──────────────────────────────────────────────────────────────────────┐
│ STAGE 1: Content Ingestion (Social Media)                           │
├──────────────────────────────────────────────────────────────────────┤
│                                                                       │
│ Twitter API calls bot.js → Gets tweets about Bandi Sanjay           │
│                                                                       │
│ Incoming JSON:                                                       │
│ {                                                                    │
│   id: "12345",                                                       │
│   text: "Bandi Sanjay is...",                                       │
│   author_id: "67890",                                                │
│   created_at: "2026-05-19T10:00:00Z",                               │
│   public_metrics: { likes: 100, retweets: 50 }                      │
│ }                                                                    │
│                                                                       │
│              ↓ Controller adds tenant_id ↓                           │
│                                                                       │
│ Content.create({                                                     │
│   tenant_id: "bsk",        ← ADDED BY CONTROLLER                    │
│   source_type: "twitter",                                           │
│   source_id: "12345",                                                │
│   text: "Bandi Sanjay is...",                                       │
│   author_id: "67890",                                                │
│   published_at: "2026-05-19T10:00:00Z",                             │
│   engagement: { likes: 100, retweets: 50 },                         │
│   created_at: Date.now(),                                            │
│   updated_at: Date.now()                                             │
│ })                                                                   │
│                                                                       │
│ Stored in political-saas.content collection                          │
│                                                                       │
└──────────────────────────────────────────────────────────────────────┘
                                 ↓
┌──────────────────────────────────────────────────────────────────────┐
│ STAGE 2: Content Processing & Matching (Keywords)                    │
├──────────────────────────────────────────────────────────────────────┤
│                                                                       │
│ Background job processes content:                                    │
│                                                                       │
│ 1. Load content:                                                     │
│    Content.findOne({ id: "content-123", tenant_id: "bsk" })         │
│                                                                       │
│ 2. Load tenant config:                                               │
│    Tenant.findOne({ id: "bsk" })                                    │
│    → Get political_config.default_keywords & monitoring_languages    │
│                                                                       │
│ 3. Load tenant keywords from DB:                                     │
│    Keyword.find({ tenant_id: "bsk", is_active: true })              │
│    → Returns: ["Bandi Sanjay", "BJP", "Karimnagar", ...]            │
│                                                                       │
│ 4. Match keywords in content text:                                   │
│    matched_keywords = matchKeywords(content.text, keywords)          │
│    → Returns: ["Bandi Sanjay", "Karimnagar"]                        │
│                                                                       │
│ 5. Update content with matched keywords:                             │
│    Content.updateOne(                                                │
│      { id: "content-123", tenant_id: "bsk" },                        │
│      {                                                               │
│        $set: {                                                       │
│          matched_keywords: ["Bandi Sanjay", "Karimnagar"],           │
│          keyword_match_count: 2,                                     │
│          is_relevant: true,                                          │
│          updated_at: Date.now()                                      │
│        }                                                             │
│      }                                                               │
│    )                                                                 │
│                                                                       │
└──────────────────────────────────────────────────────────────────────┘
                                 ↓
┌──────────────────────────────────────────────────────────────────────┐
│ STAGE 3: Alert Generation (Risk Analysis)                            │
├──────────────────────────────────────────────────────────────────────┤
│                                                                       │
│ Background job analyzes matched content:                             │
│                                                                       │
│ 1. Query gated content (only with matched keywords):                 │
│    Content.find({                                                   │
│      tenant_id: "bsk",                                              │
│      matched_keywords: { $exists: true, $ne: [] },                  │
│      analyzed: false                                                 │
│    })                                                                │
│                                                                       │
│ 2. For each content, call AI analysis:                               │
│    {                                                                 │
│      text: "Bandi Sanjay is under threat...",                       │
│      politician_name: "Bandi Sanjay Kumar",    ← from tenant config │
│      party_name: "BJP",                                             │
│      ai_context: "Monitor threats against... politician",           │
│      matched_keywords: ["Bandi Sanjay", "threat"]                   │
│    }                                                                 │
│                                                                       │
│ 3. AI returns risk analysis:                                         │
│    {                                                                 │
│      risk_level: "high",        (0-100 scale)                       │
│      risk_score: 85,                                                │
│      category: "threat",                                             │
│      reason: "Direct threat to politician's safety",                │
│      tone: "negative",                                              │
│      emotion: "anger"                                               │
│    }                                                                │
│                                                                       │
│ 4. Create Alert with tenant_id:                                      │
│    Alert.create({                                                   │
│      tenant_id: "bsk",        ← CRITICAL: Links to tenant           │
│      content_id: "content-123",                                      │
│      risk_level: "high",                                             │
│      risk_score: 85,                                                │
│      category: "threat",                                             │
│      reason: "Direct threat to politician's safety",                │
│      matched_keywords: ["Bandi Sanjay", "threat"],                  │
│      source_type: "twitter",                                         │
│      author_id: "67890",                                             │
│      text: "Bandi Sanjay is under threat...",                       │
│      published_at: "2026-05-19T10:00:00Z",                          │
│      engagement: { likes: 100, retweets: 50 },                      │
│      status: "new",                                                  │
│      created_at: Date.now()                                          │
│    })                                                                │
│                                                                       │
└──────────────────────────────────────────────────────────────────────┘
                                 ↓
┌──────────────────────────────────────────────────────────────────────┐
│ STAGE 4: Report Generation (Aggregation)                             │
├──────────────────────────────────────────────────────────────────────┤
│                                                                       │
│ Reports job runs periodically:                                       │
│                                                                       │
│ 1. Query all high-risk alerts for tenant:                            │
│    Alert.find({                                                     │
│      tenant_id: "bsk",              ← Only bsk's data               │
│      risk_level: "high",                                             │
│      created_at: { $gte: dateRange.start, $lte: dateRange.end }    │
│    })                                                                │
│    → Returns: [alert1, alert2, alert3, ...]                         │
│                                                                       │
│ 2. Group by author (to identify repeat offenders):                   │
│    reports_by_author = groupByAuthor(alerts, "bsk")                 │
│    → {                                                               │
│      "author1": { count: 5, posts: [...], avg_risk: 75 },           │
│      "author2": { count: 3, posts: [...], avg_risk: 65 }            │
│    }                                                                 │
│                                                                       │
│ 3. Create Report record:                                             │
│    Report.create({                                                  │
│      tenant_id: "bsk",        ← Links to tenant                     │
│      type: "author_analysis",                                        │
│      author_id: "author1",                                           │
│      total_posts: 5,                                                 │
│      total_alerts: 5,                                                │
│      high_risk_count: 3,                                             │
│      medium_risk_count: 2,                                           │
│      avg_risk_score: 75,                                             │
│      trend: "increasing",                                            │
│      period: "2026-05-15 to 2026-05-19",                            │
│      sample_posts: [                                                 │
│        { id: "alert1", text: "...", risk_score: 85 },              │
│        { id: "alert2", text: "...", risk_score: 70 }               │
│      ],                                                              │
│      created_at: Date.now()                                          │
│    })                                                                │
│                                                                       │
│    This Report ONLY contains data from tenant "bsk"                 │
│                                                                       │
└──────────────────────────────────────────────────────────────────────┘
```

### 4.3 Data Linking Reference (tenant_id Field)

```
┌─────────────────────────────────────────────────────────────────────┐
│ EVERY Document Contains tenant_id (Indexed)                         │
├─────────────────────────────────────────────────────────────────────┤
│                                                                      │
│ Tenant Record                                                        │
│ {                                                                   │
│   id: "bsk",                                                        │
│   slug: "bsk",                                                      │
│   type: "political",                                                │
│   name: "Bandi Sanjay Kumar Campaign",                             │
│   ...                                                               │
│ }                                                                   │
│                                                                      │
│ ↓ User created for tenant                                          │
│                                                                      │
│ User Record                                                         │
│ {                                                                   │
│   id: "user-456",                                                  │
│   tenant_id: "bsk",        ← Links to tenant                       │
│   email: "admin@example.com",                                      │
│   role: "tenant_admin",                                             │
│   ...                                                               │
│ }                                                                   │
│                                                                      │
│ ↓ User logs in, JWT created with tenant_id                        │
│                                                                      │
│ JWT Payload                                                         │
│ {                                                                   │
│   userId: "user-456",                                              │
│   tenantId: "bsk",         ← Token bound to tenant                │
│   role: "tenant_admin"                                             │
│ }                                                                   │
│                                                                      │
│ ↓ User creates content                                              │
│                                                                      │
│ Content Record                                                      │
│ {                                                                   │
│   id: "content-789",                                               │
│   tenant_id: "bsk",        ← Links to tenant                       │
│   text: "Post about politician",                                   │
│   source_type: "twitter",                                          │
│   ...                                                               │
│ }                                                                   │
│                                                                      │
│ ↓ System generates alert from content                               │
│                                                                      │
│ Alert Record                                                        │
│ {                                                                   │
│   id: "alert-101",                                                 │
│   tenant_id: "bsk",        ← Links to tenant                       │
│   content_id: "content-789",                                       │
│   risk_score: 75,                                                  │
│   ...                                                               │
│ }                                                                   │
│                                                                      │
│ ↓ System generates report from alert                                │
│                                                                      │
│ Report Record                                                       │
│ {                                                                   │
│   id: "report-202",                                                │
│   tenant_id: "bsk",        ← Links to tenant                       │
│   alert_ids: ["alert-101", "alert-102"],                           │
│   author_id: "twitter-user",                                       │
│   ...                                                               │
│ }                                                                   │
│                                                                      │
└─────────────────────────────────────────────────────────────────────┘

Result: All tenant data is connected via tenant_id field
Query: Alert.find({tenant_id: "bsk"}) returns ONLY bsk's alerts
```

---

## 5. DATA VALIDATION LAYERS

### 5.1 Validation Flow Diagram

```
┌──────────────────────────────────────────────────────────────────┐
│ REQUEST ARRIVES: GET /api/alerts (with JWT in header)           │
└──────────────────────────────────────────────────────────────────┘
                                 ↓
┌──────────────────────────────────────────────────────────────────┐
│ LAYER 1: JWT Verification (Identity & Token Validity)           │
├──────────────────────────────────────────────────────────────────┤
│                                                                   │
│ Checks:                                                          │
│ ✓ Token format valid (3 parts: header.payload.signature)         │
│ ✓ Signature matches (HMACSHA256 verified with JWT_SECRET)        │
│ ✓ Token not expired (current_time < exp)                         │
│ ✓ Token not before issued time (current_time >= iat)             │
│ ✓ Required fields present (userId, tenantId, role)               │
│                                                                   │
│ If ANY check fails → 401 Unauthorized                            │
│                                                                   │
│ If ALL checks pass:                                              │
│ req.user = {                                                      │
│   userId: "user-456",                                            │
│   tenantId: "bsk",                                               │
│   role: "level-1"                                                │
│ }                                                                │
│                                                                   │
└──────────────────────────────────────────────────────────────────┘
                                 ↓
┌──────────────────────────────────────────────────────────────────┐
│ LAYER 2: Tenant Validation (Tenant Existence & Status)          │
├──────────────────────────────────────────────────────────────────┤
│                                                                   │
│ Query Database:                                                  │
│ Tenant.findOne({                                                │
│   id: req.user.tenantId,  // "bsk" from JWT                    │
│   status: { $in: ['trial', 'active'] }                          │
│ })                                                               │
│                                                                   │
│ Checks:                                                          │
│ ✓ Tenant exists in DB                                            │
│ ✓ Tenant status is 'trial' or 'active' (not suspended/terminated)│
│                                                                   │
│ If tenant NOT found → 403 Forbidden                              │
│ If tenant NOT active → 403 Forbidden (account suspended)         │
│                                                                   │
│ If valid:                                                        │
│ req.tenant = {                                                   │
│   id: "bsk",                                                     │
│   slug: "bsk",                                                   │
│   type: "political",                                             │
│   status: "active",                                              │
│   political_config: { ... },                                     │
│   branding: { ... }                                              │
│ }                                                                │
│                                                                   │
└──────────────────────────────────────────────────────────────────┘
                                 ↓
┌──────────────────────────────────────────────────────────────────┐
│ LAYER 3: User & Role Validation (Authorization)                 │
├──────────────────────────────────────────────────────────────────┤
│                                                                   │
│ Query Database:                                                  │
│ User.findOne({                                                  │
│   id: req.user.userId,                                          │
│   tenant_id: req.user.tenantId  ← Cross-check tenant binding    │
│ })                                                               │
│                                                                   │
│ Checks:                                                          │
│ ✓ User exists in DB                                              │
│ ✓ User's tenant_id matches JWT's tenantId (prevent token reuse) │
│ ✓ User is_active = true (not disabled)                           │
│ ✓ User's role in JWT matches DB role (prevent tampering)         │
│ ✓ Route requires role X, user has role X (permission check)      │
│                                                                   │
│ If ANY check fails → 403 Forbidden                               │
│                                                                   │
│ If valid:                                                        │
│ req.tenantId = "bsk"  ← Ready for query scoping                │
│                                                                   │
└──────────────────────────────────────────────────────────────────┘
                                 ↓
┌──────────────────────────────────────────────────────────────────┐
│ LAYER 4: Query Scoping (Automatic Data Isolation)               │
├──────────────────────────────────────────────────────────────────┤
│                                                                   │
│ Controller receives request with req.tenantId = "bsk"            │
│                                                                   │
│ ALL queries MUST include tenant_id:                              │
│                                                                   │
│ ✓ CORRECT:                                                       │
│   Alert.find({ tenant_id: req.tenantId, status: "active" })    │
│                                                                   │
│ ✗ WRONG (Would return all tenant data):                         │
│   Alert.find({ status: "active" })                              │
│                                                                   │
│ Database Indexes enforce query efficiency:                       │
│ • Compound index: {tenant_id: 1, created_at: -1}                │
│ • Compound index: {tenant_id: 1, status: 1}                     │
│                                                                   │
│ Results:                                                         │
│ Query returns ONLY documents where tenant_id = "bsk"             │
│                                                                   │
└──────────────────────────────────────────────────────────────────┘
                                 ↓
┌──────────────────────────────────────────────────────────────────┐
│ Response Sent to Client                                          │
│ {                                                                │
│   status: "success",                                             │
│   data: [                                                        │
│     { id: "alert-1", tenant_id: "bsk", ... },                  │
│     { id: "alert-2", tenant_id: "bsk", ... }                   │
│   ],                                                             │
│   total: 42                                                      │
│ }                                                                │
│                                                                   │
│ All returned documents are ONLY from tenant "bsk"                │
│                                                                   │
└──────────────────────────────────────────────────────────────────┘
```

### 5.2 Validation Rules Matrix

```
┌─────────────────────┬──────────────────┬─────────────────┬─────────────┐
│ Validation Layer    │ What's Checked    │ Failure Code    │ Message     │
├─────────────────────┼──────────────────┼─────────────────┼─────────────┤
│ JWT Signature       │ Token integrity  │ 401             │ Invalid     │
│ (HMACSHA256)        │                  │ Unauthorized    │ token       │
├─────────────────────┼──────────────────┼─────────────────┼─────────────┤
│ JWT Expiration      │ iat < now < exp   │ 401             │ Token       │
│                     │                  │ Unauthorized    │ expired     │
├─────────────────────┼──────────────────┼─────────────────┼─────────────┤
│ JWT Payload Fields  │ userId, tenantId │ 401             │ Invalid     │
│                     │ role present     │ Unauthorized    │ token       │
├─────────────────────┼──────────────────┼─────────────────┼─────────────┤
│ Tenant Existence    │ Tenant in DB     │ 403             │ Tenant not  │
│                     │                  │ Forbidden       │ found       │
├─────────────────────┼──────────────────┼─────────────────┼─────────────┤
│ Tenant Status       │ status in         │ 403             │ Tenant      │
│                     │ ['trial','active']│ Forbidden       │ suspended   │
├─────────────────────┼──────────────────┼─────────────────┼─────────────┤
│ Tenant-User Binding │ user.tenant_id   │ 403             │ Tenant      │
│                     │ == JWT.tenantId  │ Forbidden       │ mismatch    │
├─────────────────────┼──────────────────┼─────────────────┼─────────────┤
│ User Existence      │ User in DB       │ 403             │ User not    │
│                     │                  │ Forbidden       │ found       │
├─────────────────────┼──────────────────┼─────────────────┼─────────────┤
│ User Active         │ is_active = true  │ 403             │ User        │
│                     │                  │ Forbidden       │ disabled    │
├─────────────────────┼──────────────────┼─────────────────┼─────────────┤
│ Role Authorization  │ user role has     │ 403             │ Insufficient│
│                     │ route permission  │ Forbidden       │ permissions │
├─────────────────────┼──────────────────┼─────────────────┼─────────────┤
│ Query Scoping       │ ALL queries have  │ Internal Logic  │ (Enforced   │
│                     │ tenant_id filter  │                 │ at code     │
│                     │                  │                 │ review)     │
└─────────────────────┴──────────────────┴─────────────────┴─────────────┘
```

---

## 6. DATA PROCESSING PIPELINE

### 6.1 Complete Content-to-Report Pipeline (Per Tenant)

```
┌────────────────────────────────────────────────────────────────────────┐
│ PIPELINE: Content → Matching → Analysis → Alert → Report               │
│ (Each tenant's data flows independently through all stages)            │
└────────────────────────────────────────────────────────────────────────┘

STAGE 1: CONTENT INGESTION (Real-Time)
═════════════════════════════════════════════════════════════════════════

Process:
┌─────────────────┐
│ Social Media    │ (Twitter, Instagram, YouTube, Facebook)
│ APIs Running    │ Each collecting data 24/7
└────────┬────────┘
         ↓
┌─────────────────────────────────────┐
│ Bot Service (bot.js)                │
│ • Calls Twitter API with queries    │
│ • Gets recent tweets matching terms │
│ • Extracts: ID, text, author, date  │
└────────┬────────────────────────────┘
         ↓
┌─────────────────────────────────────────────────────────────┐
│ Content Controller:                                         │
│ POST /api/content/ingest                                   │
│                                                             │
│ Input:                                                      │
│ {                                                          │
│   source_type: "twitter",                                 │
│   source_id: "12345",                                     │
│   text: "Tweet about politician",                         │
│   author_id: "67890",                                     │
│   published_at: "2026-05-19T10:00:00Z",                  │
│   engagement: { likes: 100, retweets: 50 }               │
│ }                                                          │
│                                                             │
│ Process:                                                    │
│ 1. Extract req.tenantId from JWT ("bsk")                 │
│ 2. Check if content already exists                        │
│ 3. Create Content record WITH tenant_id                   │
│                                                             │
│ Output (Saved to DB):                                      │
│ {                                                          │
│   id: "content-789",                                      │
│   tenant_id: "bsk",        ← CRITICAL                    │
│   source_type: "twitter",                                │
│   source_id: "12345",                                    │
│   text: "Tweet about politician",                        │
│   author_id: "67890",                                    │
│   published_at: "2026-05-19T10:00:00Z",                 │
│   engagement: { likes: 100, retweets: 50 },              │
│   matched_keywords: [],   ← Initially empty              │
│   is_relevant: false,     ← Initially false              │
│   status: "pending",                                      │
│   created_at: "2026-05-19T10:15:00Z"                    │
│ }                                                          │
│                                                             │
└──────────────────┬──────────────────────────────────────────┘
                   ↓
           Database saved
         (political-saas.content)


STAGE 2: KEYWORD MATCHING (Background Job - Every 5 minutes)
═════════════════════════════════════════════════════════════════════════

Process:
┌──────────────────────────────────┐
│ Scheduled Job (runs every 5 min) │
└────────┬─────────────────────────┘
         ↓
┌─────────────────────────────────────────────────────┐
│ Find pending content for ALL tenants:               │
│ Content.find({                                      │
│   matched_keywords: { $exists: false }              │
│ })                                                  │
│ → Returns: [{tenant_id:"bsk", ...}, {tenant_id:... │
└────────┬────────────────────────────────────────────┘
         ↓
┌─────────────────────────────────────────────────────┐
│ For each content, process by tenant:                │
│                                                      │
│ 1. Load tenant config:                              │
│    Tenant.findOne({id: "bsk"})                      │
│    → monitoring_languages: ["en", "te", "hi"]       │
│    → political_config.politician_name: "Bandi Sanj.."│
│    → political_config.party_name: "BJP"             │
│                                                      │
│ 2. Load keywords for THIS tenant:                    │
│    Keyword.find({                                   │
│      tenant_id: "bsk",   ← ONLY bsk's keywords     │
│      is_active: true                                │
│    })                                                │
│    → Returns: ["Bandi Sanjay", "BJP", "threat", ...]│
│                                                      │
│ 3. Call matching function:                          │
│    matchedKeywords = matchKeywords(                 │
│      content.text,                                  │
│      keywords,                                      │
│      monitoring_languages                           │
│    )                                                │
│    → Returns: ["Bandi Sanjay", "threat"]            │
│                                                      │
│ 4. Update content:                                  │
│    Content.updateOne(                               │
│      { id: "content-789", tenant_id: "bsk" },      │
│      {                                              │
│        matched_keywords: ["Bandi Sanjay", "threat"],│
│        is_relevant: true,                           │
│        updated_at: Date.now()                       │
│      }                                              │
│    )                                                │
│                                                      │
└──────────────────────────────────────────────────────┘
         ↓
    Keywords matched (gating applied)
    Only content with matched_keywords continues


STAGE 3: AI ANALYSIS (Risk Assessment)
═════════════════════════════════════════════════════════════════════════

Process:
┌──────────────────────────────────────────────┐
│ Scheduled Job (runs every 10 minutes)        │
│ Processes matched content (gate-filtered)    │
└────────┬─────────────────────────────────────┘
         ↓
┌───────────────────────────────────────────────────────┐
│ Find relevant content not yet analyzed:               │
│ Content.find({                                        │
│   tenant_id: "bsk",           ← Tenant scoped        │
│   is_relevant: true,                                 │
│   matched_keywords: { $exists: true, $ne: [] },      │
│   analyzed: false                                    │
│ })                                                    │
└────────┬──────────────────────────────────────────────┘
         ↓
┌──────────────────────────────────────────────────┐
│ For each relevant content:                       │
│                                                  │
│ 1. Load tenant AI context:                       │
│    Tenant.findOne({id: "bsk"})                   │
│    → ai_context: "Monitor threats against...    │
│      politician Bandi Sanjay from Karimnagar"   │
│                                                  │
│ 2. Prepare analysis request:                     │
│    {                                             │
│      text: content.text,                         │
│      matched_keywords: [...],                   │
│      politician_name: "Bandi Sanjay Kumar",     │
│      party_name: "BJP",                         │
│      constituency: "Karimnagar",                │
│      state: "Telangana",                        │
│      ai_context: "Monitor threats against...",  │
│      tenant_type: "political"                   │
│    }                                             │
│                                                  │
│ 3. Call OpenAI API:                              │
│    response = await llm.analyze(data)            │
│    → Returns:                                    │
│      {                                           │
│        risk_level: "high",                       │
│        risk_score: 85,                           │
│        category: "threat",                       │
│        reason: "Direct threat to politician...", │
│        tone: "negative",                         │
│        emotion: "anger"                          │
│      }                                           │
│                                                  │
│ 4. Mark content as analyzed:                     │
│    Content.updateOne(                            │
│      {id: "content-789", tenant_id: "bsk"},     │
│      {                                           │
│        analyzed: true,                           │
│        analysis: {                               │
│          risk_level: "high",                     │
│          risk_score: 85,                         │
│          category: "threat",                     │
│          reason: "Direct threat...",             │
│          tone: "negative",                       │
│          emotion: "anger"                        │
│        },                                        │
│        updated_at: Date.now()                    │
│      }                                           │
│    )                                             │
│                                                  │
└──────────────────────────────────────────────────┘
         ↓
    Analysis complete, ready for alert creation


STAGE 4: ALERT GENERATION (Filtering & Flagging)
═════════════════════════════════════════════════════════════════════════

Process:
┌──────────────────────────────────────────┐
│ Scheduled Job (runs every 5 minutes)    │
│ Creates alerts from analyzed content     │
└────────┬─────────────────────────────────┘
         ↓
┌───────────────────────────────────────────────────┐
│ Find analyzed content without alerts:             │
│ Content.find({                                    │
│   tenant_id: "bsk",      ← Tenant scoped         │
│   analyzed: true,                                │
│   alert_created: false                           │
│ })                                                │
└────────┬──────────────────────────────────────────┘
         ↓
┌──────────────────────────────────────────────────────┐
│ For each analyzed content:                           │
│                                                      │
│ 1. Load alert thresholds for tenant:               │
│    Settings.findOne({tenant_id: "bsk"})            │
│    → risk_threshold_high: 70                       │
│    → risk_threshold_medium: 40                     │
│                                                      │
│ 2. Check if should create alert:                    │
│    if (content.analysis.risk_score >= 70) {        │
│      // Create alert                               │
│    }                                                │
│                                                      │
│ 3. Create Alert record:                             │
│    Alert.create({                                   │
│      tenant_id: "bsk",     ← Tenant bound         │
│      content_id: "content-789",                    │
│      risk_level: "high",                           │
│      risk_score: 85,                               │
│      category: "threat",                           │
│      reason: "Direct threat to politician...",     │
│      matched_keywords: ["Bandi Sanjay", "threat"], │
│      source_type: "twitter",                       │
│      author_id: "67890",                           │
│      text: "Tweet about...",                       │
│      engagement: { likes: 100, retweets: 50 },     │
│      tone: "negative",                             │
│      emotion: "anger",                             │
│      status: "new",                                │
│      visibility: "public",                         │
│      created_at: Date.now()                        │
│    })                                              │
│                                                      │
│ 4. Notify dashboard (WebSocket):                    │
│    io.to(`tenant:${req.tenantId}`).emit('new_alert', alert)
│    → Only users of tenant "bsk" see this alert      │
│                                                      │
│ 5. Update content:                                  │
│    Content.updateOne(                               │
│      {id: "content-789", tenant_id: "bsk"},        │
│      { alert_created: true }                        │
│    )                                                │
│                                                      │
└──────────────────────────────────────────────────────┘
         ↓
    Alerts available in dashboard


STAGE 5: REPORT GENERATION (Daily Aggregation)
═════════════════════════════════════════════════════════════════════════

Process:
┌──────────────────────────────────────────────┐
│ Scheduled Job (runs daily at 2:00 AM UTC)   │
│ Aggregates alerts into reports                │
└────────┬─────────────────────────────────────┘
         ↓
┌──────────────────────────────────────────────────────┐
│ For EACH tenant separately:                          │
│                                                       │
│ 1. Query alerts for this tenant + date range:       │
│    Alert.find({                                      │
│      tenant_id: "bsk",           ← Tenant scoped    │
│      created_at: {                                  │
│        $gte: yesterday_start,                        │
│        $lte: yesterday_end                           │
│      }                                               │
│    })                                                │
│    → Returns: 150 alerts for tenant "bsk"           │
│                                                       │
│ 2. Analyze by risk level:                           │
│    high_risk = alerts.filter(a => a.risk_score>=70) │
│    → 50 high-risk alerts                            │
│    medium_risk = alerts.filter(...) → 60             │
│    low_risk = alerts.filter(...) → 40               │
│                                                       │
│ 3. Identify top authors (most problematic):         │
│    reports_by_author = groupByAuthor(alerts)        │
│    → [                                              │
│      { author_id: "auth1", count: 25, avg_score: 75}, │
│      { author_id: "auth2", count: 18, avg_score: 68}, │
│      { author_id: "auth3", count: 12, avg_score: 62}  │
│    ]                                                │
│                                                       │
│ 4. Create Report record:                            │
│    Report.create({                                  │
│      tenant_id: "bsk",          ← Tenant bound     │
│      type: "daily_summary",                         │
│      date: "2026-05-19",                            │
│      total_alerts: 150,                             │
│      high_risk_count: 50,                           │
│      medium_risk_count: 60,                         │
│      low_risk_count: 40,                            │
│      avg_risk_score: 68.5,                          │
│      top_authors: [                                 │
│        {author_id: "auth1", count: 25, avg: 75},    │
│        {author_id: "auth2", count: 18, avg: 68},    │
│        {author_id: "auth3", count: 12, avg: 62}     │
│      ],                                             │
│      platform_breakdown: {                          │
│        twitter: 120,                                │
│        instagram: 20,                               │
│        youtube: 10                                  │
│      },                                             │
│      trend: "increasing",  ← Compare to previous day │
│      created_at: Date.now()                         │
│    })                                               │
│                                                       │
│ 5. Generate PDF Report:                             │
│    pdf = generateReport(report_data)                │
│    s3.upload(pdf, `reports/bsk/2026-05-19.pdf`)    │
│                                                       │
│ 6. Send email to admins:                            │
│    Send to: Settings.findOne({tenant_id:"bsk"})     │
│             .alert_emails                           │
│    Subject: "BSK Campaign - Daily Report 2026-05-19"│
│    Body: Summary + PDF link                         │
│                                                       │
└──────────────────────────────────────────────────────┘
         ↓
    Reports available for download
    Each tenant sees ONLY their own reports
```

---

## 7. ANALYSIS PIPELINE PER TENANT

### 7.1 Political Tenant Analysis Pipeline (Example: BSK)

```
┌─────────────────────────────────────────────────────────────────────────┐
│ POLITICAL SAGA ANALYSIS PIPELINE - TENANT: BSK                          │
│ (Bandi Sanjay Kumar Campaign - Monitoring threats/criticism)            │
└─────────────────────────────────────────────────────────────────────────┘

Configuration (Loaded from Tenant record):
───────────────────────────────────────────
Tenant: {
  id: "bsk",
  slug: "bsk",
  type: "political",
  political_config: {
    politician_name: "Bandi Sanjay Kumar",
    party_name: "BJP",
    constituency: "Karimnagar",
    state: "Telangana",
    monitoring_languages: ["en", "te", "hi"],
    default_keywords: ["Bandi Sanjay", "BJP", "Karimnagar", "threat", "scam"],
    ai_context: "Monitor social media for threats, criticism, and rumors about BJP MP 
                 Bandi Sanjay Kumar from Karimnagar, Telangana. Focus on: safety threats,
                 political attacks, spread of misinformation, and public sentiment analysis."
  }
}

Keywords (Seeded during onboarding, customizable by client):
───────────────────────────────────────────────────────────
{
  tenant_id: "bsk",
  keyword: "Bandi Sanjay",
  category: "politician",
  language: "en",
  weight: 100,
  is_active: true
}

{
  tenant_id: "bsk",
  keyword: "బండి సంజయ్",  ← Telugu version
  category: "politician",
  language: "te",
  weight: 100,
  is_active: true
}

... (more keywords in multiple languages)


ANALYSIS RULES (Applied during risk assessment):
─────────────────────────────────────────────────

Rule 1: Keyword Presence
├─ If mentioned_keywords.length > 0 → is_relevant = true
├─ Create Alert ONLY if relevant

Rule 2: Risk Level Calculation (Political-Specific)
├─ Keywords mentioned + High engagement
│  → Risk score >= 70 → HIGH
├─ Keywords mentioned + Medium engagement
│  → Risk score 40-69 → MEDIUM
├─ Keywords mentioned + Low engagement
│  → Risk score < 40 → LOW
└─ Patterns:
   • Contains threat words → +20 to risk_score
   • Contains "scam/corruption" → +15 to risk_score
   • Negative sentiment → +10 to risk_score
   • High retweets/shares → +5 to risk_score

Rule 3: Category Classification (Political-Specific)
├─ "threat" → If text contains: danger, kill, attack, hurt
├─ "scam" → If text contains: scam, corruption, fraud, bribe
├─ "misinformation" → If LLM detects false claims
├─ "negative_sentiment" → If tone is very negative
├─ "rumor" → If unverified claim about politician
└─ "attack" → Direct political criticism/attack

Rule 4: Sentiment Analysis (Political-Specific)
├─ Analyze: anger, disgust, fear towards politician
├─ Positive: praise, support → Lower risk
├─ Negative: attacks, rumors, threats → Higher risk
└─ Neutral: informational posts → Baseline risk


REAL EXAMPLE: Processing a tweet
─────────────────────────────────

Input Tweet from Twitter API:
{
  id: "1234567890",
  text: "బండి సంజయ్ భారీ గ్రహణ చేస్తున్నాడు. ఈ చెడ్డ నాయకుడిని జైలులో ఉంచాలి!",
  author_id: "user_123",
  created_at: "2026-05-19T14:30:00Z",
  public_metrics: {
    like_count: 2500,
    retweet_count: 1200,
    reply_count: 450
  }
}

Processing Steps:
─────────────────

1. INGESTION
   Content.create({
     tenant_id: "bsk",
     source_type: "twitter",
     source_id: "1234567890",
     text: "బండి సంజయ్ భారీ గ్రహణ...",
     author_id: "user_123",
     published_at: "2026-05-19T14:30:00Z",
     engagement: { likes: 2500, retweets: 1200, replies: 450 },
     matched_keywords: [],
     is_relevant: false,
     status: "pending"
   })

2. KEYWORD MATCHING
   Telugu Keywords loaded:
   ["బండి సంజయ్", "భారీ గ్రహణ", "నాయకుడు", ...]
   
   Matching Algorithm (Telugu = substring match):
   text.includes("బండి సంజయ్") → TRUE
   text.includes("భారీ గ్రహణ") → TRUE
   
   Content.updateOne({
     matched_keywords: ["బండి సంజయ్", "భారీ గ్రహణ"],
     is_relevant: true
   })

3. AI ANALYSIS
   Request to OpenAI:
   {
     text: "బండి సంజయ్ భారీ గ్రహణ చేస్తున్నాడు. ఈ చెడ్డ నాయకుడిని జైలులో ఉంచాలి!",
     matched_keywords: ["బండి సంజయ్", "భారీ గ్రహణ"],
     politician_name: "Bandi Sanjay Kumar",
     party_name: "BJP",
     ai_context: "Monitor threats and criticism against BJP MP Bandi Sanjay Kumar...",
     language: "te",
     analysis_type: "political"
   }
   
   OpenAI Response:
   {
     risk_level: "high",
     risk_score: 82,
     category: "corruption_accusation",
     reason: "Accuses politician of embezzlement (bhaarI grahanam), demands imprisonment",
     tone: "angry",
     emotion: "anger/disgust",
     detected_accusations: ["embezzlement", "corruption"],
     sentiment: "negative",
     engagement_risk: "high" (2500+ likes, 1200+ retweets spreads misinformation)
   }

4. ALERT GENERATION
   Settings for bsk:
   {
     risk_threshold_high: 70,
     risk_threshold_medium: 40
   }
   
   82 >= 70 → Create HIGH ALERT
   
   Alert.create({
     tenant_id: "bsk",
     content_id: "content-xxx",
     risk_level: "high",
     risk_score: 82,
     category: "corruption_accusation",
     reason: "Accuses politician of embezzlement, demands imprisonment",
     matched_keywords: ["బండి సంజయ్", "భారీ గ్రహణ"],
     source_type: "twitter",
     author_id: "user_123",
     text: "బండి సంజయ్ భారీ గ్రహణ చేస్తున్నాడు...",
     engagement: {
       likes: 2500,
       retweets: 1200,
       replies: 450,
       engagement_rate: 0.045
     },
     tone: "angry",
     emotion: "anger/disgust",
     status: "new",
     visibility: "public",
     created_at: now
   })

5. DASHBOARD NOTIFICATION
   WebSocket broadcast:
   io.to("tenant:bsk").emit("new_alert", {
     id: "alert-123",
     risk_level: "high",
     risk_score: 82,
     category: "corruption_accusation",
     text: "బండి సంజయ్ భారీ గ్రహణ...",
     engagement: 2500,
     timestamp: now
   })
   
   → All "bsk" tenant users see notification
   → Other tenants see NOTHING

6. DAILY AGGREGATION (Next day 2:00 AM)
   Report.create({
     tenant_id: "bsk",
     date: "2026-05-19",
     summary: {
       total_alerts: 150,
       high_risk: 42 (including this one),
       medium_risk: 60,
       low_risk: 48,
       avg_risk_score: 68.2
     },
     trending_accusations: [
       { accusation: "corruption", count: 15, avg_risk: 82 },
       { accusation: "nepotism", count: 8, avg_risk: 75 },
       { accusation: "incompetence", count: 5, avg_risk: 62 }
     ],
     top_authors: [
       { author_id: "user_123", posts: 12, avg_risk: 78 },
       { author_id: "user_456", posts: 8, avg_risk: 75 }
     ]
   })
```

### 7.2 Police Tenant Analysis Pipeline (Example: Hydpolice)

```
┌─────────────────────────────────────────────────────────────────────────┐
│ POLICE SAGA ANALYSIS PIPELINE - TENANT: HYDPOLICE                       │
│ (Hyderabad City Police - Intelligence monitoring)                       │
└─────────────────────────────────────────────────────────────────────────┘

Configuration (Loaded from Tenant record):
───────────────────────────────────────────
Tenant: {
  id: "hydpolice",
  slug: "hydpolice",
  type: "police",
  police_config: {
    department_name: "Hyderabad City Police",
    state: "Telangana",
    districts: ["Hyderabad", "Ranga Reddy"],
    commandant_name: "CP Hyderabad",
    ai_context: "Monitor social media for crime patterns, criminal activity, threats to law enforcement,
                 and public safety intelligence in Hyderabad and Ranga Reddy districts. Focus on:
                 crime announcements, criminal suspects, gang activities, drug trafficking, theft,
                 threats to police officers, and public disorder."
  }
}

Keywords (Different from Political):
──────────────────────────────────
{
  tenant_id: "hydpolice",
  keyword: "robbery",
  category: "crime",
  language: "en",
  weight: 100,
  is_active: true
}

{
  tenant_id: "hydpolice",
  keyword: "దోపిడి",  ← Telugu
  category: "crime",
  language: "te",
  weight: 100,
  is_active: true
}

ANALYSIS RULES (Police-Specific):
─────────────────────────────────

Rule 1: Crime Category Detection
├─ "violence" → homicide, assault, stabbing, shooting
├─ "theft" → robbery, burglary, stealing, pickpocketing
├─ "drugs" → trafficking, possession, dealing
├─ "gang_activity" → gang fight, criminal group, mafia
├─ "fraud" → scam, identity theft, cheating
├─ "threats_to_police" → threats to officers, attacks on police
└─ "public_disorder" → riots, protests, vandalism

Rule 2: Risk Scoring (Police-Specific)
├─ Crime confirmed/reported → +30
├─ Location: Hyderabad city center → +15
├─ Location: known crime hotspot → +10
├─ Multiple reports of same incident → +10
├─ Involves organized crime → +20
├─ Officer safety threat → +40
├─ Public threat (mass casualty potential) → +50
└─ Base: All keywords = minimum risk 40

Rule 3: Intelligence Relevance
├─ Identify: suspect profiles, crime patterns
├─ Geo-tagging: extract location mentions
├─ Timeline: sequence of events
├─ Networks: connect related incidents
└─ Trends: emerging crime patterns

Rule 4: Alert Priority (Police Different)
├─ CRITICAL (Score 90+):
│  • Officer in danger
│  • Mass casualty threat
│  • Active crime ongoing
│  → Instant notification to patrol units
│
├─ HIGH (Score 70-89):
│  • Serious crime (robbery, assault)
│  • Suspect profile matching
│  → Notify investigative units
│
├─ MEDIUM (Score 40-69):
│  • Potential crime intelligence
│  • Community concerns
│  → Log for analysis
│
└─ LOW (Score <40):
│  • Minor incidents
│  • General surveillance
│  → Archive


REAL EXAMPLE: Processing a public crime report
──────────────────────────────────────────────

Input from Twitter/Public Source:
{
  id: "9876543210",
  text: "ఒక చిన్న దోపిడి హెచ్చరిక: హైదరాబాద్ నలుసర్ఫ్ కన్నర్ వద్ద ఇవాళ రాత్రి ఒక గ్యాంగ్ దోపిడిని ఆశ్చర్యించింది",
  author_id: "police_tipster",
  created_at: "2026-05-19T22:15:00Z",
  engagement: { likes: 350, retweets: 180, replies: 85 }
}

Translation: "Crime Alert: A gang robbery occurred tonight near Necklace Road, Hyderabad. 
              Armed suspects fled in a motorcycle."

Processing:
───────────

1. INGESTION
   Content.create({
     tenant_id: "hydpolice",
     source_type: "twitter",
     source_id: "9876543210",
     text: "ఒక చిన్న దోపిడి హెచ్చరిక: హైదరాబాద్...",
     author_id: "police_tipster",
     published_at: "2026-05-19T22:15:00Z",
     engagement: { likes: 350, retweets: 180, replies: 85 },
     matched_keywords: [],
     is_relevant: false,
     status: "pending"
   })

2. KEYWORD MATCHING
   Keywords for hydpolice:
   ["దోపిడి", "robbery", "crime", "gang", "నలుసర్ఫ్", ...]
   
   Matching:
   text.includes("దోపిడి") → TRUE
   text.includes("gang") → TRUE
   text.includes("నలుసర్ఫ్") → TRUE
   
   Content.updateOne({
     matched_keywords: ["దోపిడి", "gang", "నలుసర్ఫ్"],
     is_relevant: true
   })

3. AI ANALYSIS (Police-Specific Prompt)
   {
     text: "ఒక చిన్న దోపిడి హెచ్చరిక: హైదరాబాద్ నలుసర్ఫ్...",
     matched_keywords: ["దోపిడి", "gang", "నలుసర్ఫ్"],
     ai_context: "Monitor crime in Hyderabad. Identify: crime type, location, suspects, vehicles...",
     analysis_type: "police_crime"
   }
   
   OpenAI Response:
   {
     risk_level: "high",
     risk_score: 92,
     category: "armed_robbery",
     reason: "Gang robbery reported with armed suspects, victims potential",
     crime_type: "armed_robbery",
     location: "Necklace Road, Hyderabad",
     location_coords: { lat: 17.3850, lng: 78.4867 },
     suspect_count: "unknown",
     vehicle_used: "motorcycle",
     severity: "serious",
     officer_threat: false,
     public_threat: true,
     urgency: "immediate"
   }

4. ALERT GENERATION (Police Priority)
   92 >= 90 → CRITICAL ALERT
   
   Alert.create({
     tenant_id: "hydpolice",
     content_id: "content-yyy",
     risk_level: "critical",  ← Different from political
     risk_score: 92,
     category: "armed_robbery",
     reason: "Gang robbery on Necklace Road with armed suspects",
     matched_keywords: ["దోపిడి", "gang", "నలుసర్ఫ్"],
     crime_type: "armed_robbery",
     location: "Necklace Road, Hyderabad",
     location_coords: { lat: 17.3850, lng: 78.4867 },
     suspect_vehicle: "motorcycle",
     source_type: "twitter",
     author_id: "police_tipster",
     status: "active",  ← For active incidents
     visibility: "confidential",  ← Police-specific
     created_at: now
   })

5. INCIDENT WORKFLOW (Police-Specific)
   Alert auto-triggers:
   ├─ SMS to patrol units at location
   ├─ In-app notification to investigators
   ├─ Auto-create incident record
   ├─ Assign case number
   ├─ Link to related incidents (same area, suspect MO)
   └─ Escalate to command center

6. INTELLIGENCE ANALYSIS (Daily)
   Crime.create({
     tenant_id: "hydpolice",
     date: "2026-05-19",
     crime_summary: {
       total_incidents: 18,
       critical: 2,
       high: 8,
       medium: 5,
       low: 3
     },
     crime_breakdown: {
       armed_robbery: 4,
       theft: 6,
       gang_activity: 3,
       drugs: 2,
       public_disorder: 1,
       threats_to_police: 2
     },
     location_hotspots: [
       { location: "Necklace Road", incidents: 5, avg_risk: 85 },
       { location: "Old City", incidents: 4, avg_risk: 78 },
       { location: "Abids", incidents: 3, avg_risk: 72 }
     ],
     suspect_profiles: [
       { count: 5, pattern: "motorcycle robbers", area: "central" },
       { count: 3, pattern: "gang activity", area: "old_city" }
     ]
   })
```

### 7.3 Parallel Processing (Multiple Tenants Simultaneously)

```
┌──────────────────────────────────────────────────────────────┐
│ Processing Queue: Multiple Tenants at Same Time              │
└──────────────────────────────────────────────────────────────┘

Background Job Start (Every 5 minutes):
─────────────────────────────────────

Content.find({
  matched_keywords: { $exists: false }
})
→ Returns 500 documents from multiple tenants:
  [
    { id: "c1", tenant_id: "bsk", text: "..." },       ← Political tenant 1
    { id: "c2", tenant_id: "congress", text: "..." },   ← Political tenant 2
    { id: "c3", tenant_id: "hydpolice", text: "..." },  ← Police tenant 1
    { id: "c4", tenant_id: "cyberabad", text: "..." },  ← Police tenant 2
    { id: "c5", tenant_id: "bsk", text: "..." },        ← Back to tenant 1
    ...
  ]

Processing Loop (Tenant-Aware):
──────────────────────────────

for each content document:
  
  1. Extract tenant_id from document
  
  2. Load tenant config ONCE (cache for 5 min):
     tenantConfig = cache.get(`tenant:${content.tenant_id}`)
     if (!tenantConfig) {
       tenantConfig = await Tenant.findOne({id: content.tenant_id})
       cache.set(`tenant:${content.tenant_id}`, tenantConfig, 300000)
     }
  
  3. Load keywords for THIS tenant:
     keywords = await Keyword.find({
       tenant_id: content.tenant_id,
       is_active: true
     })
  
  4. Process content with tenant-specific rules:
     if (content.tenant_id.startsWith("hydr") || 
         content.tenant_id.startsWith("cyber")) {
       // Use POLICE rules
     } else {
       // Use POLITICAL rules
     }
  
  5. Update content with results
  
  6. Next document (different tenant)
    
Result: ISOLATED PROCESSING
────────────────────────────

Tenant "bsk" → Keywords: [list A] → Rules: Political → Analysis: A's context
Tenant "congress" → Keywords: [list B] → Rules: Political → Analysis: B's context
Tenant "hydpolice" → Keywords: [list C] → Rules: Police → Analysis: C's context
Tenant "cyberabad" → Keywords: [list D] → Rules: Police → Analysis: D's context

✓ Each tenant's data processed independently
✓ Different keywords per tenant
✓ Different rules per tenant type
✓ Different AI context per tenant
✓ Results completely isolated (tenant_id on every document)
```

---

## 8. API ARCHITECTURE

### 8.1 Complete API Endpoints (Tenant-Scoped)

```
BASE URL: saga.in/api

AUTHENTICATION ENDPOINTS
═══════════════════════════════════════════════════════════════

POST /auth/login
├─ Request: { email, password }
├─ Response: { token, tenant: {...}, user: {...} }
├─ JWT Includes: { userId, tenantId, role }
└─ All subsequent calls use this token

POST /auth/logout
├─ Clears token on frontend
└─ Optional: Blacklist token on backend

POST /super-admin/auth/login
├─ Request: { email, password }
├─ Response: { token } (different JWT with role: superadmin)
└─ Unlocks /super-admin/* routes


SUPER ADMIN ENDPOINTS (Requires role:superadmin)
═══════════════════════════════════════════════════════════════

GET /super-admin/tenants
├─ List all tenants with stats
├─ Authorization: Bearer <super-admin-token>
└─ Response: { tenants: [...], total: N }

POST /super-admin/tenants
├─ Create new tenant (5-step wizard output)
├─ Request: { slug, type, name, political_config|police_config, branding }
├─ Response: { tenant_id, admin_credentials, domain_url }
└─ Creates: Tenant, User (admin), Settings, Keywords

GET /super-admin/tenants/:tenant_id
├─ Get single tenant details
└─ Response: Full tenant config + stats

PUT /super-admin/tenants/:tenant_id
├─ Update tenant config
└─ Request: { name, political_config|police_config, branding }

PUT /super-admin/tenants/:tenant_id/status
├─ Change tenant status (active/suspended/terminated)
└─ Request: { status, reason }


TENANT-SCOPED ENDPOINTS (Requires valid JWT with tenant_id)
═══════════════════════════════════════════════════════════════

CONTENT ENDPOINTS
─────────────────
GET /api/content
├─ Query all content for tenant
├─ Scoped: tenant_id from JWT
├─ Filters: status, source_type, date_range
└─ Response: [{ id, text, matched_keywords, ... }]

POST /api/content/ingest
├─ Add new content
├─ Request: { source_type, text, author_id, ... }
├─ Scoped: tenant_id from JWT
└─ Response: { content_id, status }

GET /api/content/:content_id
├─ Get single content detail
├─ Scoped: tenant_id must match
└─ 403 if tenant mismatch


ALERT ENDPOINTS
───────────────
GET /api/alerts
├─ Query all alerts for tenant
├─ Scoped: tenant_id from JWT
├─ Gate filter: matched_keywords { $exists, $ne: [] }
├─ Pagination: page, limit
└─ Response: [{ id, risk_score, category, ... }]

GET /api/alerts/count
├─ Count alerts by status/risk_level
├─ Scoped: tenant_id from JWT
└─ Response: { total: N, by_status: {...}, by_risk: {...} }

GET /api/alerts/:alert_id
├─ Get alert detail
├─ Scoped: tenant_id must match
└─ Response: Full alert with analysis


REPORT ENDPOINTS
────────────────
GET /api/reports
├─ Query all reports for tenant
├─ Scoped: tenant_id from JWT
├─ Filters: type, date_range
└─ Response: [{ id, type, summary, ... }]

GET /api/reports/:report_id/download
├─ Download PDF report
├─ Scoped: tenant_id must match
└─ Returns: PDF file


KEYWORD ENDPOINTS
─────────────────
GET /api/keywords
├─ List all keywords for tenant
├─ Scoped: tenant_id from JWT
└─ Response: [{ keyword, category, language, weight, ... }]

POST /api/keywords
├─ Create new keyword
├─ Request: { keyword, category, language, weight }
├─ Scoped: tenant_id from JWT
└─ Response: { keyword_id }

PUT /api/keywords/:keyword_id
├─ Update keyword
└─ Scoped: tenant_id must match

DELETE /api/keywords/:keyword_id
├─ Delete keyword
└─ Scoped: tenant_id must match


SETTINGS ENDPOINTS
──────────────────
GET /api/settings
├─ Get tenant settings
├─ Scoped: tenant_id from JWT (per-tenant)
└─ Response: { risk_thresholds, alert_emails, ... }

PUT /api/settings
├─ Update tenant settings
├─ Request: { risk_threshold_high, alert_emails, ... }
├─ Scoped: tenant_id from JWT (per-tenant)
└─ Response: Updated settings


TENANT CONFIG ENDPOINT
──────────────────────
GET /api/tenant/config
├─ Get tenant branding + config
├─ NO AUTH REQUIRED (uses JWT if present, else subdomain)
├─ Response: { tenant, branding, political_config|police_config }
└─ Used by frontend on load

PUT /api/tenant/branding
├─ Update tenant branding
├─ Request: { app_name, colors, logo_url, ... }
├─ Scoped: tenant_id from JWT
└─ Response: Updated branding


ANALYTICS ENDPOINTS
────────────────────
GET /api/analytics/dashboard
├─ Get dashboard stats
├─ Scoped: tenant_id from JWT
└─ Response: { alerts_today, trends, top_authors, ... }

GET /api/analytics/trends
├─ Get keyword/category trends over time
├─ Scoped: tenant_id from JWT
├─ Filters: date_range, category
└─ Response: [{ category, count, trend, ... }]

GET /api/analytics/risk-timeline
├─ Get risk score timeline
├─ Scoped: tenant_id from JWT
└─ Response: [{ date, high_count, medium_count, low_count }]


WEBHOOK ENDPOINTS
─────────────────
POST /api/webhooks/twitter
├─ Ingest tweets from Twitter (v2 API)
├─ Signature verification: Twitter API signature
├─ Scoped: tenant_id from X-Tenant-Header or JWT
└─ Creates Content record automatically

POST /api/webhooks/instagram
├─ Ingest Instagram posts
└─ Same pattern as Twitter

[Similar for other platforms]
```

### 8.2 Request/Response Examples

```
EXAMPLE 1: Login Request
════════════════════════

POST /auth/login
Content-Type: application/json

{
  "email": "admin@example.com",
  "password": "password123"
}

Response 200:
{
  "status": "success",
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
  "tenant": {
    "id": "bsk",
    "slug": "bsk",
    "type": "political",
    "name": "Bandi Sanjay Kumar Watch"
  },
  "user": {
    "id": "user-456",
    "email": "admin@example.com",
    "role": "tenant_admin"
  }
}

JWT Payload (decoded):
{
  "sub": "user-456",
  "userId": "user-456",
  "tenantId": "bsk",
  "role": "tenant_admin",
  "iat": 1719820800,
  "exp": 1719907200
}


EXAMPLE 2: Fetch Alerts with Tenant Scoping
═════════════════════════════════════════════

GET /api/alerts?page=1&limit=20
Authorization: Bearer eyJhbGc...
Host: saga.in

Backend Processing:
1. Verify JWT → decode tenantId: "bsk"
2. Check Tenant → status: "active"
3. Check User → tenant_id: "bsk"
4. Execute query:
   Alert.find({
     tenant_id: "bsk",              ← Automatically scoped
     matched_keywords: { $exists: true, $ne: [] }  ← Gate filter
   })
   .sort({ created_at: -1 })
   .skip(0)
   .limit(20)

Response 200:
{
  "status": "success",
  "data": [
    {
      "id": "alert-123",
      "tenant_id": "bsk",
      "risk_level": "high",
      "risk_score": 85,
      "category": "threat",
      "text": "Bandi Sanjay is...",
      "matched_keywords": ["Bandi Sanjay", "threat"],
      "engagement": { "likes": 2500, "retweets": 1200 },
      "created_at": "2026-05-19T10:15:00Z"
    },
    ...
  ],
  "total": 42,
  "page": 1,
  "limit": 20,
  "tenant_scoped": true  ← Confirms scoping
}

Important: Response ONLY contains "bsk" data
           Other tenants' data never included
           Database enforced via compound index


EXAMPLE 3: Super Admin Creates Tenant
══════════════════════════════════════

POST /super-admin/tenants
Authorization: Bearer <superadmin-token>
Content-Type: application/json

{
  "slug": "kcr",
  "type": "political",
  "plan": "professional",
  "name": "KCR Campaign Watch",
  "client_name": "KCR Office",
  "client_email": "kcr@example.com",
  "client_phone": "+91-9999999999",
  "political_config": {
    "politician_name": "K. Chandrashekar Rao",
    "party_name": "TRS",
    "constituency": "Nizamabad",
    "state": "Telangana",
    "monitoring_languages": ["en", "te", "hi"],
    "default_keywords": ["KCR", "TRS", "Telangana", "threat", "scam"],
    "ai_context": "Monitor social media for threats and criticism..."
  },
  "branding": {
    "app_name": "KCR Watch",
    "primary_color": "#FF6B00",
    "secondary_color": "#1E40AF",
    "accent_color": "#10B981"
  }
}

Backend Processing:
1. Verify super-admin JWT → role: "superadmin"
2. Check slug "kcr" uniqueness → OK
3. Create Tenant record
4. Create User record (tenant_admin role, tenant_id: "kcr")
5. Create Settings record (tenant_id: "kcr", per-tenant)
6. Seed Keywords from default_keywords (tenant_id: "kcr")
7. Send email with credentials

Response 201:
{
  "status": "success",
  "data": {
    "tenant_id": "kcr-uuid",
    "slug": "kcr",
    "domain": "saga.in (login with email: kcr-admin@example.com)",
    "admin_credentials": {
      "email": "kcr-admin@example.com",
      "temp_password": "Temp@Pass123!",
      "first_login_required": true
    },
    "message": "Tenant created successfully. Share credentials with client."
  }
}

Result:
• Tenant "kcr" isolated from "bsk" in database
• All queries for "bsk" → won't include "kcr" data
• All queries for "kcr" → won't include "bsk" data
• Both tenants in same MongoDB database (political-saas)
```

---

## 9. FRONTEND ARCHITECTURE

### 9.1 Tenant-Aware Bootstrap

```
App Load Sequence:
═════════════════

1. User opens saga.in
   ↓
2. React App Mounts
   ├─ App.js → Renders <TenantProvider>
   └─ TenantProvider initializes
       ↓
3. TenantProvider.useEffect() fires on mount
   ├─ Fetch /api/tenant/config (NO auth needed)
   └─ Backend extracts tenant_id from JWT (if exists) or returns public tenant info
       ↓
4. If No JWT (first load):
   ├─ Frontend DOESN'T know tenant yet
   ├─ Redirect to /login
   └─ User enters credentials
       ↓
5. Login Request:
   ├─ POST /auth/login { email, password }
   ├─ Backend returns JWT with tenant_id
   ├─ Frontend stores JWT in localStorage
   ├─ Frontend adds JWT to all future requests (Authorization header)
   └─ Redirect to /dashboard
       ↓
6. Dashboard Load:
   ├─ App.js detects JWT in localStorage
   ├─ Fetches /api/tenant/config WITH JWT
   ├─ Backend validates JWT → extracts tenant_id → returns tenant config
   ├─ TenantProvider receives tenant config
   ├─ Applies branding (colors, logo, app_name)
   ├─ Sets document.title
   ├─ Makes tenant available via useTenant() hook
   └─ Dashboard renders with tenant-specific content
       ↓
7. User Navigation:
   ├─ All API calls automatically include JWT in header
   ├─ Backend validates JWT on every request
   ├─ All queries scoped to tenant_id from JWT
   ├─ Frontend components use useTenant() to access tenant config
   └─ Data displayed is ONLY current tenant's data


Code Flow:
══════════

// App.js
import { TenantProvider } from './context/TenantContext'

function App() {
  return (
    <TenantProvider>
      <Router>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/dashboard" element={<ProtectedRoute><Dashboard /></ProtectedRoute>} />
          {/* More routes */}
        </Routes>
      </Router>
    </TenantProvider>
  )
}


// TenantContext.jsx
import { createContext, useEffect, useState } from 'react'
import axios from 'axios'

export const TenantContext = createContext()

export const TenantProvider = ({ children }) => {
  const [tenant, setTenant] = useState(null)
  const [branding, setBranding] = useState(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const fetchTenantConfig = async () => {
      try {
        const response = await axios.get('/api/tenant/config')
        const { tenant: tenantData, branding: brandingData } = response.data.data

        setTenant(tenantData)
        setBranding(brandingData)

        // Apply CSS variables
        const root = document.documentElement
        root.style.setProperty('--primary-color', brandingData.primary_color)
        root.style.setProperty('--secondary-color', brandingData.secondary_color)
        root.style.setProperty('--accent-color', brandingData.accent_color)

        // Set document title
        document.title = brandingData.app_name || 'SAGA'
      } catch (err) {
        console.error('Failed to load tenant config:', err)
      } finally {
        setLoading(false)
      }
    }

    fetchTenantConfig()
  }, [])

  return (
    <TenantContext.Provider value={{ tenant, branding, loading }}>
      {children}
    </TenantContext.Provider>
  )
}


// useTenant hook
import { useContext } from 'react'
import { TenantContext } from '../context/TenantContext'

export const useTenant = () => {
  const context = useContext(TenantContext)
  if (!context) {
    throw new Error('useTenant must be used within TenantProvider')
  }
  return context
}


// Example component using tenant data
import { useTenant } from '../hooks/useTenant'

function Dashboard() {
  const { tenant, branding } = useTenant()

  return (
    <div style={{ '--primary-color': branding.primary_color }}>
      <header>
        <img src={branding.logo_url} alt="logo" />
        <h1>{branding.app_name}</h1>
      </header>
      <main>
        {tenant.type === 'political' && (
          <p>Monitoring: {tenant.political_config.politician_name}</p>
        )}
        {tenant.type === 'police' && (
          <p>Department: {tenant.police_config.department_name}</p>
        )}
      </main>
    </div>
  )
}
```

---

## 10. SECURITY MODEL

### 10.1 Multi-Layer Security Architecture

```
┌──────────────────────────────────────────────────────────┐
│ LAYER 1: JWT SIGNATURE VERIFICATION (Cryptographic)    │
├──────────────────────────────────────────────────────────┤
│                                                          │
│ Every request includes JWT in Authorization header      │
│                                                          │
│ Verification Process:                                   │
│ 1. Extract token from "Bearer <token>"                  │
│ 2. Split by "." → [header, payload, signature]          │
│ 3. Compute: HMACSHA256(header.payload, JWT_SECRET)      │
│ 4. Compare computed signature with provided signature   │
│ 5. If mismatch → 401 Unauthorized (token tampered)      │
│                                                          │
│ Security Benefit:                                       │
│ ✓ Attacker cannot forge token without JWT_SECRET       │
│ ✓ Attacker cannot modify token claims without detection│
│ ✓ Token integrity cryptographically guaranteed         │
│                                                          │
└──────────────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────────────┐
│ LAYER 2: TENANT ID BINDING (Identity Verification)     │
├──────────────────────────────────────────────────────────┤
│                                                          │
│ JWT Payload includes tenantId: "bsk"                    │
│                                                          │
│ Verification Process:                                   │
│ 1. Extract tenantId from JWT: "bsk"                     │
│ 2. Query database: Tenant.findOne({id: "bsk"})          │
│ 3. Check status: must be "trial" or "active"            │
│ 4. If not found or suspended → 403 Forbidden            │
│                                                          │
│ Security Benefit:                                       │
│ ✓ Validates tenant still exists and is active          │
│ ✓ Prevents access after tenant suspended               │
│ ✓ Catches revoked/deleted tenants                       │
│                                                          │
│ Example Attack Prevention:                              │
│ Attacker: "I'll modify JWT to change tenantId from     │
│           'bsk' to 'congress' and see their data"       │
│ Defense: Modified JWT fails signature verification      │
│          → 401 Unauthorized                             │
│                                                          │
└──────────────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────────────┐
│ LAYER 3: TENANT-USER CONSISTENCY CHECK (Role Validation)│
├──────────────────────────────────────────────────────────┤
│                                                          │
│ Verification Process:                                   │
│ 1. Extract userId from JWT: "user-456"                  │
│ 2. Extract tenantId from JWT: "bsk"                     │
│ 3. Query: User.findOne({id: "user-456"})                │
│ 4. Verify: user.tenant_id === JWT.tenantId ("bsk")      │
│ 5. Verify: user.is_active === true                      │
│ 6. If mismatch → 403 Forbidden (tenant inconsistency)   │
│                                                          │
│ Security Benefit:                                       │
│ ✓ Cross-checks JWT tenantId against DB tenant_id       │
│ ✓ Prevents token reuse across tenants                  │
│ ✓ Catches disabled/deleted users                        │
│                                                          │
│ Example Attack Prevention:                              │
│ Attacker: "I'll steal 'bsk' admin's JWT and use it     │
│           to access 'congress' data by modifying JWT"   │
│ Defense: JWT modification fails signature check         │
│          OR if attacker forges new token:               │
│          User DB lookup shows user.tenant_id = "bsk"    │
│          while JWT claims tenantId = "congress"         │
│          → Mismatch detected → 403 Forbidden            │
│                                                          │
└──────────────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────────────┐
│ LAYER 4: QUERY SCOPING (Data-Level Enforcement)        │
├──────────────────────────────────────────────────────────┤
│                                                          │
│ EVERY query includes tenant_id filter                   │
│                                                          │
│ Correct:                                                │
│ Alert.find({                                            │
│   tenant_id: req.tenantId,   ← ALWAYS required          │
│   status: 'active'                                      │
│ })                                                      │
│                                                          │
│ Wrong (security vulnerability):                         │
│ Alert.find({ status: 'active' })  ← MISSING tenant_id  │
│ → Returns ALL tenants' active alerts!                   │
│                                                          │
│ Security Benefit:                                       │
│ ✓ Even if previous layers compromised, query scoped    │
│ ✓ Database enforces tenant boundary                    │
│ ✓ All indexes compound with tenant_id for speed        │
│                                                          │
│ Database Indexes:                                       │
│ • {tenant_id: 1}                → Fast tenant lookups   │
│ • {tenant_id: 1, created_at: -1} → Sorted by tenant    │
│ • {tenant_id: 1, status: 1}      → Filtered by status  │
│                                                          │
│ Query Execution:                                        │
│ Request: GET /api/alerts?status=active                 │
│ (JWT tenantId = "bsk")                                  │
│                                                          │
│ DB Query:                                               │
│ Alert.find({                                            │
│   tenant_id: "bsk",        ← From JWT                   │
│   status: "active"                                      │
│ })                                                      │
│ .hint({ tenant_id: 1, status: 1 })  ← Use compound idx │
│                                                          │
│ Time: 50ms (index hit)                                  │
│ vs. 5000ms (full collection scan without index)         │
│                                                          │
│ Result: Only "bsk" data returned                        │
│         "congress" data unreachable even with bug       │
│                                                          │
└──────────────────────────────────────────────────────────┘

Result of 4-Layer Security:
═══════════════════════════

Attacker Scenario 1: Forge JWT to access different tenant
├─ Layer 1: Signature verification fails
├─ Result: 401 Unauthorized
└─ Success prevented ✓

Attacker Scenario 2: Modify JWT claims in valid token
├─ Layer 1: Signature verification fails
├─ Result: 401 Unauthorized
└─ Success prevented ✓

Attacker Scenario 3: Steal valid JWT and use as-is
├─ Layer 2: Tenant validation checks (still valid)
├─ Layer 3: User consistency check (still matches)
├─ Layer 4: Query scoped to JWT's original tenantId
└─ Success prevented (data isolation enforced) ✓

Attacker Scenario 4: Get past all checks via bug in middleware
├─ Layer 4: Query scoping enforces limit at database level
├─ Query missing tenant_id caught in code review
└─ Success prevented (defense in depth) ✓
```

### 10.2 Data Isolation Guarantee

```
Query Isolation Rule:
════════════════════

For ANY query Q on ANY collection C:
Q must include { tenant_id: req.tenantId } as a filter

If violated:
❌ WRONG: Content.find({source_type: "twitter"})
   → Returns twitter content from ALL tenants
   → Severe data leak

✅ CORRECT: Content.find({
     tenant_id: req.tenantId,
     source_type: "twitter"
   })
   → Returns twitter content from ONLY req.tenantId tenant
   → Isolation enforced

Code Review Checklist:
─────────────────────
For EVERY controller function:
□ Query includes { tenant_id: req.tenantId }?
□ Aggregation pipeline filters by tenant_id first?
□ Bulk operations scoped to tenant?
□ Aggregation $lookup includes tenant_id filter?
□ Indexes include tenant_id as first field?
□ Tests verify cross-tenant queries fail?

Example: Safe Aggregation Pipeline
───────────────────────────────────

Alert.aggregate([
  {
    $match: {
      tenant_id: req.tenantId,    ← FIRST STAGE
      risk_level: "high"
    }
  },
  {
    $group: {
      _id: "$category",
      count: { $sum: 1 }
    }
  },
  {
    $sort: { count: -1 }
  }
])
// Result: Only high-risk alerts from THIS tenant
```

---

## 11. COMPLETE IMPLEMENTATION CHECKLIST

### Phase 1: Foundation (Weeks 1-2)

**Backend:**
- [ ] Create `models/Tenant.js`
- [ ] Create `models/SuperAdmin.js`
- [ ] Create `models/Influencer.js` (Phase 6, add now)
- [ ] Create `models/ViralCampaign.js` (Phase 6, add now)
- [ ] Modify `models/User.js` - add tenant_id, tenant_admin role
- [ ] Modify `models/Settings.js` - per-tenant instead of global
- [ ] Add tenant_id to Alert, Content, Source, Keyword, Report, Grievance, Event, POI, Analysis
- [ ] Add tenant_id to all remaining 25+ models
- [ ] Create `middleware/jwtMiddleware.js` - JWT verification + tenant extraction
- [ ] Create `middleware/tenantValidationMiddleware.js` - validate tenant exists
- [ ] Create `routes/tenantRoutes.js` - GET /api/tenant/config
- [ ] Create `routes/superAdminRoutes.js` - POST /api/super-admin/auth/login
- [ ] Create `controllers/superAdminController.js` - login function
- [ ] Create `scripts/migrate-add-tenant-id.js` - backfill data
- [ ] Run migration: DEFAULT_TENANT_SLUG=bsk npm run migrate
- [ ] Add compound indexes on all models: {tenant_id: 1, created_at: -1}

**Frontend:**
- [ ] Create `context/TenantContext.jsx`
- [ ] Create `hooks/useTenant.js`
- [ ] Wrap `App.js` in TenantProvider
- [ ] Modify `App.js` to add /super-admin routes

**Testing:**
- [ ] Unit test: JWT verification with valid/invalid tokens
- [ ] Unit test: Tenant validation (found, not found, suspended)
- [ ] Integration test: Query scoping (data isolation)
- [ ] Integration test: Cross-tenant access attempt fails

**Verification:**
- [ ] Query Content.find({tenant_id: "bsk"}) returns only bsk data
- [ ] JWT contains tenantId field
- [ ] Tenant middleware extracts tenantId correctly
- [ ] User record has tenant_id field
- [ ] Settings is now per-tenant (not global singleton)

---

### Phase 2: Super Admin Panel (Weeks 3-4)

**Backend:**
- [ ] Complete `superAdminController.js` with: listTenants, createTenant, getTenantDetail, updateTenant, updateTenantStatus
- [ ] Complete `superAdminRoutes.js` with all CRUD endpoints
- [ ] Create tenant creation service (Tenant + User + Settings + Keywords)
- [ ] Configure SMTP for email notifications

**Frontend:**
- [ ] Create `pages/SuperAdmin/SuperAdminLogin.jsx`
- [ ] Create `pages/SuperAdmin/SuperAdminLayout.jsx`
- [ ] Create `pages/SuperAdmin/TenantList.jsx`
- [ ] Create `pages/SuperAdmin/TenantOnboard.jsx` (5-step wizard)
- [ ] Create `pages/SuperAdmin/TenantDetail.jsx`

**Testing:**
- [ ] Super admin login works
- [ ] Create tenant via wizard works
- [ ] Tenant record created in DB
- [ ] User (tenant_admin) created with correct tenant_id
- [ ] Settings record created per-tenant
- [ ] Keywords seeded correctly

**Verification:**
- [ ] Can login to /super-admin/login
- [ ] Can view all tenants
- [ ] Can create new tenant
- [ ] New tenant appears in list immediately

---

### Phase 3: Tenant Branding & Bootstrap (Week 5)

**Backend:**
- [ ] Add PUT /api/tenant/branding endpoint
- [ ] Add POST /api/tenant/tutorial/dismiss endpoint

**Frontend:**
- [ ] Enhance TenantContext to fetch and apply branding
- [ ] Create CSS variables from branding colors
- [ ] Set dynamic document.title from branding
- [ ] Load logo from branding.logo_url

**Verification:**
- [ ] Navigate to app → branding loads from tenant config
- [ ] Colors applied from CSS variables
- [ ] Title changes per tenant
- [ ] Logo displays correctly

---

### Phase 4: First-Login Experience (Week 6)

**Backend:**
- [ ] Add /api/tenant/branding endpoint if not done

**Frontend:**
- [ ] Create `components/BrandingWizard.jsx`
- [ ] Create `components/Tutorial/TutorialOverlay.jsx`
- [ ] Create `components/Tutorial/tutorialSteps.js`
- [ ] Force branding wizard on first login
- [ ] Show tutorials on page visits

**Verification:**
- [ ] New user login → branding wizard appears
- [ ] Can customize colors and logo
- [ ] Tutorial overlays appear on first page visit
- [ ] Tutorials dismissible

---

### Phase 5: Dynamic Config Cleanup (Weeks 7-8)

**Backend (50+ files):**
- [ ] Replace hardcoded politician names with tenant.political_config.politician_name
- [ ] Replace hardcoded party names with tenant.political_config.party_name
- [ ] Replace hardcoded states/locations with tenant config
- [ ] Replace hardcoded AI prompts with tenant.ai_context
- [ ] Remove sources_list.json seed file

**Frontend (40+ files):**
- [ ] Replace hardcoded politician names with useTenant()
- [ ] Replace hardcoded locations with useTenant()
- [ ] Update all pages to use tenant branding

**Verification:**
- [ ] Create second political tenant with different politician
- [ ] Verify first tenant shows first politician
- [ ] Verify second tenant shows second politician
- [ ] No hardcoding leaks between tenants

---

### Phase 6: Go Viral Stubs (Week 8)

**Backend:**
- [ ] Add POST /api/viral-campaigns → 501 Not Implemented
- [ ] Add GET /api/viral-campaigns → 501 Not Implemented
- [ ] Add PUT /api/viral-campaigns/:id/assign → 501 Not Implemented

**Frontend:**
- [ ] Add "Go Viral" menu item
- [ ] Show "Coming Soon" placeholder

**Verification:**
- [ ] Stub endpoints return 501
- [ ] "Go Viral" menu visible but disabled

---

## SUMMARY

This document defines a **complete, production-ready multi-tenant SaaS platform** built on:

✅ **JWT-Based Tenant Resolution** — No subdomains, credentials drive tenant isolation  
✅ **Data Linking via tenant_id** — Every document tagged with its tenant  
✅ **4-Layer Security** — JWT signature, tenant validation, user consistency, query scoping  
✅ **Multi-Tenant Pipelines** — Content → Matching → Analysis → Alerts → Reports (per tenant)  
✅ **Isolated Analysis** — Political vs Police rules applied per tenant type  
✅ **Single Domain Architecture** — saga.in serves all clients  
✅ **Complete API Specification** — All endpoints with examples  
✅ **6-Phase Implementation** — Clear roadmap from foundation to Go Viral stubs  

**Start with Phase 1. All code templates and security patterns are above.**

🚀 **Ready to implement!**
