# Political-State Saga — Local Setup

State-level variant of the Political Saga platform: **Node.js/Express** backend + **React (CRA)** frontend, with a Python location-extraction microservice. Same codebase lineage as `political saga`, configured for whole-state tenants (all ACs + villages) instead of a single constituency.

---

## Version Compatibility

| Tool | Recommended | Notes |
|------|-------------|-------|
| **Node.js** | **18.x – 20.x LTS** | `react-scripts`/`craco` builds break on Node 22+. Use `nvm use 20`. |
| **npm** | **9.x – 10.x** | Ships with the Node versions above. |
| **Python** | **3.10 – 3.11** | For `location_service` and `media-download`. |
| **MongoDB** | **6.x – 7.x** | Atlas (cloud) or local `mongod`. |
| **Ollama** | latest | Local LLM runtime, if `PRIMARY_LLM_PROVIDER=ollama`. |
| **Git** | **2.30+** | — |

> **Important:** Do **not** use Node 22+ — the build will fail with OpenSSL errors.

---

## Prerequisites

```bash
nvm install 20
nvm use 20
```

---

## 1. Clone the Repository

```bash
git clone <repo-url>
cd "SAGA-FOR-BANDISUNJAY/political-state saga"
```

---

## 2. Backend Setup (Node.js/Express)

```bash
cd backend
npm install
```

Create **`backend/.env`**:
```env
PORT=8002
MONGODB_URI=mongodb://localhost:27017
DB_NAME=state_saga
CORS_ORIGINS=http://localhost:3000,http://localhost:3002
DEFAULT_TENANT_SLUG=dmk

# Super Admin integration
SUPER_ADMIN_SERVICE_KEY=

# Content pipeline engine
USE_ENGINE=true
ENGINE_TEMP_BATCH_SIZE=20
ENGINE_TEMP_CONCURRENCY=3
ENGINE_TEMP_POLL_MS=5000
ENGINE_TEMP_FAST_DRAIN=false
ENGINE_TEMP_PROCESSING_TIMEOUT_MS=60000

# Social/data APIs
RAPIDAPI_KEY=
RAPIDAPI_HOST=
RAPIDAPI_TRENDS_HOST=
RAPIDAPI_INSTAGRAM_HOST=
FACEBOOK_ACCESS_TOKEN=

# LLM categorization
PRIMARY_LLM_PROVIDER=ollama
OLLAMA_MODEL=llama3.1:latest
OLLAMA_BASE_URL=http://localhost:11434
ENABLE_LLM_CATEGORIZATION=true
POLITICAL_SENTIMENT_TIMEOUT_MS=30000
```

**Start:**
```bash
npm run dev        # nodemon + hot-reload → http://localhost:8002
```

---

## 3. Frontend Setup (React/CRACO)

```bash
cd frontend
npm install
```

Create **`frontend/.env`**:
```env
REACT_APP_BACKEND_URL=http://localhost:8002
REACT_APP_LOCATION_SERVICE_URL=http://localhost:5002
```

**Start on a dedicated port** (avoid colliding with `political saga`'s frontend on 3000):
```bash
# Windows (PowerShell)
$env:PORT=3002; npm start

# macOS/Linux
PORT=3002 npm start
```

---

## 4. Location Service (Python/Flask)

Shared logic with `political saga/location_service` — run one instance and point both apps at it, or run a second instance on a different port.

```bash
cd location_service
pip install -r requirements.txt
python app.py       # → http://localhost:5002
```

> When onboarding a new state tenant, it needs a **whole-state `location_config`** (all Assembly Constituencies + villages), not a single-AC config — otherwise posts won't get location-tagged. See the tenant onboarding docs in `superadmin`.

---

## 5. Media Download / Analysis Service (Python/FastAPI) — optional

```bash
cd media-download
pip install -r requirements.txt
uvicorn app:app --host 0.0.0.0 --port 8501 --reload
```

---

## Quick Start (core app only)

```bash
# Terminal 1 — Backend
cd backend && npm install && npm run dev

# Terminal 2 — Frontend (note the PORT override)
cd frontend && npm install && PORT=3002 npm start

# Terminal 3 — Location service
cd location_service && pip install -r requirements.txt && python app.py
```

Open **http://localhost:3002** in your browser.

---

## Port Map

| Port | Service |
|------|---------|
| **3002** | Frontend (React) |
| **8002** | Backend (Express) |
| **5002** | Location Service (Flask, shared) |
| **8501** | Media Download/Analysis (FastAPI, suggested) |
| **11434** | Ollama (LLM) |

---

## Notes

- This saga is tenant-scoped (`DEFAULT_TENANT_SLUG`) and managed centrally via the [superadmin](../superadmin) app.
- Diverges from `political saga` per-module — verify each saga's own code before assuming feature parity.
