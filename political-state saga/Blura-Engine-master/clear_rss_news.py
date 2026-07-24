"""
Admin one-off: wipe the RSS news cache (newsarticles) before a fresh scrape.

Tenant-scoped for the shared multi-tenant DB:
  - Set TENANT_ID=<tenant> to clear ONLY that tenant's articles.
  - To wipe articles for EVERY tenant (dangerous), set ALL_TENANTS=1 explicitly —
    otherwise the script refuses to run.

Usage: TENANT_ID=<tenant> python clear_rss_news.py
"""
import os
import sys
from DB.mongo_connect import get_news_collection

TENANT_ID = os.getenv('TENANT_ID', '').strip()

query = {}
if TENANT_ID:
    query['tenant_id'] = TENANT_ID
elif os.getenv('ALL_TENANTS', '').strip() != '1':
    print("[ABORT] TENANT_ID is not set. Refusing to delete articles across ALL "
          "tenants. Set TENANT_ID=<tenant> to scope it, or ALL_TENANTS=1 to force.")
    sys.exit(1)

col = get_news_collection()
result = col.delete_many(query)
scope = f"tenant {TENANT_ID}" if TENANT_ID else "ALL tenants"
print(f"[DONE] Deleted {result.deleted_count} articles ({scope}).")
