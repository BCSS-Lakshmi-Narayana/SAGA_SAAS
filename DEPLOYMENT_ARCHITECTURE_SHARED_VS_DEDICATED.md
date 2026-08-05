# SAGA — Multi‑Tenancy & Dedicated Deployment Architecture

**Purpose:** Explain how the platform runs today (shared central DB, `tenant_id` filtering) and how to deliver the **same product to a client on their own server, their own database, under their own control** — including how to **initiate, provision and onboard** such a client.

**Audience:** Engineering, DevOps, Solution/Onboarding.

---

## 0. TL;DR

- **Today = "Pool" model.** One central MongoDB, every tenant's rows tagged with `tenant_id`, isolated by the `withTenant()` filter. We host and control everything.
- **New need = "Silo" model.** A client (e.g. a Police dept) gets the **whole stack on their infrastructure with their own DB**, fully under their control, no central access from us.
- **The important part: it is the *same codebase*.** Silo is reached by **configuration, not a rewrite** — point the app at the client's DB and pin it to a single tenant. The isolation code path (`withTenant`) is unchanged.

| | **Pool (today)** | **Silo (dedicated)** |
|---|---|---|
| Database | 1 shared, `tenant_id` column | 1 per client, no `tenant_id` sharing |
| Tenants per instance | Many | Exactly one |
| Hosting / control | Ours | Client's |
| Onboarding | Superadmin creates a Tenant row | Provision infra + deploy + seed 1 tenant |
| Data isolation | Logical (query filter) | Physical (separate DB + server) |
| Updates | We deploy once, all tenants get it | Per‑client release rollout |

---

## 1. Current Architecture — "Pool" (Shared DB, `tenant_id`)

One deployment serves many tenants. Each browser reaches its tenant by **subdomain**; the backend resolves that to a `tenant_id` and every DB query is filtered by it.

```mermaid
flowchart TB
    subgraph Clients["Tenant users (browsers)"]
        A["bsk.saga.in"]
        B["police-x.saga.in"]
        C["party-y.saga.in"]
    end

    subgraph Cloud["OUR Cloud (single deployment)"]
        NGINX["Nginx reverse proxy · TLS · subdomain routing"]

        subgraph Apps["Application processes (PM2)"]
            SA["Superadmin (control plane) :4000"]
            POL["Political/State backend :8002"]
            POLICE["Police backend :8000"]
        end

        subgraph AI["Shared AI / ingestion"]
            OLL["Ollama LLM :11434"]
            ENG["Blura-Engine RSS workers (per tenant via TENANT_ID)"]
        end

        DB[("Central MongoDB :27017<br/>ALL tenants, rows tagged tenant_id")]
    end

    A --> NGINX
    B --> NGINX
    C --> NGINX
    NGINX --> SA
    NGINX --> POL
    NGINX --> POLICE
    SA --> DB
    POL --> DB
    POLICE --> DB
    POL --> OLL
    POLICE --> OLL
    ENG --> DB
    ENG --> OLL
```

**Key properties**
- **One MongoDB** (`MONGODB_URI` + `DB_NAME`) holds every tenant's data in shared collections.
- **Superadmin** is the central control plane: it provisions tenants and can act on any of them.
- **Blura-Engine** RSS workers run one process per tenant (`TENANT_ID`) but write to the same central DB.

### 1.1 How a request is bound to a tenant (isolation mechanics)

Every protected request passes the same middleware chain; the tenant is derived from the **host**, validated, then enforced on the query.

```mermaid
sequenceDiagram
    participant U as Browser (bsk.saga.in)
    participant N as Nginx
    participant T as tenantMiddleware
    participant V as tenantValidationMiddleware
    participant P as protect (JWT auth)
    participant H as withTenant(req, filter)
    participant DB as MongoDB

    U->>N: GET /api/unrest/overview
    N->>T: forward
    T->>T: host "bsk" → findTenantBySlug → req.tenantId (UUID)
    T->>V: next()
    V->>V: tenant active? (else 403)
    V->>P: next()
    P->>P: verify JWT → req.user; req.tenantId = jwt.tenantId
    P->>H: controller runs query
    H->>DB: find({ ...filter, tenant_id: req.tenantId })
    DB-->>U: ONLY this tenant's rows
```

