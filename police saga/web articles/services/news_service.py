"""
Orchestrates the whole DISCOVER -> SCRAPE -> NORMALIZE -> FILTER -> PAGINATE
flow for the News API. This is the only place that ties scraper/, processing/
and services/cache together — routes call this, never the lower layers
directly (see api/routes/articles.py).

Every filter is multi-value (the frontend uses checkboxes): values within one
filter are ORed, different filters are ANDed. Registry-backed filters
(country/state/language/source) also narrow which sources get scraped at all,
so a request for `country=Japan` never touches the Indian sources.
"""

import logging
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from typing import Dict, List, Optional, Sequence

from scraper import discovery
from scraper.extraction import fetch_article_page, prefer_https
from scraper.normalize import make_article_id, dedupe_by_id
from scraper.sources_registry import (
    FilterValue,
    Source,
    list_active_sources,
    list_all_sources,
    parse_multi,
)
from processing.location import resolve_location
from processing.keywords import matches_keyword
from services import cache

_MAX_SOURCES_PER_REQUEST = int(os.getenv('MAX_SOURCES_PER_REQUEST', '40'))
_MAX_WORKERS = int(os.getenv('DISCOVERY_MAX_WORKERS', '10'))

# Sort fallback for an article with no usable timestamp — sorts last.
_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)

log = logging.getLogger(__name__)


def _safe_url(url: str) -> str:
    """A URL with its query string and fragment removed, for logging. News
    URLs are public, but a redirect target can carry a token in ?params — and
    a log line is the wrong place to find out. Cheap enough to run per
    article without showing up in the timings it helps explain."""
    return re.split(r'[?#]', url or '', maxsplit=1)[0]


class _PhaseStats:
    """Counters and summed durations for one refresh_all_sources() run, so a
    slow scrape can be attributed to discovery, page fetching or parsing
    rather than guessed at.

    Process-wide and reset at the start of each refresh, because the
    functions that feed it (_scrape_source/_normalize_article) are shared
    with the cache-only /news/* read path and their signatures are not
    changed by this instrumentation. A /news/* request running concurrently
    with a refresh therefore adds to these counters too — they are
    diagnostics, not accounting.

    The *_seconds values are SUMMED ACROSS WORKER THREADS, so they are
    expected to exceed the wall-clock elapsed time of the phase by roughly
    the worker count; that ratio is exactly what tells you whether the pool
    is saturated.
    """

    _FIELDS = (
        'discovery_seconds', 'fetch_seconds', 'normalize_seconds',
        'items_discovered', 'pages_fetched', 'articles_normalized',
        'articles_dropped', 'articles_errored',
    )

    def __init__(self):
        self._lock = threading.Lock()
        self.reset()

    def reset(self) -> None:
        with self._lock:
            for field in self._FIELDS:
                setattr(self, field, 0)

    def add(self, **deltas) -> None:
        with self._lock:
            for field, delta in deltas.items():
                setattr(self, field, getattr(self, field) + delta)

    def snapshot(self) -> Dict:
        with self._lock:
            return {field: getattr(self, field) for field in self._FIELDS}


_stats = _PhaseStats()


def _as_utc(value: Optional[datetime]) -> Optional[datetime]:
    """Force a datetime to be timezone-aware.

    Discovery strategies disagree: RSS/Google News always produce UTC-aware
    timestamps, but a sitemap's <lastmod> may have no offset at all. Sorting a
    response that mixes both raises "can't compare offset-naive and
    offset-aware datetimes", so every article's timestamp is coerced here —
    the single point all of them pass through.
    """
    if value is None:
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _parse_iso(value: Optional[str]) -> Optional[datetime]:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.strip().replace('Z', '+00:00'))
    except ValueError:
        return None
    return _as_utc(parsed)


