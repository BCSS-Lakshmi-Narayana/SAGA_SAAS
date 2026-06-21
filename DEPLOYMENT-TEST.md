# SAGA — Test-Server Deployment & Subdomain Live Test

Tailored to the agreed test topology:

| Piece | Where | Reached via |
|---|---|---|
| Political backend + frontend | Hostinger VPS | `*.<FREE_DOMAIN>` (wildcard subdomains — slug per tenant) |
| Police backend + frontend | Hostinger VPS | `http://<VPS_IP>:<port>` (IP only, for now) |
| Super-admin backend + frontend | Hostinger VPS | `http://<VPS_IP>:4000` (IP only) |
| Models (Ollama, RAG, OSINT, Maigret, Deepfake, Media-analyzer) | **Your local machine** | exposed to the VPS via **ngrok**, URLs set in the saga `.env`s |
| `backend_ml` (risk/feedback) | **Not deployed** | best-effort, degrades gracefully (decided) |

Fill the placeholders: `<FREE_DOMAIN>` (e.g. `myclient.online`), `<VPS_IP>`.

---

## 1. How the slug → subdomain mechanism works (confirmed in code)

1. Each tenant has a unique **`slug`** set at onboarding (editable later in the super-admin).
2. DNS wildcard `*.<FREE_DOMAIN>` → VPS. nginx wildcard server-block → political app.
3. On a request to `bsk.<FREE_DOMAIN>`, `tenantMiddleware` reads the `Host` header →
   first label `bsk` → `Tenant.findOne({ slug:'bsk' })` → `req.tenantId = tenant.id` (UUID).
4. After login, the **JWT** carries `tenantId`, so API calls stay scoped even without the host.
5. **IP / apex / `www` / localhost** (no usable subdomain) fall back to the `X-Tenant-Slug`
   header or `DEFAULT_TENANT_SLUG` — this is what lets **police be tested over a raw IP**.

> Adding tenant #2..#N needs **no DNS/cert/nginx change** — the wildcard already covers them.

---

## 2. Models on local + ngrok

Start each model service locally, then start one ngrok tunnel per service (or a single
ngrok with multiple addrs / use the ngrok config file). Put the resulting HTTPS URLs into
the saga `.env`s below.

| Service (local port) | ngrok URL goes into env var |
|---|---|
| Ollama `:11434` | `OLLAMA_BASE_URL` (both sagas) |
| RAG + OSINT `:8100` | `RAG_API_URL` and `OSINT_TOOLS_URL` (police) |
| Maigret `:<port>` | `MAIGRET_SERVICE_URL` (police) |
| Deepfake `:8007` | `DEEPFAKE_ML_URL` (both) |
| Media-analyzer `:8002` | `MEDIA_ANALYZER_URL` (both) |
| Location `:5002` | `LOCATION_SERVICE_URL` (political) |

> Pin one Ollama model (e.g. `llama3.1`) with `OLLAMA_KEEP_ALIVE` so the shared GPU doesn't thrash.
> ngrok free gives random URLs on each restart — re-paste into `.env` + restart the backend when they rotate.

---

## 3. Env vars to set on the VPS

### Political backend `.env`
```
TENANT_BASE_DOMAIN=<FREE_DOMAIN>
# DEFAULT_TENANT_SLUG only needed if you also want apex/IP to load a tenant; with the
# slug-subdomain test you do NOT need it.
MONGODB_URI=<your mongo>
JWT_SECRET=<shared secret — must match across all three apps>
OLLAMA_BASE_URL=https://<ngrok-ollama>
OLLAMA_MODEL=llama3.1
DEEPFAKE_ML_URL=https://<ngrok-deepfake>
MEDIA_ANALYZER_URL=https://<ngrok-media>
LOCATION_SERVICE_URL=https://<ngrok-location>
RAPIDAPI_KEY=<key with quota>          # Search Analytics / scrapers
# ML_SERVICE_URL intentionally unset (backend_ml not deployed)
```

### Police backend `.env`
```
TENANT_BASE_DOMAIN=<FREE_DOMAIN-or-placeholder>
DEFAULT_TENANT_SLUG=<the-police-tenant-slug>   # REQUIRED — police is reached by IP, no subdomain
MONGODB_URI=<your mongo>
JWT_SECRET=<same shared secret>
OLLAMA_BASE_URL=https://<ngrok-ollama>
OLLAMA_MODEL=llama3.1
RAG_API_URL=https://<ngrok-rag>
OSINT_TOOLS_URL=https://<ngrok-rag>/osint
MAIGRET_SERVICE_URL=https://<ngrok-maigret>
DEEPFAKE_ML_URL=https://<ngrok-deepfake>
MEDIA_ANALYZER_URL=https://<ngrok-media>
SUPER_ADMIN_SERVICE_KEY=<same key as super-admin>
```

