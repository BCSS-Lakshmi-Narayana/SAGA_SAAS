"""
A tiny in-memory stand-in for a MongoDB collection.

The rest of tests/ stays offline by monkeypatching whole service functions.
services/keywords_service.py cannot be tested that way and still be worth
testing: its uniqueness and concurrency guarantees ARE the update filters it
sends to MongoDB, so a fake that ignores those filters would pass while the
real thing broke.

So this implements the exact subset the service uses, with MongoDB's actual
semantics for each: equality, `$ne` against an array (matches when NO element
equals the value), `$expr` with `$size`/`$lt`, and the `$push`/`$pull`/`$set`/
`$setOnInsert` update operators. Anything outside that subset raises rather
than quietly returning a wrong answer — an unimplemented operator must fail
the test, not pass it.

mongomock would cover this ground, but it is not a dependency of this project
and adding one for a single test file is a poor trade.
"""

import itertools
import re
from typing import Dict, List, Optional


class DuplicateKeyError(Exception):
    """Mirrors pymongo.errors.DuplicateKeyError for the unique-index path."""


class UpdateResult:
    def __init__(self, matched_count=0, modified_count=0, upserted_id=None):
        self.matched_count = matched_count
        self.modified_count = modified_count
        self.upserted_id = upserted_id


class DeleteResult:
    def __init__(self, deleted_count=0):
        self.deleted_count = deleted_count


def _matches(doc: Dict, filt: Dict) -> bool:
    for field, condition in filt.items():
        if field == '$and':
            # How list_articles combines free-text search with a saved keyword.
            if not all(_matches(doc, clause) for clause in condition):
                return False
            continue
        if field == '$or':
            if not any(_matches(doc, clause) for clause in condition):
                return False
            continue
        if field == '$expr':
            if not _eval_expr(doc, condition):
                return False
            continue

        value = doc.get(field)

        if isinstance(condition, dict):
            for op, operand in condition.items():
                if op == '$ne':
                    # MongoDB: on an array field this matches when NO element
                    # equals the operand. On a scalar, plain inequality.
                    if isinstance(value, list):
                        if operand in value:
                            return False
                    elif value == operand:
                        return False
                elif op == '$in':
                    if value not in operand:
                        return False
                else:
                    raise NotImplementedError(f'fake_mongo: query operator {op}')
            continue

        if isinstance(condition, re.Pattern):
            if not isinstance(value, str) or not condition.search(value):
                return False
            continue

        if value != condition:
            return False
    return True


def _eval_expr(doc: Dict, expr):
    """Only what the service actually sends: {'$lt': [{'$size': '$field'}, N]}."""
    if isinstance(expr, str) and expr.startswith('$'):
        return doc.get(expr[1:])
    if not isinstance(expr, dict):
        return expr
    if '$size' in expr:
        return len(_eval_expr(doc, expr['$size']) or [])
    if '$lt' in expr:
        left, right = expr['$lt']
        return _eval_expr(doc, left) < _eval_expr(doc, right)
    raise NotImplementedError(f'fake_mongo: expression {expr}')


class FakeCursor:
    def __init__(self, docs: List[Dict]):
        self._docs = docs

    def sort(self, field, direction=1):
        self._docs.sort(key=lambda d: str(d.get(field, '')), reverse=direction < 0)
        return self

    def skip(self, n):
        self._docs = self._docs[n:]
        return self

    def limit(self, n):
        self._docs = self._docs[:n]
        return self

    def __iter__(self):
        return iter(self._docs)


