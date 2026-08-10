# Super Admin — Local Setup

Centralized control-plane app for managing tenants across **Political Saga**, **Political-State Saga**, and **Police Saga**. **Node.js/Express** backend + **React (Vite)** frontend.

---

## Version Compatibility

| Tool | Recommended | Notes |
|------|-------------|-------|
| **Node.js** | **18.x – 20.x LTS** | — |
| **npm** | **9.x – 10.x** | Ships with the Node versions above. |
| **MongoDB** | **6.x – 7.x** | Atlas (cloud) or local `mongod`. |
| **Git** | **2.30+** | — |

---

## 1. Clone the Repository

```bash
git clone <repo-url>
cd "SAGA-FOR-BANDISUNJAY/superadmin"
```

---

## 2. Backend Setup (Node.js/Express)

```bash
cd backend
npm install
```

Create **`backend/.env`**:
```env
PORT=4000
MONGODB_URI=mongodb://localhost:27017
JWT_SECRET=change-this-to-a-strong-secret
SUPER_ADMIN_SERVICE_KEY=change-this-to-a-strong-service-key

# Downstream saga APIs this backend proxies/manages
POLITICAL_SAGA_API=http://localhost:8000
POLICE_SAGA_API=http://localhost:8001
STATE_SAGA_API=http://localhost:8002

# Allowed frontend origin(s)
FRONTEND_URL=http://localhost:5173
```

> `SUPER_ADMIN_SERVICE_KEY` must match the value each saga backend's `.env` uses for `SUPER_ADMIN_SERVICE_KEY` — it authenticates server-to-server calls between super admin and the sagas.

Seed an initial super-admin user (optional, first run only):
```bash
npm run seed
```

**Start:**
```bash
npm run dev        # nodemon + hot-reload → http://localhost:4000
```

---

## 3. Frontend Setup (React/Vite)

```bash
cd frontend
npm install
```

Create **`frontend/.env`**:
```env
VITE_API_URL=http://localhost:4000
```

**Start:**
```bash
npm run dev         # Vite → http://localhost:5173
```

---

## Quick Start

```bash
# Terminal 1 — Backend
cd backend && npm install && npm run dev

# Terminal 2 — Frontend
cd frontend && npm install && npm run dev
```

Open **http://localhost:5173** in your browser.

---

## Port Map

| Port | Service |
|------|---------|
| **5173** | Frontend (Vite) |
| **4000** | Backend (Express) |
| **8000** | ↳ Political Saga backend (managed) |
| **8001** | ↳ Police Saga backend (managed) |
| **8002** | ↳ Political-State Saga backend (managed) |

---

## Notes

- For any downstream saga's tenant control panel to work, that saga's backend must already be running and reachable at the URL configured above (`POLITICAL_SAGA_API` / `POLICE_SAGA_API` / `STATE_SAGA_API`).
- New tenant-scoped features in any saga should be wired through this super-admin config-control layer before shipping a per-tenant toggle.


//
cd "/Users/bluecloudsoftech/Desktop/AI_ML/SAGA_SAAS/SAGA_SAAS/superadmin/ocr-service"
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn app:app --host 0.0.0.0 --port 8089
