"""
DB.mongo_connect's tenant resolution never touches a real MongoDB here —
get_control_plane_db is monkeypatched with a fake `tenants` collection,
keeping this offline like the rest of tests/. This specifically guards the
per-tenant database resolution mirroring
backend/src/config/tenantConnections.js::dbNameFor.
"""

import pytest

from DB import mongo_connect


class FakeTenantsCollection:
    def __init__(self, docs):
        self._docs = docs

    def find_one(self, filter_, projection=None):
        for doc in self._docs:
            if doc.get('id') != filter_.get('id'):
                continue
            if doc.get('status') not in filter_.get('status', {}).get('$in', []):
                continue
            if doc.get('type') != filter_.get('type'):
                continue
            return dict(doc)
        return None


class FakeControlPlaneDb:
    def __init__(self, docs):
        self._collections = {'tenants': FakeTenantsCollection(docs)}

    def __getitem__(self, name):
        return self._collections[name]


@pytest.fixture(autouse=True)
def reset_module_state(monkeypatch):
    """Isolate every test in this file from BOTH kinds of leakage:

    1. mongo_connect caches resolved tenants in _tenant_cache at module scope
       — never let one test's resolution bleed into the next.
    2. DB/mongo_connect.py calls load_dotenv() at import, so a developer's
       local .env.web_articles lands in os.environ. Pin the database-naming
       inputs here so these assertions test the CODE, not whichever tenant
       prefix happens to be configured on this machine.
    """
    monkeypatch.setattr(mongo_connect, '_tenant_cache', {})
    monkeypatch.setenv('TENANT_DB_PREFIX', 'saga_tenant_')
    yield


def test_sanitize_matches_node_character_class():
    # Same characters tenantConnections.js::sanitize strips: / \ . " $ * < > : | ?
    assert mongo_connect._sanitize('a/b\\c.d"e$f*g<h>i:j|k?l') == 'a_b_c_d_e_f_g_h_i_j_k_l'


def test_sanitize_caps_at_63_chars():
    assert len(mongo_connect._sanitize('x' * 100)) == 63


def test_is_per_tenant_defaults_false(monkeypatch):
    monkeypatch.delenv('TENANT_DB_MODE', raising=False)
    assert mongo_connect.is_per_tenant() is False


def test_is_per_tenant_true_when_set(monkeypatch):
    monkeypatch.setenv('TENANT_DB_MODE', 'per-tenant')
    assert mongo_connect.is_per_tenant() is True


def test_resolve_tenant_raises_when_not_found(monkeypatch):
    monkeypatch.setenv('TENANT_ID', 'missing-tenant')
    monkeypatch.setattr(mongo_connect, 'get_control_plane_db', lambda: FakeControlPlaneDb([]))
    with pytest.raises(RuntimeError, match='No active police tenant found'):
        mongo_connect.resolve_tenant()


def test_resolve_tenant_ignores_suspended_tenant(monkeypatch):
    monkeypatch.setenv('TENANT_ID', 't1')
    docs = [{'id': 't1', 'slug': 'tenant-a', 'status': 'suspended', 'type': 'police'}]
    monkeypatch.setattr(mongo_connect, 'get_control_plane_db', lambda: FakeControlPlaneDb(docs))
    with pytest.raises(RuntimeError, match='No active police tenant found'):
        mongo_connect.resolve_tenant()


def test_resolve_db_name_derives_from_slug_when_no_explicit_db_name(monkeypatch):
    monkeypatch.setenv('TENANT_ID', 't1')
    monkeypatch.setenv('TENANT_DB_PREFIX', 'saga_tenant_')
    docs = [{'id': 't1', 'slug': 'tenant-a', 'db_name': '', 'status': 'active', 'type': 'police'}]
    monkeypatch.setattr(mongo_connect, 'get_control_plane_db', lambda: FakeControlPlaneDb(docs))
    assert mongo_connect.resolve_db_name() == 'saga_tenant_tenant-a'


