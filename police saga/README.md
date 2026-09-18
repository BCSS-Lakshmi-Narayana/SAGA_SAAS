# BluraSaga (Police Saga) — Local Setup

Full-stack social-media intelligence platform: **Node.js/Express** backend + **React** frontend, plus optional Python/Node microservices for ML risk scoring, RAG-based case assistance, deepfake detection, and RSS ingestion.

---

## Version Compatibility

| Tool | Recommended | Notes |
|------|-------------|-------|
| **Node.js** | **18.x – 20.x LTS** | `react-scripts 5.0.1` breaks on Node 22+. Use `nvm use 20`. |
| **npm** | **9.x – 10.x** | Ships with the Node versions above. |
| **MongoDB** | **6.x – 7.x** | Atlas (cloud) or local `mongod`. |
| **Git** | **2.30+** | — |

> **Important:** Do **not** use Node 22+ — the CRA/Webpack build will fail with OpenSSL errors.

---

## Prerequisites

```bash
# Install Node 20 via nvm
nvm install 20
nvm use 20

```

---

## 1. Clone the Repository

```bash
git clone <repo-url>
cd BluraSaga
```

---

## 2. Backend Setup

```bash
cd backend
npm install
```

Create **`backend/.env`**:
```env
PORT=8000
NODE_ENV=development
MONGODB_URI=mongodb://localhost:27017/blura_hub
JWT_SECRET=change-this-to-a-strong-secret
CORS_ORIGINS=http://localhost:3000

# AWS / S3
AWS_REGION=eu-north-1
AWS_ACCESS_KEY_ID=
AWS_SECRET_ACCESS_KEY=
AWS_BUCKET_NAME=
AWS_S3_FOLDER=uploads

# AI / LLM
GEMINI_API_KEY=
OPENAI_API_KEY=
GROQ_API_KEY=

# Social Media APIs
X_BEARER_TOKEN=
YOUTUBE_API_KEY=
FACEBOOK_ACCESS_TOKEN=
RAPIDAPI_KEY=
RAPIDAPI_INSTAGRAM_KEY=
RAPIDAPI_FACEBOOK_KEY=

# Telegram
TELEGRAM_API_ID=
TELEGRAM_API_HASH=
```

**Start:**

```bash
npm run dev        # nodemon + hot-reload → http://localhost:8000
```

---

## 3. Frontend Setup

```bash
cd frontend
npm install
```

Create **`frontend/.env`**:

```env
REACT_APP_BACKEND_URL=http://localhost:8000
```

**Start:**

```bash
npm start          # CRA → http://localhost:3000
```

---

## Quick Start (core app only)

```bash
# Terminal 1 — Backend
cd backend && npm install && npm run dev

# Terminal 2 — Frontend
cd frontend && npm install && npm start
```

Open **http://localhost:3000** in your browser.

---

## Optional Microservices

These extend the core app with ML risk scoring, RAG-based case assistance, deepfake detection, a scraping engine, and RSS ingestion. Each is independent — start only what you need.

### ML Risk Service (Python/FastAPI)
```bash
cd backend_ml
pip install -r requirements.txt
python api/risk_service.py       # → http://localhost:8006
```

### RAG Pipeline / Case Assistant (Python/FastAPI)
```bash
cd rag_pipeline
pip install -r requirements.txt
uvicorn api_server:app --host 0.0.0.0 --port 8100 --reload
```
Requires MongoDB and the same Ollama instance as the backend (`OLLAMA_MODEL=llama3.1:latest`).

### Deepfake Detection (Python)
```bash
cd deepfake_detection_py
pip install -r requirements.txt
```
Run the relevant inference script directly (e.g. image/video detector) — see in-folder scripts for usage; ships with a pretrained checkpoint (`image_detector_v4_realworld.pth`).

### Scraping Engine (Node.js)
```bash
cd engine
npm install
npm run dev          # node --watch src/index.js
```

### Media Download / Analysis (Python/FastAPI)
```bash
cd media-download
pip install -r requirements.txt
uvicorn app:app --host 0.0.0.0 --port 8500 --reload
```

### RSS News Engine (Python)
```bash
cd Blura-Engine-master
pip install -r requirements.txt
```
Create `.env.police` with `MONGODB_URI` (same DB as the Node.js backend) and optional `COHERE_API_KEY` for translation, then run:
```bash
python police_main.py --once   # one-shot scrape
python police_main.py          # continuous, every 15 min
```

### Web Articles (Python/FastAPI)
Standalone, independently deployable — the Node backend talks to it over
HTTP (see `WEB_ARTICLES_URL`/`WEB_ARTICLES_API_KEY` below), never spawns it.
```bash
cd "web articles"
pip install -r requirements.txt
cp .env.web_articles.example .env.web_articles   # set MONGODB_URI/DB_NAME to match the Node backend, and API_KEY
uvicorn api.main:app --host 0.0.0.0 --port 8110
```
In the Node backend's own `.env`, set `WEB_ARTICLES_URL=http://localhost:8110` and
`WEB_ARTICLES_API_KEY=<the same value as API_KEY above>`. See
`web articles/DEPLOYMENT.md` for the full standalone deployment guide and
`web articles/INTEGRATION.md` for the `/internal/web-articles/*` API contract.
Optionally also run `python background_worker.py` in the same folder for
scheduled (not just on-demand) scraping — see that doc's §6.

---

## Port Map

| Port | Service |
|------|---------|
| **3000** | Frontend (React) |
| **8000** | Backend (Express) |
| **8006** | ML Risk Service (FastAPI) |
| **8100** | RAG Pipeline / Case Assistant (FastAPI) |
| **8500** | Media Download/Analysis (FastAPI, suggested) |
| **8110** | Web Articles (FastAPI, suggested — see `web articles/DEPLOYMENT.md`) |
| **11434** | Ollama (LLM) |

---

## Notes

- Ollama is shared with the `political saga` / `political-state saga` apps on the same machine — keep `OLLAMA_MODEL` identical across sagas to avoid model-swap reload thrashing.

---
