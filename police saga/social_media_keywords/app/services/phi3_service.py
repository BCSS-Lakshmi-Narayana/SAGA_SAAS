"""Phi-3 integration service for generating social media keywords.

Supports two inference modes controlled by the INFERENCE_MODE env-var:
  * local  -- loads the model via Hugging Face transformers
  * api    -- calls the Hugging Face Inference API over HTTPS
"""

from __future__ import annotations

import json
import logging
import re
from typing import Any, Dict, List, Optional

import requests

from app.config import Settings, get_settings
from app.models.request import EventDataRequest
from app.models.response import KeywordResponse
from app.utils.cache import response_cache
from app.utils.date_parser import format_date_range

logger = logging.getLogger(__name__)

# -- Prompt template --------------------------------------------------------

_SYSTEM_PROMPT = (
    "You are an expert social media analyst. Your job is to extract and generate "
    "social media-relevant keywords, hashtags, and metadata from event data. "
    "Always respond ONLY with valid JSON matching the schema below -- no markdown, "
    "no explanation, no extra text.\n\n"
    "IMPORTANT: Generate at least 10 keywords per language. Include keywords in:\n"
    "  - English (10+ keywords/hashtags)\n"
    "  - Telugu (10+ keywords/hashtags in Telugu script)\n"
    "  - Hindi (10+ keywords/hashtags in Hindi/Devanagari script)\n"
    "  - Any other relevant regional languages\n\n"
    "The 'keywords' field should contain ALL keywords combined from every language.\n"
    "The 'keywords_by_language' field should group them by language name (lowercase).\n\n"
    "Required JSON schema:\n"
    "{\n"
    '  "event_name": "<string>",\n'
    '  "location": "<string>",\n'
    '  "start_date": "<ISO-8601 datetime>",\n'
    '  "end_date": "<ISO-8601 datetime>",\n'
    '  "keywords": ["<all hashtags/keywords from all languages>", ...],\n'
    '  "keywords_by_language": {\n'
    '    "english": ["<10+ English hashtags/keywords>", ...],\n'
    '    "telugu": ["<10+ Telugu hashtags/keywords>", ...],\n'
    '    "hindi": ["<10+ Hindi hashtags/keywords>", ...]\n'
    '  },\n'
    '  "language": "<primary detected language>"\n'
    "}\n"
)


def _build_user_prompt(event: EventDataRequest) -> str:
    """Build the user-portion of the prompt from event data."""
    return (
        "Extract social media keywords and hashtags from the following event data. "
        "Generate at least 10 keywords each in English, Telugu, and Hindi. "
        "Include relevant hashtags (with #), trending topic keywords, the event name, "
        "location, dates in ISO-8601, and the detected language.\n"
        "Put ALL keywords in the 'keywords' list, and also group them in 'keywords_by_language'.\n\n"
        f"Serial No: {event.sl_no}\n"
        f"Zone: {event.zones}\n"
        f"Programme Name: {event.programme_name}\n"
        f"Police Station & Place: {event.police_station_place}\n"
        f"Organizer Details: {event.organizer_details}\n"
        f"Expected Members: {event.expected_members}\n"
        f"Time From: {event.time_from}\n"
        f"Time To: {event.time_to}\n"
        f"Gist: {event.gist}\n"
        f"Permission Status: {event.permission_status.value}\n"
        f"Comments: {event.comments or 'N/A'}\n"
        f"Actions: {event.actions or 'N/A'}\n"
    )


def _extract_json(text: str) -> Dict[str, Any]:
    """Best-effort extraction of the first JSON object from model output."""
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass

    fence_pattern = r"```(?:json)?\s*(\{.*?\})\s*```"
    fence_match = re.search(fence_pattern, text, re.DOTALL)
    if fence_match:
        try:
            return json.loads(fence_match.group(1))
        except json.JSONDecodeError:
            pass

    brace_match = re.search(r"\{.*\}", text, re.DOTALL)
    if brace_match:
        try:
            return json.loads(brace_match.group(0))
        except json.JSONDecodeError:
            pass

    raise ValueError(f"Could not extract valid JSON from model output:\n{text[:500]}")


