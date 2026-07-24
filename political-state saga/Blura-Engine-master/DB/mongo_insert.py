import os
from datetime import datetime
from DB.mongo_connect import get_news_collection

# Tenant this engine writes for. In the shared multi-tenant DB every article is
# tagged with tenant_id so the app can scope it; set TENANT_ID per engine
# instance. Empty = legacy single-tenant/dev mode (no tenant_id written).
TENANT_ID = os.getenv('TENANT_ID', '').strip()


def upsert_article(article: dict) -> bool:
    """Insert article if not already present FOR THIS TENANT. Returns True if newly inserted."""
    if not article.get('source_url'):
        return False

    col = get_news_collection()
    col.create_index([("published_date", -1)])

    article.setdefault('scraped_at', datetime.utcnow())

    # Tenant isolation: tag the article and scope the dedup key by tenant, so two
    # tenants scraping the same URL each keep their OWN copy instead of the first
    # tenant's insert blocking the second.
    match = {'source_url': article['source_url']}
    if TENANT_ID:
        article['tenant_id'] = TENANT_ID
        match['tenant_id'] = TENANT_ID

    result = col.update_one(
        match,
        {'$setOnInsert': article},
        upsert=True,
    )
    inserted = result.upserted_id is not None
    if inserted:
        print(f"[INSERT] {article.get('source_name', '?')} — {article.get('title', '')[:80]}")
    return inserted
