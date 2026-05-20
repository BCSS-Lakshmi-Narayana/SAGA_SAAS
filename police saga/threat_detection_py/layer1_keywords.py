from __future__ import annotations

from typing import Dict, List
import re

KEYWORDS: Dict[str, List[str]] = {
    "violence": [
        # English
        "murder", "kill", "attack", "bomb", "riot", "fire", "stab", "shoot", "slaughter",
        "assault", "massacre", "bloodshed", "execute", "eliminate", "destroy", "detonate",
        "explosion", "blast", "weapon", "gun", "knife", "terror", "terrorist", "jihad",
        "carnage", "warfare", "combat", "siege", "ambush", "assassination", "hostage",
        "threat", "harm", "hurt", "injure", "wound", "beat", "punch", "strangle",
        # Hindi
        "मार डालेंगे", "गोली", "चाकू", "बम", "दंगा", "जला देंगे", "हत्या", "मारना",
        "हमला", "विस्फोट", "आतंक", "खून", "लड़ाई", "हिंसा", "तबाही",
        # Telugu
        "చంపేస్తాం", "దాడి", "బాంబు", "గోలీ", "కత్తి", "దగ్ధం", "హత్య", "హింస",
        "దాడి చేయి", "పేల్చు", "ఆయుధం", "తుపాకీ", "పోరాటం",
    ],
    "protest": [
        # English
        "protest", "bandh", "strike", "shutdown", "blockade", "rally", "demonstration",
        "march", "uprising", "rebellion", "revolt", "resistance", "civil disobedience",
        "sit-in", "walkout", "boycott", "picket", "occupy", "mobilize",
        # Hindi
        "घेराव", "बंद", "हड़ताल", "प्रदर्शन", "रैली", "जाम", "आंदोलन", "विरोध",
        "मोर्चा", "धरना", "बहिष्कार",
        # Telugu
        "బంద్", "హర్తాల్", "ప్రదర్శన", "ర్యాలీ", "నిరసన", "ఆందోళన", "ధర్నా",
        "బహిష్కరణ", "సమ్మె",
    ],
    "communal": [
        # English
        "communal", "religious", "hate", "temple", "mosque", "church", "hindu", "muslim",
        "christian", "sectarian", "ethnic cleansing", "genocide", "pogrom", "lynching",
        "bigotry", "racism", "supremacist", "discrimination", "persecution", "blasphemy",
        "infidel", "kafir", "crusade",
        # Hindi
        "काफिर", "धर्म", "मंदिर", "मस्जिद", "गिरजाघर", "नफरत", "हिंदू", "मुसलमान",
        "सांप्रदायिक", "जातिवाद", "धर्मांध",
        # Telugu
        "మతం", "దేవాలయం", "మసీదు", "గిర్జా", "ద్వేషం", "హిందూ", "ముస్లిం",
        "మతోన్మాదం", "వివక్ష",
    ],
    "political": [
        # English
        "government", "regime", "overthrow", "incite", "uprising", "revolt", "coup",
        "insurrection", "sedition", "treason", "anarchy", "revolution", "destabilize",
        "subvert", "topple", "impeach", "assassination", "dictator", "tyranny",
        "cm", "chief minister", "pm", "prime minister", "mla", "mp", "secretariat",
        "assembly", "parliament", "corrupt minister", "scam", "bribe", "resignation",
        # Hindi
        "सरकार", "विद्रोह", "उकसाना", "राजनीतिक", "बगावत", "तख्तापलट", "राजद्रोह",
        "क्रांति", "अराजकता", "मुख्यमंत्री", "प्रधानमंत्री", "संसद", "भ्रष्टाचार", "घोटाला",
        # Telugu
        "ప్రభుత్వం", "ఎదురు తిరుగు", "బగావత్", "రాజకీయ", "ఉద్రేకం", "విప్లవం",
        "అరాజకత్వం", "కుట్ర", "ముఖ్యమంత్రి", "సిఎం", "కెసిఆర్", "రేవంత్", "చంద్రబాబు",
        "జగన్", "ఎమ్మెల్యే", "ఎంపీ", "అసెంబ్లీ", " సచివాలయం", "అవినీతి", "కుంభకోణం",
        "రాజీనామా", "ప్రభుత్వ వ్యతిరేక",
    ],
    "police": [
        # English
        "police", "cop", "constable", "inspector", "commissioner", "dgp", "sp", "police station",
        "arrest", "lathi charge", "tear gas", "custody", "encounter", "brutality", "forces",
        "crpf", "raf", "paramilitary", "lockup", "fir", "warrant", "raid",
        # Hindi
        "पुलिस", "थाना", "सिपाही", "दरोगा", "गिरफ्तार", "लाठीचार्ज", "जेल", "हिरासत",
        "मुठभेड़", "छापा",
        # Telugu
        "పోలీసు", "పోలీస్", "స్టేషన్", "ఠాణా", "కానిస్టేబుల్", "ఇన్స్పెక్టర్", "എസ്ഐ",
        "సిఐ", "అరెస్ట్", "లాఠీచార్జ్", "కస్టడీ", "ఎన్కౌంటర్", "జైలు", "కేసు", "ఎఫ్ఐఆర్",
        "దాడి", "పోలీసుల దౌర్జన్యం",
    ],
    "government": [
         # English
        "state govt", "central govt", "collector", "mro", "vro", "panchayat", "municipality",
        "govt office", "public office", "official", "bureaucrat", "ias", "ips", "scheme",
        "welfare", "pension", "ration", "leak", "paper leak",
        # Telugu
        "రాష్ట్ర ప్రభుత్వం", "కేంద్ర ప్రభుత్వం", "కలెక్టర్", "ఆఫీసు", "అధికారి", "పథకం",
        "పెన్షన్", "రేషన్", "లీక్", "పేపర్ లీక్", "ఉద్యోగ", "నిరుద్యోగ",
    ],
}


def merge_keywords(
    base_keywords: Dict[str, List[str]],
    custom_keywords: Dict[str, List[str]] | List[Dict[str, str]] | None = None,
) -> Dict[str, List[str]]:
    merged = {k: list(v) for k, v in base_keywords.items()}
    if not custom_keywords:
        return merged

    if isinstance(custom_keywords, dict):
        for category, keywords in custom_keywords.items():
            merged.setdefault(category, [])
            merged[category].extend(keywords or [])
        return merged

    for item in custom_keywords:
        category = (item or {}).get("category")
        keyword = (item or {}).get("keyword")
        if category and keyword:
            merged.setdefault(category, [])
            merged[category].append(keyword)
    return merged

WHITESPACE_PATTERN = re.compile(r"\s+")


def normalize_text(text: str) -> str:
    return (text or "").lower().strip()


def keyword_signal(
    text: str,
    keywords: Dict[str, List[str]] | None = None,
) -> Dict[str, List[str]]:
    """
    Returns matched keywords per category. This is only a signal for later layers.
    """
    normalized = normalize_text(text)
    matches: Dict[str, List[str]] = {}

    keyword_dict = keywords or KEYWORDS
    for category, category_keywords in keyword_dict.items():
        found = []
        for kw in category_keywords:
            nk = normalize_text(kw)
            # Use regex word boundaries to avoid substring matches (e.g. "kill" in "skill")
            # Escape the keyword to handle special characters safely
            pattern = r"\b" + re.escape(nk) + r"\b"
            if re.search(pattern, normalized):
                found.append(kw)
        
        if found:
            matches[category] = found

    return matches
