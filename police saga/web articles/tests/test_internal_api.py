"""
FastAPI route tests for api/routes/internal.py — the Police-Saga-facing,
MongoDB-backed, tenant-scoped API. services.tenant_articles_service and
services.persistence are monkeypatched; no live MongoDB anywhere in this
file, matching the rest of tests/.
"""

from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from api.main import app
from api.routes import internal
from services import tenant_articles_service

client = TestClient(app, raise_server_exceptions=False)

SAMPLE_DOC = {
    'article_id': 'abc123',
    'title': 'Police seize narcotics in Hyderabad',
    'content': 'Full article content.',
    'summary': 'Police seized narcotics in a raid.',
    'source': 'Test Source',
    'source_id': 'test_source',
    'source_url': 'https://example.test/article-1',
    'language': 'Telugu',
    'country': 'India',
    'state': 'Telangana',
    'district': 'Hyderabad',
    'location': 'Hyderabad',
    'published_at': datetime(2026, 9, 9, 8, 30, tzinfo=timezone.utc),
    'image_url': 'https://example.test/image.jpg',
}


@pytest.fixture(autouse=True)
def api_key(monkeypatch):
    monkeypatch.setenv('API_KEY', 'test-shared-secret')
    yield 'test-shared-secret'


@pytest.fixture(autouse=True)
def reset_scrape_lock():
    """internal.py's per-tenant scrape lock is module-level state."""
    internal._scraping_tenants.clear()
    yield
    internal._scraping_tenants.clear()


def auth_headers(key='test-shared-secret', tenant='tenant-a'):
    headers = {}
    if key is not None:
        headers['X-API-Key'] = key
    if tenant is not None:
        headers['X-Tenant-Id'] = tenant
    return headers


# ── Auth boundary ────────────────────────────────────────────────────────────

def test_missing_api_key_is_rejected():
    resp = client.get('/internal/web-articles/health', headers=auth_headers(key=None))
    assert resp.status_code == 401


def test_wrong_api_key_is_rejected():
    resp = client.get('/internal/web-articles/health', headers=auth_headers(key='not-the-real-key'))
    assert resp.status_code == 401


def test_unset_api_key_refuses_rather_than_fails_open(monkeypatch):
    monkeypatch.delenv('API_KEY', raising=False)
    resp = client.get('/internal/web-articles/health', headers=auth_headers())
    assert resp.status_code == 503


def test_missing_tenant_id_is_rejected():
    resp = client.get('/internal/web-articles/health', headers=auth_headers(tenant=None))
    assert resp.status_code == 400


def test_correct_key_and_tenant_reaches_the_route(monkeypatch):
    monkeypatch.setattr(tenant_articles_service, 'count_articles', lambda tenant_id: 3)
    resp = client.get('/internal/web-articles/health', headers=auth_headers())
    assert resp.status_code == 200
    assert resp.json() == {'status': 'ok', 'articles': 3, 'scrape_running': False}


# ── Tenant scoping ───────────────────────────────────────────────────────────

def test_list_articles_forwards_tenant_id_and_filters(monkeypatch):
    seen = {}

    def fake_list(tenant_id, **kwargs):
        seen['tenant_id'] = tenant_id
        seen['kwargs'] = kwargs
        return {'articles': [SAMPLE_DOC], 'pagination': {'page': 1, 'pages': 1, 'total': 1, 'limit': 20}}

    monkeypatch.setattr(tenant_articles_service, 'list_articles', fake_list)

    resp = client.get(
        '/internal/web-articles',
        params={'search': 'drugs', 'country': 'India', 'page': 1, 'limit': 20},
        headers=auth_headers(tenant='tenant-a'),
    )

    assert resp.status_code == 200
    assert seen['tenant_id'] == 'tenant-a'
    assert seen['kwargs']['search'] == 'drugs'
    assert seen['kwargs']['country'] == 'India'
    body = resp.json()
    assert body['pagination']['total'] == 1
    assert body['articles'][0]['article_id'] == 'abc123'


def test_get_article_not_found_returns_404(monkeypatch):
    monkeypatch.setattr(tenant_articles_service, 'get_article', lambda tenant_id, article_id: None)
    resp = client.get('/internal/web-articles/does-not-exist', headers=auth_headers())
    assert resp.status_code == 404


def test_get_article_found_returns_it(monkeypatch):
    monkeypatch.setattr(tenant_articles_service, 'get_article', lambda tenant_id, article_id: SAMPLE_DOC)
    resp = client.get('/internal/web-articles/abc123', headers=auth_headers())
    assert resp.status_code == 200
    assert resp.json()['article_id'] == 'abc123'


def test_sources_route_is_registered_before_the_id_catchall(monkeypatch):
    """/sources must not be swallowed by GET /{article_id}."""
    monkeypatch.setattr(tenant_articles_service, 'list_sources', lambda tenant_id: {
        'sources': [
            {'source_id': 'test_source', 'source': 'Test Source', 'country': 'India',
             'language': 'Telugu', 'state': 'Telangana', 'count': 1},
        ],
        'districts': ['Hyderabad'],
    })
    resp = client.get('/internal/web-articles/sources', headers=auth_headers())
    assert resp.status_code == 200
    body = resp.json()
    assert body['sources'][0]['source_id'] == 'test_source'
    assert body['sources'][0]['state'] == 'Telangana'
    assert body['districts'] == ['Hyderabad']


def test_sources_are_registry_backed_not_article_backed(monkeypatch):
    """The filter dropdowns must be populated BEFORE anything is scraped —
    a tenant with zero articles still gets every active registry source,
    each with count 0."""
    class EmptyCollection:
        def aggregate(self, pipeline):
            return iter([])

        def distinct(self, field, filter_=None):
            return []

    monkeypatch.setattr(tenant_articles_service, 'get_articles_collection',
                        lambda tenant_id=None: EmptyCollection())

    result = tenant_articles_service.list_sources('tenant-with-no-articles')

    assert len(result['sources']) > 100, 'expected the full active registry'
    assert all(s['count'] == 0 for s in result['sources'])
    assert any(s['country'] for s in result['sources']), 'countries must be populated'
    assert any(s['language'] for s in result['sources']), 'languages must be populated'
    assert result['districts'] == []


# ── Scrape trigger + per-tenant lock ────────────────────────────────────────

def test_trigger_scrape_returns_202(monkeypatch):
    monkeypatch.setattr(internal, '_run_tenant_scrape', lambda tenant_id: None)
    resp = client.post('/internal/web-articles/scrape', headers=auth_headers(tenant='tenant-a'))
    assert resp.status_code == 202


def test_trigger_scrape_locks_per_tenant_not_globally(monkeypatch):
    monkeypatch.setattr(internal, '_run_tenant_scrape', lambda tenant_id: None)
    internal._scraping_tenants.add('tenant-a')

    resp_a = client.post('/internal/web-articles/scrape', headers=auth_headers(tenant='tenant-a'))
    resp_b = client.post('/internal/web-articles/scrape', headers=auth_headers(tenant='tenant-b'))

    assert resp_a.status_code == 409
    assert resp_b.status_code == 202
