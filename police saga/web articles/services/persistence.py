"""
Bridges the in-memory scraping pipeline (services/news_service.py,
services/cache.py) to MongoDB. This is the only module in the package that
imports DB.* — news_service.py, api/, scraper/, and processing/ stay exactly
as they were (cache-only, zero Mongo dependency, still covered by the
existing offline test suite). Only background_worker.py and
api/routes/internal.py's scrape trigger call this.

Persistence semantics are unchanged: one upsert per article, one bad
document never aborts the rest. What is new is that the outcome of each
upsert is counted and a failure is logged with its traceback, so a scrape
that writes nothing can be told apart from one that was never asked to write
anything.
"""

import logging
import os
import time
from typing import Dict, List, Optional

from DB.mongo_insert import upsert_article

log = logging.getLogger(__name__)

# One progress line per this many articles. Large enough that a normal batch
# logs nothing at all — the requirement is periodic progress on a long run,
# not a line per article.
_PROGRESS_EVERY = int(os.getenv('PERSIST_PROGRESS_EVERY', '250'))


class PersistenceStats(int):
    """The number of articles successfully persisted.

    An int, because that is exactly what persist_articles() has always
    returned and what background_worker.py prints — `saved == 2`,
    `f'{saved}'` and arithmetic all behave identically. The per-outcome
    breakdown rides along as attributes so the scrape trace can report
    attempted/inserted/updated/failed without changing a return type any
    existing caller depends on.
    """

    attempted = 0
    inserted = 0
    updated = 0
    failed = 0

    def __new__(cls, persisted: int, attempted: int = 0, inserted: int = 0,
                updated: int = 0, failed: int = 0) -> 'PersistenceStats':
        stats = super().__new__(cls, persisted)
        stats.attempted = attempted
        stats.inserted = inserted
        stats.updated = updated
        stats.failed = failed
        return stats


def _outcome(result) -> str:
    """'inserted' only when the driver says a new document was created.

    Anything else counts as 'updated': an upsert that matched an existing
    article, and also the case where there is no driver result to read at all
    (a fake collection in tests, or an older upsert_article that returned
    None). Guessing 'inserted' in the unknown case would overstate new
    articles, which is the number someone is most likely to act on.
    """
    return 'inserted' if getattr(result, 'upserted_id', None) is not None else 'updated'


def persist_articles(articles: List[Dict], tenant_id: Optional[str] = None,
                     progress_every: int = _PROGRESS_EVERY) -> PersistenceStats:
    """Upsert each article; one bad document never aborts the rest — the same
    resilience style services/news_service.py already uses per-source.

    tenant_id=None (background_worker.py) stamps the env-configured
    TENANT_ID; an explicit tenant_id (api/routes/internal.py's scrape
    trigger) stamps that tenant instead.
    """
    attempted = len(articles)
    inserted = updated = failed = 0
    started = time.perf_counter()

    for index, article in enumerate(articles, start=1):
        try:
            result = upsert_article(article, tenant_id=tenant_id)
        except Exception:
            failed += 1
            # Identifying context only. Never the title, summary or body: a
            # log line is not a copy of the article, and an article that
            # failed to persist is exactly the one most likely to be pasted
            # into a ticket.
            log.warning(
                'PERSIST_FAILED tenant=%s article_id=%s source_id=%s',
                tenant_id, article.get('id'), article.get('source_id'),
                exc_info=True,
            )
            continue

        if _outcome(result) == 'inserted':
            inserted += 1
        else:
            updated += 1

        if progress_every > 0 and index % progress_every == 0:
            log.info(
                'PERSIST_PROGRESS tenant=%s processed=%d of=%d inserted=%d '
                'updated=%d failed=%d elapsed_s=%.2f',
                tenant_id, index, attempted, inserted, updated, failed,
                time.perf_counter() - started,
            )

    return PersistenceStats(
        inserted + updated,
        attempted=attempted,
        inserted=inserted,
        updated=updated,
        failed=failed,
    )
