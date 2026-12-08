"""
Tenant-scoped keyword configuration for Web Articles.

One document per (tenant, language), in web_articles_keywords — the same
tenant database the articles live in, reached through the same
DB.mongo_connect routing (get_keywords_collection). There is no separate
keyword database and no second tenant mechanism; a database name never comes
from a caller, only from the tenant registry.

Document shape:

    {
      "tenant_id":    "<tenant UUID>",
      "language":     "English",          # as the admin typed it, trimmed
      "language_key": "english",          # casefolded, for uniqueness
      "keywords":     ["BRICS", "Telangana"],
      "keyword_keys": ["brics", "telangana"],
      "enabled":      true,
      "created_at":   ...,
      "updated_at":   ...
    }

`keywords` holds what gets displayed; `keyword_keys` holds the normalized
form at the same index. The parallel array exists because MongoDB cannot
casefold server-side, and a uniqueness rule that only the application
enforces is a uniqueness rule that concurrent requests break. Every mutation
pushes to or pulls from BOTH arrays in a single atomic update, so they cannot
drift apart.

Normalization is NFKC + whitespace collapse for the stored form, and
casefold() on top of that for the comparison key. NFKC and casefold are both
defined over the whole of Unicode: Telugu, Hindi and Arabic survive
unchanged (they have no case to fold), while "BRICS" and "brics" collide as
they should. Nothing here strips non-ASCII.

Deliberately free of any LLM, embedding or semantic matching — keyword
matching downstream (services/tenant_articles_service.py) is a literal,
escaped, case-insensitive substring search and nothing more.
"""

import hashlib
import re
import unicodedata
from datetime import datetime, timezone
from typing import Dict, List, Optional

from pymongo.errors import DuplicateKeyError

from DB.mongo_connect import KEYWORDS_COLLECTION, get_keywords_collection

# Reasonable ceilings, not architecture. They exist so a stuck client or a
# pasted document cannot turn one tenant's configuration into an unbounded
# array inside a single MongoDB document.
MAX_KEYWORD_LENGTH = 100
MAX_LANGUAGE_LENGTH = 50
MAX_KEYWORDS_PER_LANGUAGE = 200
MAX_LANGUAGES_PER_TENANT = 25

_WHITESPACE_RE = re.compile(r'\s+', re.UNICODE)


class KeywordError(Exception):
    """A rejected request, carrying the HTTP status the route should use.

    The service owns these rules rather than the route, so Node's API and any
    other caller get identical validation instead of two drifting copies.
    """

    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


# ── Normalization ────────────────────────────────────────────────────────────

def normalize_text(value: Optional[str]) -> str:
    """NFKC, collapse internal whitespace, trim. Unicode-safe: no character
    class filtering, no ASCII coercion, no case change."""
    if value is None:
        return ''
    return _WHITESPACE_RE.sub(' ', unicodedata.normalize('NFKC', str(value))).strip()


def match_key(value: Optional[str]) -> str:
    """The comparison form. casefold(), not lower(), because lower() is wrong
    for scripts like German (ß) — and a no-op for Telugu/Hindi, which is
    exactly what is wanted there."""
    return normalize_text(value).casefold()


def keyword_id(language: str, keyword: str) -> str:
    """A stable id derived from the (language, keyword) pair, so DELETE
    /keywords/{id} needs nothing stored alongside the keyword. Same sha256
    approach scraper/normalize.py already uses for article ids. The NUL
    separator keeps ('en', 'glish-x') from colliding with ('english', 'x')."""
    raw = f'{match_key(language)}\x00{match_key(keyword)}'.encode('utf-8')
    return hashlib.sha256(raw).hexdigest()[:16]


def _validated_language(language: Optional[str]) -> str:
    value = normalize_text(language)
    if not value:
        raise KeywordError('Language is required')
    if len(value) > MAX_LANGUAGE_LENGTH:
        raise KeywordError(f'Language must be at most {MAX_LANGUAGE_LENGTH} characters')
    return value


def _validated_keyword(keyword: Optional[str]) -> str:
    value = normalize_text(keyword)
    if not value:
        raise KeywordError('Keyword is required')
    if len(value) > MAX_KEYWORD_LENGTH:
        raise KeywordError(f'Keyword must be at most {MAX_KEYWORD_LENGTH} characters')
    return value


def _now() -> datetime:
    return datetime.now(timezone.utc)


# ── Indexes ──────────────────────────────────────────────────────────────────

def ensure_indexes(tenant_id: Optional[str] = None) -> None:
    """One configuration document per tenant per language, enforced by the
    database rather than by a read-then-write in application code."""
    col = get_keywords_collection(tenant_id)
    col.create_index([('tenant_id', 1), ('language_key', 1)], unique=True, background=True)


# ── Reads ────────────────────────────────────────────────────────────────────

def _as_language_out(doc: Dict) -> Dict:
    language = doc.get('language', '')
    keywords = doc.get('keywords') or []
    return {
        'language': language,
        'language_key': doc.get('language_key', match_key(language)),
        'enabled': doc.get('enabled', True),
        'count': len(keywords),
        'keywords': [
            {'id': keyword_id(language, value), 'value': value}
            for value in keywords
        ],
        'created_at': doc.get('created_at'),
        'updated_at': doc.get('updated_at'),
    }


def list_keywords(tenant_id: str) -> Dict:
    """Every language section for this tenant, disabled ones included — the
    admin screen has to show a disabled section in order to be able to act on
    it. Filtering is what excludes them (see filterable_keywords)."""
    col = get_keywords_collection(tenant_id)
    docs = list(col.find({'tenant_id': tenant_id}).sort('language', 1))
    languages = [_as_language_out(doc) for doc in docs]
    return {
        'languages': languages,
        'total_keywords': sum(lang['count'] for lang in languages),
    }


