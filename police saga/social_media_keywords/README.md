# Social Media Keywords API

Generate social media keywords, hashtags, and structured metadata from event data using the **Phi-3** language model.

## Quick Start

### 1. Setup

```bash
# Clone & enter the project
cd social_media_keywords

# Create a virtual environment
python3 -m venv venv
source venv/bin/activate

# Install dependencies
pip install -r requirements.txt

# Configure environment
cp .env
# Edit .env with your HF_API_TOKEN and preferred settings
```

### 2. Run

```bash
uvicorn app.main:app --reload --port 8002
```

Open **http://localhost:8002/docs** for Swagger UI.

### 3. Test

```bash
python -m pytest tests/ -v
```

## API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/api/v1/generate-keywords` | Generate keywords from event data |
| `GET`  | `/api/v1/health` | Health check |
| `GET`  | `/docs` | Swagger UI |
| `GET`  | `/redoc` | ReDoc |

## Example Request

```bash
curl -X POST http://localhost:8002/api/v1/generate-keywords \
  -H "Content-Type: application/json" \
  -H "X-API-Key: your-api-key" \
  -d '{
    "sl_no": 1,
    "zones": "North Zone",
    "programme_name": "Annual Cultural Rally",
    "police_station_place": "Central PS, MG Road",
    "organizer_details": "Mr. Rajesh Kumar - BJP",
    "expected_members": 500,
    "time_from": "2026-03-15 10:00",
    "time_to": "2026-03-15 14:00",
    "gist": "Political rally with speeches by party leaders",
    "permission_status": "granted",
    "comments": "Adequate security arrangements",
    "actions": "Deploy additional force"
  }'
```

## Example Response

```json
{
  "event_name": "Annual Cultural Rally",
  "location": "Central PS, MG Road, North Zone",
  "start_date": "2026-03-15T10:00:00",
  "end_date": "2026-03-15T14:00:00",
  "keywords": [
    "#AnnualCulturalRally",
    "#NorthZone",
    "#PoliticalEvent",
    "rally",
    "cultural",
    "#BJP"
  ],
  "language": "English"
}
```

## Inference Modes

| Mode | `INFERENCE_MODE` | Requirements |
|------|-------------------|-------------|
| **API** (default) | `api` | `HF_API_TOKEN` env var |
| **Local** | `local` | ~8 GB RAM/VRAM |

## Docker

```bash
docker-compose up --build
```

## Configuration

See `.env.example` for all available options.
