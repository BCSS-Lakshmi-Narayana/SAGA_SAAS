"""Utility functions for parsing dates and times from flexible input formats."""

from __future__ import annotations

import logging
from datetime import datetime
from typing import Tuple

from dateutil import parser as dateutil_parser

logger = logging.getLogger(__name__)

# ── Common date/time formats to try before falling back to dateutil ──────────
_COMMON_FORMATS = [
    "%Y-%m-%d %H:%M",
    "%Y-%m-%d %H:%M:%S",
    "%d-%m-%Y %H:%M",
    "%d-%m-%Y %H:%M:%S",
    "%d/%m/%Y %H:%M",
    "%d/%m/%Y %H:%M:%S",
    "%Y/%m/%d %H:%M",
    "%Y/%m/%d %H:%M:%S",
    "%d %b %Y %H:%M",
    "%d %B %Y %H:%M",
    "%B %d, %Y %I:%M %p",
    "%d-%m-%Y",
    "%Y-%m-%d",
    "%d/%m/%Y",
]


def parse_event_time(time_str: str) -> datetime:
    """Parse a date/time string in various common formats.

    Tries a list of known patterns first for speed, then falls back to
    *dateutil.parser.parse* for maximum flexibility.

    Args:
        time_str: The raw date/time string from user input.

    Returns:
        A ``datetime`` object.

    Raises:
        ValueError: If the string cannot be parsed by any method.
    """
    time_str = time_str.strip()

    for fmt in _COMMON_FORMATS:
        try:
            return datetime.strptime(time_str, fmt)
        except ValueError:
            continue

    # Fallback to dateutil's fuzzy parser
    try:
        return dateutil_parser.parse(time_str, fuzzy=True)
    except (ValueError, OverflowError) as exc:
        logger.warning("Failed to parse date/time string: %s", time_str)
        raise ValueError(
            f"Could not parse date/time: '{time_str}'. "
            "Please use a format like 'YYYY-MM-DD HH:MM' or 'DD/MM/YYYY HH:MM'."
        ) from exc


def format_date_range(from_str: str, to_str: str) -> Tuple[str, str]:
    """Parse *from* and *to* time strings and return ISO-8601 formatted strings.

    Args:
        from_str: Start date/time string.
        to_str: End date/time string.

    Returns:
        A 2-tuple of ISO-8601 formatted date strings (start, end).
    """
    start = parse_event_time(from_str)
    end = parse_event_time(to_str)
    return start.isoformat(), end.isoformat()