- **Slug resolution** (`tenantMiddleware`): a real subdomain always wins; with no subdomain (localhost, bare IP, apex) it falls back to the `X-Tenant-Slug` header or **`DEFAULT_TENANT_SLUG`** env. ← *this env is the hook that makes single‑tenant mode possible.*
- **`withTenant(req, filter)`** is **fail‑closed**: if no tenant is resolved it injects `tenant_id: "__NO_TENANT__"` so the query returns **nothing** instead of everything.

### 1.2 Logical isolation inside one database

```mermaid
flowchart LR
    subgraph DB["Central MongoDB — one collection e.g. grievances"]
        R1["{ tenant_id: A, ... }"]
        R2["{ tenant_id: A, ... }"]
        R3["{ tenant_id: B, ... }"]
        R4["{ tenant_id: C, ... }"]
    end
    QA["Tenant A request<br/>withTenant → tenant_id: A"] --> R1
    QA --> R2
    QB["Tenant B request<br/>withTenant → tenant_id: B"] --> R3
```

Isolation is **logical** — enforced by discipline in code (every query must go through `withTenant`). Strong and cheap, but all data physically co‑resides. That co‑residence is exactly what some clients cannot accept — which is why the Silo model exists.

---

## 2. Target Architecture — "Silo" (Dedicated DB, Client‑controlled)

The client gets the **entire stack on their own server(s), with their own MongoDB**, isolated from us and from every other client. There is **no central `tenant_id` sharing** because there is only one tenant on the box.

```mermaid
flowchart TB
    subgraph CA["CLIENT A infrastructure (their control)"]
        NA["Nginx · client domain · TLS"]
        BA["SAGA backend (single-tenant)"]
        FA["SAGA frontend build"]
        EA["Blura-Engine (TENANT_ID = A)"]
        OA["Ollama (their GPU)"]
        DA[("MongoDB — Client A ONLY")]
        NA --> BA --> DA
        BA --> OA
        EA --> DA
    end

    subgraph CB["CLIENT B infrastructure (their control)"]
        NB["Nginx · client domain · TLS"]
        BB["SAGA backend (single-tenant)"]
        DB2[("MongoDB — Client B ONLY")]
        NB --> BB --> DB2
    end

    subgraph US["OUR role = software vendor only"]
        REL["Release artifacts / container images"]
        SUP["Support & updates (no data access)"]
    end

    REL -. deploy/upgrade .-> BA
    REL -. deploy/upgrade .-> BB
    SUP -. optional heartbeat/license .-> BA
```

**What changes vs. Pool**
- **Database:** a private MongoDB on the client's infra (`MONGODB_URI` → their host). No other tenant's data exists in it.
- **Control plane:** no central Superadmin reaching in. The client's **own tenant admin** manages users/permissions locally (Access Management + RBAC already support this).
- **AI + ingestion:** the client runs their **own Ollama** and **own Blura-Engine** — no shared GPU, no shared queue.
- **Ownership:** we become a **software vendor** delivering releases; we do not host or access their data.

**What stays identical**
- The **application code** — same backend, same frontend, same `withTenant` isolation path.
- The **tenant model** — there is still exactly one `Tenant` document; every query still carries its `tenant_id`. (Isolation code doesn't know or care that it's the only tenant.)

---

## 3. The Core Design Principle — One Codebase, Config‑Switched

We do **not** fork the product. A single environment variable decides whether the box is pooled or dedicated, and the tenant‑resolution step honors it.

```mermaid
flowchart TB
    REQ["Incoming request"] --> MODE{DEPLOYMENT_MODE}
    MODE -->|shared| SUB["Resolve tenant from SUBDOMAIN slug"]
    MODE -->|dedicated| PIN["Force tenant = DEFAULT_TENANT_SLUG<br/>(ignore host)"]
    SUB --> WT["withTenant(req, filter)"]
    PIN --> WT
    WT --> Q["Mongo query scoped to tenant_id"]
```

In **dedicated** mode the app is pinned to one tenant via `DEFAULT_TENANT_SLUG`, so it works on a bare domain/IP with no subdomain scheme, and the client's DB only ever holds that tenant.

### 3.1 Configuration matrix (the whole difference is here)

