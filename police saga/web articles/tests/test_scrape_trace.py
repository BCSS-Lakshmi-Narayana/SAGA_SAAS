"""
Observability guards for the scrape lifecycle trace in api/routes/internal.py.

Every collaborator _run_tenant_scrape() reaches for is monkeypatched, so this
file stays fully offline like the rest of tests/ — no MongoDB, no network, no
real scrape. What is under test is the trace itself: that each stage is
announced, that the one machine-readable line (SCRAPE_RESULT) has the exact
agreed shape, that a failure is recorded with its traceback instead of
vanishing, and that neither credentials nor article bodies ever reach a log
record.
"""

import logging
import re

import pytest

from api.routes import internal

SCRAPE_RESULT_RE = re.compile(
    r'SCRAPE_RESULT tenant=(?P<tenant>\S+) db=(?P<db>\S+) '
    r'collection=(?P<collection>\S+) fetched=(?P<fetched>\d+) '
    r'persisted=(?P<persisted>\d+) failed=(?P<failed>\d+)'
)

# A body deliberately unlike anything else in the trace, so finding it in the
# log output can only mean an article's content was emitted.
ARTICLE_BODY = 'BODYSENTINEL-the-full-text-of-the-article-that-must-never-be-logged'

SAMPLE_ARTICLE = {
    'id': 'article-1',
    'title': 'TITLESENTINEL headline',
    'content': ARTICLE_BODY,
    'summary': 'SUMMARYSENTINEL summary text',
    'source_id': 'test_source',
    'source_url': 'https://example.test/story',
}


@pytest.fixture
def trace(monkeypatch, caplog):
    """Wire _run_tenant_scrape() to fakes and capture its log output.

    Returns a recorder whose `calls` list preserves the order the pipeline
    stages ran in, which is what the ordering test asserts against.
    """
    from services import cache, news_service, persistence
    from DB import mongo_connect, mongo_insert

    class Recorder:
        def __init__(self):
            self.calls = []
            self.persist_tenant_ids = []
            self.describe_tenant_ids = []
            self.fetched = 2
            self.articles = [dict(SAMPLE_ARTICLE), dict(SAMPLE_ARTICLE, id='article-2')]
            self.persist_result = None
            self.refresh_error = None
            self.describe_error = None

    rec = Recorder()

    def fake_refresh():
        rec.calls.append('refresh_all_sources')
        if rec.refresh_error:
            raise rec.refresh_error
        return rec.fetched

    def fake_ensure_indexes(tenant_id=None):
        rec.calls.append('ensure_indexes')

    def fake_persist(articles, tenant_id=None, **kwargs):
        rec.calls.append('persist_articles')
        rec.persist_tenant_ids.append(tenant_id)
        if rec.persist_result is not None:
            return rec.persist_result
        return persistence.PersistenceStats(
            len(articles), attempted=len(articles), inserted=len(articles),
            updated=0, failed=0,
        )

    def fake_describe(tenant_id=None):
        rec.describe_tenant_ids.append(tenant_id)
        if rec.describe_error:
            raise rec.describe_error
        return {
            'tenant_id': tenant_id,
            'slug': f'slug-of-{tenant_id}',
            'db_mode': 'per-tenant',
            'db_name': f'police_tenant_{tenant_id}',
            'collection': mongo_connect.ARTICLES_COLLECTION,
        }

    monkeypatch.setattr(news_service, 'refresh_all_sources', fake_refresh)
    monkeypatch.setattr(mongo_insert, 'ensure_indexes', fake_ensure_indexes)
    monkeypatch.setattr(persistence, 'persist_articles', fake_persist)
    monkeypatch.setattr(mongo_connect, 'describe_target', fake_describe)
    monkeypatch.setattr(cache, 'all_cached_articles', lambda: rec.articles)

    caplog.set_level(logging.INFO)
    internal._scraping_tenants.clear()
    yield rec
    internal._scraping_tenants.clear()


def stage_lines(caplog, stage):
    return [m for m in caplog.messages if m.startswith(stage + ' ')]


# ── The lifecycle trace ──────────────────────────────────────────────────────

