# SAGA — Deployment & Per‑Client Domain Guide

> Practical, "normal" deployment (scp / git pull + install + pm2 + nginx + certbot).
> No Docker/orchestration required. Each client gets **their own domain** with its own
> TLS cert and nginx server block, routed to the correct app stack by tenant **type**.

---

## 0. Model at a glance

- **One server (or a small set)** hosts every service. Clients are isolated by
  `tenant_id` in a **shared MongoDB**, not by separate deployments.
- **Per‑client custom domain** (e.g. `monitor.kcrparty.com`, `cybercell.hydpolice.in`).
  Each domain is served **same‑origin**: nginx serves that app's frontend build and
  reverse‑proxies `/api`, `/osint`, `/api/rag` to the backends. The browser only ever
  talks to the client's own domain.
- **Tenant is resolved by the `Host` header** → the client domain → the Tenant record.
- **App selection is static per domain**: a political client's domain proxies to the
  political backend; a police client's domain proxies to the police backend. The
  nginx server block (created at onboarding) encodes this — no dynamic router needed.
- **Auth**: users log in with email/password; the JWT carries `tenant_id`. The domain
  *also* pins the tenant, and a guard rejects any mismatch (defense in depth).

```
   client A domain ──TLS──┐
   client B domain ──TLS──┤   nginx (per‑domain server blocks)
   client C domain ──TLS──┘        │
        political clients ─────────┼──► political-backend  :8000  + /var/www/political
        police clients    ─────────┼──► police-backend     :8001  + /var/www/police
        admin.saga.in     ─────────┼──► superadmin-backend :4000  + /var/www/superadmin
   shared (same host): RAG+OSINT :8100 · ML :8006 · Ollama :11434 · MongoDB
```

---

## 1. Services & ports

| Service | Tech | Port | Notes |
|---|---|---|---|
| Political backend | Node/Express | 8000 | `PORT=8000` |
| Police backend | Node/Express | 8001 | `PORT=8001` |
| Super Admin backend | Node/Express | 4000 | service‑key auth |
| Political frontend | React (CRA) | static | `npm run build` → `/var/www/political` |
| Police frontend | React (craco) | static | `npm run build` → `/var/www/police` |
| Super Admin frontend | React (Vite) | static | `npm run build` → `/var/www/superadmin` |
| RAG + OSINT | FastAPI (mounts OSINT Flask) | 8100 | one process; OSINT at `/osint` |
| ML risk‑scoring | FastAPI | 8006 | `risk_service.py` |
| Ollama | — | 11434 | models: `qwen2.5`, `nomic-embed-text` |
| MongoDB | — | 27017 / Atlas | shared, `tenant_id` on every doc |

---

## 2. Required code changes (prerequisite — not yet applied)

The per‑domain model needs these small changes (tracked here so the doc is honest;
apply before first custom‑domain go‑live):

1. **Tenant model** (`*/backend/src/models/Tenant.js`, both sagas): add
   `custom_domain: { type: String, index: true, unique: true, sparse: true }`.
2. **`tenantMiddleware`** (both sagas): resolve by full `Host` first —
   `Tenant.findOne({ custom_domain: host })` — then fall back to the existing
   `slug` subdomain logic (for `*.saga.in` and localhost dev via `X-Tenant-Slug`).
3. **JWT ↔ domain guard** (`tenantValidationMiddleware`): if a JWT is present, require
   `decoded.tenantId === resolvedTenant.id`; otherwise 403. Prevents a tenant‑A user
   from operating under tenant‑B's domain.
4. **Super‑admin onboarding**: capture `custom_domain` and surface the DNS + nginx steps.

> Until applied, `slug.saga.in` subdomain resolution (already in the code) keeps working.

---

## 3. One‑time server setup

```bash
# 3.1 OS packages
sudo apt update
sudo apt install -y nginx certbot python3-certbot-nginx python3.12 python3.12-venv build-essential
# Node 20+ (nvm or nodesource), pm2, Ollama
npm i -g pm2
curl -fsSL https://ollama.com/install.sh | sh
ollama pull qwen2.5:7b && ollama pull nomic-embed-text

# 3.2 Get the code
sudo mkdir -p /opt/saga && sudo chown $USER /opt/saga
# scp from your machine, OR git pull on the server:
scp -r "SAGA-FOR-BANDISUNJAY" user@server:/opt/saga/      # one-time push
#   thereafter: rsync -az --delete ./ user@server:/opt/saga/SAGA-FOR-BANDISUNJAY/

cd /opt/saga/SAGA-FOR-BANDISUNJAY
```

### 3.3 Backends (Node)
```bash
for app in "political saga/backend" "police saga/backend" "superadmin/backend"; do
  (cd "$app" && npm ci)
done
# create each backend's .env (see §5), then start under pm2 (see §6)
```