| Variable | Pool (shared) | Silo (dedicated) |
|---|---|---|
| `DEPLOYMENT_MODE` | `shared` | `dedicated` |
| `MONGODB_URI` / `DB_NAME` | our central cluster | **client's own MongoDB** |
| `DEFAULT_TENANT_SLUG` | unset (subdomain decides) | **the client's single slug** |
| `TENANT_ID` (Blura-Engine) | one per tenant | the single tenant |
| `OLLAMA_BASE_URL` | our shared Ollama | **client's Ollama** |
| `JWT_SECRET` | ours | **client‑unique** |
| Superadmin app | deployed (central) | **not deployed** (or a local‑only admin) |
| Branding / domain | `*.saga.in` | client's domain |

> Implementation note: `DEPLOYMENT_MODE` is the one small addition to formalize this. Today the same effect is already achievable because `tenantMiddleware` falls back to `DEFAULT_TENANT_SLUG` when there's no subdomain — dedicated mode simply makes that binding explicit and unconditional.

---

## 4. Onboarding Flows

### 4.1 Pool onboarding (today, for reference)

```mermaid
sequenceDiagram
    participant OPS as Superadmin (us)
    participant API as Superadmin backend
    participant DB as Central MongoDB

    OPS->>API: Create tenant (slug, type, config, admin email)
    API->>DB: insert Tenant { id, slug, type, *_config, status }
    API->>DB: insert admin User (bcrypt password, role=admin)
    API->>DB: seed default Keywords / Sources / location_config
    API->>DB: (optional) PagePermission defaults
    OPS-->>OPS: Point <slug>.saga.in → live
```

One row, minutes, no infra. This is the SaaS default.

### 4.2 Dedicated onboarding (the new flow)

Provisioning shifts from "insert a row" to "stand up an isolated instance + seed exactly one tenant."

```mermaid
sequenceDiagram
    participant SALES as Us (delivery)
    participant INFRA as Client infrastructure
    participant APP as SAGA instance
    participant CDB as Client MongoDB

    SALES->>INFRA: 1. Provision server(s): Node, MongoDB, Nginx, (GPU for Ollama)
    SALES->>APP: 2. Deploy release artifact (backend + frontend build + engine)
    SALES->>APP: 3. Configure .env (dedicated matrix §3.1)
    SALES->>CDB: 4. Bootstrap ONE tenant (seed script) → Tenant + admin User + defaults
    SALES->>INFRA: 5. DNS (client domain) + TLS certs
    APP->>CDB: 6. Smoke test: login, isolation, ingestion, Ollama
    SALES-->>APP: 7. Handover: client admin owns Access Management; no central access
```

**Provisioning checklist**

| Step | Item | Notes |
|---|---|---|
| 1 | Server(s) | Client‑owned VM/on‑prem; sized for backend + Mongo + Ollama (GPU if LLM used) |
| 1 | MongoDB | Private instance; auth + backups the client owns |
| 2 | App artifact | Same repo, tagged release; PM2 for backend + engine, Nginx serves frontend build |
| 3 | Env | `DEPLOYMENT_MODE=dedicated`, `MONGODB_URI`→their DB, `DEFAULT_TENANT_SLUG`, `TENANT_ID`, `OLLAMA_BASE_URL`, unique `JWT_SECRET` |
| 4 | Tenant bootstrap | Run seed against **their** DB — creates the single Tenant + admin user + keywords/sources/location_config (same logic Superadmin uses today, packaged as a CLI seed) |
| 5 | DNS + TLS | Client domain → their Nginx; Let's Encrypt or client certs |
| 6 | Verify | Login works, `withTenant` returns only their data, RSS ingest + sentiment run on their Ollama |
| 7 | Handover | Client admin manages users/permissions; we retain only release/support per contract |

> **Bootstrap = replacement for central Superadmin.** In dedicated mode the client has no central Superadmin to create their tenant, so the same provisioning steps (`Tenant` + admin `User` + defaults) run **once, locally**, via a seed script pointed at their DB.

### 4.3 Migrating an existing Pool tenant → Silo

When a client already lives in the shared DB and wants to move out:

```mermaid
flowchart LR
    S[("Central DB")] -->|"mongodump --query '{ tenant_id: X }' per collection"| EX["Tenant-X export"]
    EX -->|transform if slug/id changes| TR["Normalized export"]
    TR -->|mongorestore| C[("Client DB (dedicated)")]
    C --> V["Verify counts + isolation, then disable tenant X in central DB"]
```