# -- English stopwords to exclude from keyword extraction ----------------------

_STOPWORDS: set = {
    "the", "a", "an", "and", "or", "but", "in", "on", "at", "to", "for",
    "of", "with", "by", "from", "is", "it", "as", "are", "was", "were",
    "be", "been", "has", "have", "had", "do", "does", "did", "will",
    "would", "could", "should", "may", "might", "shall", "can", "this",
    "that", "these", "those", "not", "no", "nor", "so", "if", "then",
    "than", "too", "very", "just", "about", "above", "after", "again",
    "all", "also", "am", "any", "because", "before", "being", "below",
    "between", "both", "during", "each", "few", "further", "get", "got",
    "here", "how", "into", "its", "more", "most", "other", "our", "out",
    "own", "same", "she", "some", "such", "their", "them", "there",
    "they", "through", "under", "until", "up", "we", "what", "when",
    "where", "which", "while", "who", "whom", "why", "you", "your",
    "his", "her", "him", "he", "me", "my", "us", "view", "per", "via",
    "will", "associated", "proposed", "include", "used", "based", "stop",
}

# -- Telugu / Hindi keyword mappings for common event terms --------------------

_TELUGU_COMMON: Dict[str, str] = {
    "rally": "ర్యాలీ", "protest": "నిరసన", "political": "రాజకీయ",
    "event": "కార్యక్రమం", "meeting": "సమావేశం", "march": "మార్చ్",
    "gathering": "సమావేశం", "strike": "సమ్మె", "demonstration": "ప్రదర్శన",
    "public": "ప్రజా", "security": "భద్రత", "police": "పోలీసు",
    "cultural": "సాంస్కృతిక", "programme": "కార్యక్రమం", "speech": "ప్రసంగం",
    "leader": "నాయకుడు", "party": "పార్టీ", "election": "ఎన్నిక",
    "annual": "వార్షిక", "festival": "పండుగ", "celebration": "వేడుక",
    "campaign": "ప్రచారం", "awareness": "అవగాహన", "movement": "ఉద్యమం",
    "bandh": "బంద్", "workers": "కార్మికులు", "union": "సంఘం",
    "drivers": "డ్రైవర్లు", "transport": "రవాణా", "services": "సేవలు",
    "demand": "డిమాండ్", "demands": "డిమాండ్లు", "ban": "నిషేధం",
    "fare": "ఛార్జీ", "breakdown": "బంద్", "platform": "వేదిక",
    "traffic": "ట్రాఫిక్", "order": "శాంతిభద్రత", "law": "చట్టం",
    "members": "సభ్యులు", "india": "భారతదేశం", "state": "రాష్ట్రం",
    "president": "అధ్యక్షుడు", "companies": "కంపెనీలు", "commercial": "వాణిజ్య",
    "vehicles": "వాహనాలు", "private": "ప్రైవేట్", "passengers": "ప్రయాణికులు",
}

_HINDI_COMMON: Dict[str, str] = {
    "rally": "रैली", "protest": "विरोध", "political": "राजनीतिक",
    "event": "कार्यक्रम", "meeting": "बैठक", "march": "मार्च",
    "gathering": "जनसभा", "strike": "हड़ताल", "demonstration": "प्रदर्शन",
    "public": "सार्वजनिक", "security": "सुरक्षा", "police": "पुलिस",
    "cultural": "सांस्कृतिक", "programme": "कार्यक्रम", "speech": "भाषण",
    "leader": "नेता", "party": "पार्टी", "election": "चुनाव",
    "annual": "वार्षिक", "festival": "त्योहार", "celebration": "उत्सव",
    "campaign": "अभियान", "awareness": "जागरूकता", "movement": "आंदोलन",
    "bandh": "बंद", "workers": "कर्मचारी", "union": "संघ",
    "drivers": "ड्राइवर", "transport": "परिवहन", "services": "सेवाएं",
    "demand": "मांग", "demands": "मांगें", "ban": "प्रतिबंध",
    "fare": "किराया", "breakdown": "बंद", "platform": "मंच",
    "traffic": "यातायात", "order": "व्यवस्था", "law": "कानून",
    "members": "सदस्य", "india": "भारत", "state": "राज्य",
    "president": "अध्यक्ष", "companies": "कंपनियां", "commercial": "व्यापारिक",
    "vehicles": "वाहन", "private": "निजी", "passengers": "यात्री",
}


