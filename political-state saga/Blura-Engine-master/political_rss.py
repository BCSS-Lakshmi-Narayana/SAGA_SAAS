"""
Political Saga RSS Scraper — adapted from Blura Engine for India political use case.
Fetches RSS feeds → filters for political/Telangana relevance → detects language + category
→ optionally generates English title/summary via Cohere → writes to MongoDB.
"""

import os
import re
import json
import time
import logging
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse, quote_plus
from typing import Optional, Tuple, List, Dict

import feedparser
import requests
from bs4 import BeautifulSoup

from political_config import (
    RSS_FEEDS,
    POLITICAL_RELEVANCE_KEYWORDS,
    CATEGORY_KEYWORDS,
    LOCATION_KEYWORDS,
    TELANGANA_LAT,
    TELANGANA_LNG,
)
from DB.mongo_connect import get_db
from DB.mongo_insert import upsert_article
from DB.mongo_similarity import check_duplicate
from tenant_languages import (
    load_tenant_languages,
    load_tenant_state,
    detect_script_language,
    normalize_code,
    primary_code,
    label_for,
    UNKNOWN_CODE,
)


# ── Tenant scope ──────────────────────────────────────────────────────────────
# In the shared multi-tenant DB, keywords and articles are separated by
# `tenant_id`. Set TENANT_ID in the environment and run ONE engine instance per
# tenant. Empty = legacy single-tenant/dev mode (NOT isolated — a warning is
# printed, and it reads every tenant's keywords as before).
TENANT_ID = os.getenv('TENANT_ID', '').strip()


# ── Load user-managed keywords from MongoDB ───────────────────────────────────

# Keywords are read once per scrape cycle. get_relevance_score runs per ARTICLE,
# and the previous version re-queried Mongo inside it — one round trip for every
# entry of every feed.
_keyword_cache = {'docs': None}


def load_keyword_docs(force: bool = False) -> List[Dict]:
    """Load THIS tenant's active RSS keywords from the DB — fully dynamic and
    tenant-isolated.

    Scoped to TENANT_ID so one tenant never sees another's keywords. There is NO
    static fallback: if the tenant has added no keywords the engine simply has
    nothing to match (nothing is invented from a hardcoded config list).

    Each row carries the language it is filed under, which is what lets the
    keyword feeds be built in the right Google News edition.
    """
    if not force and _keyword_cache['docs'] is not None:
        return _keyword_cache['docs']

    out: List[Dict] = []
    try:
        col = get_db()['rsskeywords']
        query = {}
        if TENANT_ID:
            query['tenant_id'] = TENANT_ID
        else:
            print('[WARN] TENANT_ID not set — RSS keywords are NOT tenant-scoped. '
                  'Set TENANT_ID to isolate this engine to a single tenant.')
        docs = list(col.find(query, {'keyword': 1, 'language': 1, 'is_active': 1, '_id': 0}))
        out = [
            {'keyword': d['keyword'], 'language': normalize_code(d.get('language'))}
            for d in docs if d.get('is_active', True) and d.get('keyword')
        ]
    except Exception as e:
        print(f"[WARN] Could not load keywords from DB: {e}")
        out = []

    _keyword_cache['docs'] = out
    return out


def load_relevance_keywords() -> List[str]:
    """Just the terms — the name political_config documents as the live path."""
    return [d['keyword'] for d in load_keyword_docs()]

# Optional Cohere — only used when COHERE_API_KEY is set in .env.political
_cohere_client = None
_COHERE_KEY = os.getenv('COHERE_API_KEY', '')
if _COHERE_KEY:
    try:
        import cohere
        _cohere_client = cohere.ClientV2(_COHERE_KEY)
    except Exception as e:
        print(f"[WARN] Cohere init failed: {e}. English generation disabled.")

logging.basicConfig(
    filename='political_rss.log',
    level=logging.WARNING,
    format='%(asctime)s %(levelname)s %(message)s',
)

