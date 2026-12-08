"""
Police-Saga-facing API: MongoDB-backed, tenant-scoped, service-to-service.

Every route here requires:
  - X-API-Key matching this service's own API_KEY (api/security.py) — proves
    the caller is Node (or another trusted internal caller), not a browser.
  - X-Tenant-Id — the tenant to read/write for, exactly as Node's own
    ragController.js already sends it to rag_pipeline. Node derives this
    from its OWN authenticated session (JWT + tenantValidationMiddleware)
    before ever calling here — this service trusts the header because the
    API key proves the header came from Node, not from a browser that could
    set arbitrary headers itself.

Separate from api/routes/{health,sources,articles}.py, which stay exactly as
they were: public, cache-only, un-tenanted, for their existing consumer
(SocEye). Nothing there changed.
"""

import logging
import os
import threading
import time
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Query

from api.schemas import (
    KeywordConfigResponse,
    KeywordCreateRequest,
    KeywordCreatedResponse,
    LanguageCreateRequest,
    LanguageRemovedResponse,
    ScrapeTriggerResponse,
    TenantArticleListResponse,
    TenantArticleOut,
    TenantHealthResponse,
    TenantSourceListResponse,
)
from api.security import require_api_key
from services import keywords_service, tenant_articles_service

router = APIRouter(
    prefix='/internal/web-articles',
    dependencies=[Depends(require_api_key)],
)


# -- Logging -----------------------------------------------------------------

def _configure_logging() -> None:
    """Make this package's log records visible in the Uvicorn console.

    Uvicorn installs handlers on its OWN loggers (uvicorn, uvicorn.error,
    uvicorn.access) and leaves the root logger bare, so an INFO record from
    services.* or DB.* is dropped before it reaches a terminal — which is why
    a scrape could previously run for an hour in complete silence.

    basicConfig() is a no-op when handlers already exist, so this never
    fights a host process (or pytest) that configured logging itself. The
    per-package levels are set regardless: a logger's own level is what gates
    a record, and propagation to the root handlers does not re-check the root
    logger's level, so setting these is what actually makes INFO get through.
    """
    level = getattr(logging, os.getenv('WEB_ARTICLES_LOG_LEVEL', 'INFO').strip().upper(), logging.INFO)
    logging.basicConfig(level=level, format='%(asctime)s %(levelname)s [%(name)s] %(message)s')
    for package in ('api', 'services', 'DB'):
        logging.getLogger(package).setLevel(level)


_configure_logging()
log = logging.getLogger(__name__)


def require_tenant_id(x_tenant_id: str = Header(default='')) -> str:
    if not x_tenant_id:
        raise HTTPException(status_code=400, detail='X-Tenant-Id header is required')
    return x_tenant_id


# ── Scrape lock ──────────────────────────────────────────────────────────────
# Per-tenant, in-memory — this service is documented to run with a single
# worker (see DEPLOYMENT.md's existing single-worker guidance for the same
# reason the cache needs it), so a process-local lock is sufficient. Two
# different tenants may scrape concurrently; the same tenant may not overlap
# itself.
_scraping_lock = threading.Lock()
_scraping_tenants = set()


def _is_scraping(tenant_id: str) -> bool:
    with _scraping_lock:
        return tenant_id in _scraping_tenants