def _generate_fallback_keywords(event: EventDataRequest) -> Dict[str, Any]:
    """Build a reasonable multilingual keyword list without the model (fallback).

    Returns a dict with 'all' (flat list) and 'by_language' (grouped dict).
    """
    english_kw: List[str] = []
    telugu_kw: List[str] = []
    hindi_kw: List[str] = []

    # -- English keywords ---------------------------------------------------
    # Programme name as hashtag (clean special chars)
    name_clean = re.sub(r"[^a-zA-Z0-9 ]", "", event.programme_name).strip()
    name_tag = name_clean.replace(" ", "")
    if name_tag:
        english_kw.append(f"#{name_tag}")

    zone_tag = event.zones.replace(" ", "")
    english_kw.append(f"#{zone_tag}")

    # Location hashtag
    place_parts = event.police_station_place.split(",")
    if len(place_parts) > 1:
        locality = re.sub(r"[^a-zA-Z0-9]", "", place_parts[-1].strip())
        if locality:
            english_kw.append(f"#{locality}")

    # Extract meaningful words from name + gist (filter stopwords)
    all_text = f"{event.programme_name} {event.gist} {event.zones}"
    seen_en: set = set()
    for word in all_text.split():
        cleaned = re.sub(r"[^a-zA-Z0-9]", "", word).lower()
        if len(cleaned) > 3 and cleaned not in seen_en and cleaned not in _STOPWORDS:
            seen_en.add(cleaned)
            english_kw.append(f"#{cleaned.capitalize()}")

    # Party / org from organizer details
    if "-" in event.organizer_details:
        org_part = event.organizer_details.split("-")[-1].strip()
        # Extract just the org name (remove phone numbers, titles)
        org_name = re.sub(r"\([\d\s]+\)", "", org_part).strip()
        org_words = [w for w in org_name.split() if len(w) > 2 and w.lower() not in _STOPWORDS]
        if org_words:
            org_tag = "".join(org_words)
            english_kw.append(f"#{org_tag}")
            # Also add the first meaningful word as a separate tag
            if len(org_words) > 1:
                english_kw.append(f"#{org_words[0]}")

    # Brand / proper nouns from gist (capitalized words, known brands)
    _KNOWN_BRANDS = {"Ola", "Uber", "Rapido", "Porter", "Swiggy", "Zomato",
                     "Amazon", "Flipkart", "Dunzo", "BigBasket", "Blinkit"}
    for word in event.gist.split():
        cleaned = re.sub(r"[^a-zA-Z]", "", word)
        if cleaned in _KNOWN_BRANDS:
            english_kw.append(f"#{cleaned}")

    # Add generic event hashtags
    for generic in ["#PublicEvent", "#EventAlert", "#SecurityAlert",
                    "#LiveUpdate", "#BreakingNews"]:
        english_kw.append(generic)

    # -- Telugu keywords ----------------------------------------------------
    # Map all meaningful words to Telugu
    all_text_lower = all_text.lower()
    comments_text = (event.comments or "").lower()
    actions_text = (event.actions or "").lower()
    full_text = f"{all_text_lower} {comments_text} {actions_text}"

    seen_te: set = set()
    for word in full_text.split():
        cleaned = re.sub(r"[^a-zA-Z]", "", word).lower()
        if cleaned in _TELUGU_COMMON and cleaned not in seen_te:
            seen_te.add(cleaned)
            te = _TELUGU_COMMON[cleaned]
            telugu_kw.append(f"#{te}")
            telugu_kw.append(te)

    # Telugu generic keywords
    for extra in ["#తెలుగు", "#తాజావార్తలు", "#బహిరంగసభ", "#ప్రజాసభ",
                  "#హైదరాబాద్", "#తెలంగాణ", "#వార్తలు", "#అలర్ట్",
                  "#భద్రత", "#శాంతిభద్రత"]:
        telugu_kw.append(extra)

    # -- Hindi keywords -----------------------------------------------------
    seen_hi: set = set()
    for word in full_text.split():
        cleaned = re.sub(r"[^a-zA-Z]", "", word).lower()
        if cleaned in _HINDI_COMMON and cleaned not in seen_hi:
            seen_hi.add(cleaned)
            hi = _HINDI_COMMON[cleaned]
            hindi_kw.append(f"#{hi}")
            hindi_kw.append(hi)

    # Hindi generic keywords
    for extra in ["#हिंदी", "#ताजाखबर", "#जनसभा", "#सार्वजनिक",
                  "#हैदराबाद", "#तेलंगाना", "#समाचार", "#अलर्ट",
                  "#सुरक्षा", "#कानूनव्यवस्था"]:
        hindi_kw.append(extra)

    # Deduplicate each list while preserving order
    english_kw = list(dict.fromkeys(english_kw))
    telugu_kw = list(dict.fromkeys(telugu_kw))
    hindi_kw = list(dict.fromkeys(hindi_kw))

    # Build globally-unique combined list (no duplicates across languages)
    seen_all: set = set()
    all_kw: List[str] = []
    for kw in english_kw + telugu_kw + hindi_kw:
        if kw not in seen_all:
            seen_all.add(kw)
            all_kw.append(kw)

    return {
        "all": all_kw,
        "by_language": {
            "english": english_kw,
            "telugu": telugu_kw,
            "hindi": hindi_kw,
        },
    }