def test_resolve_db_name_prefers_explicit_db_name(monkeypatch):
    monkeypatch.setenv('TENANT_ID', 't1')
    docs = [{'id': 't1', 'slug': 'tenant-a', 'db_name': 'custom_moved_db', 'status': 'active', 'type': 'police'}]
    monkeypatch.setattr(mongo_connect, 'get_control_plane_db', lambda: FakeControlPlaneDb(docs))
    assert mongo_connect.resolve_db_name() == 'custom_moved_db'


def test_resolve_db_name_differs_for_different_tenants(monkeypatch):
    docs = [
        {'id': 't1', 'slug': 'tenant-a', 'db_name': '', 'status': 'active', 'type': 'police'},
        {'id': 't2', 'slug': 'tenant-b', 'db_name': '', 'status': 'active', 'type': 'police'},
    ]
    monkeypatch.setattr(mongo_connect, 'get_control_plane_db', lambda: FakeControlPlaneDb(docs))

    monkeypatch.setenv('TENANT_ID', 't1')
    name_a = mongo_connect.resolve_db_name()

    monkeypatch.setenv('TENANT_ID', 't2')
    name_b = mongo_connect.resolve_db_name()

    assert name_a != name_b
    assert name_a == 'saga_tenant_tenant-a'
    assert name_b == 'saga_tenant_tenant-b'


def test_resolve_db_name_explicit_tenant_id_does_not_use_env(monkeypatch):
    """The API service (api/routes/internal.py) passes tenant_id explicitly
    per request — it must never fall back to a process-wide TENANT_ID."""
    monkeypatch.delenv('TENANT_ID', raising=False)
    docs = [
        {'id': 't1', 'slug': 'tenant-a', 'db_name': '', 'status': 'active', 'type': 'police'},
        {'id': 't2', 'slug': 'tenant-b', 'db_name': '', 'status': 'active', 'type': 'police'},
    ]
    monkeypatch.setattr(mongo_connect, 'get_control_plane_db', lambda: FakeControlPlaneDb(docs))

    assert mongo_connect.resolve_db_name('t1') == 'saga_tenant_tenant-a'
    assert mongo_connect.resolve_db_name('t2') == 'saga_tenant_tenant-b'


def test_resolve_tenant_caches_multiple_tenants_independently(monkeypatch):
    """A long-lived multi-tenant process (the API service) must keep more
    than one tenant warm at once — this was a single-slot cache before
    per-request tenant resolution existed."""
    calls = []

    class CountingTenantsCollection(FakeTenantsCollection):
        def find_one(self, filter_, projection=None):
            calls.append(filter_.get('id'))
            return super().find_one(filter_, projection)

    class CountingControlPlaneDb(FakeControlPlaneDb):
        def __init__(self, docs):
            self._collections = {'tenants': CountingTenantsCollection(docs)}

    docs = [
        {'id': 't1', 'slug': 'tenant-a', 'db_name': '', 'status': 'active', 'type': 'police'},
        {'id': 't2', 'slug': 'tenant-b', 'db_name': '', 'status': 'active', 'type': 'police'},
    ]
    monkeypatch.setattr(mongo_connect, 'get_control_plane_db', lambda: CountingControlPlaneDb(docs))

    mongo_connect.resolve_tenant('t1')
    mongo_connect.resolve_tenant('t2')
    mongo_connect.resolve_tenant('t1')  # warm — must not re-query

    assert calls == ['t1', 't2']


def test_get_db_shared_mode_never_calls_resolve_tenant(monkeypatch):
    monkeypatch.delenv('TENANT_DB_MODE', raising=False)
    monkeypatch.setenv('DB_NAME', 'control_plane_db')

    def _boom():
        raise AssertionError('resolve_tenant() must not be called in shared mode')
    monkeypatch.setattr(mongo_connect, 'resolve_tenant', _boom)
    monkeypatch.setattr(mongo_connect, 'get_control_plane_db', lambda: 'CONTROL_PLANE_DB_SENTINEL')

    assert mongo_connect.get_db() == 'CONTROL_PLANE_DB_SENTINEL'


