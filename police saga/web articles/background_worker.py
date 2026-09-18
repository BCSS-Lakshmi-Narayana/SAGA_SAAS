"""
Background scraper + persistence worker for the News API.

The API works standalone without this — each source is discovered and
scraped lazily on the first request that needs it, then served from cache
until it expires (services/cache.py, CACHE_TTL_SECONDS). Running this
alongside the API means requests rarely hit a cold cache, AND — if
.env.web_articles is configured (see .env.web_articles.example) — every
scraped article is upserted into the shared Police Saga MongoDB
(web_articles_newsarticles), which is what the Node backend's
/api/web-articles routes read from. Persistence is skipped (with a warning)
if TENANT_ID/MONGODB_URI aren't configured, so this still runs standalone in
dev exactly as before.

Usage:
    python background_worker.py            # loop forever, refresh every 10 min
    python background_worker.py --once     # single refresh, then exit
"""

import logging
import sys
import time
from datetime import datetime

import schedule

from services.news_service import refresh_all_sources
from services.cache import all_cached_articles

log = logging.getLogger(__name__)

_persistence_enabled = None  # tri-state: None = not checked yet


def _try_enable_persistence() -> bool:
    """Checked once per process, not once per run — a missing TENANT_ID
    should log loudly at startup, not spam a warning every 10 minutes."""
    global _persistence_enabled
    if _persistence_enabled is not None:
        return _persistence_enabled
    try:
        from DB.mongo_connect import get_tenant_id
        from DB.mongo_insert import ensure_indexes
        get_tenant_id()  # raises early if TENANT_ID is unset, before touching Mongo
        ensure_indexes()
        _persistence_enabled = True
        print('[WORKER] MongoDB persistence enabled (web_articles_newsarticles).')
    except Exception as e:
        _persistence_enabled = False
        print(f'[WORKER] MongoDB persistence disabled ({e}). Running cache-only.')
    return _persistence_enabled


def run():
    print(f"[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] Refreshing all active sources...")
    total = refresh_all_sources()
    print(f"[DONE] Cached {total} articles across all active sources.")

    if _try_enable_persistence():
        from services.persistence import persist_articles
        saved = persist_articles(all_cached_articles())
        print(f"[DONE] Persisted {saved} articles to MongoDB.")


if __name__ == '__main__':
    if '--once' in sys.argv:
        run()
    else:
        print("[WORKER] News API background worker started. Refreshing every 10 minutes.")
        run()
        schedule.every(10).minutes.do(run)
        while True:
            schedule.run_pending()
            time.sleep(30)
