from __future__ import annotations

from typing import Dict, List
import re

URL_PATTERN = re.compile(r"https?://\S+|www\.\S+", re.IGNORECASE)
EMOJI_PATTERN = re.compile(
    "["
    "\U0001F600-\U0001F64F"  # emoticons
    "\U0001F300-\U0001F5FF"  # symbols & pictographs
    "\U0001F680-\U0001F6FF"  # transport & map symbols
    "\U0001F1E0-\U0001F1FF"  # flags
    "\U00002700-\U000027BF"  # dingbats
    "\U0001F900-\U0001F9FF"  # supplemental symbols
    "\U0001FA70-\U0001FAFF"  # symbols & pictographs extended
    "\U00002600-\U000026FF"  # misc symbols
    "]+",
    flags=re.UNICODE,
)

WHITESPACE_PATTERN = re.compile(r"\s+")

# Preserve Latin, Devanagari, Telugu, digits, and basic punctuation used in sentences
NOISE_PATTERN = re.compile(r"[^A-Za-z\u0900-\u097F\u0C00-\u0C7F0-9\s.,!?'-]")


def normalize_text(text: str) -> str:
    return (text or "").strip().lower()


def remove_urls(text: str) -> str:
    return URL_PATTERN.sub(" ", text)


def remove_emojis(text: str) -> str:
    return EMOJI_PATTERN.sub(" ", text)


def remove_noise(text: str) -> str:
    cleaned = NOISE_PATTERN.sub(" ", text)
    cleaned = WHITESPACE_PATTERN.sub(" ", cleaned)
    return cleaned.strip()


def detect_languages(text: str) -> List[str]:
    has_devanagari = bool(re.search(r"[\u0900-\u097F]", text))
    has_telugu = bool(re.search(r"[\u0C00-\u0C7F]", text))
    has_latin = bool(re.search(r"[A-Za-z]", text))

    languages = []
    if has_latin:
        languages.append("English")
    if has_devanagari:
        languages.append("Hindi")
    if has_telugu:
        languages.append("Telugu")
    return languages if languages else ["Unknown"]


def preprocess_text(text: str) -> Dict[str, str | List[str]]:
    normalized = normalize_text(text)
    no_urls = remove_urls(normalized)
    no_emojis = remove_emojis(no_urls)
    cleaned = remove_noise(no_emojis)

    return {
        "normalized": normalized,
        "cleaned": cleaned,
        "languages": detect_languages(text),
    }