class Phi3Service:
    """Manages Phi-3 model lifecycle and keyword generation."""

    def __init__(self, settings: Optional[Settings] = None) -> None:
        self._settings = settings or get_settings()
        self._pipeline: Any = None
        self._api_url: str = ""
        self._ready = False

    @property
    def is_ready(self) -> bool:
        """Whether the service has been initialised."""
        return self._ready

    def initialize(self) -> None:
        """Load the model or configure the API endpoint."""
        if self._settings.inference_mode == "local":
            self._init_local()
        else:
            self._init_api()
        self._ready = True
        logger.info(
            "Phi3Service initialised (mode=%s, model=%s)",
            self._settings.inference_mode,
            self._settings.phi3_model_name,
        )

    def _init_local(self) -> None:
        """Load the model locally via transformers."""
        try:
            import torch
            from transformers import AutoModelForCausalLM, AutoTokenizer, pipeline

            logger.info("Loading Phi-3 model locally: %s", self._settings.phi3_model_name)
            tokenizer = AutoTokenizer.from_pretrained(
                self._settings.phi3_model_name,
                trust_remote_code=True,
                token=self._settings.hf_api_token or None,
            )
            model = AutoModelForCausalLM.from_pretrained(
                self._settings.phi3_model_name,
                torch_dtype=torch.float16 if torch.cuda.is_available() else torch.float32,
                device_map="auto",
                trust_remote_code=True,
                token=self._settings.hf_api_token or None,
            )
            self._pipeline = pipeline("text-generation", model=model, tokenizer=tokenizer)
            logger.info("Phi-3 model loaded successfully")
        except Exception:
            logger.exception("Failed to load Phi-3 model locally")
            raise

    def _init_api(self) -> None:
        """Configure the Hugging Face Inference API endpoint."""
        # New HF Inference API uses router.huggingface.co with OpenAI-compatible format
        self._api_url = (
            f"https://router.huggingface.co/hf-inference/models/{self._settings.phi3_model_name}"
            f"/v1/chat/completions"
        )
        if not self._settings.hf_api_token:
            logger.warning(
                "HF_API_TOKEN is not set -- Inference API calls may be rate-limited "
                "or fail for gated models."
            )

    def generate_keywords(self, event: EventDataRequest) -> KeywordResponse:
        """Generate social media keywords from event data.

        Returns a cached response if available.
        """
        if not self._ready:
            raise RuntimeError("Phi3Service not initialised. Call initialize() first.")

        cache_key = response_cache.make_key(event.model_dump())
        cached = response_cache.get(cache_key)
        if cached is not None:
            logger.info("Returning cached response for key=%s", cache_key[:12])
            return cached

        user_prompt = _build_user_prompt(event)

        if self._settings.inference_mode == "local":
            try:
                raw = self._generate_local(user_prompt)
            except Exception:
                logger.exception("Local inference failed, using fallback")
                raw = None
        else:
            try:
                raw = self._generate_api(user_prompt)
            except Exception:
                logger.exception("API inference failed, using fallback")
                raw = None

        if raw:
            try:
                data = _extract_json(raw)
            except ValueError:
                logger.warning("JSON extraction failed, building fallback response")
                data = self._build_fallback(event)
        else:
            data = self._build_fallback(event)

        if "start_date" not in data or "end_date" not in data:
            try:
                start_iso, end_iso = format_date_range(event.time_from, event.time_to)
                data.setdefault("start_date", start_iso)
                data.setdefault("end_date", end_iso)
            except ValueError:
                data.setdefault("start_date", event.time_from)
                data.setdefault("end_date", event.time_to)

        data.setdefault("event_name", event.programme_name)
        data.setdefault("location", event.police_station_place)
        data.setdefault("keywords", [])
        data.setdefault("keywords_by_language", {})
        data.setdefault("language", "English")

        response = KeywordResponse(**data)
        response_cache.put(cache_key, response)
        return response

    def _generate_local(self, user_prompt: str) -> str:
        """Run inference with the locally loaded model."""
        messages = [
            {"role": "system", "content": _SYSTEM_PROMPT},
            {"role": "user", "content": user_prompt},
        ]
        outputs = self._pipeline(
            messages,
            max_new_tokens=self._settings.max_new_tokens,
            temperature=self._settings.temperature,
            do_sample=True,
            return_full_text=False,
        )
        generated = outputs[0]["generated_text"]

        # transformers >= 4.34 returns chat-style output (list of dicts or dict)
        # when messages are passed to the text-generation pipeline.
        if isinstance(generated, list):
            # List of message dicts — take the last assistant message
            return generated[-1]["content"] if generated else ""
        if isinstance(generated, dict):
            return generated.get("content", str(generated))
        return str(generated)

    def _generate_api(self, user_prompt: str) -> str:
        """Call the Hugging Face Inference API (OpenAI-compatible chat completions)."""
        headers: Dict[str, str] = {"Content-Type": "application/json"}
        if self._settings.hf_api_token:
            headers["Authorization"] = f"Bearer {self._settings.hf_api_token}"

        payload = {
            "model": self._settings.phi3_model_name,
            "messages": [
                {"role": "system", "content": _SYSTEM_PROMPT},
                {"role": "user", "content": user_prompt},
            ],
            "max_tokens": self._settings.max_new_tokens,
            "temperature": self._settings.temperature,
        }

        try:
            resp = requests.post(self._api_url, headers=headers, json=payload, timeout=120)
            resp.raise_for_status()
            result = resp.json()

            # OpenAI-compatible format: {"choices": [{"message": {"content": "..."}}]}
            if "choices" in result and len(result["choices"]) > 0:
                return result["choices"][0]["message"]["content"]

            # Legacy format fallback
            if isinstance(result, list) and len(result) > 0:
                return result[0].get("generated_text", "")
            if isinstance(result, dict):
                return result.get("generated_text", "")

            raise ValueError(f"Unexpected API response format: {result}")
        except requests.RequestException:
            logger.exception("Hugging Face Inference API call failed")
            raise

    def _build_fallback(self, event: EventDataRequest) -> Dict[str, Any]:
        """Construct a basic response without the model."""
        try:
            start_iso, end_iso = format_date_range(event.time_from, event.time_to)
        except ValueError:
            start_iso = event.time_from
            end_iso = event.time_to

        fallback_kw = _generate_fallback_keywords(event)
        return {
            "event_name": event.programme_name,
            "location": f"{event.police_station_place}, {event.zones}",
            "start_date": start_iso,
            "end_date": end_iso,
            "keywords": fallback_kw["all"],
            "keywords_by_language": fallback_kw["by_language"],
            "language": "English",
        }
