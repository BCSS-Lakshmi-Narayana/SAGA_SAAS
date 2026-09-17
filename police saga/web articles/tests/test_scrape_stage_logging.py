"""
Stage logging for the scraping half of the pipeline (services/news_service.py).

Discovery and page fetching are monkeypatched, so this runs offline and in
milliseconds against the small fixture registry — the point is the trace
refresh_all_sources() emits, not the network. The behavioural assertions
alongside it (every active source still attempted, a failing source still
skipped rather than fatal, the same return value) are there to prove the
instrumentation did not change the scrape it measures.
"""

import logging
import re

import pytest

from services import cache, news_service


@pytest.fixture
def stub_scrape(monkeypatch):
    """One discovered item per source, one page fetch per item."""
    from scraper import discovery

    class Stub:
        def __init__(self):
            self.failing_source_ids = set()
            self.discovered_per_source = 1

    stub = Stub()

    def fake_discover(source):
        if source.id in stub.failing_source_ids:
            raise RuntimeError(f'{source.id} is unreachable')
        return [
            {'url': f'{source.base_url}story-{n}?utm_source=tracker#frag',
             'title': f'Headline {n}', 'summary': '', 'image_url': '',
             'published_at': None}
            for n in range(stub.discovered_per_source)
        ]

    monkeypatch.setattr(discovery, 'discover_source', fake_discover)
    monkeypatch.setattr(
        news_service, 'fetch_article_page',
        lambda url: {'title': 'T', 'description': 'D', 'content': 'Body text.',
                     'image': '', 'published': None, 'is_listing': False},
    )
    return stub


# ── Stage trace ──────────────────────────────────────────────────────────────

def test_discovery_start_reports_source_counts_and_workers(fixture_registry, stub_scrape, caplog):
    caplog.set_level(logging.INFO)
    news_service.refresh_all_sources()

    line = next(m for m in caplog.messages if m.startswith('SOURCE_DISCOVERY_START'))
    assert 'registered_sources=7' in line   # the fixture registry, inactive included
    assert 'active_sources=6' in line       # what is actually scraped
    assert f'workers={news_service._MAX_WORKERS}' in line


def test_discovery_complete_reports_outcome_and_timing(fixture_registry, stub_scrape, caplog):
    caplog.set_level(logging.INFO)
    news_service.refresh_all_sources()

    line = next(m for m in caplog.messages if m.startswith('SOURCE_DISCOVERY_COMPLETE'))
    assert 'attempted=6' in line
    assert 'succeeded=6' in line
    assert 'failed=0' in line
    assert 'articles=6' in line
    assert re.search(r'elapsed_s=\d+\.\d+', line)
    assert re.search(r'discovery_s_total=\d+\.\d+', line)
    assert re.search(r'fetch_s_total=\d+\.\d+', line)


def test_normalization_complete_reports_counts_and_timing(fixture_registry, stub_scrape, caplog):
    caplog.set_level(logging.INFO)
    news_service.refresh_all_sources()

    line = next(m for m in caplog.messages if m.startswith('NORMALIZATION_COMPLETE'))
    assert 'normalized=6' in line
    assert 'dropped=0' in line
    assert 'pages_fetched=6' in line
    assert re.search(r'normalize_s_total=\d+\.\d+', line)


def test_dropped_articles_are_counted_separately_from_normalized(fixture_registry, stub_scrape, monkeypatch, caplog):
    """A page with no extractable body is dropped, not normalized — the
    counters have to show that, or 'fetched 300, persisted 0' stays a
    mystery."""
    monkeypatch.setattr(
        news_service, 'fetch_article_page',
        lambda url: {'title': '', 'description': '', 'content': '   ',
                     'image': '', 'published': None, 'is_listing': False},
    )
    caplog.set_level(logging.INFO)
    news_service.refresh_all_sources()

    line = next(m for m in caplog.messages if m.startswith('NORMALIZATION_COMPLETE'))
    assert 'normalized=0' in line
    assert 'dropped=6' in line


# ── Failed sources ───────────────────────────────────────────────────────────

def test_failed_source_is_logged_with_name_url_traceback_and_elapsed(fixture_registry, stub_scrape, caplog):
    stub_scrape.failing_source_ids = {'test_tamil_nadu'}
    caplog.set_level(logging.WARNING)

    news_service.refresh_all_sources()

    failures = [r for r in caplog.records if r.message.startswith('SOURCE_FAILED')]
    assert len(failures) == 1
    message = failures[0].message
    assert 'source_id=test_tamil_nadu' in message
    assert 'source=Test Tamil Nadu Source' in message
    assert 'url=https://example-tamilnadu.test/' in message
    assert re.search(r'elapsed_s=\d+\.\d+', message)
    assert failures[0].exc_info is not None
    assert 'RuntimeError: test_tamil_nadu is unreachable' in caplog.text


def test_failed_source_is_counted_but_does_not_abort_the_run(fixture_registry, stub_scrape, caplog):
    stub_scrape.failing_source_ids = {'test_tamil_nadu', 'test_us_english'}
    caplog.set_level(logging.INFO)

    total = news_service.refresh_all_sources()

    line = next(m for m in caplog.messages if m.startswith('SOURCE_DISCOVERY_COMPLETE'))
    assert 'attempted=6' in line
    assert 'succeeded=4' in line
    assert 'failed=2' in line
    assert total == 4, 'the surviving sources must still be cached'


def test_a_failed_source_url_is_logged_without_its_query_string(fixture_registry, stub_scrape, caplog):
    """Query strings can carry tokens; a log line is the wrong place to
    discover that."""
    caplog.set_level(logging.DEBUG, logger='services.news_service')
    news_service.refresh_all_sources()

    assert 'utm_source=tracker' not in caplog.text
    assert '#frag' not in caplog.text


# ── The scrape itself is unchanged ───────────────────────────────────────────

def test_every_active_source_is_still_refreshed(fixture_registry, stub_scrape):
    """The _MAX_SOURCES_PER_REQUEST cap belongs to _select_sources and must
    still not apply here."""
    news_service.refresh_all_sources()

    cached_source_ids = {a['source_id'] for a in cache.all_cached_articles()}
    assert cached_source_ids == {
        'test_telangana_telugu', 'test_tamil_nadu', 'test_andhra_english',
        'test_us_english', 'test_uk_english', 'test_global_agency',
    }
    assert 'test_inactive' not in cached_source_ids


def test_return_value_is_still_the_article_total(fixture_registry, stub_scrape):
    stub_scrape.discovered_per_source = 3
    assert news_service.refresh_all_sources() == 18  # 6 active sources x 3


def test_normalized_article_shape_is_unchanged(fixture_registry, stub_scrape):
    """_normalize_article() gained timing, not fields."""
    source = fixture_registry.get_source('test_telangana_telugu')
    article = news_service._normalize_article(
        {'url': 'https://example-telangana.test/a', 'title': 'T'}, source,
    )

    assert set(article) == {
        'id', 'title', 'content', 'summary', 'source', 'source_id', 'source_url',
        'language', 'country', 'state', 'district', 'location', 'published_at',
        'image_url',
    }


def test_normalize_still_returns_none_for_a_listing_page(fixture_registry, monkeypatch):
    monkeypatch.setattr(
        news_service, 'fetch_article_page',
        lambda url: {'is_listing': True, 'content': 'irrelevant'},
    )
    source = fixture_registry.get_source('test_telangana_telugu')

    assert news_service._normalize_article({'url': 'https://x.test/a', 'title': 'T'}, source) is None