def _normalize_article(item: Dict, source: Source) -> Optional[Dict]:
    """Behaviour is unchanged; the perf_counter readings and _record() wrapper
    exist only so NORMALIZATION_COMPLETE can separate time spent waiting on
    the network (fetch_article_page) from time spent parsing. Every return
    path still returns exactly what it returned before — _record() passes its
    argument straight through."""
    url = item['url']

    _fetch_started = time.perf_counter()
    page = fetch_article_page(url)
    _fetch_elapsed = time.perf_counter() - _fetch_started
    _parse_started = time.perf_counter()

    def _record(result: Optional[Dict]) -> Optional[Dict]:
        _stats.add(
            pages_fetched=1,
            fetch_seconds=_fetch_elapsed,
            normalize_seconds=time.perf_counter() - _parse_started,
            articles_normalized=1 if result else 0,
            articles_dropped=0 if result else 1,
        )
        return result

    # Category/tag/archive listings look like articles by URL shape but have no
    # story behind them — drop them rather than serving empty-bodied results.
    if page.get('is_listing'):
        return _record(None)

    # Nor is anything else we couldn't read a body from worth returning: a card
    # with a headline and no text is noise to SocEye. This covers pages that
    # render their body in JavaScript (CGTN's video transcripts) and fetches
    # that were blocked or timed out.
    if not (page.get('content') or '').strip():
        return _record(None)

    title = (item.get('title') or page.get('title') or '').strip()
    summary = (item.get('summary') or page.get('description') or '').strip()
    content = page.get('content') or ''
    # No stand-in image. The old fallback was an Indian flag, which is simply
    # wrong on a story from Tokyo or Lagos; an empty value lets the client
    # lay the card out without one.
    # Normalized here rather than in either producer, so the feed's image and
    # the scraped page's image both reach the client over https — see
    # prefer_https() for why an http:// image is useless to a TLS-served client.
    image_url = prefer_https(item.get('image_url') or page.get('image') or '')
    # Prefer the feed's date, then the page's own published_time. Falling
    # straight through to now() would stamp every article with today.
    published_at = (
        _as_utc(item.get('published_at'))
        or _parse_iso(page.get('published'))
        or datetime.now(timezone.utc)
    )

    text_for_location = f"{title} {summary} {content}"
    location = resolve_location(source.state, text_for_location)

    return _record({
        'id': make_article_id(url),
        'title': title,
        'content': content,
        'summary': summary,
        'source': source.name,
        'source_id': source.id,
        'source_url': url,
        'language': source.language,
        # Country comes straight from the registry — it is curated per source,
        # never guessed from the article text.
        'country': source.country,
        'state': location['state'],
        'district': location['district'],
        'location': location['location'],
        'published_at': published_at,
        'image_url': image_url,
    })


def _scrape_source(source: Source) -> List[Dict]:
    """Unchanged contract: returns this source's articles, and still raises to
    its caller on a source-level failure so the caller keeps deciding what
    that means. The logging added here is what makes a failure visible at
    all — and it is emitted HERE rather than in the caller because this is
    the only frame that knows how long the source actually took."""
    started = time.perf_counter()
    try:
        _discovery_started = time.perf_counter()
        raw_items = discovery.discover_source(source)
        _stats.add(
            discovery_seconds=time.perf_counter() - _discovery_started,
            items_discovered=len(raw_items),
        )

        articles = []
        for item in raw_items:
            if not item.get('url'):
                continue
            try:
                article = _normalize_article(item, source)
            except Exception:
                # Unchanged: one bad article never fails its source. DEBUG, not
                # WARNING — a full refresh can produce thousands of these and
                # each one on its own says nothing.
                _stats.add(articles_errored=1)
                log.debug(
                    'ARTICLE_FAILED source_id=%s url=%s',
                    source.id, _safe_url(item.get('url')), exc_info=True,
                )
                continue
            if article and article['title']:
                articles.append(article)
        result = dedupe_by_id(articles)
    except Exception:
        log.warning(
            'SOURCE_FAILED source_id=%s source=%s url=%s elapsed_s=%.2f',
            source.id, source.name, _safe_url(source.base_url),
            time.perf_counter() - started, exc_info=True,
        )
        raise

    log.debug(
        'SOURCE_OK source_id=%s source=%s discovered=%d articles=%d elapsed_s=%.2f',
        source.id, source.name, len(raw_items), len(result),
        time.perf_counter() - started,
    )
    return result


def _select_sources(
    country: FilterValue = None,
    state: FilterValue = None,
    language: FilterValue = None,
    source: FilterValue = None,
) -> List[Source]:
    """Narrow the registry to the sources a request could possibly match
    BEFORE any scraping happens — that is what keeps `country=Japan` from
    fetching 300+ irrelevant sources. An unfiltered request still falls back
    to the _MAX_SOURCES_PER_REQUEST safety limit."""
    candidates = list_active_sources(
        country=country, state=state, language=language, source_id=source,
    )
    if len(candidates) > _MAX_SOURCES_PER_REQUEST:
        candidates = candidates[:_MAX_SOURCES_PER_REQUEST]
    return candidates


def _fetch_sources(sources: List[Source]) -> List[Dict]:
    """Fetch (or reuse cached) articles for each source concurrently. A single
    source raising never fails the request — it just contributes nothing."""
    all_articles: List[Dict] = []
    if not sources:
        return all_articles

    with ThreadPoolExecutor(max_workers=_MAX_WORKERS) as pool:
        futures = {
            pool.submit(cache.get_or_fetch, s.id, lambda s=s: _scrape_source(s)): s
            for s in sources
        }
        for future in as_completed(futures):
            try:
                all_articles.extend(future.result())
            except Exception:
                continue
    return all_articles


