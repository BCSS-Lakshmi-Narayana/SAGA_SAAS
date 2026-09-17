"""
DB.mongo_insert never touches a real MongoDB here — get_articles_collection is
monkeypatched with a fake collection double, keeping this offline like the
rest of tests/. This specifically guards the `id` -> `article_id` rename
(the read side, api/routes/internal.py, reads `article_id`, not `id`) and the
two ways a caller can supply tenant_id: on the document (background_worker.py)
or as an explicit argument (api/routes/internal.py's scrape trigger).
"""

from DB import mongo_insert


class FakeCollection:
    def __init__(self):
        self.update_calls = []

    def update_one(self, filter_, update, upsert=False):
        self.update_calls.append((filter_, update, upsert))


def test_upsert_article_renames_id_to_article_id(monkeypatch):
    fake = FakeCollection()
    monkeypatch.setattr(mongo_insert, "get_articles_collection", lambda tenant_id=None: fake)
    monkeypatch.setattr(mongo_insert, "get_tenant_id", lambda: "t1")

    mongo_insert.upsert_article({"id": "abc123", "title": "hello"})

    assert len(fake.update_calls) == 1
    filter_, update, upsert = fake.update_calls[0]
    assert filter_ == {"tenant_id": "t1", "article_id": "abc123"}
    assert update["$set"]["article_id"] == "abc123"
    assert "id" not in update["$set"]
    assert upsert is True


def test_upsert_article_keeps_explicit_tenant_id_on_doc(monkeypatch):
    fake = FakeCollection()
    monkeypatch.setattr(mongo_insert, "get_articles_collection", lambda tenant_id=None: fake)
    # get_tenant_id intentionally not patched to a usable value here — an
    # explicit tenant_id on the doc must win without calling it.
    monkeypatch.setattr(
        mongo_insert, "get_tenant_id",
        lambda: (_ for _ in ()).throw(AssertionError("should not be called")),
    )

    mongo_insert.upsert_article({"id": "abc", "tenant_id": "explicit-tenant"})

    filter_, _, _ = fake.update_calls[0]
    assert filter_["tenant_id"] == "explicit-tenant"


def test_upsert_article_tenant_id_argument_overrides_doc_and_env(monkeypatch):
    """api/routes/internal.py's scrape trigger passes tenant_id as an
    argument (from the caller's X-Tenant-Id header, not from the article
    dict or the process env) — that must win over both."""
    fake = FakeCollection()
    monkeypatch.setattr(mongo_insert, "get_articles_collection", lambda tenant_id=None: fake)
    monkeypatch.setattr(
        mongo_insert, "get_tenant_id",
        lambda: (_ for _ in ()).throw(AssertionError("should not be called")),
    )

    mongo_insert.upsert_article({"id": "abc", "tenant_id": "doc-tenant"}, tenant_id="argument-tenant")

    filter_, update, _ = fake.update_calls[0]
    assert filter_["tenant_id"] == "argument-tenant"
    assert update["$set"]["tenant_id"] == "argument-tenant"


def test_upsert_article_passes_tenant_id_to_get_articles_collection(monkeypatch):
    """get_articles_collection must be called WITH the resolved tenant_id, so
    per-tenant mode routes the write to the right physical database."""
    seen = {}
    fake = FakeCollection()

    def fake_get_collection(tenant_id=None):
        seen['tenant_id'] = tenant_id
        return fake

    monkeypatch.setattr(mongo_insert, "get_articles_collection", fake_get_collection)

    mongo_insert.upsert_article({"id": "abc", "tenant_id": "t-explicit"}, tenant_id="t-explicit")

    assert seen['tenant_id'] == 't-explicit'
