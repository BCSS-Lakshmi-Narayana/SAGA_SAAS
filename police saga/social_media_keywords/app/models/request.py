"""Pydantic model for event data input requests."""

from __future__ import annotations

from enum import Enum
from typing import Optional

from pydantic import BaseModel, Field


class PermissionStatus(str, Enum):
    """Permission status for the event."""

    GRANTED = "granted"
    REJECTED = "rejected"
    PENDING = "pending"


class EventDataRequest(BaseModel):
    """Input schema matching the event data fields from the police/organizer records."""

    sl_no: int = Field(
        ...,
        ge=1,
        description="Serial number of the event entry",
        examples=[1],
    )
    zones: str = Field(
        ...,
        min_length=1,
        description="Zone or area of the event",
        examples=["North Zone"],
    )
    programme_name: str = Field(
        ...,
        min_length=1,
        description="Name of the programme / event",
        examples=["Annual Cultural Rally"],
    )
    police_station_place: str = Field(
        ...,
        min_length=1,
        description="Police station and place of the event",
        examples=["Central Police Station, MG Road"],
    )
    organizer_details: str = Field(
        ...,
        min_length=1,
        description="Organizer's details with party affiliation",
        examples=["Mr. Rajesh Kumar - BJP"],
    )
    expected_members: int = Field(
        ...,
        ge=0,
        description="Expected number of attendees",
        examples=[500],
    )
    time_from: str = Field(
        ...,
        min_length=1,
        description="Start date/time of the event (flexible format)",
        examples=["2026-03-15 10:00"],
    )
    time_to: str = Field(
        ...,
        min_length=1,
        description="End date/time of the event (flexible format)",
        examples=["2026-03-15 14:00"],
    )
    gist: str = Field(
        ...,
        min_length=1,
        description="Gist / summary of the programme",
        examples=["Political rally with speeches by party leaders"],
    )
    permission_status: PermissionStatus = Field(
        ...,
        description="Whether permission was granted, rejected, or pending",
        examples=["granted"],
    )
    comments: Optional[str] = Field(
        None,
        description="Additional comments",
        examples=["Adequate security arrangements made"],
    )
    actions: Optional[str] = Field(
        None,
        description="Actions taken or required",
        examples=["Deploy additional force at the venue"],
    )

    model_config = {
        "json_schema_extra": {
            "examples": [
                {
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
                    "comments": "Adequate security arrangements made",
                    "actions": "Deploy additional force",
                }
            ]
        }
    }
