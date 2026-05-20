"""Simple in-memory LRU cache for repeated keyword-generation requests."""

from __future__ import annotations

import hashlib
import json
import logging
from collections import OrderedDict
from threading import Lock
from typing import Any, Optional

logger = logging.getLogger(__name__)

_DEFAULT_MAX_SIZE = 128


class LRUCache:
    """Thread-safe, in-memory Least-Recently-Used cache.

    Keys are SHA-256 hashes of the serialised request body so that
    identical event payloads short-circuit the (expensive) model call.
    """

    def __init__(self, max_size: int = _DEFAULT_MAX_SIZE) -> None:
        self._max_size = max_size
        self._store: OrderedDict[str, Any] = OrderedDict()
        self._lock = Lock()
        self._hits = 0
        self._misses = 0

    # ── public API ───────────────────────────────────────────────

    @staticmethod
    def make_key(data: dict) -> str:
        """Deterministic hash key from a dict payload."""
        canonical = json.dumps(data, sort_keys=True, default=str)
        return hashlib.sha256(canonical.encode("utf-8")).hexdigest()

    def get(self, key: str) -> Optional[Any]:
        """Retrieve a value and promote it to *most-recently-used*."""
        with self._lock:
            if key in self._store:
                self._store.move_to_end(key)
                self._hits += 1
                logger.debug("Cache HIT for key=%s (hits=%d)", key[:12], self._hits)
                return self._store[key]
            self._misses += 1
            return None

    def put(self, key: str, value: Any) -> None:
        """Insert (or update) a value, evicting the oldest entry if full."""
        with self._lock:
            if key in self._store:
                self._store.move_to_end(key)
            self._store[key] = value
            if len(self._store) > self._max_size:
                evicted_key, _ = self._store.popitem(last=False)
                logger.debug("Cache EVICT key=%s", evicted_key[:12])

    @property
    def stats(self) -> dict:
        """Return cache hit/miss statistics."""
        return {
            "size": len(self._store),
            "max_size": self._max_size,
            "hits": self._hits,
            "misses": self._misses,
        }

    def clear(self) -> None:
        """Flush the entire cache."""
        with self._lock:
            self._store.clear()
            self._hits = 0
            self._misses = 0


# Module-level singleton for easy import
response_cache = LRUCache()
