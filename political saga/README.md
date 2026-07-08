# Political Saga — Local Setup

Multi-tenant political intelligence platform: **Node.js/Express** backend + **React (CRA)** frontend, with Python microservices for location extraction, media analysis, and RSS ingestion.

---

## Version Compatibility

| Tool              | Recommended                | Notes                                                                            |
| ----------------- | -------------------------- | -------------------------------------------------------------------------------- |
| **Node.js** | **18.x – 20.x LTS** | `react-scripts`/`craco` builds break on Node 22+. Use `nvm use 20`.        |
| **npm**     | **9.x – 10.x**      | Ships with the Node versions above.                                              |
| **Python**  | **3.10 – 3.11**     | For`location_service`, `media-download`, `Blura-Engine-master`.            |
| **MongoDB** | **6.x – 7.x**       | Atlas (cloud) or local`mongod`. Shared DB with other sagas via tenant scoping. |
| **Ollama**  | latest                     | Local LLM runtime for categorization (`llama3.1:latest`).                      |
| **Git**     | **2.30+**            | —                                                                               |

> **Important:** Do **not** use Node 22+ — the build will fail with OpenSSL errors.

---

## Prerequisites

```bash
nvm install 20
nvm use 20

# Pull the LLM model used for categorization
ollama pull llama3.1:latest
ollama serve
```

---

## 1. Clone the Repository

```bash
git clone <repo-url>
cd "SAGA-FOR-BANDISUNJAY/political saga"
```

---

## 2. Backend Setup (Node.js/Express)

```bash
cd backend
npm install
```

Create **`backend/.env`**:

```env
PORT=8000
MONGODB_URI=mongodb://localhost:27017
DB_NAME=political_saga
CORS_ORIGINS=http://localhost:3000
DEFAULT_TENANT_SLUG=bandi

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

# LLM categorization (Ollama by default)
PRIMARY_LLM_PROVIDER=ollama
OLLAMA_MODEL=llama3.1:latest
OLLAMA_BASE_URL=http://localhost:11434
ENABLE_LLM_CATEGORIZATION=true
POLITICAL_SENTIMENT_TIMEOUT_MS=30000
```

**Start:**

```bash
npm run dev        # nodemon + hot-reload → http://localhost:8000
```

---

## 3. Frontend Setup (React/CRACO)

```bash
cd frontend
npm install
```

Create **`frontend/.env`**:

```env
REACT_APP_BACKEND_URL=http://localhost:8000
REACT_APP_LOCATION_SERVICE_URL=http://localhost:5002
```

**Start:**

```bash
npm start           # CRACO → http://localhost:3000
```

---

## 4. Location Service (Python/Flask) — optional but required for location tagging

```bash
cd location_service
pip install -r requirements.txt
python app.py       # → http://localhost:5002
```

---

## 5. Media Download / Analysis Service (Python/FastAPI) — optional

```bash
cd media-download
pip install -r requirements.txt
uvicorn app:app --host 0.0.0.0 --port 8500 --reload
```

---

## 6. RSS News Engine (Python) — optional, feeds Grievances → RSS News tab

```bash
cd Blura-Engine-master
pip install -r requirements.txt
```

Create `.env.political` with:

```env
MONGODB_URI=mongodb://localhost:27017
DB_NAME=political_saga
COHERE_API_KEY=        # optional — Hindi/Telugu → English translation
```

Run once or continuously:

```bash
python political_main.py --once   # one-shot scrape
python political_main.py          # continuous, every 15 min
```

---

## Quick Start (core app only)

```bash
# Terminal 1 — Backend
cd backend && npm install && npm run dev

# Terminal 2 — Frontend
cd frontend && npm install && npm start

# Terminal 3 — Location service
cd location_service && pip install -r requirements.txt && python app.py
```

Open **http://localhost:3000** in your browser.

---

## Port Map

| Port            | Service                                      |
| --------------- | -------------------------------------------- |
| **3000**  | Frontend (React)                             |
| **8000**  | Backend (Express)                            |
| **5002**  | Location Service (Flask)                     |
| **8500**  | Media Download/Analysis (FastAPI, suggested) |
| **11434** | Ollama (LLM)                                 |

---

## Notes

- This saga is tenant-scoped (`DEFAULT_TENANT_SLUG`). It is managed centrally via the [superadmin](../superadmin) app.
- Ollama is shared with the `police saga` app on the same machine — keep `OLLAMA_MODEL` identical across sagas to avoid model-swap reload thrashing.