def test_every_lifecycle_stage_is_logged(trace, caplog):
    internal._run_tenant_scrape('tenant-a')

    for stage in (
        'SCRAPE_START', 'TENANT_RESOLVE', 'MONGO_CONNECT', 'INDEXES_READY',
        'PERSIST_START', 'PERSIST_COMPLETE', 'SCRAPE_RESULT', 'SCRAPE_COMPLETE',
    ):
        assert stage_lines(caplog, stage), f'{stage} was not logged'


def test_successful_scrape_emits_scrape_result(trace, caplog):
    internal._run_tenant_scrape('tenant-a')
    assert SCRAPE_RESULT_RE.search(caplog.text)


def test_scrape_result_has_the_exact_agreed_fields(trace, caplog):
    trace.fetched = 7
    internal._run_tenant_scrape('tenant-a')

    match = SCRAPE_RESULT_RE.search(caplog.text)
    assert match, 'SCRAPE_RESULT is missing or does not match the agreed format'
    assert match.group('tenant') == 'tenant-a'
    assert match.group('db') == 'police_tenant_tenant-a'
    assert match.group('collection') == 'web_articles_newsarticles'
    assert match.group('fetched') == '7'
    assert match.group('persisted') == '2'
    assert match.group('failed') == '0'


def test_scrape_result_counts_persistence_failures(trace, caplog):
    from services import persistence

    trace.persist_result = persistence.PersistenceStats(
        1, attempted=3, inserted=1, updated=0, failed=2,
    )
    internal._run_tenant_scrape('tenant-a')

    match = SCRAPE_RESULT_RE.search(caplog.text)
    assert match.group('persisted') == '1'
    assert match.group('failed') == '2'


def test_collection_name_is_web_articles_newsarticles(trace, caplog):
    internal._run_tenant_scrape('tenant-a')

    # Not just in SCRAPE_RESULT — every stage that names a target must agree.
    for stage in ('TENANT_RESOLVE', 'MONGO_CONNECT', 'INDEXES_READY',
                  'PERSIST_START', 'PERSIST_COMPLETE', 'SCRAPE_RESULT'):
        line = stage_lines(caplog, stage)[0]
        assert 'collection=web_articles_newsarticles' in line, line


def test_resolved_tenant_database_name_appears_in_the_trace(trace, caplog):
    internal._run_tenant_scrape('tenant-b')

    resolve = stage_lines(caplog, 'TENANT_RESOLVE')[0]
    assert 'db=police_tenant_tenant-b' in resolve
    assert 'db_mode=per-tenant' in resolve
    assert 'slug=slug-of-tenant-b' in resolve


def test_scrape_complete_reports_status_and_elapsed(trace, caplog):
    internal._run_tenant_scrape('tenant-a')

    line = stage_lines(caplog, 'SCRAPE_COMPLETE')[0]
    assert 'status=ok' in line
    assert re.search(r'elapsed_s=\d+\.\d+', line)


# ── Order of operations is unchanged ─────────────────────────────────────────

def test_ensure_indexes_runs_before_persist_articles(trace):
    internal._run_tenant_scrape('tenant-a')
    assert trace.calls == ['refresh_all_sources', 'ensure_indexes', 'persist_articles']


def test_persistence_is_not_incremental(trace):
    """One persist call at the end of the run, not one per source or batch."""
    internal._run_tenant_scrape('tenant-a')
    assert trace.calls.count('persist_articles') == 1


# ── Tenant isolation ─────────────────────────────────────────────────────────

def test_the_requested_tenant_is_the_only_one_used(trace):
    internal._run_tenant_scrape('tenant-a')

    assert trace.describe_tenant_ids == ['tenant-a']
    assert trace.persist_tenant_ids == ['tenant-a']


def test_tracing_does_not_resolve_a_database_any_other_way(trace, caplog):
    """The trace must report whatever the tenant architecture resolved, and
    have no fallback of its own — if resolution fails, it says so rather than
    inventing a database name."""
    trace.describe_error = RuntimeError('No active police tenant found for id=...')
    internal._run_tenant_scrape('tenant-a')

    assert stage_lines(caplog, 'TENANT_RESOLVE') == []
    assert 'TENANT_RESOLVE_FAILED' in caplog.text
    assert SCRAPE_RESULT_RE.search(caplog.text).group('db') == 'unresolved'


def test_failed_tenant_resolution_does_not_abort_the_scrape(trace):
    """It is ensure_indexes() that is authoritative, not the trace — a
    best-effort lookup for logging must not change control flow."""
    trace.describe_error = RuntimeError('registry unreachable')
    internal._run_tenant_scrape('tenant-a')

    assert trace.calls == ['refresh_all_sources', 'ensure_indexes', 'persist_articles']


