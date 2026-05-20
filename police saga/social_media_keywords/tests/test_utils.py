"""Unit tests for utility functions (date parsing, cache)."""

import pytest
from datetime import datetime

from app.utils.date_parser import parse_event_time, format_date_range
from app.utils.cache import LRUCache


# ── Date Parsing ──────────────────────────────────────────────────────────


class TestParseEventTime:
    """Tests for the parse_event_time utility."""

    def test_iso_format(self):
        result = parse_event_time("2026-03-15 10:00")
        assert result == datetime(2026, 3, 15, 10, 0)

    def test_iso_format_with_seconds(self):
        result = parse_event_time("2026-03-15 10:30:45")
        assert result == datetime(2026, 3, 15, 10, 30, 45)

    def test_dd_mm_yyyy_format(self):
        result = parse_event_time("15-03-2026 10:00")
        assert result.day == 15
        assert result.month == 3
        assert result.year == 2026

    def test_slash_format(self):
        result = parse_event_time("15/03/2026 10:00")
        assert result == datetime(2026, 3, 15, 10, 0)

    def test_date_only(self):
        result = parse_event_time("2026-03-15")
        assert result.year == 2026
        assert result.month == 3
        assert result.day == 15

    def test_whitespace_trimmed(self):
        result = parse_event_time("  2026-03-15 10:00  ")
        assert result == datetime(2026, 3, 15, 10, 0)

    def test_unparseable_raises_value_error(self):
        with pytest.raises(ValueError, match="Could not parse"):
            parse_event_time("not-a-date")

    def test_empty_string_raises(self):
        with pytest.raises(ValueError):
            parse_event_time("")


class TestFormatDateRange:
    """Tests for the format_date_range utility."""

    def test_valid_range(self):
        start, end = format_date_range("2026-03-15 10:00", "2026-03-15 14:00")
        assert start == "2026-03-15T10:00:00"
        assert end == "2026-03-15T14:00:00"

    def test_mixed_formats(self):
        start, end = format_date_range("15/03/2026 10:00", "2026-03-15 14:00")
        assert "2026" in start
        assert "2026" in end

    def test_invalid_from_raises(self):
        with pytest.raises(ValueError):
            format_date_range("invalid", "2026-03-15 14:00")

    def test_invalid_to_raises(self):
        with pytest.raises(ValueError):
            format_date_range("2026-03-15 10:00", "invalid")


# ── LRU Cache ─────────────────────────────────────────────────────────────


class TestLRUCache:
    """Tests for the LRU cache."""

    def test_put_and_get(self):
        cache = LRUCache(max_size=5)
        cache.put("key1", "value1")
        assert cache.get("key1") == "value1"

    def test_cache_miss(self):
        cache = LRUCache(max_size=5)
        assert cache.get("nonexistent") is None

    def test_eviction(self):
        cache = LRUCache(max_size=2)
        cache.put("a", 1)
        cache.put("b", 2)
        cache.put("c", 3)  # should evict "a"
        assert cache.get("a") is None
        assert cache.get("b") == 2
        assert cache.get("c") == 3

    def test_lru_order(self):
        cache = LRUCache(max_size=2)
        cache.put("a", 1)
        cache.put("b", 2)
        cache.get("a")  # promote "a"
        cache.put("c", 3)  # should evict "b" (least recently used)
        assert cache.get("a") == 1
        assert cache.get("b") is None
        assert cache.get("c") == 3

    def test_make_key_deterministic(self):
        data = {"foo": "bar", "baz": 42}
        key1 = LRUCache.make_key(data)
        key2 = LRUCache.make_key(data)
        assert key1 == key2

    def test_make_key_order_independent(self):
        key1 = LRUCache.make_key({"a": 1, "b": 2})
        key2 = LRUCache.make_key({"b": 2, "a": 1})
        assert key1 == key2

    def test_stats(self):
        cache = LRUCache(max_size=5)
        cache.put("k", "v")
        cache.get("k")      # hit
        cache.get("miss")   # miss
        stats = cache.stats
        assert stats["hits"] == 1
        assert stats["misses"] == 1
        assert stats["size"] == 1

    def test_clear(self):
        cache = LRUCache(max_size=5)
        cache.put("k", "v")
        cache.clear()
        assert cache.get("k") is None
        assert cache.stats["size"] == 0
