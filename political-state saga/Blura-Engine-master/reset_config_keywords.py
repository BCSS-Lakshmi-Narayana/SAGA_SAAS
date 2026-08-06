"""
Admin one-off: delete auto-seeded (source='config') RSS keywords.

Tenant-scoped for the shared multi-tenant DB:
  - Set TENANT_ID=<tenant> to clear ONLY that tenant's config keywords.
  - To clear config keywords for EVERY tenant (dangerous), set ALL_TENANTS=1
    explicitly — otherwise the script refuses to run.

Note: the backend now purges these automatically per tenant (see
newsController.purgeSeededKeywordsOnce), so this is only a manual override.
"""
import os
import sys
from DB.mongo_connect import get_db

TENANT_ID = os.getenv('TENANT_ID', '').strip()

query = {'source': 'config'}
if TENANT_ID:
    query['tenant_id'] = TENANT_ID
elif os.getenv('ALL_TENANTS', '').strip() != '1':
    print("[ABORT] TENANT_ID is not set. Refusing to delete config keywords across "
          "ALL tenants. Set TENANT_ID=<tenant> to scope it, or ALL_TENANTS=1 to force.")
    sys.exit(1)

col = get_db()['rsskeywords']
result = col.delete_many(query)
scope = f"tenant {TENANT_ID}" if TENANT_ID else "ALL tenants"
print(f"[DONE] Deleted {result.deleted_count} config keywords ({scope}).")
