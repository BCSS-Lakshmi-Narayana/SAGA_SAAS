# Blura SAGA - Proof of Concept Deliverables

## 1. Executive Summary

Blura Hub is a unified social-media intelligence platform built for law-enforcement and government security operations. It continuously monitors public activity across X (Twitter), YouTube, Instagram, Facebook, and Telegram; automatically detects threats, tracks grievances, and surfaces actionable intelligence — all from a single, secure console.

As part of this Proof of Concept, Blura Technologies will deliver a fully operational platform comprising **17 integrated software modules**, deployed on infrastructure of the client's choosing. The entire solution is designed for data sovereignty, role-based security, and rapid operational readiness.

**Core Value Proposition:**

- **Automated, 24/7 surveillance** of social media sources with risk scoring
- **AI-powered investigation** assistant grounded in live agency data
- **End-to-end grievance lifecycle** management from detection to resolution
- **Specialised SOCMINT tools** including deepfake detection and OSINT username search
- **Granular access control** with three officer tiers and page-level permissions
- **Formal reporting** with legal-grade audit trails and evidence archival

---

## 2. Software Deliverables

The following capabilities are delivered as a single, integrated application. No separate licenses or third-party dashboards are required.

### 2.1 Core Surveillance & Monitoring

| Module                                  | Capability Delivered                                                                                                                                                                                                 |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Profile Monitoring**            | Continuous tracking of social media accounts across X, YouTube, Instagram, and Facebook. Auto-captures posts, videos, reels, and stories. Risk-scores every item. One-click media download and manual scan triggers. |
| **Unified Monitoring Console**    | Single-screen, tabbed view of all four platform monitors. Platform access gated by officer permissions. Real-time content timelines, engagement metrics, and media playback without page reloads.                    |
| **Active Surveillance Dashboard** | Live "radar" view of every source under watch — status indicators, platform counts, priority flags, and time-since-last-scan.                                                                                       |
| **Keyword Watchlist**             | Agency-defined sensitive keywords monitored continuously across all sources. Category-tagged with automatic flagging.                                                                                                |
| **Master Calendar**               | Proactive planning for sensitive dates (festivals, elections, anniversaries). Recurring and one-time events with auto-activated monitoring windows and keyword intensification.                                      |

### 2.2 Event & Programme Management

| Module                                            | Capability Delivered                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Periscope — Automated Event Generation** | Upload a daily programme document (.docx); the system auto-parses events into structured categories (Government, Religious, Other, Ongoing). Inline editing, auto-save, and AI-generated monitoring keywords in English, Telugu, and Hindi. One-click conversion to a live monitoring campaign. Export to PDF, Word, or WhatsApp. |
| **Event Monitoring**                        | Keyword-driven campaigns tied to specific events. Intensified scanning during the event window. Formal event reports generated as printable PDF upon completion.                                                                                                                                                                  |

### 2.3 Intelligence, Alerts & Response

| Module                                     | Capability Delivered                                                                                                                                                                                                                                              |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Alerts & Escalation**              | Auto-generated alerts when content crosses configurable engagement thresholds. Four-tier risk classification (Critical / High / Medium / Low). Full escalation workflow — escalate, investigate, assign, close — with investigation notes and formal reporting. |
| **Global Search**                    | Cross-platform search engine for profiles and content across X, YouTube, Reddit, Facebook, and Instagram. Rich result cards with one-click "Monitor" addition. Search history, PDF/Excel export.                                                                  |
| **Intelligence Analytics & Reports** | Senior-officer analytics view: risk distribution, trend analysis, platform comparison. Daily auto-generated intelligence briefings. Customisable multi-section report builder with PDF, Excel, and print export.                                                  |
| **Audit Logs**                       | Complete activity trail for every action on the platform — logins, permission changes, escalations, status transitions, source additions/deletions — searchable by date, officer, and action type.                                                              |

### 2.4 Grievance & Citizen Complaint Management

| Module                         | Capability Delivered                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Grievance Management** | Auto-detection and lifecycle management of public grievances, criticisms, suggestions, and queries found on social media. Four dedicated workflows with status progression (New → Under Review → In Progress → Resolved → Closed), mandatory remarks, media attachment, department assignment, and full audit trail. Dedicated PDF/Excel report generators per category. |

### 2.5 AI & Specialised Investigation Tools

