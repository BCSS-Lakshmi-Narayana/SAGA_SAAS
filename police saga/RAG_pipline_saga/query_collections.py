"""
query_collections.py — which collections the assistant may search, in one place.

The list existed twice: once in api_server as ALLOWED_QUERY_COLLECTIONS and once
in each validation harness. The copies had already drifted — one said
`telegram_messages`, the other `telegrammessages`, and one carried reporting
collections the other did not. A harness that searches a different set from the
server validates something the server does not do.

The list is deployment configuration, not code: ALLOWED_QUERY_COLLECTIONS
overrides it, and a deployment for another domain sets its own. That is also the
seam a generic API needs — the names below are the only thing here that knows
what kind of records this system holds.
"""

from __future__ import annotations

import os
from typing import List

#: Prefix every vector collection carries. One place, because a mismatch means
#: searching nothing and looking like an empty database.
VECTOR_PREFIX = os.getenv("VECTOR_COLLECTION", "vector_embeddings")

#: Officers ask about every module in the portal, so the allow-list is
#: intentionally broad. A name that does not exist in a tenant's database is
#: skipped, so listing one costs nothing.
DEFAULT_COLLECTIONS = (
    "alerts", "grievances", "events", "dial100incidents", "pois", "keywords",
    "sources", "contents", "dailyprogrammes", "telegrammessages",
    "criticism_reports", "grievance_workflow_reports", "query_reports",
    "suggestion_reports",
)


def allowed_collections() -> List[str]:
    """Source collection names the assistant may search, in order."""
    raw = os.getenv("ALLOWED_QUERY_COLLECTIONS")
    if raw:
        names = [c.strip() for c in raw.split(",") if c.strip()]
        if names:
            return names
    return list(DEFAULT_COLLECTIONS)


def vector_collections() -> List[str]:
    """The same list as vector collection names."""
    return [f"{VECTOR_PREFIX}_{c}" for c in allowed_collections()]


def existing_vector_collections(db) -> List[str]:
    """Those a given tenant database actually has.

    Sorted, so two callers asking the same question search in the same order and
    a result set does not depend on dictionary ordering.
    """
    present = set(db.list_collection_names())
    return sorted(n for n in vector_collections() if n in present)