### 3.4 Python services (RAG/OSINT + ML)
```bash
cd "/opt/saga/SAGA-FOR-BANDISUNJAY/police saga/rag_pipeline"
python3.12 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt -r osint_portal/requirements.txt
pip install gunicorn
deactivate

cd "/opt/saga/SAGA-FOR-BANDISUNJAY/police saga/backend_ml"
python3.12 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
deactivate
```

### 3.5 Frontends (build → static)
```bash
cd "/opt/saga/SAGA-FOR-BANDISUNJAY"
(cd "political saga/frontend" && npm ci && npm run build && sudo rsync -a --delete build/ /var/www/political/)
(cd "police saga/frontend"    && npm ci && npm run build && sudo rsync -a --delete build/ /var/www/police/)
(cd "superadmin/frontend"     && npm ci && npm run build && sudo rsync -a --delete dist/  /var/www/superadmin/)
```
> Frontends call the API **same‑origin** in production (relative `/api`), so the same
> build serves every client of that type — no per‑client rebuild.

---

## 4. Process management (pm2 + gunicorn)

`/opt/saga/SAGA-FOR-BANDISUNJAY/ecosystem.config.js`:
```js
module.exports = {
  apps: [
    { name: 'political-be', cwd: './political saga/backend', script: 'src/index.js', env: { PORT: 8000 } },
    { name: 'police-be',    cwd: './police saga/backend',    script: 'src/index.js', env: { PORT: 8001 } },
    { name: 'superadmin-be',cwd: './superadmin/backend',     script: 'src/index.js', env: { PORT: 4000 } },
    { name: 'rag-osint', cwd: './police saga/rag_pipeline',
      script: '.venv/bin/gunicorn',
      args: '-k uvicorn.workers.UvicornWorker -w 2 -b 127.0.0.1:8100 api_server:app --timeout 300' },
    { name: 'ml-risk', cwd: './police saga/backend_ml',
      script: '.venv/bin/python', args: 'api/risk_service.py' },
  ],
};
```
```bash
cd /opt/saga/SAGA-FOR-BANDISUNJAY && pm2 start ecosystem.config.js && pm2 save && pm2 startup
```
> Ollama runs as its own systemd service (`systemctl enable --now ollama`).

---

## 5. Environment variables

Create a `.env` in each backend dir. **`JWT_SECRET` and `SUPER_ADMIN_SERVICE_KEY`
MUST be byte‑identical across political, police, super‑admin, AND the RAG/OSINT
service** — tokens are issued by the backends and verified by OSINT.

**political/police backend `.env`**
```
PORT=8000            # 8001 for police
MONGODB_URI=mongodb+srv://.../saga
JWT_SECRET=<shared-strong-secret>
DEEPFAKE_ML_URL=http://127.0.0.1:8007     # if/when forensics service runs
RAG_API_URL=http://127.0.0.1:8100
USE_ENGINE=true      # if ingestion is handled by the external engine
# + platform API keys (YouTube/X/RapidAPI/Telegram/SMTP), as used
```

**superadmin backend `.env`**
```
PORT=4000
JWT_SECRET=<same shared secret>
SUPER_ADMIN_SERVICE_KEY=<shared service key>
POLITICAL_SAGA_API=http://127.0.0.1:8000
POLICE_SAGA_API=http://127.0.0.1:8001
```

**RAG/OSINT (`police saga/rag_pipeline/.env`)**
```
MONGODB_URI=<same as backends>
JWT_SECRET=<same shared secret>        # OSINT verifies tenant tokens
OLLAMA_URL=http://127.0.0.1:11434
APP_SECRET_KEY=<flask session secret>
SHODAN_API_KEY=...   OPENAI_API_KEY=...   # optional OSINT features
```

---

## 6. nginx — base + per‑client server blocks

### 6.1 Super Admin (one block)
```nginx
server {
  server_name admin.saga.in;
  root /var/www/superadmin;  index index.html;
  location /api/ { proxy_pass http://127.0.0.1:4000; include /etc/nginx/proxy_params; }
  location / { try_files $uri /index.html; }
  # certbot adds listen 443 + cert lines
}
```

### 6.2 Per‑client template — POLITICAL client
Save as `/etc/nginx/sites-available/<client>.conf`, fill **DOMAIN**:
```nginx
server {
  server_name DOMAIN;
  root /var/www/political;  index index.html;

  location /api/      { proxy_pass http://127.0.0.1:8000; include /etc/nginx/proxy_params; }
  location /api/rag/  { proxy_pass http://127.0.0.1:8100; include /etc/nginx/proxy_params; }
  location /osint/    { proxy_pass http://127.0.0.1:8100; include /etc/nginx/proxy_params; }
  location /          { try_files $uri /index.html; }
}
```

