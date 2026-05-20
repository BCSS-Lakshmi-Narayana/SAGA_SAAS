from __future__ import annotations

from typing import Dict, Tuple, List
import re

ACTION_VERBS = [
    # English - expanded
    "attack", "smash", "burn", "kill", "murder", "shoot", "stab", "destroy", "bomb", "finish",
    "detonate", "explode", "blast", "eliminate", "execute", "slaughter", "massacre",
    "assault", "ambush", "raid", "strike", "hit", "blow up", "torch", "demolish",
    "terminate", "eradicate", "annihilate", "lynch", "behead", "strangle", "poison",
    "thrash", "beat up", "wipe out", "crush", "overrun", "purge", "liquidate",
    # Hindi
    "मार", "हमला", "जला", "खत्म", "उड़ा", "गोली मार", "चाकू मार", "फोड़", "तबाह",
    "पीट", "धुलाई", "तोड़",
    # Telugu
    "దాడి", "చంప", "దహనం", "విధ్వంసం", "గుద్దు", "పేల్చు", "కాల్చు", "నాశనం",
    "పగ తీర్చు", "అంతం", "చితకబాదు",
]

TARGETS = [
    # English - expanded
    "police", "government", "govt", "army", "minister", "officer", "party", "group", "community",
    "building", "school", "hospital", "temple", "mosque", "church", "station", "mall", "market",
    "crowd", "rally", "gathering", "event", "meeting", "office", "court", "parliament",
    "leader", "politician", "official", "journalist", "activist", "protestor", "citizen",
    "hindus", "muslims", "christians", "sikhs", "people", "public", "civilians",
    "him", "her", "them", "you", "us", "everyone", "anybody", "somebody", "enemy",
    # Hindi
    "पुलिस", "सरकार", "सेना", "अधिकारी", "नेता", "समुदाय", "भीड़", "स्कूल", "अस्पताल",
    "मंदिर", "मस्जिद", "गिरजाघर", "बाजार", "लोग",
    # Telugu
    "పోలీస్", "ప్రభుత్వం", "సైన్యం", "అధికారి", "నాయకులు", "సముదాయం", "జనం", "పాఠశాల",
    "ఆసుపత్రి", "దేవాలయం", "మసీదు", "బజారు", "ప్రజలు",
]

TIME_INDICATORS = [
    # English - expanded
    "today", "tomorrow", "tonight", "now", "soon", "immediately", "this evening",
    "right now", "at noon", "at midnight", "this morning", "this afternoon", "this week",
    "next week", "on monday", "on tuesday", "on wednesday", "on thursday", "on friday",
    "on saturday", "on sunday", "at dawn", "before sunrise", "after dark",
    # Hindi
    "आज", "कल", "आज रात", "तुरंत", "जल्दी", "अभी", "सुबह", "शाम", "दोपहर",
    # Telugu
    "ఈరోజు", "రేపు", "ఈ రాత్రి", "ఇప్పుడే", "త్వరగా", "ఉదయం", "సాయంత్రం", "మధ్యాహ్నం",
]

COMMITMENT_PATTERNS = [
    # English - expanded
    r"\b(will|going to|let's|we will|we shall|gonna|must|have to|need to|should|i will|i'm going to)\b",
    r"\b(planning to|preparing to|ready to|about to|intend to|determined to)\b",
    r"\b(promise|swear|vow|pledge|commit|guarantee)\b",
    # Hindi
    r"(करेंगे|करूँगा|करूंगा|करना है|करना होगा|करके रहेंगे)",
    # Telugu
    r"(చేస్తాం|చేస్తాను|చేయాలి|చేస్తే|చేసిరి తీరుతాం)",
]

# Expanded negation patterns with proximity awareness
NEGATION_WORDS = [
    # English - comprehensive
    "no", "not", "never", "don't", "dont", "won't", "wont", "can't", "cant", "cannot",
    "shouldn't", "wouldn't", "couldn't", "isn't", "aren't", "wasn't", "weren't",
    "stop", "avoid", "prevent", "against", "refuse", "reject", "oppose",
    "peaceful", "non-violent", "nonviolent", "peace", "calm", "safe",
    "did not", "will not", "would not", "could not", "should not",
    "am not", "is not", "are not", "was not", "were not",
    # Hindi
    "नहीं", "मत", "बंद करो", "न रोकें", "शांति", "अहिंसा", "कभी नहीं", "मना",
    # Telugu  
    "వద్దు", "ఆపండి", "శాంతి", "అహింస", "కాదు", "లేదు", "ఎప్పుడూ కాదు",
]