# ── Observability helpers ───────────────────────────────────────────────────

def test_redacted_mongo_target_drops_username_and_password(monkeypatch):
    monkeypatch.setenv(
        'MONGODB_URI',
        'mongodb+srv://db_user:p%40ss-w0rd@sagamulti.gqytdw0.mongodb.net/?appName=sagamulti',
    )

    target = mongo_connect.redacted_mongo_target()

    assert target == 'mongodb+srv://sagamulti.gqytdw0.mongodb.net'
    assert 'p%40ss-w0rd' not in target
    assert 'db_user' not in target


def test_redacted_mongo_target_handles_a_password_containing_an_at_sign(monkeypatch):
    monkeypatch.setenv('MONGODB_URI', 'mongodb://user:pa@ss@host.example:27017/db')
    assert mongo_connect.redacted_mongo_target() == 'mongodb://host.example:27017'


def test_redacted_mongo_target_handles_a_uri_without_credentials(monkeypatch):
    monkeypatch.setenv('MONGODB_URI', 'mongodb://localhost:27017')
    assert mongo_connect.redacted_mongo_target() == 'mongodb://localhost:27017'


def test_redacted_mongo_target_reports_unset_rather_than_guessing(monkeypatch):
    monkeypatch.delenv('MONGODB_URI', raising=False)
    assert mongo_connect.redacted_mongo_target() == 'unset'


def test_describe_target_shared_mode_never_calls_resolve_tenant(monkeypatch):
    """Same contract as get_db(): asking for a trace must not add a registry
    round trip the real write path would not have made."""
    monkeypatch.delenv('TENANT_DB_MODE', raising=False)
    monkeypatch.setenv('DB_NAME', 'control_plane_db')

    def _boom(tenant_id=None):
        raise AssertionError('resolve_tenant() must not be called in shared mode')

    monkeypatch.setattr(mongo_connect, 'resolve_tenant', _boom)

    target = mongo_connect.describe_target('t1')

    assert target['db_mode'] == 'shared'
    assert target['db_name'] == 'control_plane_db'
    assert target['collection'] == 'web_articles_newsarticles'


def test_describe_target_per_tenant_mode_uses_the_registry(monkeypatch):
    monkeypatch.setenv('TENANT_DB_MODE', 'per-tenant')
    monkeypatch.setenv('TENANT_DB_PREFIX', 'police_tenant_')
    docs = [{'id': 't1', 'slug': 'tenant-a', 'db_name': '', 'status': 'active', 'type': 'police'}]
    monkeypatch.setattr(mongo_connect, 'get_control_plane_db', lambda: FakeControlPlaneDb(docs))

    target = mongo_connect.describe_target('t1')

    assert target['db_mode'] == 'per-tenant'
    assert target['slug'] == 'tenant-a'
    assert target['db_name'] == 'police_tenant_tenant-a'
    assert target['collection'] == 'web_articles_newsarticles'


def test_describe_target_raises_for_an_unknown_tenant(monkeypatch):
    """It must not fall back to DB_NAME — a trace that names the control
    plane for an unresolvable tenant would be actively misleading."""
    monkeypatch.setenv('TENANT_DB_MODE', 'per-tenant')
    monkeypatch.setattr(mongo_connect, 'get_control_plane_db', lambda: FakeControlPlaneDb([]))

    with pytest.raises(RuntimeError, match='No active police tenant found'):
        mongo_connect.describe_target('nope')


def test_articles_collection_constant_matches_the_collection_used(monkeypatch):
    monkeypatch.delenv('TENANT_DB_MODE', raising=False)
    captured = {}

    class FakeDb:
        def __getitem__(self, name):
            captured['name'] = name
            return 'COLLECTION'

    monkeypatch.setattr(mongo_connect, 'get_db', lambda tenant_id=None: FakeDb())

    assert mongo_connect.get_articles_collection('t1') == 'COLLECTION'
    assert captured['name'] == 'web_articles_newsarticles'
    assert mongo_connect.ARTICLES_COLLECTION == 'web_articles_newsarticles'
