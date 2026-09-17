"""
The /internal/web-articles/keywords routes, through the real FastAPI app.

Same shape as tests/test_internal_api.py: the TestClient exercises routing,
auth, the tenant header and status codes, while the storage underneath is
tests/fake_mongo.py so nothing touches a live MongoDB.
"""

import pytest
from fastapi.testclient import TestClient

from api.main import app
from services import keywords_service as ks
from tests.fake_mongo import DuplicateKeyError, FakeTenantCollections

client = TestClient(app, raise_server_exceptions=False)

TENANT_A = 'tenant-a-uuid'
TENANT_B = 'tenant-b-uuid'


@pytest.fixture(autouse=True)
def api_key(monkeypatch):
    monkeypatch.setenv('API_KEY', 'test-shared-secret')


@pytest.fixture(autouse=True)
def collections(monkeypatch):
    fake = FakeTenantCollections()
    monkeypatch.setattr(ks, 'get_keywords_collection', fake)
    monkeypatch.setattr(ks, 'DuplicateKeyError', DuplicateKeyError)
    return fake


def headers(tenant=TENANT_A, key='test-shared-secret'):
    out = {}
    if key is not None:
        out['X-API-Key'] = key
    if tenant is not None:
        out['X-Tenant-Id'] = tenant
    return out


def add(tenant, language, keyword):
    return client.post('/internal/web-articles/keywords',
                       json={'language': language, 'keyword': keyword},
                       headers=headers(tenant))


def get(tenant):
    return client.get('/internal/web-articles/keywords', headers=headers(tenant))


def values(tenant, language=None):
    body = get(tenant).json()
    out = []
    for section in body['languages']:
        if language and section['language'] != language:
            continue
        out.extend(k['value'] for k in section['keywords'])
    return out


# ── Routing and auth ─────────────────────────────────────────────────────────

def test_keywords_route_is_not_swallowed_by_the_article_catchall():
    """GET /{article_id} is registered after /keywords — if that ever flipped,
    this would try to load an article called 'keywords'."""
    resp = get(TENANT_A)
    assert resp.status_code == 200
    assert resp.json() == {'languages': [], 'total_keywords': 0}


def test_keywords_require_the_service_api_key():
    resp = client.get('/internal/web-articles/keywords', headers=headers(key=None))
    assert resp.status_code == 401


def test_keywords_require_a_tenant_header():
    resp = client.get('/internal/web-articles/keywords', headers=headers(tenant=None))
    assert resp.status_code == 400


def test_language_routes_are_not_read_as_a_keyword_id():
    """DELETE /keywords/languages/English must hit the language handler, not
    the /keywords/{id} one."""
    add(TENANT_A, 'English', 'BRICS')
    resp = client.delete('/internal/web-articles/keywords/languages/English',
                         headers=headers(TENANT_A))
    assert resp.status_code == 200
    assert resp.json() == {'language': 'English', 'removed_keywords': 1}


# ── CRUD ─────────────────────────────────────────────────────────────────────

def test_get_returns_an_empty_configuration_for_a_new_tenant():
    body = get(TENANT_A).json()
    assert body['languages'] == []
    assert body['total_keywords'] == 0


def test_post_keyword_returns_201_and_persists():
    resp = add(TENANT_A, 'English', 'BRICS')
    assert resp.status_code == 201
    assert resp.json()['value'] == 'BRICS'
    assert resp.json()['language'] == 'English'
    assert values(TENANT_A) == ['BRICS']


def test_get_returns_sections_with_counts():
    add(TENANT_A, 'English', 'BRICS')
    add(TENANT_A, 'English', 'Telangana')
    add(TENANT_A, 'Telugu', 'తెలంగాణ')

    body = get(TENANT_A).json()

    sections = {s['language']: s for s in body['languages']}
    assert sections['English']['count'] == 2
    assert sections['Telugu']['count'] == 1
    assert body['total_keywords'] == 3
    assert sections['English']['enabled'] is True


def test_post_language_returns_the_whole_configuration():
    resp = client.post('/internal/web-articles/keywords/languages',
                       json={'language': 'Hindi'}, headers=headers(TENANT_A))
    assert resp.status_code == 201
    body = resp.json()
    assert [s['language'] for s in body['languages']] == ['Hindi']
    assert body['languages'][0]['count'] == 0


def test_delete_keyword_removes_it():
    created = add(TENANT_A, 'English', 'BRICS').json()
    add(TENANT_A, 'English', 'Modi')

    resp = client.delete(f"/internal/web-articles/keywords/{created['id']}",
                         headers=headers(TENANT_A))

    assert resp.status_code == 200
    assert resp.json()['value'] == 'BRICS'
    assert values(TENANT_A) == ['Modi']


def test_delete_language_removes_only_that_section():
    add(TENANT_A, 'English', 'BRICS')
    add(TENANT_A, 'Telugu', 'తెలంగాణ')

    resp = client.delete('/internal/web-articles/keywords/languages/Telugu',
                         headers=headers(TENANT_A))

    assert resp.status_code == 200
    assert values(TENANT_A) == ['BRICS']