### Super-admin backend `.env`
```
POLITICAL_SAGA_API=http://localhost:8000     # same VPS
POLICE_SAGA_API=http://localhost:8001
SUPER_ADMIN_SERVICE_KEY=<same key as both sagas>
JWT_SECRET=<same shared secret>
MONGODB_URI=<your mongo>
```

### Super-admin frontend (build-time `.env`)
```
VITE_API_URL=http://<VPS_IP>:4000
VITE_POLITICAL_BASE_DOMAIN=<FREE_DOMAIN>
VITE_POLICE_BASE_DOMAIN=<VPS_IP>
```

> **JWT_SECRET + SUPER_ADMIN_SERVICE_KEY must be identical** across the apps that share them,
> or tenant tokens / service calls fail with 401/403.

---

## 4. DNS (Hostinger zone editor for `<FREE_DOMAIN>`)
```
@      A   <VPS_IP>
*      A   <VPS_IP>      # wildcard — every slug.<FREE_DOMAIN> resolves to the VPS
```
TLS (wildcard) — DNS-01 challenge:
```
certbot certonly --manual --preferred-challenges dns -d "<FREE_DOMAIN>" -d "*.<FREE_DOMAIN>"
```
(or start HTTP-only first, prove subdomain routing, add TLS after.)

---

## 5. nginx

**Political (wildcard subdomains):**
```nginx
server {
    listen 80;
    server_name *.<FREE_DOMAIN> <FREE_DOMAIN>;
    root /var/www/political-frontend;            # built React build
    location /api/ { proxy_pass http://127.0.0.1:8000; include proxy_params; }
    location /     { try_files $uri /index.html; }
}
```
**Police (IP + port) and Super-admin (IP + port):** serve their builds and proxy `/api/`
to `127.0.0.1:8001` and `127.0.0.1:4000` respectively. (No server_name needed for IP access.)

`proxy_params` must forward the Host header so `tenantMiddleware` sees the real subdomain:
```
proxy_set_header Host $host;
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
```

---

## 6. Process list to run on the VPS (pm2)
```
pm2 start political-backend   --name pol-be   (node src/index.js, :8000)
pm2 start police-backend      --name pol-be2  (node src/index.js, :8001)
pm2 start superadmin-backend  --name sa-be    (node src/index.js, :4000)
```
Frontends are static builds served by nginx (no pm2). Models run on your local machine.

---

## 7. Live test sequence

1. **Super-admin** (`http://<VPS_IP>:4000`) → login → **onboard a political tenant**, type a
   custom **Subdomain** e.g. `bsk`. Note the returned `https://bsk.<FREE_DOMAIN>`.
2. Visit **`https://bsk.<FREE_DOMAIN>`** → tenant login + branding load (proves slug resolution).
3. Log in → spot-check a few modules → data is scoped to this tenant only.
4. Super-admin → tenant detail → click the **subdomain pencil** → change `bsk` → `bsk2` → save.
   - `bsk2.<FREE_DOMAIN>` now works; `bsk.<FREE_DOMAIN>` returns **403 Tenant not found**.
5. Onboard a **2nd** political tenant (`xyz`) → confirm `xyz.<FREE_DOMAIN>` is fully isolated.
6. **Police via IP**: set `DEFAULT_TENANT_SLUG` to the police tenant's slug, hit
   `http://<VPS_IP>:<police-port>` → confirm it resolves that tenant and loads data.
7. Confirm model-backed features (analysis, RAG, OSINT, deepfake, media) work through the
   ngrok URLs; if a tunnel is down they degrade gracefully (no crash).

---

## 8. Quick failure map
| Symptom | Cause | Fix |
|---|---|---|
| `403 Tenant not found` on subdomain | slug not created / typo | check tenant slug in super-admin |
| `403` on police via IP | `DEFAULT_TENANT_SLUG` unset | set it to the police tenant slug, restart |
| Subdomain loads wrong/no branding | nginx not forwarding `Host` | add `proxy_set_header Host $host;` |
| 401 on super-admin → saga calls | `SUPER_ADMIN_SERVICE_KEY` mismatch | make all three equal |
| Login works but cross-tenant data | `JWT_SECRET` mismatch | make all equal |
| Model feature errors | ngrok URL rotated/down | re-paste ngrok URL, restart backend |
| Search Analytics 502 | `RAPIDAPI_KEY` quota/empty | set a key with quota |
