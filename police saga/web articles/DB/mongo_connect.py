"""
Connection to the shared Police Saga MongoDB — the SAME cluster and tenant
resolution mechanism the Node backend uses, not an architecture of this
module's own. Mirrors two things from the Node backend exactly:

1. backend/src/config/db.js's split between the "control plane" connection
   (MONGODB_URI + DB_NAME — holds the shared `tenants` registry) and
   per-tenant data, which live on their own database only when
   TENANT_DB_MODE=per-tenant.
2. backend/src/config/tenantConnections.js's dbNameFor(tenant): an explicit
   `db_name` on the tenant record wins; otherwise the database name is
   derived from the tenant's slug with the same sanitize() + prefix formula,
   reproduced here byte-for-byte so this service resolves the exact same
   database name Node would for the same tenant.

TENANT_DB_MODE=shared (the default): every tenant's data — including Web
Articles — lives in DB_NAME, isolated only by the tenant_id field. Unchanged
from before per-tenant support existed.

TENANT_DB_MODE=per-tenant: DB_NAME is ONLY the control-plane database (where
`tenants` lives) — Web Articles data for a tenant is written to that
tenant's own provisioned database, looked up fresh from the registry, never
from a statically configured value. This is what makes it impossible to
write two tenants' articles into the same database by misconfiguration — the
database name is not configuration at all in this mode, it is data read from
the same registry Node reads.

Two callers, two ways of naming the tenant:
  - background_worker.py (one process per tenant, run standalone) — via the
    TENANT_ID env var, resolved once and cached for the process lifetime.
  - api/routes/internal.py (the FastAPI service, serving many tenants) —
    via an explicit tenant_id argument on every call, taken from the
    caller-supplied X-Tenant-Id header. Cached briefly per tenant (TTL, not
    forever) since one long-lived process now serves requests for tenants
    whose registry record can change at any time.
Every function below accepts an optional `tenant_id` so both callers share
one implementation instead of two.
"""

import logging
import os
import re
import time
from pathlib import Path
from typing import Optional

from dotenv import load_dotenv
from pymongo import MongoClient

load_dotenv(dotenv_path=Path(__file__).resolve().parent.parent / '.env.web_articles')

log = logging.getLogger(__name__)

# The one collection this module owns. Named once here rather than inlined in
# get_articles_collection() so the scrape trace (api/routes/internal.py) can
# report the exact collection it wrote to without restating the literal.
ARTICLES_COLLECTION = 'web_articles_newsarticles'

# Keyword configuration, alongside the articles in the SAME tenant database —
# see services/keywords_service.py. Never a database of its own: a tenant's
# keywords are tenant data and live exactly where that tenant's articles do.
KEYWORDS_COLLECTION = 'web_articles_keywords'

_client = None

# tenant_id -> (doc, resolved_at). Empty-string key holds the env-var-sourced
# (TENANT_ID) resolution used by background_worker.py.
_tenant_cache = {}

# Same character class and length cap as tenantConnections.js::sanitize().
_SANITIZE_RE = re.compile(r'[/\\. "$*<>:|?]')


def is_per_tenant() -> bool:
    return os.getenv('TENANT_DB_MODE', 'shared').strip().lower() == 'per-tenant'


def _tenant_db_prefix() -> str:
    """Read per call, not once at import. Node's tenantConnections.js captures
    this at module scope, but doing the same here would make the value depend
    on whether .env.web_articles happened to load before this module did —
    and would silently bake a developer's local prefix into the test suite."""
    return os.getenv('TENANT_DB_PREFIX', 'saga_tenant_').strip()


def _tenant_cache_ttl_s() -> float:
    """Same default and env var name as Node's tenantLookupService."""
    return int(os.getenv('TENANT_CACHE_TTL_MS', '60000')) / 1000


def _sanitize(value: str) -> str:
    return _SANITIZE_RE.sub('_', value or '')[:63]


def get_tenant_id() -> str:
    """The env-configured tenant for a single-tenant process
    (background_worker.py). Trusted, operator-configured, never derived from
    anything a client sends. Raises rather than silently defaulting — an
    untenanted document would be invisible to the Node backend's
    tenant-scoped reads in withTenant(), the exact bug this avoids relative
    to Blura-Engine-master's writer (which never sets tenant_id at all).
    """
    tenant_id = os.getenv('TENANT_ID', '').strip()
    if not tenant_id:
        raise RuntimeError(
            'TENANT_ID is not set (see .env.web_articles.example). '
            'Every persisted article needs a tenant_id or it will be invisible '
            "to the Node backend's tenant-scoped reads."
        )
    return tenant_id


def _client_instance() -> MongoClient:
    global _client
    if _client is None:
        uri = os.getenv('MONGODB_URI', 'mongodb://localhost:27017')
        _client = MongoClient(uri, serverSelectionTimeoutMS=5000)
    return _client


def get_control_plane_db():
    """The database holding the shared `tenants` registry — always DB_NAME,
    regardless of TENANT_DB_MODE. This is the one place a fixed, configured
    database name is still correct: it's where the registry itself lives,
    the same way Node's default mongoose connection is the control plane
    tenantMiddleware/tenantLookupService query against."""
    return _client_instance()[os.getenv('DB_NAME', 'blura_hub')]