HEADERS = {
    'User-Agent': (
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) '
        'AppleWebKit/537.36 (KHTML, like Gecko) '
        'Chrome/120.0.0.0 Safari/537.36'
    ),
    'Accept-Language': 'en-US,en;q=0.9,te;q=0.8,hi;q=0.7',
}

_SKIP_PATTERNS = re.compile(
    r'/(tag|tags|category|categories|section|topic|author|page|feed|rss|'
    r'search|trending|videos|gallery|live|breaking|sitemap)(/|$)',
    re.IGNORECASE,
)

SKIP_DOMAINS = {'indianexpress.com', 'news.google.com'}

DEFAULT_IMAGE_URL = 'https://upload.wikimedia.org/wikipedia/commons/thumb/4/41/Flag_of_India.svg/320px-Flag_of_India.svg.png'


# ── Language detection ─────────────────────────────────────────────────────────

def detect_language(text: str, allowed_codes=('en',)) -> str:
    """Which of THIS tenant's languages `text` is written in.

    Script first, resolved against the client's own list — the same table and the
    same answers as the app's tenantLanguageService, so a row the engine writes
    and a row the app validates agree.

    The previous version counted Telugu vs Devanagari vs Latin and nothing else,
    so Gurmukhi, Tamil, Bengali, Gujarati, Odia and Malayalam every one returned
    'en'. That is a WRONG label rather than a missing one: it files the article
    behind the English filter, where nobody looking for Punjabi coverage finds it.

    Latin text counts as English only when the client monitors English; with no
    script and no English there is no basis for a claim, so it is 'unknown'.
    """
    allowed = [normalize_code(c) for c in allowed_codes if normalize_code(c)] or ['en']
    by_script = detect_script_language(text, allowed)
    if by_script == UNKNOWN_CODE:
        return UNKNOWN_CODE
    if by_script:
        return by_script
    return 'en' if 'en' in allowed else UNKNOWN_CODE


def resolve_article_language(text: str, hint_lang: str, allowed) -> str:
    """The language to file an article under, strongest evidence first.

    1. The SCRIPT, when it belongs to one of this client's languages. A Hindi
       feed carries English items and an English feed carries regional ones, so
       the text outranks the feed's label.
    2. 'unknown' when the script is identified but is none of theirs — we know
       what it is NOT, which is enough to refuse to name it.
    3. The feed's own label, when the client monitors that language. Eenadu does
       not publish in English: a Latin headline in a Telugu feed is far more
       likely transliterated Telugu than an English article.
    4. English, if monitored. This is LAST on purpose. "The characters are Latin"
       is not evidence of English — it is the absence of evidence — so it must
       not outrank a real fact about the publication. (The old code put this
       third and gated it on a title longer than 20 characters.)
    """
    allowed_codes = [normalize_code(c) for c in allowed]
    by_script = detect_script_language(text, allowed_codes)
    if by_script == UNKNOWN_CODE:
        return UNKNOWN_CODE
    if by_script:
        return by_script
    hint = normalize_code(hint_lang)
    if hint in allowed_codes:
        return hint
    return 'en' if 'en' in allowed_codes else UNKNOWN_CODE


def needs_translation(lang: str) -> bool:
    """Should this article be sent for English translation?

    Anything not already English. 'unknown' is excluded on purpose: the prompt
    names the source language, and naming one we could not identify would put a
    guess in front of the model.
    """
    return normalize_code(lang) not in ('en', UNKNOWN_CODE, '')


# ── Political relevance ────────────────────────────────────────────────────────

def keyword_in(keyword: str, lower_text: str) -> bool:
    """A Latin-script keyword matches whole words only: as a bare substring 'dead'
    matched 'deadline' (a sea-wall deadline filed under accident) and 'art', 'mp',
    'ed' matched inside ordinary words. Indic scripts attach suffixes to the stem
    and have no word boundary regex can rely on, so they keep substring matching."""
    k = (keyword or '').lower().strip()
    if not k:
        return False
    if k.isascii():
        return re.search(r'(?<![a-z0-9])' + re.escape(k) + r'(?![a-z0-9])', lower_text) is not None
    return k in lower_text


