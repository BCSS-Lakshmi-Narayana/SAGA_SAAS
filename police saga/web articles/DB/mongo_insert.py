"""
Upsert into web_articles_newsarticles, keyed by the article's existing stable
id (scraper/normalize.py::make_article_id — sha256 of the canonical URL), the
same dedup guarantee the rest of this module already relies on. Scoped to
tenant_id so re-running the scraper updates rather than duplicates.

Stored under the field name `article_id`, not `id` — the article dicts coming
out of services/news_service.py use `id` internally, but persisting it as
`article_id` avoids colliding with a common ORM convention for an `id`
alias of `_id`. api/routes/internal.py's read path (the Police Saga
integration surface) reads this same field name.
"""

from typing import Optional

from DB.mongo_connect import get_articles_collection, get_tenant_id


def ensure_indexes(tenant_id: Optional[str] = None):
    """Call once at process startup (background_worker.py) or lazily on first
    use per tenant (the API service) — not per upsert, unlike
    Blura-Engine-master's mongo_insert.py, which calls create_index() on every
    single call (harmless but wasteful)."""
    col = get_articles_collection(tenant_id)
    col.create_index([('tenant_id', 1), ('article_id', 1)], unique=True, background=True)
    col.create_index([('tenant_id', 1), ('published_at', -1)], background=True)


def upsert_article(doc: dict, tenant_id: Optional[str] = None):
    doc = dict(doc)
    if tenant_id:
        doc['tenant_id'] = tenant_id
    elif 'tenant_id' not in doc:
        # get_tenant_id() raises if unset — only called when actually needed,
        # since dict.setdefault() would evaluate it unconditionally.
        doc['tenant_id'] = get_tenant_id()
    doc['article_id'] = doc.pop('id')
    col = get_articles_collection(tenant_id)
    # The write itself is unchanged. The driver's UpdateResult is now returned
    # rather than discarded — it is the only thing that can tell an insert
    # apart from an update, which services/persistence.py counts for the
    # scrape trace. Callers that ignore it (background_worker.py, and this
    # function's own previous contract) are unaffected.
    return col.update_one(
        {'tenant_id': doc['tenant_id'], 'article_id': doc['article_id']},
        {'$set': doc},
        upsert=True,
    )
