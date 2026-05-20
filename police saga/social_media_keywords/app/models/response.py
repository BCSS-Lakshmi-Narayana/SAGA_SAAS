"""Pydantic model for the keyword generation response."""

from __future__ import annotations

from typing import Dict, List

from pydantic import BaseModel, Field


class KeywordResponse(BaseModel):
    """Structured response containing extracted social media keywords and metadata."""

    event_name: str = Field(
        ...,
        description="Extracted or generated event name",
        examples=["Annual Cultural Rally"],
    )
    location: str = Field(
        ...,
        description="Event location",
        examples=["MG Road, North Zone"],
    )
    start_date: str = Field(
        ...,
        description="Event start date/time in ISO format",
        examples=["2026-03-15T10:00:00"],
    )
    end_date: str = Field(
        ...,
        description="Event end date/time in ISO format",
        examples=["2026-03-15T14:00:00"],
    )
    keywords: List[str] = Field(
        ...,
        description="Combined list of all generated keywords and hashtags across all languages",
        examples=[["#CulturalRally", "#NorthZone", "#రాజకీయసభ", "rally", "ర్యాలీ"]],
    )
    keywords_by_language: Dict[str, List[str]] = Field(
        default_factory=dict,
        description="Keywords grouped by language (e.g. English, Telugu, Hindi)",
        examples=[{
            "english": ["#CulturalRally", "#NorthZone", "#PoliticalEvent", "rally", "protest"],
            "telugu": ["#రాజకీయసభ", "#సాంస్కృతికర్యాలీ", "ర్యాలీ", "రాజకీయం"],
            "hindi": ["#राजनीतिकरैली", "#सांस्कृतिकरैली", "रैली", "राजनीति"],
        }],
    )
    language: str = Field(
        ...,
        description="Primary detected language of the event",
        examples=["English"],
    )

    model_config = {
        "json_schema_extra": {
            "examples": [
                {
                    "event_name": "Annual Cultural Rally",
                    "location": "MG Road, North Zone",
                    "start_date": "2026-03-15T10:00:00",
                    "end_date": "2026-03-15T14:00:00",
                    "keywords": [
                        "#CulturalRally", "#NorthZone", "#PoliticalEvent",
                        "rally", "cultural", "protest", "political",
                        "#రాజకీయసభ", "#సాంస్కృతికర్యాలీ", "ర్యాలీ",
                        "#राजनीतिकरैली", "रैली",
                    ],
                    "keywords_by_language": {
                        "english": [
                            "#CulturalRally", "#NorthZone", "#PoliticalEvent",
                            "rally", "cultural", "protest", "political",
                            "#PublicGathering", "#EventAlert", "#SecurityAlert",
                        ],
                        "telugu": [
                            "#రాజకీయసభ", "#సాంస్కృతికర్యాలీ", "ర్యాలీ",
                            "రాజకీయం", "#బహిరంగసభ", "సభ", "#ప్రజాసభ",
                            "నిరసన", "#తెలుగు", "ఉద్యమం",
                        ],
                        "hindi": [
                            "#राजनीतिकरैली", "#सांस्कृतिकरैली", "रैली",
                            "राजनीति", "#जनसभा", "सभा", "#प्रदर्शन",
                            "आंदोलन", "#हिंदी", "विरोध",
                        ],
                    },
                    "language": "English",
                }
            ]
        }
    }