def get_relevance_score(text: str) -> Tuple[int, List[str]]:
    """Count how many political keywords appear. Returns (score, matched_keywords)."""
    keywords = load_relevance_keywords()
    lower = text.lower()
    matched = []
    for kw in keywords:
        if keyword_in(kw, lower) and kw not in matched:
            matched.append(kw)
    return len(matched), matched


# ── Category detection ────────────────────────────────────────────────────────

def detect_category(text: str) -> str:
    lower = text.lower()
    scores = {}
    for cat, keywords in CATEGORY_KEYWORDS.items():
        score = sum(1 for kw in keywords if keyword_in(kw, lower))
        if score:
            scores[cat] = score
    return max(scores, key=scores.get) if scores else 'general'


# ── District detection ────────────────────────────────────────────────────────

def detect_district(text: str) -> dict:
    lower = text.lower()
    for district, aliases in LOCATION_KEYWORDS.items():
        for alias in aliases:
            if alias.lower() in lower:
                return {
                    'location_found': True,
                    'district': district,
                    'city': district,
                    'state': 'Telangana',
                    'lat': TELANGANA_LAT,
                    'lng': TELANGANA_LNG,
                }
    return {'location_found': False, 'district': '', 'city': '', 'state': 'India', 'lat': None, 'lng': None}


# ── Image extraction ──────────────────────────────────────────────────────────

def extract_image(entry) -> Optional[str]:
    """Try every known RSS/Atom image field in priority order."""

    def _valid(url):
        return bool(url and isinstance(url, str) and url.startswith('http')
                    and not url.endswith('.gif'))

    for thumb in getattr(entry, 'media_thumbnail', []):
        if _valid(thumb.get('url', '')):
            return thumb['url']

    for mc in getattr(entry, 'media_content', []):
        url    = mc.get('url', '')
        medium = mc.get('medium', '')
        mtype  = mc.get('type', '')
        if _valid(url) and ('image' in medium or 'image' in mtype or medium == ''):
            return url

    for enc in getattr(entry, 'enclosures', []):
        if enc.get('type', '').startswith('image/') and _valid(enc.get('href', '')):
            return enc['href']

    for link in getattr(entry, 'links', []):
        lt = link.get('type', '')
        if lt.startswith('image/') and _valid(link.get('href', '')):
            return link['href']

    for html_src in [
        (entry.content[0].get('value', '') if getattr(entry, 'content', None) else ''),
        getattr(entry, 'summary_detail', {}).get('value', ''),
        getattr(entry, 'summary', '') or '',
    ]:
        if not html_src:
            continue
        m = re.search(r'<img[^>]+src=["\']?([^"\'>\s]+)["\']?', html_src, re.IGNORECASE)
        if m and _valid(m.group(1)):
            return m.group(1)

    return None


# ── Summary extraction ────────────────────────────────────────────────────────

def extract_summary(entry) -> str:
    """Prefer content:encoded (full HTML) over description (snippet)."""
    content_encoded = ''
    if hasattr(entry, 'content') and entry.content:
        content_encoded = entry.content[0].get('value', '')

    description = getattr(entry, 'summary', '') or ''

    raw_html = content_encoded if len(content_encoded) > len(description) else description

    if raw_html:
        soup = BeautifulSoup(raw_html, 'html.parser')
        text = soup.get_text(separator=' ', strip=True)
        return re.sub(r'\s+', ' ', text).strip()

    return ''


# ── Article page fetcher ──────────────────────────────────────────────────────

_CONTENT_SELECTORS = [
    'div[itemprop="articleBody"] p',
    'article p',
    'div[class*="article-body"] p',
    'div[class*="articleBody"] p',
    'div[class*="story-content"] p',
    'div[class*="storyContent"] p',
    'div[class*="story_content"] p',
    'div[class*="content-area"] p',
    'div[class*="article-content"] p',
    'div[class*="article_content"] p',
    'div[class*="post-content"] p',
    'div.artText p',
    'div.storytxt p',
    'div.storyDetails p',
    'section[class*="article"] p',
    '.story-body p',
    '.article p',
    'main article p',
    'main p',
]

