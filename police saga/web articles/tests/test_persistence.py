"""
services.persistence never touches a real MongoDB in tests — upsert_article
is monkeypatched, keeping this suite fully offline like the rest of tests/.

The tests at the bottom cover the outcome counters the scrape trace reports
(attempted/inserted/updated/failed). The ones above them are unchanged: they
pin the fault-tolerant semantics those counters are only allowed to observe,
never to alter.
"""

import logging

from services import persistence


class FakeUpdateResult:
    """Stands in for pymongo's UpdateResult — only the attribute that
    distinguishes an insert from an update matters here."""

    def __init__(self, upserted_id=None, matched_count=0):
        self.upserted_id = upserted_id
        self.matched_count = matched_count


def test_persist_articles_calls_upsert_once_per_article(monkeypatch):
    calls = []
    monkeypatch.setattr(persistence, "upsert_article", lambda doc, tenant_id=None: calls.append(doc))

    articles = [{"id": "a", "title": "one"}, {"id": "b", "title": "two"}]
    saved = persistence.persist_articles(articles)

    assert saved == 2
    assert [c["id"] for c in calls] == ["a", "b"]


def test_persist_articles_skips_failing_article_without_aborting(monkeypatch):
    def flaky_upsert(doc, tenant_id=None):
        if doc["id"] == "bad":
            raise RuntimeError("boom")

    monkeypatch.setattr(persistence, "upsert_article", flaky_upsert)

    articles = [{"id": "good1"}, {"id": "bad"}, {"id": "good2"}]
    saved = persistence.persist_articles(articles)

    assert saved == 2


def test_persist_articles_empty_list_returns_zero(monkeypatch):
    monkeypatch.setattr(persistence, "upsert_article", lambda doc, tenant_id=None: None)
    assert persistence.persist_articles([]) == 0


def test_persist_articles_forwards_tenant_id_to_each_call(monkeypatch):
    """api/routes/internal.py's scrape trigger relies on this: the tenant_id
    it passes to persist_articles must reach every upsert_article call."""
    seen_tenant_ids = []
    monkeypatch.setattr(
        persistence, "upsert_article",
        lambda doc, tenant_id=None: seen_tenant_ids.append(tenant_id),
    )

    persistence.persist_articles([{"id": "a"}, {"id": "b"}], tenant_id="tenant-xyz")

    assert seen_tenant_ids == ["tenant-xyz", "tenant-xyz"]


# ── Outcome counters (observability) ─────────────────────────────────────────

def test_return_value_is_still_an_int(monkeypatch):
    """background_worker.py prints this value and api/routes/internal.py does
    int() on it — the counters ride along as attributes precisely so the
    return type never changed."""
    monkeypatch.setattr(persistence, "upsert_article", lambda doc, tenant_id=None: None)

    saved = persistence.persist_articles([{"id": "a"}, {"id": "b"}])

    assert isinstance(saved, int)
    assert saved == 2
    assert saved + 1 == 3
    assert f"Persisted {saved} articles" == "Persisted 2 articles"


def test_counts_attempted_inserted_updated_and_failed(monkeypatch):
    def upsert(doc, tenant_id=None):
        if doc["id"] == "boom":
            raise RuntimeError("write rejected")
        if doc["id"] == "new":
            return FakeUpdateResult(upserted_id="generated-object-id")
        return FakeUpdateResult(matched_count=1)

    monkeypatch.setattr(persistence, "upsert_article", upsert)

    result = persistence.persist_articles(
        [{"id": "new"}, {"id": "existing"}, {"id": "boom"}], tenant_id="tenant-a",
    )

    assert result.attempted == 3
    assert result.inserted == 1
    assert result.updated == 1
    assert result.failed == 1
    assert result == 2  # inserted + updated, the value this has always returned


def test_failures_are_counted_not_raised(monkeypatch):
    def always_fails(doc, tenant_id=None):
        raise RuntimeError("mongo is down")

    monkeypatch.setattr(persistence, "upsert_article", always_fails)

    result = persistence.persist_articles([{"id": "a"}, {"id": "b"}, {"id": "c"}])

    assert result == 0
    assert result.failed == 3
    assert result.attempted == 3


def test_failure_is_logged_with_a_traceback(monkeypatch, caplog):
    def always_fails(doc, tenant_id=None):
        raise RuntimeError("mongo is down")

    monkeypatch.setattr(persistence, "upsert_article", always_fails)
    caplog.set_level(logging.WARNING)

    persistence.persist_articles([{"id": "a", "source_id": "s1"}], tenant_id="tenant-a")

    failures = [r for r in caplog.records if r.message.startswith("PERSIST_FAILED")]
    assert len(failures) == 1
    assert failures[0].exc_info is not None
    assert "Traceback (most recent call last)" in caplog.text
    assert "RuntimeError: mongo is down" in caplog.text


def test_unknown_driver_result_counts_as_updated_not_inserted(monkeypatch):
    """A fake collection (or anything else returning None) must not be read
    as 'this was a brand new article' — that is the number a human acts on."""
    monkeypatch.setattr(persistence, "upsert_article", lambda doc, tenant_id=None: None)

    result = persistence.persist_articles([{"id": "a"}])

    assert result.inserted == 0
    assert result.updated == 1


def test_progress_is_periodic_not_per_article(monkeypatch, caplog):
    monkeypatch.setattr(persistence, "upsert_article", lambda doc, tenant_id=None: None)
    caplog.set_level(logging.INFO)

    persistence.persist_articles(
        [{"id": str(n)} for n in range(10)], tenant_id="tenant-a", progress_every=4,
    )

    progress = [m for m in caplog.messages if m.startswith("PERSIST_PROGRESS")]
    assert len(progress) == 2  # at 4 and at 8, not once per article
    assert "processed=4 of=10" in progress[0]


def test_small_batches_log_no_progress_at_all(monkeypatch, caplog):
    monkeypatch.setattr(persistence, "upsert_article", lambda doc, tenant_id=None: None)
    caplog.set_level(logging.INFO)

    persistence.persist_articles([{"id": "a"}, {"id": "b"}], tenant_id="tenant-a")

    assert not [m for m in caplog.messages if m.startswith("PERSIST_PROGRESS")]