class FakeCollection:
    """One collection. `docs` is shared by reference with whoever built it, so
    a test can inspect or seed it directly."""

    def __init__(self, docs: Optional[List[Dict]] = None):
        self.docs: List[Dict] = docs if docs is not None else []
        self.unique_indexes: List[tuple] = []
        self._ids = itertools.count(1)

    # ── index ────────────────────────────────────────────────────────────
    def create_index(self, keys, unique=False, background=False, **kwargs):
        if unique:
            fields = tuple(field for field, _ in keys)
            if fields not in self.unique_indexes:
                self.unique_indexes.append(fields)
        return '_'.join(f'{f}_{d}' for f, d in keys)

    def _violates_unique(self, candidate: Dict, ignore: Optional[Dict] = None) -> bool:
        for fields in self.unique_indexes:
            key = tuple(candidate.get(f) for f in fields)
            for doc in self.docs:
                if doc is ignore:
                    continue
                if tuple(doc.get(f) for f in fields) == key:
                    return True
        return False

    # ── reads ────────────────────────────────────────────────────────────
    def find(self, filt=None, projection=None):
        return FakeCursor([d for d in self.docs if _matches(d, filt or {})])

    def find_one(self, filt=None, projection=None):
        for doc in self.docs:
            if _matches(doc, filt or {}):
                return doc
        return None

    def count_documents(self, filt=None):
        return sum(1 for d in self.docs if _matches(d, filt or {}))

    def distinct(self, field, filt=None):
        seen = []
        for doc in self.docs:
            if not _matches(doc, filt or {}):
                continue
            value = doc.get(field)
            if value not in seen:
                seen.append(value)
        return seen

    # ── writes ───────────────────────────────────────────────────────────
    def _apply(self, doc: Dict, update: Dict) -> bool:
        changed = False
        for op, payload in update.items():
            if op == '$set':
                for field, value in payload.items():
                    if doc.get(field) != value:
                        doc[field] = value
                        changed = True
            elif op == '$push':
                for field, value in payload.items():
                    doc.setdefault(field, []).append(value)
                    changed = True
            elif op == '$pull':
                for field, value in payload.items():
                    current = doc.get(field) or []
                    kept = [v for v in current if v != value]
                    if len(kept) != len(current):
                        doc[field] = kept
                        changed = True
            elif op == '$setOnInsert':
                pass  # only applied on insert, handled in update_one
            else:
                raise NotImplementedError(f'fake_mongo: update operator {op}')
        return changed

    def update_one(self, filt, update, upsert=False):
        for doc in self.docs:
            if _matches(doc, filt):
                modified = self._apply(doc, update)
                return UpdateResult(matched_count=1, modified_count=1 if modified else 0)

        if not upsert:
            return UpdateResult()

        new_doc: Dict = {}
        # An upsert seeds from the filter's equality terms, as MongoDB does.
        for field, condition in filt.items():
            if field != '$expr' and not isinstance(condition, (dict, re.Pattern)):
                new_doc[field] = condition
        new_doc.update(update.get('$setOnInsert', {}))
        self._apply(new_doc, {k: v for k, v in update.items() if k != '$setOnInsert'})

        if self._violates_unique(new_doc):
            raise DuplicateKeyError('duplicate key error')

        new_doc.setdefault('_id', f'fake-{next(self._ids)}')
        self.docs.append(new_doc)
        return UpdateResult(matched_count=0, modified_count=0, upserted_id=new_doc['_id'])

    def delete_one(self, filt):
        for index, doc in enumerate(self.docs):
            if _matches(doc, filt):
                del self.docs[index]
                return DeleteResult(deleted_count=1)
        return DeleteResult()

    def insert_one(self, doc):
        doc.setdefault('_id', f'fake-{next(self._ids)}')
        if self._violates_unique(doc):
            raise DuplicateKeyError('duplicate key error')
        self.docs.append(doc)
        return doc['_id']


class FakeTenantCollections:
    """Hands out a separate FakeCollection per tenant database.

    In per-tenant mode each tenant's keywords live in a physically different
    database, so a fake that returned one shared collection could not tell a
    genuine tenant filter from a missing one. This keeps them apart, which is
    what makes the isolation tests mean something.
    """

    def __init__(self):
        self.by_tenant: Dict[str, FakeCollection] = {}

    def __call__(self, tenant_id=None):
        return self.by_tenant.setdefault(tenant_id or '', FakeCollection())
