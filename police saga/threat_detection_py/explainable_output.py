from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, List, Any


@dataclass
class ExplainableOutput:
    detected: bool
    intent: str
    risk_level: str
    confidence: float
    reasons: List[str]
    highlighted_phrases: List[str]
    layers: Dict[str, Any]
    language: str
    risk_score: float