_NOISE_KEYWORDS = [
    'subscribe', 'follow us', 'advertisement', 'also read',
    'read more', 'click here', 'download app', 'all rights reserved',
    'copyright', 'share this', 'whatsapp', 'facebook', 'twitter',
]


def fetch_article_page(url: str) -> dict:
    """Fetch article page and return image, og:description, and full body content."""
    if not url or 'news.google.com' in url:
        return {'image': None, 'description': None, 'content': ''}

    headers = {
        **HEADERS,
        'Referer': 'https://www.google.com/',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-IN,en;q=0.9,te;q=0.8,hi;q=0.7',
    }
    try:
        resp = requests.get(url, headers=headers, timeout=8, allow_redirects=True)
        if resp.status_code != 200:
            return {'image': None, 'description': None, 'content': ''}

        soup = BeautifulSoup(resp.text, 'html.parser')

        for tag in soup.select(
            'script, style, nav, header, footer, aside, '
            '[class*="related"], [class*="social"], [class*="share"], '
            '[class*="ad"], [class*="newsletter"], [class*="subscribe"]'
        ):
            tag.decompose()

        def meta(prop, name=None):
            tag = soup.find('meta', property=prop) or (
                soup.find('meta', attrs={'name': name}) if name else None
            )
            return tag['content'].strip() if tag and tag.get('content') else None

        image = (
            meta('og:image') or meta('og:image:secure_url')
            or meta('twitter:image', 'twitter:image')
            or meta('twitter:image:src', 'twitter:image:src')
        )
        if not image:
            for img in soup.find_all('img', src=True):
                src = img['src']
                if src.startswith('http') and not src.endswith('.gif'):
                    try:
                        if int(str(img.get('width', '0')).replace('px', '') or 0) >= 200:
                            image = src
                            break
                    except ValueError:
                        pass

        desc = meta('og:description') or meta('description', 'description')

        content = ''
        for selector in _CONTENT_SELECTORS:
            tags = soup.select(selector)
            if not tags:
                continue
            paragraphs = []
            for t in tags:
                text = t.get_text(separator=' ', strip=True)
                text = re.sub(r'\s+', ' ', text).strip()
                if len(text) < 40:
                    continue
                if any(kw in text.lower() for kw in _NOISE_KEYWORDS):
                    continue
                paragraphs.append(text)
            if paragraphs:
                content = '\n\n'.join(paragraphs)
                if len(content) > 200:
                    break

        return {
            'image': image if image and image.startswith('http') else None,
            'description': desc if desc else None,
            'content': content,
        }
    except Exception:
        return {'image': None, 'description': None, 'content': ''}


# ── Cohere: generate English title + summary ──────────────────────────────────

def generate_english(title: str, summary: str, language: str) -> Tuple[str, str]:
    """Returns (english_title, english_summary). Falls back to originals on error."""
    if not _cohere_client:
        return title, summary

    # Any configured language, not a hardcoded Telugu/Hindi pair. An unnamed code
    # falls back to its own uppercase form rather than to 'English'.
    lang_label = label_for(language) or 'English'
    prompt = (
        f"The following is a news article in {lang_label} about Indian politics.\n\n"
        f"Title: {title}\n"
        f"Summary: {summary}\n\n"
        "Please:\n"
        "1. Translate and rewrite the title in clear English (max 15 words).\n"
        "2. Write a 2-3 sentence English summary of the article.\n\n"
        "Output format (exactly):\n"
        "Title: <english title>\n"
        "Summary: <english summary>"
    )
    try:
        resp = _cohere_client.chat(
            messages=[{'role': 'user', 'content': prompt}],
            model='command-r-plus-08-2024',
        )
        if resp and resp.finish_reason == 'COMPLETE':
            text = resp.message.content[0].text.strip()
            match = re.search(r'(?i)Title:\s*(.*?)\nSummary:\s*(.*)', text, re.DOTALL)
            if match:
                return match.group(1).strip(), match.group(2).strip()
    except Exception as e:
        print(f"[WARN] Cohere error: {e}")

    return title, summary