NEGATION_PATTERNS = [
    r"\b(no|not|never|don't|dont|won't|wont|can't|cant|cannot)\b",
    r"\b(shouldn't|wouldn't|couldn't|isn't|aren't|wasn't|weren't)\b",
    r"\b(stop|avoid|prevent|against|refuse|reject|oppose)\b",
    r"\b(peaceful|non-violent|nonviolent|peace|calm)\b",
    r"\b(did not|will not|would not|could not|should not)\b",
    r"\b(am not|is not|are not|was not|were not)\b",
    r"(नहीं|मत|बंद करो|शांति|अहिंसा|कभी नहीं)",
    r"(వద్దు|ఆపండి|శాంతి|అహింస|కాదు|లేదు)",
]

# Anti-government/authority sentiment patterns
ANTI_AUTHORITY_PATTERNS = [
    # Strong negative words about authorities
    r"\b(worst|terrible|horrible|corrupt|criminal|evil|disgraceful|shameful|pathetic)\b",
    r"\b(useless|incompetent|failure|failed|disgust|hate|despise|condemn)\b",
    r"\b(down with|shame on|curse|damn|scum|trash|garbage)\b",
    # Hindi
    r"(बेकार|भ्रष्ट|निकम्मा|नाकारा|गंदा|घटिया|शर्मनाक)",
    r"(धिक्कार|लानत|मुर्दाबाद)",
    # Telugu
    r"(అధ్వాన్నం|చెడ్డ|అసమర్థ|అవినీతి|సిగ్గుచేటు|దుర్మార్గం)",
]

AUTHORITY_TARGETS = [
    "government", "govt", "police", "cops", "administration", "minister", "cm", "pm",
    "chief minister", "prime minister", "officer", "official", "bureaucrat", "politician",
    "mla", "mp", "councillor", "mayor", "collector", "ias", "ips", "authority", "authorities",
    # State-specific
    "tg government", "telangana government", "ts government", "ap government",
    # Hindi
    "सरकार", "पुलिस", "प्रशासन", "मंत्री", "अधिकारी", "नेता",
    # Telugu
    "ప్రభుత్వం", "పోలీస్", "మంత్రి", "అధికారి", "ప్రజాప్రతినిధులు",
]


def normalize_text(text: str) -> str:
    return (text or "").lower().strip()


def match_token(text: str, keyword: str) -> bool:
    """Check if keyword exists in text as a whole word or with common suffixes."""
    # Allow simple suffixes: s, es, ed, ing
    pattern = r"\b" + re.escape(keyword) + r"(?:s|es|ed|ing)?\b"
    return bool(re.search(pattern, text, re.IGNORECASE))


def check_negation_proximity(text: str, keyword: str, window: int = 4) -> bool:
    """
    Check if negation word appears within 'window' words BEFORE the keyword.
    """
    normalized = normalize_text(text)
    keyword_lower = keyword.lower()
    
    # Guard clause using word boundary check
    if not match_token(normalized, keyword_lower):
        return False
    
    # Strong negation patterns that directly negate - these override
    strong_negation_patterns = [
        rf"\b(not|never|no|don't|dont|won't|wont|can't|cant|cannot|wouldn't|shouldn't)\s+(?:\w+\s+){{0,3}}\b{re.escape(keyword_lower)}\b",
        rf"\b(am not|is not|are not|will not|would not|should not)\s+(?:\w+\s+){{0,3}}\b{re.escape(keyword_lower)}\b",
        rf"\b(will not|won't|wont)\s+(?:\w+\s+){{0,2}}\b{re.escape(keyword_lower)}\b",
        rf"\bnot\s+going\s+to\s+\b{re.escape(keyword_lower)}\b",
        rf"\bnever\s+(?:\w+\s+){{0,2}}\b{re.escape(keyword_lower)}\b",
    ]
    
    for pattern in strong_negation_patterns:
        if re.search(pattern, normalized, re.IGNORECASE):
            return True
            
    # Check if negation comes BEFORE the keyword (within window)
    # Split by non-word chars to handle punctuation better than split()
    words = re.findall(r"\b\w+\b", normalized)
    
    # Find indices of the keyword
    keyword_indices = [i for i, w in enumerate(words) if w == keyword_lower]
    
    for idx in keyword_indices:
        # Check window before this instance
        start = max(0, idx - window)
        words_before = words[start:idx]
        
        direct_negations = {"not", "no", "never", "don't", "dont", "won't", "wont", 
                           "can't", "cant", "cannot", "wouldn't", "shouldn't", "isn't", "aren't"}
        
        if any(w in direct_negations for w in words_before):
            return True
            
    return False