- Export **only** documents where `tenant_id = X` from each collection.
- Restore into the client's fresh DB; keep the same `tenant_id` (simplest) so no rewrite is needed.
- Cut over DNS, verify, then **suspend/delete** tenant X in the central DB to avoid split‑brain.

---

## 5. Isolation & Ownership Comparison

```mermaid
flowchart TB
    subgraph POOL["POOL — logical isolation"]
        direction LR
        P1["Shared DB"] --- P2["tenant_id filter = the wall"]
    end
    subgraph SILO["SILO — physical isolation"]
        direction LR
        S1["Separate DB"] --- S2["Separate server + network = the wall"]
    end
```

| Dimension | Pool | Silo |
|---|---|---|
| Data separation | Logical (`withTenant`) | Physical (own DB + host) |
| Blast radius of a bug | Bounded by query filter | Bounded to one client |
| Client data ownership | Ours (custodian) | Client's |
| Our operational burden | Low (one fleet) | Higher (N instances) |
| Update velocity | Instant, all at once | Per‑client rollout |
| Cost per client | Low (shared) | Higher (dedicated infra) |
| Compliance fit | Standard SaaS | Data‑residency / gov / on‑prem |

---

## 6. Control, Updates & Licensing (Silo)

Because we no longer host the data, the operating model changes:

- **User & permission control** → the client's own **tenant admin** via Access Management + RBAC (already built; nothing central required).
- **Updates** → delivered as versioned **release artifacts / images**. Applied on the client's box either by us (support contract) or by the client. Keep DB migrations idempotent and version‑gated.
- **Support access** → none by default. If needed, time‑boxed, client‑granted access — never standing central access.
- **License / entitlement (optional)** → a lightweight offline license key or periodic heartbeat to enforce plan/renewal without touching client data.

```mermaid
flowchart LR
    subgraph Vendor["Us (vendor)"]
        GIT["Git tag / release"] --> IMG["Build artifact / image"]
    end
    IMG -->|deploy| INST["Client instance"]
    INST -->|"optional license heartbeat (no data)"| LIC["License service"]
```

---

## 7. When to Pool vs Silo (decision guide)

```mermaid
flowchart TD
    Q1{Client demands own DB / on-prem / data residency?} -->|No| POOL["POOL: add a tenant row"]
    Q1 -->|Yes| Q2{Willing to fund dedicated infra + slower updates?}
    Q2 -->|No| POOL
    Q2 -->|Yes| SILO["SILO: dedicated instance + own DB"]
```

- **Default to Pool.** It's cheaper, faster to onboard, and updates land everywhere at once.
- **Choose Silo** only when the client contractually requires their own database/control (common for Police / government) — accept the per‑instance cost and rollout overhead.

---

## 8. Summary

| Question | Answer |
|---|---|
| Do we rewrite for dedicated clients? | **No.** Same codebase; switch via env (`DEPLOYMENT_MODE`, `MONGODB_URI`, `DEFAULT_TENANT_SLUG`). |
| How is isolation kept? | Pool = `withTenant` filter on shared DB; Silo = separate DB + server. `withTenant` still runs in both. |
| How do we onboard a dedicated client? | Provision their infra → deploy release → set dedicated env → **seed one tenant into their DB** → DNS/TLS → handover. |
| Who controls a dedicated client? | The client's own admin. We are vendor + updates only, with no data access. |
| Can an existing tenant move out? | Yes — `mongodump` by `tenant_id` → restore into their DB → cut over → retire the central tenant. |

---

### Appendix — Key code touchpoints (for implementers)

| Concern | Where |
|---|---|
| Tenant from host → `tenant_id` | `backend/src/middleware/tenantMiddleware.js` (`DEFAULT_TENANT_SLUG` fallback) |
| Active‑tenant guard | `backend/src/middleware/tenantValidationMiddleware.js` |
| Query isolation (fail‑closed) | `backend/src/utils/tenantFilter.js` → `withTenant()` |
| DB connection | `backend/src/config/db.js` (`MONGODB_URI`, `DB_NAME`) |
| Tenant model & types | `backend/src/models/Tenant.js` (`type: political \| police \| state`) |
| Provisioning logic to reuse for seed | `backend/src/controllers/superAdminController.js` |
| RBAC / local control | `models/PagePermission.js`, `services/rbacService.js`, Access Management |