# ── Exceptions ───────────────────────────────────────────────────────────────

def test_scrape_exception_logs_a_full_traceback(trace, caplog):
    trace.refresh_error = RuntimeError('scrape blew up')

    with pytest.raises(RuntimeError, match='scrape blew up'):
        internal._run_tenant_scrape('tenant-a')

    failures = [r for r in caplog.records if r.message.startswith('SCRAPE_FAILED')]
    assert failures, 'SCRAPE_FAILED was not logged'
    assert failures[0].exc_info is not None, 'exception was logged without its traceback'
    assert 'Traceback (most recent call last)' in caplog.text
    assert 'RuntimeError: scrape blew up' in caplog.text


def test_scrape_exception_still_emits_scrape_result(trace, caplog):
    trace.refresh_error = RuntimeError('scrape blew up')

    with pytest.raises(RuntimeError):
        internal._run_tenant_scrape('tenant-a')

    assert SCRAPE_RESULT_RE.search(caplog.text)
    assert 'status=failed' in stage_lines(caplog, 'SCRAPE_COMPLETE')[0]


def test_scraping_tenants_is_cleared_when_an_exception_occurs(trace):
    trace.refresh_error = RuntimeError('scrape blew up')
    internal._scraping_tenants.add('tenant-a')

    with pytest.raises(RuntimeError):
        internal._run_tenant_scrape('tenant-a')

    assert 'tenant-a' not in internal._scraping_tenants


def test_scraping_tenants_is_cleared_on_success(trace):
    internal._scraping_tenants.add('tenant-a')
    internal._run_tenant_scrape('tenant-a')
    assert 'tenant-a' not in internal._scraping_tenants


def test_one_tenants_failure_does_not_unlock_another(trace):
    trace.refresh_error = RuntimeError('boom')
    internal._scraping_tenants.add('tenant-b')

    with pytest.raises(RuntimeError):
        internal._run_tenant_scrape('tenant-a')

    assert 'tenant-b' in internal._scraping_tenants


# ── Nothing sensitive reaches a log record ───────────────────────────────────

def test_mongodb_credentials_are_never_logged(trace, caplog, monkeypatch):
    monkeypatch.setenv(
        'MONGODB_URI',
        'mongodb+srv://db_user_name:sup3r-s3cret-pw@cluster.example.mongodb.net/?appName=saga',
    )
    internal._run_tenant_scrape('tenant-a')

    assert 'sup3r-s3cret-pw' not in caplog.text
    assert 'db_user_name' not in caplog.text
    assert '@' not in stage_lines(caplog, 'MONGO_CONNECT')[0]
    # The host is still identifiable — redaction must not make the line useless.
    assert 'cluster.example.mongodb.net' in stage_lines(caplog, 'MONGO_CONNECT')[0]


def test_api_key_is_never_logged(trace, caplog, monkeypatch):
    monkeypatch.setenv('API_KEY', 'shared-secret-value-abc123')
    internal._run_tenant_scrape('tenant-a')
    assert 'shared-secret-value-abc123' not in caplog.text


def test_article_bodies_are_never_logged(trace, caplog):
    internal._run_tenant_scrape('tenant-a')

    assert ARTICLE_BODY not in caplog.text
    assert 'TITLESENTINEL' not in caplog.text
    assert 'SUMMARYSENTINEL' not in caplog.text


def test_article_bodies_are_not_logged_when_persistence_fails(caplog, monkeypatch):
    """The failure path is the one most likely to reach for the document."""
    from services import persistence

    def boom(doc, tenant_id=None):
        raise RuntimeError('mongo rejected the write')

    monkeypatch.setattr(persistence, 'upsert_article', boom)
    caplog.set_level(logging.INFO)

    result = persistence.persist_articles([dict(SAMPLE_ARTICLE)], tenant_id='tenant-a')

    assert result.failed == 1
    assert ARTICLE_BODY not in caplog.text
    assert 'TITLESENTINEL' not in caplog.text
    assert 'SUMMARYSENTINEL' not in caplog.text
    # Enough to identify the article, and no more.
    assert 'article_id=article-1' in caplog.text
    assert 'source_id=test_source' in caplog.text