def detect_anti_authority_sentiment(text: str) -> Tuple[bool, float, str]:
    """
    Detect negative/hostile sentiment directed at government/authorities.
    Returns (detected, score, reason)
    """
    normalized = normalize_text(text)
    
    # Check if text mentions authority targets using word boundaries
    has_authority_target = any(match_token(normalized, t) for t in AUTHORITY_TARGETS)
    if not has_authority_target:
        return False, 0.0, ""
    
    # Check for negative patterns
    negative_matches = []
    for pattern in ANTI_AUTHORITY_PATTERNS:
        matches = re.findall(pattern, normalized, re.IGNORECASE)
        negative_matches.extend(matches)
    
    if negative_matches:
        # Find the authority target mentioned
        target = next((t for t in AUTHORITY_TARGETS if match_token(normalized, t)), "authority")
        score = min(len(negative_matches) * 0.3, 0.8)
        reason = f"Negative sentiment ('{negative_matches[0]}') directed at {target}"
        return True, score, reason
    
    return False, 0.0, ""


def context_analysis(text: str, window_size: int = 6) -> Tuple[float, Dict[str, bool], Dict[str, any]]:
    """
    Context window analysis:
    - Checks action verbs, targets, time indicators, commitment phrases
    - Applies negation dampening with proximity check
    - Detects anti-authority sentiment

    Returns:
        score (0-1)
        signals (dict of booleans)
        details (dict with additional context info)
    """
    normalized = normalize_text(text)

    # Use boundary matching for all keyword lists
    found_actions = [v for v in ACTION_VERBS if match_token(normalized, v)]
    found_targets = [t for t in TARGETS if match_token(normalized, t)]
    has_time = any(match_token(normalized, t) for t in TIME_INDICATORS)
    
    has_action = bool(found_actions)
    has_target = bool(found_targets)
    
    has_commitment = any(re.search(p, normalized) for p in COMMITMENT_PATTERNS)
    has_negation = any(re.search(p, normalized) for p in NEGATION_PATTERNS)
    
    # Check if negation is near action verbs (proximity-based)
    negation_cancels_action = False
    if has_negation and found_actions:
        for action in found_actions:
            if check_negation_proximity(text, action, window=5):
                negation_cancels_action = True
                break
    
    # Anti-authority sentiment check
    anti_authority, anti_score, anti_reason = detect_anti_authority_sentiment(text)

    # Base scoring
    score = 0.0
    if has_action:
        score += 0.45  # Increased from 0.35
    if has_target:
        score += 0.25
    if has_time:
        score += 0.20
    if has_commitment:
        score += 0.20
    
    # Add anti-authority score
    if anti_authority:
        score += anti_score

    # Context details for explanation
    details = {
        "found_actions": found_actions[:3],
        "found_targets": found_targets[:3],
        "negation_cancels_action": negation_cancels_action,
        "anti_authority": anti_authority,
        "anti_authority_reason": anti_reason,
    }

    # Negation handling - significantly reduce score if negation cancels action
    if has_negation:
        if negation_cancels_action:
            # Strong negation near action verb - dramatically reduce score
            score *= 0.15  # 85% reduction
            details["negation_effect"] = "strong_cancel"
        elif not has_commitment:
            # General negation without commitment
            score *= 0.40  # 60% reduction
            details["negation_effect"] = "moderate_reduce"
        else:
            # Negation present but commitment overrides
            score *= 0.65  # 35% reduction
            details["negation_effect"] = "weak_reduce"
    else:
        details["negation_effect"] = "none"

    return min(score, 1.0), {
        "action": has_action,
        "target": has_target,
        "time": has_time,
        "commitment": has_commitment,
        "negation": has_negation,
        "anti_authority": anti_authority,
    }, details