def _run_tenant_scrape(tenant_id: str) -> None:
    """Scrape, then index, then persist — in exactly that order, unchanged.

    Everything added here is a log record or a perf_counter reading. Nothing
    decides what gets scraped, when it is written, or where: the database is
    still resolved solely by DB/mongo_connect.py from the tenant registry,
    and persistence still happens once, at the end, after ensure_indexes().

    The trace is built so that a scrape producing no documents can be
    diagnosed from the console alone — which stage it reached, how long each
    stage took, and, if it died, the full traceback.
    """
    from services import news_service, cache
    from DB.mongo_insert import ensure_indexes
    from DB.mongo_connect import ARTICLES_COLLECTION, describe_target, redacted_mongo_target
    from services.persistence import persist_articles

    started = time.perf_counter()
    # Reported as-is if the target cannot be resolved, so SCRAPE_RESULT is
    # emitted with an honest placeholder rather than a guessed database name.
    db_name = 'unresolved'
    fetched = persisted = failed = 0
    status = 'failed'

    log.info(
        'SCRAPE_START tenant=%s operation=scrape started_at=%s',
        tenant_id, datetime.now(timezone.utc).isoformat(),
    )

    try:
        # Observability only, and deliberately best-effort. This is the same
        # registry resolution ensure_indexes() performs further down, read up
        # front so the trace can name the target database BEFORE the long
        # scrape instead of after it. A failure here is logged and swallowed
        # precisely so it cannot change control flow: the authoritative
        # resolution is still the one inside ensure_indexes(), and it still
        # raises there exactly as it did before.
        try:
            target = describe_target(tenant_id)
            db_name = target['db_name']
            log.info(
                'TENANT_RESOLVE tenant=%s slug=%s db=%s db_mode=%s collection=%s',
                tenant_id, target['slug'] or '-', db_name, target['db_mode'],
                target['collection'],
            )
        except Exception:
            log.exception(
                'TENANT_RESOLVE_FAILED tenant=%s (continuing; ensure_indexes() '
                'remains the authoritative resolution)', tenant_id,
            )

        # -- 1. Scrape. Emits SOURCE_DISCOVERY_* and NORMALIZATION_COMPLETE. --
        fetched = news_service.refresh_all_sources()

        # -- 2. Indexes. Still the first Mongo write of the run. --
        log.info(
            'MONGO_CONNECT tenant=%s cluster=%s db=%s collection=%s',
            tenant_id, redacted_mongo_target(), db_name, ARTICLES_COLLECTION,
        )
        stage_started = time.perf_counter()
        ensure_indexes(tenant_id)
        log.info(
            'INDEXES_READY tenant=%s db=%s collection=%s elapsed_s=%.2f',
            tenant_id, db_name, ARTICLES_COLLECTION, time.perf_counter() - stage_started,
        )

        # -- 3. Persist. --
        # `fetched` above counts what THIS run scraped; the cache can also
        # hold articles a /news/* request warmed earlier, so the count handed
        # to persistence is logged separately rather than assumed equal.
        articles = cache.all_cached_articles()
        log.info(
            'PERSIST_START tenant=%s articles=%d db=%s collection=%s',
            tenant_id, len(articles), db_name, ARTICLES_COLLECTION,
        )
        stage_started = time.perf_counter()
        result = persist_articles(articles, tenant_id=tenant_id)
        persisted = int(result)
        failed = getattr(result, 'failed', 0)
        log.info(
            'PERSIST_COMPLETE tenant=%s db=%s collection=%s attempted=%d '
            'inserted=%d updated=%d failed=%d elapsed_s=%.2f',
            tenant_id, db_name, ARTICLES_COLLECTION,
            getattr(result, 'attempted', len(articles)),
            getattr(result, 'inserted', 0), getattr(result, 'updated', 0),
            failed, time.perf_counter() - stage_started,
        )
        status = 'ok'
    except Exception:
        # log.exception, then re-raise: the traceback is now recorded here
        # instead of only surfacing as Starlette's "Exception in ASGI
        # application", but it is still re-raised so the runtime behaviour of
        # a failed background task is byte-for-byte what it was.
        log.exception(
            'SCRAPE_FAILED tenant=%s db=%s collection=%s',
            tenant_id, db_name, ARTICLES_COLLECTION,
        )
        raise
    finally:
        # In `finally` so the result line is emitted on every path, including
        # a failed one — a scrape that died before persisting reports
        # fetched/persisted/failed as far as it got, and SCRAPE_COMPLETE
        # carries status=failed alongside the traceback logged above.
        # `failed` counts ARTICLES that could not be persisted; a run that
        # aborted outright is reported by status, not by this counter.
        log.info(
            'SCRAPE_RESULT tenant=%s db=%s collection=%s fetched=%d persisted=%d failed=%d',
            tenant_id, db_name, ARTICLES_COLLECTION, fetched, persisted, failed,
        )
        log.info(
            'SCRAPE_COMPLETE tenant=%s status=%s elapsed_s=%.2f',
            tenant_id, status, time.perf_counter() - started,
        )
        with _scraping_lock:
            _scraping_tenants.discard(tenant_id)


# ── Routes ─────────────────────────────────────────────────────────────────

@router.get('/health', response_model=TenantHealthResponse)
def health(tenant_id: str = Depends(require_tenant_id)) -> dict:
    return {
        'status': 'ok',
        'articles': tenant_articles_service.count_articles(tenant_id),
        'scrape_running': _is_scraping(tenant_id),
    }


