# Here are your Instructions


# BluraSaga — Local Setup

Full-stack social-media intelligence platform: **Node.js/Express** backend + **React** frontend.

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

## Quick Start

```bash
# Terminal 1 — Backend
cd backend && npm install && npm run dev

# Terminal 2 — Frontend
cd frontend && npm install && npm start
```

Open **http://localhost:3000** in your browser.

---

## Port Map

| Port | Service |
|------|---------|
| **3000** | Frontend (React) |
| **8000** | Backend (Express) |

---