# ── Google News URL resolver ──────────────────────────────────────────────────

def _decode_google_news_url(url: str) -> str:
    """Google News no longer HTTP-redirects its article links; the publisher URL sits
    behind a signed lookup that its own article page performs. Do the same: read the
    signature and timestamp from the page, then ask the batchexecute endpoint."""
    try:
        gid = urlparse(url).path.rstrip('/').split('/')[-1]
        sg = ts = None
        # The /rss/articles page carries the same signature and is throttled far less
        # than /articles (which returns 429 after one feed's worth of lookups).
        for page_url in (f'https://news.google.com/rss/articles/{gid}',
                         f'https://news.google.com/articles/{gid}'):
            page = requests.get(page_url, headers=HEADERS, timeout=10)
            sg = re.search(r'data-n-a-sg="([^"]+)"', page.text)
            ts = re.search(r'data-n-a-ts="([^"]+)"', page.text)
            if sg and ts:
                break
        if not (sg and ts):
            return ''
        inner = ('["garturlreq",[["X","X",["X","X"],null,null,1,1,"US:en",null,1,null,null,null,null,null,0,1],'
                 f'"X","X",1,[1,1,1],1,1,null,0,0,null,0],"{gid}",{ts.group(1)},"{sg.group(1)}"]')
        resp = requests.post(
            'https://news.google.com/_/DotsSplashUi/data/batchexecute',
            headers={**HEADERS, 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8'},
            data=f"f.req={quote_plus(json.dumps([[['Fbv4je', inner]]]))}",
            timeout=10,
        )
        body = resp.text.split('\n\n', 1)[1]
        decoded = json.loads(json.loads(body)[0][2])[1]
        return decoded if isinstance(decoded, str) and decoded.startswith('http') else ''
    except Exception:
        return ''


def resolve_google_news_url(url: str) -> str:
    """The publisher URL behind a Google News link: the old HTTP redirect first, then
    the signed lookup Google uses now. Empty when neither works."""
    try:
        resp = requests.get(url, headers=HEADERS, timeout=10, allow_redirects=True)
        if 'news.google.com' not in resp.url:
            return resp.url
        for r in resp.history:
            loc = r.headers.get('Location', '')
            if loc and 'news.google.com' not in loc:
                return loc
    except Exception:
        pass
    return _decode_google_news_url(url)


# ── URL validation ────────────────────────────────────────────────────────────

def is_article_url(url: str) -> bool:
    if not url:
        return False
    if 'news.google.com' in url:
        return False
    parsed = urlparse(url)
    if parsed.netloc.replace('www.', '') in SKIP_DOMAINS:
        return False
    path = parsed.path.rstrip('/')
    if _SKIP_PATTERNS.search(path):
        return False
    segments = [s for s in path.split('/') if s]
    if len(segments) < 2:
        return False
    last = segments[-1]
    if len(last) < 8 and not re.search(r'\d', last):
        return False
    return True


# ── Main per-feed processor ───────────────────────────────────────────────────

def process_feed(feed_cfg: dict, allowed_codes=None) -> int:
    # Default kept so a direct call (a one-off script, a REPL) still works; the
    # scrape loop always passes the tenant's resolved list.
    allowed = [normalize_code(c) for c in (allowed_codes or load_tenant_languages()['codes'])]
    url             = feed_cfg['url']
    source_name     = feed_cfg['source_name']
    hint_lang       = normalize_code(feed_cfg.get('language', 'en'))
    follow_redirect = feed_cfg.get('follow_redirect', False)

    print(f"\n[RSS] Fetching: {source_name} ({url})")

    try:
        parsed = feedparser.parse(url, request_headers=HEADERS)
    except Exception as e:
        print(f"[ERR] feedparser failed for {url}: {e}")
        return 0

    if parsed.bozo and not parsed.entries:
        print(f"[SKIP] Bad feed ({parsed.bozo_exception}): {url}")
        return 0

    feed_domain = urlparse(url).netloc.replace('www.', '')
    inserted    = 0
    cutoff      = datetime(2025, 1, 1, tzinfo=timezone.utc)

    entries = sorted(
        parsed.entries,
        key=lambda x: x.get('published_parsed') or x.get('updated_parsed') or time.gmtime(0),
        reverse=False,
    )

    for entry in entries:
        try:
            article_url = getattr(entry, 'link', '') or ''

            pub_date = None
            if hasattr(entry, 'published_parsed') and entry.published_parsed:
                pub_date = datetime(*entry.published_parsed[:6], tzinfo=timezone.utc)
            elif hasattr(entry, 'updated_parsed') and entry.updated_parsed:
                pub_date = datetime(*entry.updated_parsed[:6], tzinfo=timezone.utc)

            if pub_date and pub_date < cutoff:
                continue

            title   = (getattr(entry, 'title', '') or '').strip()
            summary = extract_summary(entry)
            full_text = f"{title} {summary}"

            if not title:
                continue

            # The old code hardcoded the hi/te pair and used a title-length
            # guess; detection reads title+summary, which covers the same case.
            lang = resolve_article_language(full_text, hint_lang, allowed)

            relevance_score, keywords_matched = get_relevance_score(full_text)
            if relevance_score < 1:
                continue

            # Resolved only for a relevant entry: each Google News link costs two
            # requests, and a keyword feed carries ~100 entries.
            if follow_redirect and 'news.google.com' in article_url:
                article_url = resolve_google_news_url(article_url)
                if not article_url:
                    continue

            if not is_article_url(article_url):
                continue

            source_domain = (
                urlparse(article_url).netloc.replace('www.', '')
                if follow_redirect else feed_domain
            )

            image_url = extract_image(entry)

            page = fetch_article_page(article_url)
            if not image_url and page['image']:
                image_url = page['image']
            if len(summary) < 80 and page['description']:
                summary = page['description']
            full_content = page['content']

            if not image_url:
                image_url = DEFAULT_IMAGE_URL

            if len(title) > 160:
                print(f"[SKIP] Title too long ({len(title)} chars)")
                continue

            category = detect_category(full_text)
            location = detect_district(full_text)

            if check_duplicate(title):
                continue

            title_english   = title
            summary_english = summary
            is_translated   = False

            if needs_translation(lang):
                title_english, summary_english = generate_english(title, summary, lang)
                # No translator configured (or it failed) returns the originals: then the article is
                # NOT translated, so the app's own translate step and button still apply to it.
                is_translated = (title_english, summary_english) != (title, summary)

            check_title = title_english if is_translated else title
            if check_title.lower().startswith(('here is a', 'sure,', 'error generating', 'no title')):
                print(f"[SKIP] Invalid AI title: {check_title[:60]}")
                continue

            doc = {
                'title':           title,
                'title_english':   title_english,
                'summary':         summary,
                'summary_english': summary_english,
                'content':         full_content,
                'source_url':      article_url,
                'source_name':     source_name,
                'source_domain':   source_domain,
                'image_url':       image_url,
                'published_date':  pub_date or datetime.utcnow(),
                'scraped_at':      datetime.utcnow(),
                'language':        lang,
                'category':        category,
                'source_type':     'rss',
                'relevance_score': relevance_score,
                'keywords_matched': keywords_matched[:20],
                'is_translated':   is_translated,
                'detected_location': location,
            }

            if upsert_article(doc):
                inserted += 1

        except Exception as e:
            logging.error(f"Error processing entry from {url}: {e}", exc_info=True)
            continue

    print(f"[RSS] {source_name}: {inserted} new articles inserted")
    return inserted


# ── Per-language feeds ────────────────────────────────────────────────────────
# The feed LIST stays hardcoded in political_config. What is dynamic is which of
# those feeds run — a Telugu feed is wasted traffic for a client who does not
# monitor Telugu — and the Google News searches built from the tenant's OWN
# keywords, each in the edition of the language it is filed under. That last part
# is what makes a Punjabi keyword return Punjabi articles, instead of English
# articles that happen to mention Punjab.

KEYWORD_FEED_WINDOW = os.getenv('KEYWORD_FEED_WINDOW', '30d').strip() or '30d'
KEYWORDS_PER_FEED = max(1, int(os.getenv('KEYWORDS_PER_FEED', '6') or 6))
# 0 = no cap. A cap exists because keyword feeds scale with what the tenant adds,
# and every feed is an HTTP round trip inside a 15-minute cycle.
MAX_KEYWORD_FEEDS = max(0, int(os.getenv('MAX_KEYWORD_FEEDS', '12') or 12))


def google_news_locale(code: str) -> Tuple[str, str]:
    """(hl, ceid) for a language code. English keeps the regional en-IN edition."""
    c = normalize_code(code) or 'en'
    if c == 'en':
        return 'en-IN', 'IN:en'
    return c, f'IN:{c}'


def accept_language_header(allowed) -> str:
    """Accept-Language from the client's own list, their first language first."""
    codes = [normalize_code(c) for c in allowed if normalize_code(c)] or ['en']
    parts, q = [], 1.0
    for c in codes:
        tag = 'en-IN,en' if c == 'en' else c
        parts.append(tag if q >= 1.0 else f'{tag};q={q:.1f}')
        q = max(0.5, q - 0.1)
    return ','.join(parts)


def group_keywords_by_language(docs, allowed) -> Dict[str, List[str]]:
    """Keyword terms bucketed by the edition that should be searched for them."""
    default = primary_code(allowed)
    buckets: Dict[str, List[str]] = {}
    for d in docs:
        term = str(d.get('keyword') or '').strip()
        if not term:
            continue
        code = normalize_code(d.get('language'))
        if code in allowed:
            bucket = code
        else:
            # 'all', blank, or a language since dropped from the client's config.
            # The term's own SCRIPT is the best evidence available; failing that
            # it goes to the default edition rather than being discarded.
            by_script = detect_script_language(term, allowed)
            bucket = by_script if by_script and by_script != UNKNOWN_CODE else default
        buckets.setdefault(bucket, [])
        if term not in buckets[bucket]:
            buckets[bucket].append(term)
    return buckets


def build_keyword_feeds(allowed) -> List[dict]:
    """One Google News feed per batch of this tenant's keywords, per language."""
    docs = load_keyword_docs()
    if not docs:
        print('[FEEDS] This tenant has no RSS keywords — no keyword feeds built.')
        return []

    buckets = group_keywords_by_language(docs, allowed)
    per_language: List[List[dict]] = []
    for code in sorted(buckets):
        terms = buckets[code]
        hl, ceid = google_news_locale(code)
        built = []
        for i in range(0, len(terms), KEYWORDS_PER_FEED):
            batch = terms[i:i + KEYWORDS_PER_FEED]
            query = ' OR '.join(f'"{t}"' if ' ' in t else t for t in batch)
            built.append({
                'url': ('https://news.google.com/rss/search?q='
                        f'{quote_plus(query)}+when:{KEYWORD_FEED_WINDOW}'
                        f'&hl={hl}&gl=IN&ceid={ceid}'),
                'source_name': f'Google News – {label_for(code)} keywords {len(built) + 1}',
                'language': code,
                'follow_redirect': True,
            })
        if built:
            per_language.append(built)

    # Interleave the languages so the cap below trims evenly. Concatenating them
    # would mean a language late in the order never gets fetched at all.
    feeds: List[dict] = []
    for row in range(max((len(b) for b in per_language), default=0)):
        for bucket in per_language:
            if row < len(bucket):
                feeds.append(bucket[row])

    if MAX_KEYWORD_FEEDS and len(feeds) > MAX_KEYWORD_FEEDS:
        dropped = len(feeds) - MAX_KEYWORD_FEEDS
        print(f'[FEEDS] {len(feeds)} keyword feeds built, capped at {MAX_KEYWORD_FEEDS} — '
              f'{dropped} not fetched this cycle. Raise MAX_KEYWORD_FEEDS to cover them.')
        feeds = feeds[:MAX_KEYWORD_FEEDS]
    return feeds


def build_tenant_query_feeds(allowed) -> List[dict]:
    """Feeds for the leader/seat terms in TENANT_NEWS_QUERIES, one per language.

    These were built in political_config with a fixed &hl=en-IN, so a client's own
    leader was only ever searched in the English edition. Built here instead,
    because only this module knows which languages the tenant monitors.
    """
    window = os.getenv('TENANT_NEWS_WINDOW', '180d').strip() or '180d'
    terms = [t.strip() for t in os.getenv('TENANT_NEWS_QUERIES', '').split(',') if t.strip()]
    feeds = []
    for term in terms:
        for code in allowed:
            hl, ceid = google_news_locale(code)
            feeds.append({
                'url': (f'https://news.google.com/rss/search?q={quote_plus(term)}'
                        f'+when:{window}&hl={hl}&gl=IN&ceid={ceid}'),
                'source_name': f'Google News – {term} ({label_for(code)})',
                'language': code,
                'follow_redirect': True,
            })
    return feeds


# ── Run all feeds ─────────────────────────────────────────────────────────────

def run_all_feeds() -> int:
    # force=True: re-read at the top of every cycle, so a Super Admin change to
    # monitoring_languages takes effect on the next scrape without a restart.
    langs = load_tenant_languages(force=True)
    allowed = langs['codes']
    _keyword_cache['docs'] = None
    print(f"[LANG] tenant={TENANT_ID or '(unscoped)'} languages={','.join(allowed)} "
          f"(configured={langs['configured']}, source={langs['source']})")

    # One place, so every request in the cycle asks for the client's languages.
    HEADERS['Accept-Language'] = accept_language_header(allowed)

    allowed_set = set(allowed)
    static = [f for f in RSS_FEEDS if normalize_code(f.get('language', 'en')) in allowed_set]
    # A feed tagged with a state (Telangana-only papers) is fetched only for a tenant in
    # that state. Unknown tenant state: keep everything rather than narrow silently.
    state = load_tenant_state()
    if state:
        other = [f for f in static if f.get('state') and f['state'] != state]
        if other:
            print(f'[FEEDS] {len(other)} feeds skipped — tagged for another state (tenant state: {state}).')
            static = [f for f in static if f not in other]
    if len(static) < len(RSS_FEEDS):
        absent = sorted({
            normalize_code(f.get('language', 'en')) for f in RSS_FEEDS
            if normalize_code(f.get('language', 'en')) not in allowed_set
        })
        print(f'[FEEDS] {len(RSS_FEEDS) - len(static)} of {len(RSS_FEEDS)} configured feeds '
              f"skipped — not this client's languages ({', '.join(absent)}).")

    dynamic = build_tenant_query_feeds(allowed) + build_keyword_feeds(allowed)
    feeds = static + dynamic

    if not feeds:
        print('[FEEDS] Nothing to fetch: no configured feed is in this client\'s languages '
              'and the tenant has no keywords. Add keywords, or add '
              f"{', '.join(allowed)} feeds to political_config.RSS_FEEDS.")
        return 0

    print(f'[FEEDS] {len(feeds)} feeds this cycle — {len(static)} configured, '
          f'{len(dynamic)} built for this tenant.')

    total = 0
    for feed_cfg in feeds:
        total += process_feed(feed_cfg, allowed)
        time.sleep(1)
    print(f"\n[DONE] Total inserted this run: {total}")
    return total


if __name__ == '__main__':
    run_all_feeds()