| Module                              | Capability Delivered                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **AI Assistant (SOC-EYE AI)** | Natural-language investigative assistant that queries the live agency database (alerts, grievances, POIs, events, content) and returns grounded answers with source citations. Six pre-built investigation prompts, follow-up suggestions, time-window filtering, chat history persistence, and automated daily intelligence reports. |
| **Telegram Monitoring**       | Authenticated Telegram group discovery, joining, and message scraping. Chat-style viewer with keyword highlighting and date separators.                                                                                                                                                                                               |
| **Deepfake Detection**        | AI-powered media authenticity analysis. Upload an image/video or paste a social media URL; the system returns a verdict (REAL, FAKE, SUSPICIOUS, NEEDS REVIEW) with confidence percentage and frame-by-frame forensic breakdown.                                                                                                      |
| **OSINT Username Search**     | Cross-platform username enumeration across 150+ websites (Maigret) and 500+ platforms (WhatsMyName).                                                                                                                                                                                                                                  |

### 2.6 Administration & Identity Management

| Module                                      | Capability Delivered                                                                                                                                                                                                                          |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Access Management (RBAC)**          | Three-tier role system (Super Admin, Level-2, Level-1) with page-level and feature-level permission toggles per officer. Full officer CRUD, bulk permission actions, and unsaved-changes warnings. Self-deletion prevention.                  |
| **Person of Interest (POI) Database** | Comprehensive individual profiles under surveillance — personal details, aliases, FIRs, police station limits, social media account linking, deleted-account tracking, and custom fields. Auto-linked to monitored sources for a 360° view. |
| **Dashboard**                         | Real-time home screen with platform summary cards, alert trend charts, Dial 100 incident feed, today's events widget, and ongoing programme highlights. Dark/Light mode.                                                                      |

### 2.7 Scope Clarifications

- **In Scope:** All 17 modules listed above, fully functional and integrated.
- **Not In Scope (unless separately agreed):** External hardware procurement, dedicated mobile applications, physical camera/sensor integration, API subscription fees for third-party social-media platforms (X, YouTube, Facebook, etc.).

---

## 3. Hardware & Infrastructure Delivery

We offer **two deployment models**. The choice is driven by the client's data-sovereignty policy, existing IT infrastructure, and speed-to-deployment preference.

### 3.1 Option A: Client On-Premises Deployment

The entire platform is installed, configured, and handed over on the client's own servers (data centre or server room).

**Client Responsibilities**

- Provision and maintain application, database, and AI/GPU servers (if AI features required).
- Provide rack space, power, cooling, and static internet connectivity.
- Issue a valid SSL certificate and domain/subdomain for platform access.
- Manage network firewall rules to allow required API endpoints.
- Assign an internal IT contact for coordination during installation.

**Vendor Responsibilities**

- Complete software stack installation and configuration on client servers.
- Database setup, indexing, and performance optimisation.
- AI model deployment and GPU server configuration (if applicable).
- SSL/HTTPS hardening, firewall tuning, and security hardening.
- End-to-end testing, validation, and sign-off.
- Admin account creation and initial officer onboarding.
- IT documentation and a post-deployment knowledge-transfer session.
- Post-deployment support and software updates as per agreement.

**Key Advantage:** Full data sovereignty — all intelligence data, media, and audit trails remain entirely within the client's physical network, satisfying the strictest government data-residency requirements.

---

### 3.2 Option B: Vendor-Managed Infrastructure

Blura Technologies provisions, owns, and maintains the entire server estate. The client accesses the platform securely via web browser.

**Vendor Responsibilities**

- Provision and maintain dedicated application, database, AI/GPU, and storage servers.
- S3-compatible object storage for permanent media archival.
- DDoS protection, Web Application Firewall (WAF), and SSL certificate management.
- Optional VPN or MPLS/dedicated-line access for added network isolation.
- 24/7 server health monitoring, uptime SLA, and incident response.
- Daily automated database backups with 30-day retention.
- All software installation, configuration, hardening, testing, and handover.
- Admin onboarding, officer training, and ongoing support.

**Client Responsibilities**

- Desktop or laptop with a modern web browser (Chrome, Edge, Firefox).
- Internet connectivity.
- Designate a platform admin for user and permission management.

**Key Advantage:** Zero infrastructure investment, immediate deployment (no hardware procurement lead time), and elastic scalability — server resources are adjusted on demand by the vendor.

