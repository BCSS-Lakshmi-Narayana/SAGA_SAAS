"""Unit tests for Pydantic request / response models."""

import pytest
from pydantic import ValidationError

from app.models.request import EventDataRequest, PermissionStatus
from app.models.response import KeywordResponse


# ── EventDataRequest ──────────────────────────────────────────────────────


class TestEventDataRequest:
    """Tests for the EventDataRequest model."""

    VALID_PAYLOAD = {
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

    def test_valid_request(self):
        req = EventDataRequest(**self.VALID_PAYLOAD)
        assert req.sl_no == 1
        assert req.zones == "North Zone"
        assert req.permission_status == PermissionStatus.GRANTED

    def test_optional_fields_default_to_none(self):
        payload = {**self.VALID_PAYLOAD}
        del payload["comments"]
        del payload["actions"]
        req = EventDataRequest(**payload)
        assert req.comments is None
        assert req.actions is None

    def test_missing_required_field_raises(self):
        payload = {**self.VALID_PAYLOAD}
        del payload["programme_name"]
        with pytest.raises(ValidationError):
            EventDataRequest(**payload)

    def test_negative_sl_no_raises(self):
        payload = {**self.VALID_PAYLOAD, "sl_no": -1}
        with pytest.raises(ValidationError):
            EventDataRequest(**payload)

    def test_negative_expected_members_raises(self):
        payload = {**self.VALID_PAYLOAD, "expected_members": -10}
        with pytest.raises(ValidationError):
            EventDataRequest(**payload)

    def test_invalid_permission_status_raises(self):
        payload = {**self.VALID_PAYLOAD, "permission_status": "invalid"}
        with pytest.raises(ValidationError):
            EventDataRequest(**payload)

    def test_empty_zones_raises(self):
        payload = {**self.VALID_PAYLOAD, "zones": ""}
        with pytest.raises(ValidationError):
            EventDataRequest(**payload)

    def test_permission_status_enum_values(self):
        for status in ("granted", "rejected", "pending"):
            payload = {**self.VALID_PAYLOAD, "permission_status": status}
            req = EventDataRequest(**payload)
            assert req.permission_status.value == status

    def test_serialization_roundtrip(self):
        req = EventDataRequest(**self.VALID_PAYLOAD)
        data = req.model_dump()
        req2 = EventDataRequest(**data)
        assert req == req2


# ── KeywordResponse ──────────────────────────────────────────────────────


class TestKeywordResponse:
    """Tests for the KeywordResponse model."""

    VALID_RESPONSE = {
        "event_name": "Annual Rally",
        "location": "MG Road, North Zone",
        "start_date": "2026-03-15T10:00:00",
        "end_date": "2026-03-15T14:00:00",
        "keywords": ["#AnnualRally", "#NorthZone", "rally"],
        "keywords_by_language": {
            "english": ["#AnnualRally", "#NorthZone", "rally"],
            "telugu": ["#ర్యాలీ", "ర్యాలీ"],
            "hindi": ["#रैली", "रैली"],
        },
        "language": "English",
    }

    def test_valid_response(self):
        resp = KeywordResponse(**self.VALID_RESPONSE)
        assert resp.event_name == "Annual Rally"
        assert len(resp.keywords) == 3
        assert "english" in resp.keywords_by_language
        assert "telugu" in resp.keywords_by_language
        assert "hindi" in resp.keywords_by_language

    def test_empty_keywords_list(self):
        payload = {**self.VALID_RESPONSE, "keywords": []}
        resp = KeywordResponse(**payload)
        assert resp.keywords == []

    def test_missing_field_raises(self):
        payload = {**self.VALID_RESPONSE}
        del payload["event_name"]
        with pytest.raises(ValidationError):
            KeywordResponse(**payload)

    def test_keywords_by_language_defaults_to_empty(self):
        payload = {**self.VALID_RESPONSE}
        del payload["keywords_by_language"]
        resp = KeywordResponse(**payload)
        assert resp.keywords_by_language == {}

    def test_json_serialization(self):
        resp = KeywordResponse(**self.VALID_RESPONSE)
        json_str = resp.model_dump_json()
        assert '"event_name"' in json_str
        assert '"keywords"' in json_str
        assert '"keywords_by_language"' in json_str