def test_delete_language_handles_a_unicode_language_name():
    add(TENANT_A, 'తెలుగు', 'తెలంగాణ')
    resp = client.delete('/internal/web-articles/keywords/languages/%E0%B0%A4%E0%B1%86%E0%B0%B2%E0%B1%81%E0%B0%97%E0%B1%81',
                         headers=headers(TENANT_A))
    assert resp.status_code == 200
    assert values(TENANT_A) == []


# ── Validation surfaces as proper HTTP errors ────────────────────────────────

def test_empty_keyword_is_400():
    resp = add(TENANT_A, 'English', '   ')
    assert resp.status_code == 400
    assert 'Keyword is required' in resp.json()['detail']


def test_empty_language_is_400():
    resp = client.post('/internal/web-articles/keywords/languages',
                       json={'language': '  '}, headers=headers(TENANT_A))
    assert resp.status_code == 400


def test_duplicate_keyword_is_409():
    add(TENANT_A, 'English', 'BRICS')
    resp = add(TENANT_A, 'English', 'BRICS')
    assert resp.status_code == 409
    assert 'already exists' in resp.json()['detail']


def test_duplicate_language_is_409():
    client.post('/internal/web-articles/keywords/languages',
                json={'language': 'English'}, headers=headers(TENANT_A))
    resp = client.post('/internal/web-articles/keywords/languages',
                       json={'language': 'english'}, headers=headers(TENANT_A))
    assert resp.status_code == 409


def test_unknown_keyword_id_is_404():
    resp = client.delete('/internal/web-articles/keywords/deadbeefdeadbeef',
                         headers=headers(TENANT_A))
    assert resp.status_code == 404


def test_unknown_language_is_404():
    resp = client.delete('/internal/web-articles/keywords/languages/Klingon',
                         headers=headers(TENANT_A))
    assert resp.status_code == 404


def test_overlong_keyword_is_400():
    resp = add(TENANT_A, 'English', 'x' * (ks.MAX_KEYWORD_LENGTH + 1))
    assert resp.status_code == 400


def test_malformed_body_is_422():
    """Pydantic rejects a missing field before the service is reached."""
    resp = client.post('/internal/web-articles/keywords',
                       json={'language': 'English'}, headers=headers(TENANT_A))
    assert resp.status_code == 422


# ── Unicode ──────────────────────────────────────────────────────────────────

def test_unicode_keywords_survive_the_round_trip():
    for value in ('తెలంగాణ', 'కాంగ్రెస్', 'ఎన్నికలు', 'ప్రభుత్వం'):
        assert add(TENANT_A, 'Telugu', value).status_code == 201
    assert values(TENANT_A, 'Telugu') == ['తెలంగాణ', 'కాంగ్రెస్', 'ఎన్నికలు', 'ప్రభుత్వం']


def test_hindi_keywords_survive_the_round_trip():
    add(TENANT_A, 'Hindi', 'कांग्रेस')
    assert values(TENANT_A, 'Hindi') == ['कांग्रेस']


def test_deleting_a_unicode_keyword_by_id():
    created = add(TENANT_A, 'Telugu', 'తెలంగాణ').json()
    resp = client.delete(f"/internal/web-articles/keywords/{created['id']}",
                         headers=headers(TENANT_A))
    assert resp.status_code == 200
    assert values(TENANT_A) == []


# ── Tenant isolation over the wire ───────────────────────────────────────────

class TestTenantIsolationOverHttp:
    @pytest.fixture(autouse=True)
    def seeded(self):
        add(TENANT_A, 'English', 'BRICS')
        add(TENANT_A, 'Telugu', 'తెలంగాణ')
        add(TENANT_B, 'English', 'Elections')

    def test_each_tenant_header_gets_only_its_own_configuration(self):
        assert sorted(values(TENANT_A)) == sorted(['BRICS', 'తెలంగాణ'])
        assert values(TENANT_B) == ['Elections']

    def test_tenant_b_cannot_delete_tenant_as_keyword_by_id(self):
        a_id = ks.keyword_id('English', 'BRICS')
        resp = client.delete(f'/internal/web-articles/keywords/{a_id}',
                             headers=headers(TENANT_B))
        assert resp.status_code == 404
        assert 'BRICS' in values(TENANT_A)

    def test_tenant_b_cannot_delete_tenant_as_language(self):
        resp = client.delete('/internal/web-articles/keywords/languages/Telugu',
                             headers=headers(TENANT_B))
        assert resp.status_code == 404
        assert values(TENANT_A, 'Telugu') == ['తెలంగాణ']

    def test_switching_the_tenant_header_switches_the_data(self):
        """The header is the ONLY thing that selects a tenant — no database
        name or connection detail is accepted from the caller."""
        assert 'BRICS' in values(TENANT_A)
        assert 'BRICS' not in values(TENANT_B)
