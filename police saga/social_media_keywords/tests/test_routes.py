"""Unit tests for API route endpoints.

All Phi-3 model calls are mocked so tests run without GPU / model download.
"""

from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import app
from app.models.response import KeywordResponse
from app.routes.keywords import set_phi3_service

# -- Helpers ----------------------------------------------------------------

VALID_EVENT = {
    "sl_no": 1,
    "zones": "North Zone",
    "programme_name": "Annual Rally",
    "police_station_place": "Central PS, MG Road",
    "organizer_details": "John Doe - Party A",
    "expected_members": 500,
    "time_from": "2026-03-15 10:00",
    "time_to": "2026-03-15 14:00",
    "gist": "Political rally with speeches",
    "permission_status": "granted",
    "comments": "Adequate security",
    "actions": "Deploy force",
}

MOCK_RESPONSE = KeywordResponse(
    event_name="Annual Rally",
    location="Central PS, MG Road, North Zone",
    start_date="2026-03-15T10:00:00",
    end_date="2026-03-15T14:00:00",
    keywords=["#AnnualRally", "#NorthZone", "rally", "#ర్యాలీ", "#रैली"],
    keywords_by_language={
        "english": ["#AnnualRally", "#NorthZone", "rally"],
        "telugu": ["#ర్యాలీ", "ర్యాలీ"],
        "hindi": ["#रैली", "रैली"],
    },
    language="English",
)


def _get_mock_service() -> MagicMock:
    """Create a mock Phi3Service that returns a canned response."""
    service = MagicMock()
    service.is_ready = True
    service.generate_keywords.return_value = MOCK_RESPONSE
    return service


@pytest.fixture(autouse=True)
def _setup_mock_service():
    """Inject a mock service before each test and clean up after."""
    mock = _get_mock_service()
    set_phi3_service(mock)
    yield
    set_phi3_service(None)


@pytest.fixture()
def client():
    """FastAPI TestClient."""
    return TestClient(app, raise_server_exceptions=False)


# -- Tests ------------------------------------------------------------------


class TestGenerateKeywords:
    """Tests for POST /api/v1/generate-keywords."""

    def test_success(self, client):
        resp = client.post("/api/v1/generate-keywords", json=VALID_EVENT)
        assert resp.status_code == 200
        body = resp.json()
        assert body["event_name"] == "Annual Rally"
        assert isinstance(body["keywords"], list)

    def test_missing_required_field_returns_422(self, client):
        bad_payload = {**VALID_EVENT}
        del bad_payload["programme_name"]
        resp = client.post("/api/v1/generate-keywords", json=bad_payload)
        assert resp.status_code == 422

    def test_invalid_permission_status_returns_422(self, client):
        bad_payload = {**VALID_EVENT, "permission_status": "maybe"}
        resp = client.post("/api/v1/generate-keywords", json=bad_payload)
        assert resp.status_code == 422

    def test_empty_body_returns_422(self, client):
        resp = client.post("/api/v1/generate-keywords", json={})
        assert resp.status_code == 422

    def test_service_unavailable(self, client):
        set_phi3_service(None)
        resp = client.post("/api/v1/generate-keywords", json=VALID_EVENT)
        assert resp.status_code == 503


class TestHealthCheck:
    """Tests for GET /api/v1/health."""

    def test_health_online(self, client):
        resp = client.get("/api/v1/health")
        assert resp.status_code == 200
        body = resp.json()
        assert body["status"] == "online"
        assert body["model_ready"] is True

    def test_health_degraded_when_no_service(self, client):
        set_phi3_service(None)
        resp = client.get("/api/v1/health")
        assert resp.status_code == 200
        assert resp.json()["status"] == "degraded"


class TestAPIKeyAuth:
    """Tests for API key authentication."""

    def test_no_auth_when_key_is_changeme(self, client):
        """Auth is disabled when API_KEY='changeme' (default)."""
        resp = client.post("/api/v1/generate-keywords", json=VALID_EVENT)
        assert resp.status_code == 200

    def test_auth_required_when_key_set(self, client):
        """When a real key is configured, requests without it should 401."""
        from app.config import get_settings

        def _override_settings():
            return Settings(api_key="secret-key-123")

        app.dependency_overrides[get_settings] = _override_settings
        try:
            resp = client.post("/api/v1/generate-keywords", json=VALID_EVENT)
            assert resp.status_code == 401
        finally:
            app.dependency_overrides.pop(get_settings, None)

    def test_auth_passes_with_correct_key(self, client):
        """Requests with the correct key should succeed."""
        from app.config import get_settings

        def _override_settings():
            return Settings(api_key="secret-key-123")

        app.dependency_overrides[get_settings] = _override_settings
        try:
            resp = client.post(
                "/api/v1/generate-keywords",
                json=VALID_EVENT,
                headers={"X-API-Key": "secret-key-123"},
            )
            assert resp.status_code == 200
        finally:
            app.dependency_overrides.pop(get_settings, None)


class TestRootEndpoint:
    """Tests for GET /."""

    def test_root(self, client):
        resp = client.get("/")
        assert resp.status_code == 200
        assert resp.json()["service"] == "Social Media Keywords API"
