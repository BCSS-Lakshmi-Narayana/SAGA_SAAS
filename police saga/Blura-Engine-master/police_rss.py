"""
Police Saga RSS Scraper — Blura Engine for Hyderabad Police.
Fetches RSS feeds → filters for crime/police relevance → detects language + category
→ optionally generates English title/summary via Cohere → writes to MongoDB.
"""

import os
import re
import time
import logging
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse
from typing import Optional, Tuple, List, Dict

import feedparser
import requests
from bs4 import BeautifulSoup

from police_config import (
    RSS_FEEDS,
    POLICE_RELEVANCE_KEYWORDS,
    CATEGORY_KEYWORDS,
    LOCATION_KEYWORDS,
    HYDERABAD_LAT,
    HYDERABAD_LNG,
)
from DB.mongo_connect import get_db
from DB.mongo_insert import upsert_article
from DB.mongo_similarity import check_duplicate

logging.basicConfig(level=logging.INFO, format='[%(asctime)s] %(levelname)s %(message)s')
log = logging.getLogger(__name__)


# ── Load user-managed keywords from MongoDB ───────────────────────────────────

def load_relevance_keywords() -> List[str]:
    base = list(POLICE_RELEVANCE_KEYWORDS)
    try:
        col = get_db()['police_rsskeywords']
        docs = list(col.find({}, {'keyword': 1, 'is_active': 1, '_id': 0}))
        user_active   = {d['keyword'] for d in docs if d.get('is_active', True)}
        user_disabled = {d['keyword'] for d in docs if not d.get('is_active', True)}
        merged = list(dict.fromkeys(base + list(user_active)))
        merged = [k for k in merged if k not in user_disabled]
        return merged
    except Exception as e:
        log.warning(f'Could not load keywords from DB: {e}. Using config defaults.')
        return base


# ── Optional Cohere translation ───────────────────────────────────────────────

_cohere_client = None

def _get_cohere():
    global _cohere_client
    if _cohere_client is None:
        api_key = os.getenv('COHERE_API_KEY', '')
        if api_key:
            import cohere
            _cohere_client = cohere.Client(api_key)
    return _cohere_client


def translate_to_english(text: str) -> Optional[str]:
    co = _get_cohere()
    if not co or not text:
        return None
    try:
        response = co.generate(
            model='command',
            prompt=f'Translate the following text to English. Return only the translation, nothing else:\n\n{text[:800]}',
            max_tokens=300,
            temperature=0.2,
        )
        return response.generations[0].text.strip()
    except Exception as e:
        log.debug(f'Cohere translation failed: {e}')
        return None


# ── Language detection ────────────────────────────────────────────────────────

def detect_language(text: str) -> str:
    if not text:
        return 'en'
    telugu_chars  = len(re.findall(r'[ఀ-౿]', text))
    devanagari    = len(re.findall(r'[ऀ-ॿ]', text))
    latin_chars   = len(re.findall(r'[a-zA-Z]', text))
    total = telugu_chars + devanagari + latin_chars or 1
    if telugu_chars / total > 0.15:
        return 'te'
    if devanagari / total > 0.15:
        return 'hi'
    return 'en'


# ── Relevance scoring ─────────────────────────────────────────────────────────

def get_relevance_score(text: str) -> Tuple[int, List[str]]:
    if not text:
        return 0, []
    keywords = load_relevance_keywords()
    text_lower = text.lower()
    matched = [kw for kw in keywords if kw.lower() in text_lower]
    return len(matched), matched


# ── Category detection ────────────────────────────────────────────────────────

def detect_category(text: str) -> str:
    text_lower = text.lower()
    scores = {}
    for cat, kws in CATEGORY_KEYWORDS.items():
        if cat == 'general':
            continue
        scores[cat] = sum(1 for kw in kws if kw.lower() in text_lower)
    if not scores or max(scores.values()) == 0:
        return 'general'
    return max(scores, key=scores.get)


# ── Location detection ────────────────────────────────────────────────────────

def detect_location(text: str) -> Dict:
    text_lower = text.lower()
    for zone, keywords in LOCATION_KEYWORDS.items():
        for kw in keywords:
            if kw.lower() in text_lower:
                return {
                    'location_found': True,
                    'district': zone,
                    'city': zone,
                    'keyword_matched': kw,
                    'lat': HYDERABAD_LAT,
                    'lng': HYDERABAD_LNG,
                    'confidence': 0.85,
                    'source': 'keyword',
                }
    return {'location_found': False}


# ── Image extraction ──────────────────────────────────────────────────────────