---

### 3.3 Responsibility Matrix

| Responsibility                                | Option A: Client On-Prem                            | Option B: Vendor Managed                                     |
| --------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------ |
| **Server hardware**                     | Client                                              | Vendor                                                       |
| **Operating system & patches**          | Client                                              | Vendor                                                       |
| **Database software & backups**         | Vendor installs; Client maintains                   | Vendor fully manages                                         |
| **Application deployment & updates**    | Vendor                                              | Vendor                                                       |
| **AI/ML model hosting**                 | Vendor installs; Client maintains GPU               | Vendor fully manages                                         |
| **SSL / network security**              | Client provides cert; Vendor configures             | Vendor fully manages                                         |
| **Media / object storage**              | Client provisioned                                  | Vendor provisioned                                           |
| **Data sovereignty / residency**        | Fully within client premises                        | Agreed data centre location; encryption at rest & in transit |
| **24/7 monitoring & incident response** | Shared (Client monitors infra; Vendor monitors app) | Vendor                                                       |
| **End-user training & onboarding**      | Vendor                                              | Vendor                                                       |

---

## 4. Support & Maintenance Model

| Service                                     | Included                   |
| ------------------------------------------- | -------------------------- |
| Bug fixes and security patches              | Yes                        |
| Platform feature enhancements               | As per roadmap / agreement |
| Officer training and onboarding sessions    | Yes                        |
| 24/7 critical-issue support                 | Yes                        |
| Monthly platform health reports             | Yes                        |
| API subscription management guidance        | Yes                        |
| Backup verification and restoration testing | Yes                        |
| Annual security audit & hardening review    | Yes                        |

---

## 5. Data Security & Compliance

| Control                         | Description                                                                   |
| ------------------------------- | ----------------------------------------------------------------------------- |
| **Encryption at rest**    | All database volumes and media storage encrypted                              |
| **Encryption in transit** | TLS 1.3 for all browser and API communication                                 |
| **Authentication**        | JWT token-based sessions with configurable expiry                             |
| **Access control**        | Role-based (RBAC) down to individual page and feature level                   |
| **Audit trail**           | Immutable logs of every user action with timestamp and officer identity       |
| **Data residency**        | Client-determined — fully on-prem or at agreed vendor location               |
| **Evidence archival**     | Permanent, tamper-proof storage of social media content for legal proceedings |

---

## 6. Delivery Timeline (Indicative)

| Phase                                           | Duration   | Activity                                                            |
| ----------------------------------------------- | ---------- | ------------------------------------------------------------------- |
| **Phase 1 — Infrastructure Setup**       | 1–2 weeks | Server provisioning, network configuration, software deployment     |
| **Phase 2 — Configuration & Onboarding** | 1 week     | Source onboarding, keyword setup, user accounts, RBAC configuration |
| **Phase 3 — Testing & Hardening**        | 1 week     | End-to-end validation, performance tuning, security audit           |
| **Phase 4 — Go-Live**                    | 2–3 days  | Production cut-over, admin handover, officer training               |
| **Phase 5 — Steady-State Support**       | Ongoing    | Maintenance, updates, 24/7 critical support, feature releases       |

**Estimated time from contract to operational go-live: 3–4 weeks.**

---

## 7. Summary of What the Client Receives

| Category                        | Deliverable                                                                                                                                                                                                    |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Software Platform**     | 17 fully integrated modules covering surveillance, event management, grievance handling, AI investigation, deepfake detection, OSINT tools, reporting, and access control — accessed via a single web console |
| **AI Capabilities**       | RAG-based conversational AI Assistant and neural-network Deepfake Detection engine                                                                                                                             |
| **Deployment (Option A)** | Full platform installed and hardened on client-owned servers with documentation and handover                                                                                                                   |
| **Deployment (Option B)** | Turn-key, vendor-managed server infrastructure — client needs only a browser                                                                                                                                  |
| **Security**              | End-to-end encryption, RBAC, immutable audit logs, and evidence-grade content archival                                                                                                                         |
| **Training**              | Admin and officer onboarding sessions, user documentation, and IT handover materials                                                                                                                           |
| **Ongoing Support**       | Bug fixes, updates, 24/7 critical support, monthly health reports, and annual security reviews                                                                                                                 |

---
