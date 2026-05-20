from __future__ import annotations

from typing import Dict, Any, Optional


def compute_risk_score(
    keyword_matches: Dict[str, list],
    semantic_matches: Dict[str, Dict[str, Any]],
    context_score: float,
    context_signals: Dict[str, bool],
    intent_confidence: float,
    engagement_score: Optional[float] = None,
) -> Dict[str, Any]:
    """
    Combine signals from 4 layers into a single explainable score (0–1).
    
    Now includes context-aware adjustments:
    - Negation that cancels action significantly reduces score
    - Anti-authority sentiment adds to the score
    
    Weights:
      - Keywords (Layer 1)        : 0.25
      - Semantic similarity (L2)  : 0.25
      - Context (Layer 3)         : 0.25
      - Intent confidence (L4)    : 0.25
      - Engagement (optional)     : 0.00 (reserved)
    """
    # Count total keywords found across all categories
    total_keywords = sum(len(v) for v in keyword_matches.values())
    keyword_signal = min(total_keywords / 2, 1.0)  # 2+ keywords = max
    
    # Semantic signal - any match is significant
    semantic_scores = [m.get('score', 0) for m in semantic_matches.values()]
    semantic_signal = max(semantic_scores) if semantic_scores else 0.0
    
    context_signal = max(min(context_score, 1.0), 0.0)
    intent_signal = max(min(intent_confidence, 1.0), 0.0)
    engagement_signal = max(min(engagement_score or 0.0, 1.0), 0.0)
    
    # Check for negation
    has_negation = context_signals.get("negation", False)
    has_action = context_signals.get("action", False)
    has_anti_authority = context_signals.get("anti_authority", False)

    # Weighted combination
    risk_score = (
        keyword_signal * 0.25
        + semantic_signal * 0.25
        + context_signal * 0.25
        + intent_signal * 0.25
        + engagement_signal * 0.00
    )
    
    # Critical: If negation is strong (near action verb), dramatically reduce keyword and semantic signals
    # This handles cases like "I am not going to kill you"
    negation_cancels = context_signals.get("negation_cancels_action", False)
    if has_negation and negation_cancels:
        # Apply heavy reduction - negation near action verb
        risk_score = (
            keyword_signal * 0.05  # Dramatically reduced
            + semantic_signal * 0.05  # Dramatically reduced
            + context_signal * 0.25  # Context already handles negation
            + intent_signal * 0.15  # Reduced
        )
    
    # Anti-authority boost (only if not negated)
    if has_anti_authority and not negation_cancels:
        risk_score = min(risk_score + 0.15, 1.0)

    # Boost if multiple strong signals present
    strong_signals = sum([
        keyword_signal > 0.5,
        semantic_signal > 0.5,
        context_signal > 0.5,
        intent_signal > 0.6
    ])
    
    # Apply boost only if no strong negation
    if not has_negation:
        if strong_signals >= 3:
            risk_score = min(risk_score * 1.3, 1.0)  # 30% boost for multiple signals
        elif strong_signals >= 2:
            risk_score = min(risk_score * 1.15, 1.0)  # 15% boost
    else:
        # Negation present - reduce boost effect
        if strong_signals >= 3:
            risk_score = min(risk_score * 1.1, 1.0)  # Only 10% boost
        # No boost for 2 signals when negation present

    risk_score = max(min(risk_score, 1.0), 0.0)

    # Four-tier risk levels for better granularity
    if risk_score >= 0.85:
        risk_level = "CRITICAL"
    elif risk_score >= 0.65:
        risk_level = "HIGH"
    elif risk_score >= 0.40:
        risk_level = "MEDIUM"
    else:
        risk_level = "LOW"

    explanation = {
        "keyword_signal": round(keyword_signal, 3),
        "semantic_signal": round(semantic_signal, 3),
        "context_signal": round(context_signal, 3),
        "intent_signal": round(intent_signal, 3),
        "engagement_signal": round(engagement_signal, 3),
        "strong_signals_count": strong_signals,
        "negation_present": has_negation,
        "anti_authority": has_anti_authority,
        "weights": {
            "keywords": 0.25,
            "semantic": 0.25,
            "context": 0.25,
            "intent": 0.25,
            "engagement": 0.00,
        },
    }

    return {
        "risk_score": round(risk_score, 3),
        "risk_level": risk_level,
        "explanation": explanation,
    }