def extract_image(entry) -> Optional[str]:
    # Try media_thumbnail, media_content, enclosures
    for attr in ('media_thumbnail', 'media_content'):
        items = getattr(entry, attr, [])
        if items and isinstance(items, list):
            url = items[0].get('url', '')
            if url:
                return url
    if hasattr(entry, 'enclosures') and entry.enclosures:
        for enc in entry.enclosures:
            if 'image' in enc.get('type', ''):
                return enc.get('href', '')
    # Try og:image from summary HTML
    summary_html = getattr(entry, 'summary', '') or ''
    soup = BeautifulSoup(summary_html, 'lxml')
    img = soup.find('img')
    if img and img.get('src'):
        return img['src']
    return None


def fetch_og_image(url: str, timeout: int = 8) -> Optional[str]:
    try:
        headers = {'User-Agent': 'Mozilla/5.0', 'Accept-Language': 'en-US,en;q=0.9'}
        resp = requests.get(url, timeout=timeout, headers=headers, allow_redirects=True)
        if resp.status_code != 200:
            return None
        soup = BeautifulSoup(resp.text, 'lxml')
        for prop in ('og:image', 'twitter:image'):
            tag = soup.find('meta', attrs={'property': prop}) or soup.find('meta', attrs={'name': prop})
            if tag and tag.get('content'):
                return tag['content']
    except Exception:
        pass
    return None


# ── Main feed processor ───────────────────────────────────────────────────────

def process_feed(feed_cfg: Dict) -> int:
    url         = feed_cfg['url']
    source_name = feed_cfg.get('source_name', urlparse(url).netloc)
    language    = feed_cfg.get('language', 'en')
    follow_redir= feed_cfg.get('follow_redirect', False)
    saved = 0

    try:
        parsed = feedparser.parse(url, agent='Mozilla/5.0')
        entries = parsed.get('entries', [])
        log.info(f'[{source_name}] {len(entries)} entries fetched')
    except Exception as e:
        log.warning(f'[{source_name}] Feed parse error: {e}')
        return 0

    for entry in entries:
        try:
            title   = (getattr(entry, 'title',   '') or '').strip()
            summary = (getattr(entry, 'summary', '') or '').strip()
            link    = (getattr(entry, 'link',    '') or '').strip()

            if not title or not link:
                continue

            # Published date
            pub_struct = getattr(entry, 'published_parsed', None) or getattr(entry, 'updated_parsed', None)
            pub_date = datetime(*pub_struct[:6], tzinfo=timezone.utc) if pub_struct else datetime.now(timezone.utc)

            full_text = f'{title} {summary}'
            lang = detect_language(full_text) if language == 'auto' else language

            # Relevance filter
            relevance_score, keywords_matched = get_relevance_score(full_text)
            if relevance_score < 1:
                continue

            # Dedup
            if check_duplicate(title):
                log.debug(f'[{source_name}] Duplicate skipped: {title[:60]}')
                continue

            category         = detect_category(full_text)
            detected_location = detect_location(full_text)
            source_domain    = urlparse(link).netloc.replace('www.', '')
            image_url        = extract_image(entry)

            # Follow redirect for Google News
            actual_link = link
            if follow_redir:
                try:
                    r = requests.head(link, timeout=5, allow_redirects=True)
                    actual_link = r.url
                except Exception:
                    pass

            # Fetch OG image if not found in feed
            if not image_url:
                image_url = fetch_og_image(actual_link)

            # Optional Cohere translation
            title_english   = None
            summary_english = None
            is_translated   = False
            if lang in ('te', 'hi'):
                title_english   = translate_to_english(title)
                summary_english = translate_to_english(summary[:400] if summary else '')
                is_translated   = bool(title_english)

            doc = {
                'title':             title,
                'title_english':     title_english or (title if lang == 'en' else None),
                'summary':           BeautifulSoup(summary, 'lxml').get_text()[:600] if summary else '',
                'summary_english':   summary_english,
                'content':           '',
                'source_url':        actual_link,
                'source_name':       source_name,
                'source_domain':     source_domain,
                'source_type':       'rss',
                'image_url':         image_url,
                'language':          lang,
                'category':          category,
                'detected_location': detected_location,
                'keywords_matched':  keywords_matched,
                'relevance_score':   relevance_score,
                'published_date':    pub_date,
                'scraped_at':        datetime.now(timezone.utc),
                'is_translated':     is_translated,
            }

            upsert_article(doc)
            saved += 1
            log.info(f'[{source_name}] Saved: {title[:70]}')

        except Exception as e:
            log.warning(f'[{source_name}] Entry error: {e}')
            continue

    return saved


# ── Run all feeds ─────────────────────────────────────────────────────────────

def run_scraper():
    log.info('=== Police RSS Scraper started ===')
    total = 0
    for feed in RSS_FEEDS:
        count = process_feed(feed)
        total += count
        time.sleep(1)
    log.info(f'=== Done. Total saved: {total} ===')
    return total