def filterable_keywords(tenant_id: str) -> List[Dict]:
    """The keywords the Articles Feed may filter by: enabled sections only."""
    out = []
    for lang in list_keywords(tenant_id)['languages']:
        if not lang['enabled']:
            continue
        for keyword in lang['keywords']:
            out.append({**keyword, 'language': lang['language']})
    return out


# ── Writes ───────────────────────────────────────────────────────────────────

def _ensure_language_doc(col, tenant_id: str, language: str) -> None:
    """Create the section if it is not there, tolerating the race where two
    requests do this at once — the unique index makes the loser's insert fail,
    and a loser here has got what it wanted anyway."""
    now = _now()
    try:
        col.update_one(
            {'tenant_id': tenant_id, 'language_key': match_key(language)},
            {'$setOnInsert': {
                'tenant_id': tenant_id,
                'language': language,
                'language_key': match_key(language),
                'keywords': [],
                'keyword_keys': [],
                'enabled': True,
                'created_at': now,
                'updated_at': now,
            }},
            upsert=True,
        )
    except DuplicateKeyError:
        pass


def add_language(tenant_id: str, language: str) -> Dict:
    language = _validated_language(language)
    col = get_keywords_collection(tenant_id)

    if col.count_documents({'tenant_id': tenant_id, 'language_key': match_key(language)}):
        raise KeywordError(f'Language {language!r} already exists', status_code=409)
    if col.count_documents({'tenant_id': tenant_id}) >= MAX_LANGUAGES_PER_TENANT:
        raise KeywordError(
            f'At most {MAX_LANGUAGES_PER_TENANT} languages are supported', status_code=409,
        )

    _ensure_language_doc(col, tenant_id, language)
    doc = col.find_one({'tenant_id': tenant_id, 'language_key': match_key(language)})
    return _as_language_out(doc)


def remove_language(tenant_id: str, language: str) -> Dict:
    """Removes exactly one section. The filter names both the tenant AND the
    language key, so no other language's keywords can be caught by it."""
    language = _validated_language(language)
    col = get_keywords_collection(tenant_id)

    doc = col.find_one({'tenant_id': tenant_id, 'language_key': match_key(language)})
    if not doc:
        raise KeywordError(f'Language {language!r} not found', status_code=404)

    col.delete_one({'tenant_id': tenant_id, 'language_key': match_key(language)})
    return {'language': doc.get('language', language), 'removed_keywords': len(doc.get('keywords') or [])}


def add_keyword(tenant_id: str, language: str, keyword: str) -> Dict:
    """Adds one keyword, creating its language section if needed.

    The push is conditional on the normalized key being absent AND the
    section not being full, both evaluated by MongoDB inside the same update.
    That is what makes two simultaneous adds of the same keyword produce one
    keyword rather than two — a read-then-write could not.
    """
    language = _validated_language(language)
    keyword = _validated_keyword(keyword)
    key = match_key(keyword)
    col = get_keywords_collection(tenant_id)

    if not col.count_documents({'tenant_id': tenant_id, 'language_key': match_key(language)}):
        if col.count_documents({'tenant_id': tenant_id}) >= MAX_LANGUAGES_PER_TENANT:
            raise KeywordError(
                f'At most {MAX_LANGUAGES_PER_TENANT} languages are supported', status_code=409,
            )
    _ensure_language_doc(col, tenant_id, language)

    result = col.update_one(
        {
            'tenant_id': tenant_id,
            'language_key': match_key(language),
            'keyword_keys': {'$ne': key},
            '$expr': {'$lt': [{'$size': '$keywords'}, MAX_KEYWORDS_PER_LANGUAGE]},
        },
        {
            '$push': {'keywords': keyword, 'keyword_keys': key},
            '$set': {'updated_at': _now()},
        },
    )

    if result.modified_count == 0:
        # The update matched nothing. Read back to say WHICH rule stopped it,
        # rather than returning one error for two quite different problems.
        doc = col.find_one({'tenant_id': tenant_id, 'language_key': match_key(language)}) or {}
        if key in (doc.get('keyword_keys') or []):
            raise KeywordError(
                f'Keyword {keyword!r} already exists for {language}', status_code=409,
            )
        raise KeywordError(
            f'At most {MAX_KEYWORDS_PER_LANGUAGE} keywords per language are supported',
            status_code=409,
        )

    return {
        'id': keyword_id(language, keyword),
        'value': keyword,
        'language': language,
    }


def remove_keyword(tenant_id: str, kid: str) -> Dict:
    """Removes by the id GET handed out. The id is a hash, so the keyword it
    refers to is found by recomputing ids within this tenant's own documents
    — a caller cannot name a document belonging to anyone else."""
    kid = (kid or '').strip()
    if not kid:
        raise KeywordError('Keyword id is required')

    col = get_keywords_collection(tenant_id)
    for doc in col.find({'tenant_id': tenant_id}):
        language = doc.get('language', '')
        for value in doc.get('keywords') or []:
            if keyword_id(language, value) != kid:
                continue
            col.update_one(
                {'_id': doc['_id'], 'tenant_id': tenant_id},
                {
                    '$pull': {'keywords': value, 'keyword_keys': match_key(value)},
                    '$set': {'updated_at': _now()},
                },
            )
            return {'id': kid, 'value': value, 'language': language}

    raise KeywordError('Keyword not found', status_code=404)