def _any_match(haystack: str, needles: Sequence[str]) -> bool:
    """OR within one filter category; an empty selection never restricts."""
    if not needles:
        return True
    lowered = (haystack or '').lower()
    return any(n.lower() in lowered for n in needles)


def get_articles(
    keyword: Optional[str] = None,
    country: FilterValue = None,
    language: FilterValue = None,
    location: FilterValue = None,
    state: FilterValue = None,
    district: FilterValue = None,
    source: FilterValue = None,
    limit: int = 20,
    offset: int = 0,
) -> Dict:
    """Filters combine as (a OR b) AND (c OR d): values selected within one
    checkbox group are alternatives, separate groups all have to hold. An
    omitted filter never restricts results."""
    countries = parse_multi(country)
    languages = parse_multi(language)
    locations = parse_multi(location)
    states = parse_multi(state)
    districts = parse_multi(district)
    sources_wanted = parse_multi(source)

    selected = _select_sources(
        country=countries, state=states, language=languages, source=sources_wanted,
    )
    articles = _fetch_sources(selected)
    articles = dedupe_by_id(articles)

    def _match(a: Dict) -> bool:
        if not matches_keyword(a['title'], a['summary'], a['content'], keyword):
            return False
        if not _any_match(a.get('country', ''), countries):
            return False
        if not _any_match(a['language'], languages):
            return False
        if not _any_match(a['state'], states):
            return False
        if not _any_match(a['district'], districts):
            return False
        # `location` is the loose one — it matches against whatever place
        # information the article actually carries, so a city name can hit
        # either the detected district or the source's state.
        if not _any_match(f"{a['location']} {a['district']} {a['state']}", locations):
            return False
        return True

    filtered = [a for a in articles if _match(a)]
    # Defensive: normalizing at write time above is the real fix, but a
    # single stray naive timestamp must never turn a whole request into a 500.
    filtered.sort(key=lambda a: _as_utc(a['published_at']) or _EPOCH, reverse=True)

    total = len(filtered)
    page = filtered[offset: offset + limit]
    return {'count': total, 'limit': limit, 'offset': offset, 'articles': page}


def get_article_by_id(article_id: str) -> Optional[Dict]:
    """Only finds articles currently in the warm in-memory cache — there is
    no persistent store to fall back to. Callers get a 404 for anything
    that has aged out of the cache or was never scraped in this process."""
    for article in cache.all_cached_articles():
        if article['id'] == article_id:
            return article
    return None


def refresh_all_sources() -> int:
    """Force-refresh every active source's cache. Used by the optional
    background_worker.py pre-warmer — not required for the API to function.

    Instrumented, but otherwise untouched: it still refreshes EVERY active
    source (the _MAX_SOURCES_PER_REQUEST cap belongs to _select_sources and
    has never applied here), still swallows a per-source failure, and still
    returns the same article total.
    """
    registered = list_all_sources()
    sources = [s for s in registered if s.active]
    _stats.reset()

    log.info(
        'SOURCE_DISCOVERY_START registered_sources=%d active_sources=%d workers=%d',
        len(registered), len(sources), _MAX_WORKERS,
    )

    started = time.perf_counter()
    total = 0
    succeeded = 0
    failed = 0
    with ThreadPoolExecutor(max_workers=_MAX_WORKERS) as pool:
        futures = {pool.submit(_scrape_source, s): s for s in sources}
        for future in as_completed(futures):
            s = futures[future]
            try:
                articles = future.result()
                cache.set(s.id, articles)
                total += len(articles)
                succeeded += 1
            except Exception:
                # Unchanged. The traceback was already logged with this
                # source's name and elapsed time inside _scrape_source; all
                # that is needed here is the tally.
                failed += 1
                continue

    elapsed = time.perf_counter() - started
    snap = _stats.snapshot()

    log.info(
        'SOURCE_DISCOVERY_COMPLETE attempted=%d succeeded=%d failed=%d '
        'items_discovered=%d articles=%d elapsed_s=%.2f '
        'discovery_s_total=%.2f fetch_s_total=%.2f',
        len(sources), succeeded, failed, snap['items_discovered'], total, elapsed,
        snap['discovery_seconds'], snap['fetch_seconds'],
    )
    log.info(
        'NORMALIZATION_COMPLETE normalized=%d dropped=%d errored=%d '
        'pages_fetched=%d normalize_s_total=%.2f elapsed_s=%.2f',
        snap['articles_normalized'], snap['articles_dropped'], snap['articles_errored'],
        snap['pages_fetched'], snap['normalize_seconds'], elapsed,
    )
    return total
