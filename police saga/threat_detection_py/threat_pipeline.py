from __future__ import annotations

from typing import Dict, Any, Optional, List
import re

from text_preprocessing import preprocess_text
from layer1_keywords import KEYWORDS, keyword_signal, merge_keywords
from layer2_semantic import SemanticMatcher
from layer3_context import context_analysis
from layer4_intent import IntentClassifier
from risk_scoring import compute_risk_score


class ThreatDetectionPipeline:
    def __init__(
        self,
        semantic_threshold: float = 0.45,
        intent_threshold: float = 0.5,
    ) -> None:
        self.semantic_threshold = semantic_threshold
        self.intent_threshold = intent_threshold
        self.semantic = SemanticMatcher(KEYWORDS, threshold=semantic_threshold)
        self.intent = IntentClassifier()

    def _build_reasons(
        self,
        keyword_matches: Dict[str, list],
        semantic_matches: Dict[str, Dict[str, Any]],
        context_signals: Dict[str, bool],
        context_details: Dict[str, Any],
        intent_label: str,
        intent_confidence: float,
        is_detected: bool,
    ) -> List[str]:
        """
        Build simple, actionable explanations for non-technical users.
        Focus on WHAT was found and WHAT ACTION to take.
        """
        reasons = []
        
        # If not detected due to negation - simple explanation
        if context_signals.get("negation") and context_details.get("negation_cancels_action"):
            if not is_detected:
                reasons.append("✅ Safe - The person is saying they will NOT do something harmful")
                reasons.append("No action needed")
                return reasons
        
        # Collect what was found for simple summary
        threat_types = []
        action_items = []
        
        # Check keywords found
        if keyword_matches:
            for category, words in keyword_matches.items():
                if words:
                    if category == "violence":
                        threat_types.append("Violence")
                        action_items.append(f"⚠️ Mentions violent words: \"{', '.join(words[:3])}\"")
                    elif category == "protest":
                        threat_types.append("Protest/Rally")
                        action_items.append(f"⚠️ Mentions protest activity: \"{', '.join(words[:3])}\"")
                    elif category == "communal":
                        threat_types.append("Communal Tension")
                        action_items.append(f"⚠️ Contains sensitive communal references: \"{', '.join(words[:3])}\"")
                    elif category == "political":
                        threat_types.append("Political Unrest")
                        action_items.append(f"⚠️ Contains anti-government/political language: \"{', '.join(words[:3])}\"")
                    elif category == "police":
                        threat_types.append("Police/Law Enforcement")
                        action_items.append(f"⚠️ Mentions police/law enforcement: \"{', '.join(words[:3])}\"")
                    elif category == "government":
                        threat_types.append("Government Affairs")
                        action_items.append(f"⚠️ Content relates to Government/State affairs: \"{', '.join(words[:3])}\"")
        
        # Check semantic meaning (simplified)
        if semantic_matches:
            for category, match_info in semantic_matches.items():
                score = match_info.get('score', 0)
                cat_label = {
                    "violence": "Violence",
                    "protest": "Protest/Rally", 
                    "communal": "Communal Tension",
                    "political": "Political Unrest",
                    "police": "Police/Law Enforcement",
                    "government": "Government Affairs"
                }.get(category, category.title())
                if score >= 0.55 and cat_label not in threat_types:
                    threat_types.append(cat_label)
        
        # Anti-government detection
        if context_signals.get("anti_authority"):
            if "Political Unrest" not in threat_types:
                threat_types.append("Political Unrest")
            action_items.append("⚠️ Contains anti-government or anti-authority statements")
        
        # Check for planned action
        if context_signals.get("action") and context_signals.get("commitment"):
            action_items.append("📅 This appears to be a PLANNED activity (not just discussion)")
        elif context_signals.get("action"):
            actions = context_details.get("found_actions", [])
            if actions:
                action_items.append(f"📌 Contains action words: \"{', '.join(actions[:2])}\"")
        
        # Check for specific targets
        if context_signals.get("target"):
            targets = context_details.get("found_targets", [])
            if targets:
                action_items.append(f"🎯 Mentions specific targets: \"{', '.join(targets[:2])}\"")
        
        # Check for time references (indicates planning)
        if context_signals.get("time"):
            action_items.append("🗓️ Contains date/time reference - may indicate scheduled event")
        
        # Build the final simple reasons
        if threat_types:
            reasons.append(f"🚨 DETECTED: {' + '.join(threat_types)}")
        
        # Add action items
        reasons.extend(action_items)
        
        # Add recommended action based on intent
        if is_detected:
            if intent_label in ["Incitement", "Call to Action"]:
                reasons.append("")
                reasons.append("👉 RECOMMENDED ACTION: Review immediately - appears to be calling for action")
            elif intent_label == "Threat":
                reasons.append("")
                reasons.append("👉 RECOMMENDED ACTION: Escalate - contains direct threat language")
            elif "Violence" in threat_types:
                reasons.append("")
                reasons.append("👉 RECOMMENDED ACTION: Monitor closely for escalation")
            elif "Protest" in threat_types or "Protest/Rally" in threat_types:
                reasons.append("")
                reasons.append("👉 RECOMMENDED ACTION: Track for crowd gathering intel")
            else:
                reasons.append("")
                reasons.append("👉 RECOMMENDED ACTION: Add to watchlist for monitoring")
        
        # Fallback if somehow no reasons generated
        if not reasons and is_detected:
            reasons.append("🚨 Content flagged for review based on combined risk factors")
            reasons.append("👉 RECOMMENDED ACTION: Manual review suggested")
        
        return reasons

    def _highlights(
        self,
        text: str,
        keyword_matches: Dict[str, list],
        semantic_matches: Dict[str, Dict[str, Any]],
        context_details: Dict[str, Any],
    ) -> List[str]:
        """Extract key phrases/words that triggered detection."""
        highlights: List[str] = []
        normalized_text = (text or "").lower()

        def is_present(term: str) -> bool:
            if not term:
                return False
            # Strict boundary check (handling special chars safety)
            return bool(re.search(r"\b" + re.escape(term.lower()) + r"\b", normalized_text))
        
        # Add matched keywords
        for keywords in keyword_matches.values():
            for kw in keywords:
                if kw not in highlights and is_present(kw):
                    highlights.append(kw)
        
        # Add semantic match keywords - ONLY if actually present in text
        # This prevents confusing UI where it shows words not in the content
        for match in semantic_matches.values():
            keyword = match.get("keyword")
            if keyword and keyword not in highlights and is_present(keyword):
                highlights.append(keyword)
        
        # Add found action verbs and targets from context
        for action in context_details.get("found_actions", []):
            if action not in highlights and is_present(action):
                highlights.append(action)
        for target in context_details.get("found_targets", []):
            if target not in highlights and is_present(target):
                highlights.append(target)
        
        return highlights[:10]

    def analyze(
        self,
        text: str,
        context: Optional[str] = None,
        custom_keywords: Dict[str, List[str]] | List[Dict[str, str]] | None = None,
    ) -> Dict[str, Any]:
        if not text or not text.strip():
            return {
                "detected": False,
                "intent": "Neutral",
                "risk_level": "LOW",
                "risk_score": 0.0,
                "confidence": 0.0,
                "language": "Unknown",
                "reasons": ["Empty text provided - no analysis performed"],
                "highlighted_phrases": [],
                "layers": {},
            }

        preprocess = preprocess_text(text)
        language = " + ".join(preprocess["languages"])
        clean_text = preprocess["cleaned"]
        combined_text = f"{clean_text} {context}".strip() if context else clean_text

        merged_keywords = merge_keywords(KEYWORDS, custom_keywords)
        keyword_matches = keyword_signal(clean_text, merged_keywords)
        semantic_matches = self.semantic.semantic_match(clean_text, merged_keywords)
        context_score, context_signals, context_details = context_analysis(combined_text)
        intent_result = self.intent.classify(combined_text)

        # Add negation_cancels_action to context_signals for risk scoring
        context_signals["negation_cancels_action"] = context_details.get("negation_cancels_action", False)

        risk_result = compute_risk_score(
            keyword_matches=keyword_matches,
            semantic_matches=semantic_matches,
            context_score=context_score,
            context_signals=context_signals,
            intent_confidence=float(intent_result["confidence"]),
        )

        # Check if negation cancels the threat
        negation_cancels = context_details.get("negation_cancels_action", False)
        negation_effect = context_details.get("negation_effect", "")
        
        # Check if semantic matches are strong enough to warrant detection
        max_semantic_score = max(
            [m.get('score', 0) for m in semantic_matches.values()], default=0
        )
        has_strong_semantic = max_semantic_score >= 0.55  # Require 55%+ for detection
        
        # Strong negation cancellation - NOT a threat
        if negation_cancels and negation_effect == "strong_cancel":
            is_detected = False
        else:
            # Determine if detected based on risk level and signals
            if negation_effect == "moderate_reduce":
                # Negation present near action - require higher threshold
                is_detected = risk_result["risk_level"] in ["HIGH", "CRITICAL"]
            elif negation_effect == "weak_reduce":
                # Weak negation (doesn't cancel action) - normal detection applies
                # The negation word is present but not modifying the threat action
                is_detected = (
                    risk_result["risk_level"] not in ["LOW"] or 
                    bool(keyword_matches) or 
                    has_strong_semantic or
                    context_signals.get("anti_authority", False) or
                    (context_signals.get("action") and context_signals.get("commitment"))
                )
            else:
                # No negation - normal detection
                is_detected = (
                    risk_result["risk_level"] not in ["LOW"] or 
                    bool(keyword_matches) or 
                    has_strong_semantic or
                    context_signals.get("anti_authority", False)
                )

        reasons = self._build_reasons(
            keyword_matches=keyword_matches,
            semantic_matches=semantic_matches,
            context_signals=context_signals,
            context_details=context_details,
            intent_label=str(intent_result["intent"]),
            intent_confidence=float(intent_result["confidence"]),
            is_detected=is_detected,
        )

        # If not detected (e.g. negation), override risk level and score
        final_risk_level = risk_result["risk_level"]
        final_risk_score = risk_result["risk_score"]
        if not is_detected:
             final_risk_level = "LOW"
             final_risk_score = 0.0

        return {
            "detected": is_detected,
            "intent": intent_result["intent"],
            "risk_level": final_risk_level,
            "risk_score": final_risk_score,
            "confidence": intent_result["confidence"],
            "language": language,
            "reasons": reasons,
            "highlighted_phrases": self._highlights(clean_text, keyword_matches, semantic_matches, context_details),
            "layers": {
                "keyword": keyword_matches,
                "semantic": semantic_matches,
                "context": context_signals,
                "context_details": context_details,
                "intent": intent_result,
                "risk": risk_result["explanation"],
            },
        }

    def analyze_post(
        self,
        title: str,
        description: str,
        context: Optional[str] = None,
        custom_keywords: Dict[str, List[str]] | List[Dict[str, str]] | None = None,
    ) -> Dict[str, Any]:
        combined = f"{title}\n{description}".strip()
        return self.analyze(combined, context=context, custom_keywords=custom_keywords)