### 6.3 Per‑client template — POLICE client
Identical, but `root /var/www/police;` and `/api/ → http://127.0.0.1:8001;`.

`/etc/nginx/proxy_params` (shared):
```nginx
proxy_http_version 1.1;
proxy_set_header Host $host;                      # critical: tenantMiddleware reads this
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header Upgrade $http_upgrade;           # SSE/OSINT streams
proxy_set_header Connection '';
proxy_buffering off;                              # SSE (RAG/OSINT live results)
proxy_read_timeout 300s;
```
> `proxy_set_header Host $host` is what makes Host‑based tenant resolution work.
> Same‑origin `/osint` means the `Authorization: Bearer` header passes with no CORS preflight.

---

## 7. Per‑client onboarding runbook (repeatable, ~2 min)

1. **Client points DNS**: `A` record for their domain → server public IP. (Wait for propagation.)
2. **Create the tenant** in Super Admin: set `type` (political|police), `slug`,
   branding, and **`custom_domain` = the client's domain**. This also creates the
   admin User + Settings. (No restart, no rebuild.)
3. **Add the nginx block** from §6.2/§6.3 (pick the template matching the tenant type),
   replacing `DOMAIN`:
   ```bash
   sudo cp /etc/nginx/sites-available/_template_political.conf /etc/nginx/sites-available/<client>.conf
   sudo sed -i "s/DOMAIN/monitor.kcrparty.com/g" /etc/nginx/sites-available/<client>.conf
   sudo ln -s /etc/nginx/sites-available/<client>.conf /etc/nginx/sites-enabled/
   ```
4. **Issue TLS**: `sudo certbot --nginx -d monitor.kcrparty.com` (auto‑renews via timer).
5. **Reload**: `sudo nginx -t && sudo systemctl reload nginx`.
6. **Hand off**: send the client `https://<their-domain>` + admin credentials.

To **off‑board**: set tenant `status=suspended` (app denies), then remove the nginx
block + cert when permanent.

---

## 8. Health checks & smoke test

```bash
curl -s localhost:8000/api/health      # {"ok":true,"service":"political-saga"}
curl -s localhost:8001/api/health      # {"ok":true,"service":"police-saga"}
curl -s localhost:4000/api/health
curl -s localhost:8100/api/rag/health  # {"healthy":true,...}
curl -s localhost:8006/docs            # 200
```
Then end‑to‑end: open `https://<client-domain>` → log in → dashboard loads tenant data
→ RAG "Ask AI" answers → OSINT tools respond. Repeat for a second client and confirm
**no cross‑tenant data**.

---

## 9. Updates / redeploy

```bash
# Backends (zero-ish downtime)
rsync -az --delete ./ user@server:/opt/saga/SAGA-FOR-BANDISUNJAY/
ssh server 'cd /opt/saga/SAGA-FOR-BANDISUNJAY/"political saga/backend" && npm ci'
ssh server 'pm2 reload political-be'   # or police-be / superadmin-be / rag-osint / ml-risk

# Frontend
(cd "police saga/frontend" && npm run build)
rsync -az --delete "police saga/frontend/build/" user@server:/var/www/police/
# static — no reload needed
```

---

## 10. Operational notes

- **JWT_SECRET parity** is the #1 deploy pitfall — if OSINT's secret differs from the
  backends', every OSINT call 401s. Verified working when identical.
- **SSE** (RAG/OSINT live results) requires `proxy_buffering off` + long read timeout.
- **Backups**: `mongodump` on a schedule; back up `/etc/nginx`, the `.env` files, and
  `osint_portal/data` + `audit_logs` (per‑tenant OSINT state).
- **Logs**: `pm2 logs`, nginx access/error logs per server block.
- **Ollama** is a shared GPU/CPU resource — pin one model and watch memory if multiple
  tenants query RAG concurrently.
- **Scaling later** (separate effort / manager's architecture plan): Redis for
  cross‑instance cache invalidation + queue‑based ingestion; multiple backend replicas
  behind nginx `upstream`.

---

## 11. Open decisions

- **Custom‑domain only**, or keep `slug.saga.in` working alongside (recommended for
  internal/testing)? The plan above supports both.
- **Deepfake forensics service (`:8007`)** — referenced by `DEEPFAKE_ML_URL`; its
  entrypoint isn't in `backend_ml/api` (only risk‑scoring `:8006`). Locate/confirm
  before relying on forensics in production.
- Wildcard `*.saga.in` cert is optional (only if you also offer slug subdomains);
  custom client domains use individual certbot certs.
