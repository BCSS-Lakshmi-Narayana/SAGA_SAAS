"""
Tenant-scoped, MongoDB-backed article reads for the Police Saga integration
(api/routes/internal.py). Deliberately separate from services/news_service.py,
which stays cache-only and untouched, still covered by the existing offline
suite. This is the read counterpart to services/persistence.py's writes — the
only two modules that talk to DB.mongo_connect.

Mirrors exactly what backend/src/controllers/webArticlesController.js used to
do directly via Mongoose, now done here instead so Node can reach the same
data over HTTP without a direct MongoDB connection of its own.
"""

import re
from typing import Dict, Iterable, List, Optional

from DB.mongo_connect import get_articles_collection
from scraper.sources_registry import list_active_sources

_SEARCH_FIELDS = ('title', 'summary', 'content', 'source')


def _search_filter(term: str) -> Dict:
    """Literal substring match across the article's text, case-insensitive.

    re.escape() makes the term literal, so a keyword containing '.' or '('
    matches those characters instead of being read as a pattern. IGNORECASE
    is meaningful for Latin scripts and a harmless no-op for Telugu, Hindi
    and other caseless scripts, which match exactly as typed.

    This is the whole of the matching logic, for free-text search and for
    saved keywords alike: no LLM, no embeddings, no semantic similarity.
    """
    pattern = re.compile(re.escape(term), re.IGNORECASE)
    return {'$or': [{field: pattern} for field in _SEARCH_FIELDS]}


def _any_keyword_filter(terms: Iterable[str]) -> Dict:
    """Matches an article carrying ANY of these keywords, in any of the same
    fields. One flat $or rather than a nested one: the conditions are all
    alternatives, so flattening keeps the query MongoDB has to plan simple."""
    clauses = []
    for term in terms:
        pattern = re.compile(re.escape(term), re.IGNORECASE)
        clauses.extend({field: pattern} for field in _SEARCH_FIELDS)
    return {'$or': clauses}


def _clean(value: Optional[str]) -> Optional[str]:
    return value if value and value != 'all' else None


def list_articles(
    tenant_id: str,
    search: Optional[str] = None,
    country: Optional[str] = None,
    language: Optional[str] = None,
    state: Optional[str] = None,
    district: Optional[str] = None,
    source: Optional[str] = None,
    keyword: Optional[str] = None,
    keywords: Optional[Iterable[str]] = None,
    page: int = 1,
    limit: int = 20,
) -> Dict:
    """Three separate text inputs, deliberately not interchangeable:

    - `search`   the free-text box the user typed into.
    - `keyword`  ONE saved keyword the user picked from the dropdown.
    - `keywords` the tenant's whole saved set, supplied by the caller as the
                 feed's DEFAULT restriction — the feed shows only articles
                 matching something the tenant actually configured.

    `keywords` is a default, so anything explicit overrides it: the moment the
    user searches, the restriction lifts and the search runs across every
    article this tenant has. That is the point of a search box — being unable
    to find an article because nobody added the right keyword yet would make
    it useless.

    An explicitly picked `keyword` still ANDs with `search`, because the user
    chose both. And an empty `keywords` restricts nothing, so the feed is not
    blank before any keyword has been configured.
    """
    col = get_articles_collection(tenant_id)
    filt: Dict = {'tenant_id': tenant_id}

    search = _clean(search)
    keyword = _clean(keyword)

    text_conditions = []
    if search:
        text_conditions.append(_search_filter(search))
    if keyword:
        text_conditions.append(_search_filter(keyword))
    if not search and not keyword:
        # Stripped, not merely truthy: a whitespace-only entry would otherwise
        # become a filter that matches literal spaces, i.e. nothing at all —
        # silently emptying the feed instead of not restricting it.
        configured = [t for t in (str(term).strip() for term in keywords or []) if t]
        if configured:
            text_conditions.append(_any_keyword_filter(configured))

    # Each condition is an $or over the same fields, so two of them cannot both
    # live at the top level — the second would overwrite the first. A single
    # condition is still emitted exactly as it was before any of this existed.
    if len(text_conditions) == 1:
        filt.update(text_conditions[0])
    elif len(text_conditions) > 1:
        filt['$and'] = text_conditions

    country = _clean(country)
    if country:
        filt['country'] = country
    language = _clean(language)
    if language:
        filt['language'] = language
    state = _clean(state)
    if state:
        filt['state'] = state
    district = _clean(district)
    if district:
        filt['district'] = district
    source = _clean(source)
    if source:
        filt['source_id'] = source

    page = max(1, page)
    limit = min(50, max(1, limit))
    skip = (page - 1) * limit

    total = col.count_documents(filt)
    docs = list(col.find(filt).sort('published_at', -1).skip(skip).limit(limit))
    pages = -(-total // limit) if total else 1  # ceil division without importing math

    return {
        'articles': docs,
        'pagination': {'page': page, 'pages': pages, 'total': total, 'limit': limit},
    }


def get_article(tenant_id: str, article_id: str) -> Optional[Dict]:
    col = get_articles_collection(tenant_id)
    return col.find_one({'tenant_id': tenant_id, 'article_id': article_id})


def list_sources(tenant_id: str) -> Dict:
    """Filter options for the UI.

    Sources come from the REGISTRY (News_URLs.json), not from whatever has
    been scraped so far — otherwise every filter dropdown is empty until the
    first scrape completes, which is exactly backwards: the user needs those
    options to decide what to scrape. Each entry carries this tenant's
    current article count so the UI can show which sources actually have
    data.

    Districts are the exception: a district is DETECTED per article
    (processing/location.py), not a registry attribute, so those can only
    come from what has actually been persisted.
    """
    col = get_articles_collection(tenant_id)

    counts = {
        row['_id']: row['count']
        for row in col.aggregate([
            {'$match': {'tenant_id': tenant_id}},
            {'$group': {'_id': '$source_id', 'count': {'$sum': 1}}},
        ])
    }

    sources = [
        {
            'source_id': s.id,
            'source': s.name,
            'country': s.country,
            'language': s.language,
            'state': s.state,
            'count': counts.get(s.id, 0),
        }
        for s in list_active_sources()
    ]
    sources.sort(key=lambda s: (s['source'] or '').lower())

    districts = sorted(d for d in col.distinct('district', {'tenant_id': tenant_id}) if d)

    return {'sources': sources, 'districts': districts}


def count_articles(tenant_id: str) -> int:
    col = get_articles_collection(tenant_id)
    return col.count_documents({'tenant_id': tenant_id})