def resolve_tenant(tenant_id: Optional[str] = None) -> dict:
    """Looks up a tenant in the shared `tenants` collection — the same
    lookup Node's tenantLookupService.findActiveTenantById performs
    (active-only, and scoped to this product's tenants — see Tenant.js's
    OWNED_TYPES). Raises if the tenant doesn't exist or isn't active, so a
    stale/mistyped id fails loudly instead of silently writing nowhere or
    into the wrong database — or, for the API service, instead of silently
    answering with another tenant's data.

    `tenant_id=None` resolves the env-configured TENANT_ID
    (background_worker.py's single-tenant-process mode). An explicit
    tenant_id (the API service's per-request mode) is resolved and cached
    the same way, just keyed separately so many tenants can be warm at once.

    Cached with TENANT_CACHE_TTL_MS (default 60s, matching Node's
    tenantLookupService) rather than forever: a long-lived multi-tenant
    process must notice a status change or a moved database reasonably
    promptly, unlike the old process-lifetime cache that was fine for a
    worker handling exactly one tenant.
    """
    key = tenant_id or get_tenant_id()
    cached = _tenant_cache.get(key)
    if cached and (time.monotonic() - cached[1]) < _tenant_cache_ttl_s():
        return cached[0]

    doc = get_control_plane_db()['tenants'].find_one(
        {'id': key, 'status': {'$in': ['trial', 'active']}, 'type': 'police'},
        {'id': 1, 'slug': 1, 'db_name': 1},
    )
    if not doc:
        raise RuntimeError(
            f'No active police tenant found for id={key!r} in the shared '
            "tenant registry ('tenants' collection). Check the id is correct "
            'and the tenant status is trial/active.'
        )
    _tenant_cache[key] = (doc, time.monotonic())
    return doc


def resolve_db_name(tenant_id: Optional[str] = None) -> str:
    """Same formula as tenantConnections.js::dbNameFor — an explicit db_name
    on the tenant record always wins, otherwise it's derived from the slug."""
    tenant = resolve_tenant(tenant_id)
    if tenant.get('db_name'):
        return _sanitize(tenant['db_name'])
    key = tenant.get('slug') or tenant.get('id')
    if not key:
        raise RuntimeError(f"Tenant {tenant.get('id')} has neither db_name nor slug — cannot resolve a database.")
    return _sanitize(f'{_tenant_db_prefix()}{key}')


def get_db(tenant_id: Optional[str] = None):
    """The database Web Articles should read/write for this tenant (or, with
    tenant_id=None, for the env-configured TENANT_ID).

    - shared mode (default): DB_NAME — tenant_id field does the isolating,
      matching Node's own shared-mode behaviour. tenant_id isn't even
      resolved against the registry in this mode (no round trip needed).
    - per-tenant mode: the tenant's own provisioned database, resolved from
      the shared registry (resolve_db_name()) — never DB_NAME. This is what
      makes it impossible for a single configured value to become "the"
      database once tenants are physically separated.
    """
    if is_per_tenant():
        return _client_instance()[resolve_db_name(tenant_id)]
    return get_control_plane_db()


def get_articles_collection(tenant_id: Optional[str] = None):
    return get_db(tenant_id)[ARTICLES_COLLECTION]


def get_keywords_collection(tenant_id: Optional[str] = None):
    """Same get_db() routing as the articles collection, so keyword
    configuration physically lands in the tenant's own database in per-tenant
    mode and is tenant_id-scoped in shared mode — one mechanism, not two."""
    return get_db(tenant_id)[KEYWORDS_COLLECTION]


# ── Observability helpers ───────────────────────────────────────────────────
# Read-only: neither function opens a connection, writes anything, or changes
# how a tenant is routed. They exist so a trace can name the database and the
# cluster it is about to write to without any caller having to touch
# MONGODB_URI (and risk logging the credentials inside it).

def redacted_mongo_target() -> str:
    """The cluster MONGODB_URI points at, as scheme://host, with EVERYTHING
    else removed — userinfo (both username and password), database path, and
    the option string, which on an SRV URI can itself carry credentials.
    Built by slicing the raw string rather than by parsing and re-rendering
    it, so there is no code path on which a password could survive into the
    return value."""
    uri = os.getenv('MONGODB_URI', '')
    if not uri:
        return 'unset'
    scheme, sep, rest = uri.partition('://')
    if not sep:
        return 'malformed'
    # rsplit, not split: a password may legally contain '@' once encoded.
    host = re.split(r'[/?]', rest.rsplit('@', 1)[-1], maxsplit=1)[0]
    return f'{scheme}://{host}' if host else 'malformed'


def describe_target(tenant_id: Optional[str] = None) -> dict:
    """Where this tenant's articles resolve to, for logging only.

    Deliberately mirrors get_db()'s branching instead of reimplementing it:
    in shared mode it returns DB_NAME WITHOUT touching the registry, exactly
    as get_db() does, so asking for a trace never adds a lookup that the real
    write path would not have performed. In per-tenant mode it goes through
    resolve_tenant()/resolve_db_name() — the same cached, registry-backed
    resolution, with no alternative source of a database name.
    """
    if not is_per_tenant():
        return {
            'tenant_id': tenant_id or '',
            'slug': '',
            'db_mode': 'shared',
            'db_name': os.getenv('DB_NAME', 'blura_hub'),
            'collection': ARTICLES_COLLECTION,
        }
    tenant = resolve_tenant(tenant_id)
    return {
        'tenant_id': tenant.get('id', tenant_id or ''),
        'slug': tenant.get('slug', ''),
        'db_mode': 'per-tenant',
        'db_name': resolve_db_name(tenant_id),
        'collection': ARTICLES_COLLECTION,
    }