@router.get('', response_model=TenantArticleListResponse)
def list_articles(
    tenant_id: str = Depends(require_tenant_id),
    search: Optional[str] = Query(None),
    country: Optional[str] = Query(None),
    language: Optional[str] = Query(None),
    state: Optional[str] = Query(None),
    district: Optional[str] = Query(None),
    source: Optional[str] = Query(None),
    keyword: Optional[str] = Query(None),
    page: int = Query(1, ge=1),
    limit: int = Query(20, ge=1, le=50),
) -> dict:
    # The feed defaults to this tenant's configured keywords. Read only when
    # it can actually apply — a search or an explicitly picked keyword
    # overrides it, and looking it up then would be a wasted round trip.
    configured = None
    if not search and not keyword:
        configured = [k['value'] for k in keywords_service.filterable_keywords(tenant_id)]

    result = tenant_articles_service.list_articles(
        tenant_id, search=search, country=country, language=language,
        state=state, district=district, source=source, keyword=keyword,
        keywords=configured, page=page, limit=limit,
    )
    # Lets the UI say WHY the feed is narrowed, instead of looking empty for
    # no visible reason.
    result['keyword_filtered'] = bool(configured)
    result['scrape_running'] = _is_scraping(tenant_id)
    return result


@router.get('/sources', response_model=TenantSourceListResponse)
def list_sources(tenant_id: str = Depends(require_tenant_id)) -> dict:
    return tenant_articles_service.list_sources(tenant_id)


# ── Keyword configuration ───────────────────────────────────────────────────
# Registered above GET /{article_id} for the same reason /sources is: the
# catch-all would otherwise match /keywords and try to load an article with
# that id. RBAC lives in Node (it owns the user session); this service only
# proves the caller IS Node, via the shared API key, and scopes every read and
# write to the X-Tenant-Id it was given.

def _keyword_error(exc: keywords_service.KeywordError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail=exc.message)


@router.get('/keywords', response_model=KeywordConfigResponse)
def get_keywords(tenant_id: str = Depends(require_tenant_id)) -> dict:
    return keywords_service.list_keywords(tenant_id)


@router.post('/keywords', response_model=KeywordCreatedResponse, status_code=201)
def create_keyword(
    payload: KeywordCreateRequest,
    tenant_id: str = Depends(require_tenant_id),
) -> dict:
    try:
        keywords_service.ensure_indexes(tenant_id)
        return keywords_service.add_keyword(tenant_id, payload.language, payload.keyword)
    except keywords_service.KeywordError as exc:
        raise _keyword_error(exc)


@router.delete('/keywords/{keyword_id}', response_model=KeywordCreatedResponse)
def delete_keyword(
    keyword_id: str,
    tenant_id: str = Depends(require_tenant_id),
) -> dict:
    try:
        return keywords_service.remove_keyword(tenant_id, keyword_id)
    except keywords_service.KeywordError as exc:
        raise _keyword_error(exc)


@router.post('/keywords/languages', response_model=KeywordConfigResponse, status_code=201)
def create_language(
    payload: LanguageCreateRequest,
    tenant_id: str = Depends(require_tenant_id),
) -> dict:
    try:
        keywords_service.ensure_indexes(tenant_id)
        keywords_service.add_language(tenant_id, payload.language)
    except keywords_service.KeywordError as exc:
        raise _keyword_error(exc)
    # The whole configuration back, so the client re-renders from one
    # authoritative response instead of splicing in a partial one.
    return keywords_service.list_keywords(tenant_id)


@router.delete('/keywords/languages/{language}', response_model=LanguageRemovedResponse)
def delete_language(
    language: str,
    tenant_id: str = Depends(require_tenant_id),
) -> dict:
    try:
        return keywords_service.remove_language(tenant_id, language)
    except keywords_service.KeywordError as exc:
        raise _keyword_error(exc)


@router.get('/{article_id}', response_model=TenantArticleOut)
def get_article(article_id: str, tenant_id: str = Depends(require_tenant_id)) -> dict:
    article = tenant_articles_service.get_article(tenant_id, article_id)
    if not article:
        raise HTTPException(status_code=404, detail='Article not found')
    return article


@router.post('/scrape', response_model=ScrapeTriggerResponse, status_code=202)
def trigger_scrape(background_tasks: BackgroundTasks, tenant_id: str = Depends(require_tenant_id)) -> dict:
    with _scraping_lock:
        if tenant_id in _scraping_tenants:
            raise HTTPException(status_code=409, detail='A scrape is already running for this tenant')
        _scraping_tenants.add(tenant_id)
    background_tasks.add_task(_run_tenant_scrape, tenant_id)
    return {'message': 'Scrape started'}
