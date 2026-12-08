"""
Filtering the Articles Feed by a saved keyword
(services/tenant_articles_service.py::list_articles).

Backed by tests/fake_mongo.py, whose _matches() applies a compiled regex the
same way MongoDB applies a $regex — so these assert real matching behaviour,
not a restatement of the query dict. The two things that matter here are that
matching is deterministic and literal (no LLM, no fuzzy similarity), and that
`keyword` and `search` remain separate inputs that AND together.
"""

import pytest

from services import tenant_articles_service as tas
from tests.fake_mongo import FakeTenantCollections

TENANT_A = 'tenant-a-uuid'
TENANT_B = 'tenant-b-uuid'


def article(tenant, article_id, title='', summary='', content='', source='Test Source'):
    return {
        'tenant_id': tenant, 'article_id': article_id, 'title': title,
        'summary': summary, 'content': content, 'source': source,
        'source_id': 'test_source', 'source_url': f'https://example.test/{article_id}',
        'language': 'English', 'country': 'India', 'state': 'Telangana',
        'district': '', 'location': '', 'published_at': None, 'image_url': '',
    }


@pytest.fixture
def articles(monkeypatch):
    fake = FakeTenantCollections()
    monkeypatch.setattr(tas, 'get_articles_collection', fake)

    fake(TENANT_A).docs.extend([
        article(TENANT_A, 'a1', title='BRICS summit opens in Delhi'),
        article(TENANT_A, 'a2', summary='Leaders discuss brics expansion'),
        article(TENANT_A, 'a3', content='The BRICS bloc issued a statement.'),
        article(TENANT_A, 'a4', title='Unrelated traffic story'),
        article(TENANT_A, 'a5', title='తెలంగాణ పోలీసు నివేదిక'),
        article(TENANT_A, 'a6', source='BRICS Today', title='Sports roundup'),
    ])
    fake(TENANT_B).docs.extend([
        article(TENANT_B, 'b1', title='BRICS coverage for another tenant'),
        article(TENANT_B, 'b2', title='Elections in the north'),
    ])
    return fake


def ids(result):
    return sorted(a['article_id'] for a in result['articles'])


# ── Matching ─────────────────────────────────────────────────────────────────

def test_keyword_matches_title_summary_content_and_source(articles):
    result = tas.list_articles(TENANT_A, keyword='BRICS')
    assert ids(result) == ['a1', 'a2', 'a3', 'a6']
    assert result['pagination']['total'] == 4


def test_keyword_matching_is_case_insensitive(articles):
    assert ids(tas.list_articles(TENANT_A, keyword='brics')) == ['a1', 'a2', 'a3', 'a6']
    assert ids(tas.list_articles(TENANT_A, keyword='BrIcS')) == ['a1', 'a2', 'a3', 'a6']


def test_keyword_matching_is_deterministic(articles):
    """The same input gives the same output every time — no ranking, no model."""
    first = ids(tas.list_articles(TENANT_A, keyword='BRICS'))
    for _ in range(5):
        assert ids(tas.list_articles(TENANT_A, keyword='BRICS')) == first


def test_unicode_keyword_matches(articles):
    assert ids(tas.list_articles(TENANT_A, keyword='తెలంగాణ')) == ['a5']


def test_keyword_is_matched_literally_not_as_a_regex(articles):
    """A keyword containing regex metacharacters must match those characters."""
    articles(TENANT_A).docs.append(article(TENANT_A, 'a7', title='Section 302 (IPC) filed'))

    assert ids(tas.list_articles(TENANT_A, keyword='(IPC)')) == ['a7']
    # '.' must not behave as "any character", or this would match everything.
    assert ids(tas.list_articles(TENANT_A, keyword='a.c')) == []


def test_no_match_returns_an_empty_page(articles):
    result = tas.list_articles(TENANT_A, keyword='nothing-matches-this')
    assert result['articles'] == []
    assert result['pagination']['total'] == 0


def test_keyword_all_is_treated_as_no_filter(articles):
    """'all' is the UI's placeholder value, same convention as every other
    filter on this endpoint."""
    assert len(tas.list_articles(TENANT_A, keyword='all')['articles']) == 6


# ── Keyword and free-text search stay separate ───────────────────────────────

def test_search_alone_behaves_exactly_as_before(articles):
    assert ids(tas.list_articles(TENANT_A, search='BRICS')) == ['a1', 'a2', 'a3', 'a6']


def test_keyword_and_search_combine_with_and(articles):
    articles(TENANT_A).docs.append(
        article(TENANT_A, 'a8', title='BRICS summit', content='Delhi traffic diverted'),
    )
    result = tas.list_articles(TENANT_A, keyword='BRICS', search='traffic')
    assert ids(result) == ['a8']


def test_keyword_and_search_that_share_no_article_return_nothing(articles):
    assert tas.list_articles(TENANT_A, keyword='BRICS', search='Elections')['articles'] == []


def test_keyword_combines_with_the_structured_filters(articles):
    articles(TENANT_A).docs.append(
        dict(article(TENANT_A, 'a9', title='BRICS in Kerala'), state='Kerala'),
    )
    assert ids(tas.list_articles(TENANT_A, keyword='BRICS', state='Kerala')) == ['a9']


# ── Tenant isolation ─────────────────────────────────────────────────────────

def test_keyword_filtering_only_searches_the_requesting_tenants_articles(articles):
    assert ids(tas.list_articles(TENANT_A, keyword='BRICS')) == ['a1', 'a2', 'a3', 'a6']
    assert ids(tas.list_articles(TENANT_B, keyword='BRICS')) == ['b1']


def test_tenant_b_keyword_finds_nothing_in_tenant_a(articles):
    assert ids(tas.list_articles(TENANT_B, keyword='Elections')) == ['b2']
    assert tas.list_articles(TENANT_A, keyword='Elections')['articles'] == []


def test_tenant_filter_is_applied_even_in_a_shared_collection(articles):
    """Shared mode: both tenants in one physical collection, separated only by
    tenant_id — the keyword filter must not leak across it."""
    shared = articles(TENANT_A)
    shared.docs.extend(articles(TENANT_B).docs)
    articles.by_tenant[TENANT_B] = shared

    assert ids(tas.list_articles(TENANT_A, keyword='BRICS')) == ['a1', 'a2', 'a3', 'a6']
    assert ids(tas.list_articles(TENANT_B, keyword='BRICS')) == ['b1']


# ── The feed is otherwise unchanged ──────────────────────────────────────────

def test_listing_without_a_keyword_returns_everything_for_the_tenant(articles):
    result = tas.list_articles(TENANT_A)
    assert result['pagination']['total'] == 6
    assert len(result['articles']) == 6


def test_pagination_still_applies_with_a_keyword(articles):
    result = tas.list_articles(TENANT_A, keyword='BRICS', page=1, limit=2)
    assert len(result['articles']) == 2
    assert result['pagination'] == {'page': 1, 'pages': 2, 'total': 4, 'limit': 2}


# ── The feed defaults to the tenant's configured keywords ────────────────────

class TestConfiguredKeywordRestriction:
    """`keywords=` is the feed's DEFAULT restriction: show only what matches
    something the tenant actually configured — unless the user searches."""

    def test_feed_shows_only_articles_matching_a_configured_keyword(self, articles):
        result = tas.list_articles(TENANT_A, keywords=['BRICS'])
        assert ids(result) == ['a1', 'a2', 'a3', 'a6']

    def test_multiple_configured_keywords_are_ored(self, articles):
        result = tas.list_articles(TENANT_A, keywords=['BRICS', 'తెలంగాణ'])
        assert ids(result) == ['a1', 'a2', 'a3', 'a5', 'a6']

    def test_articles_matching_no_keyword_are_hidden(self, articles):
        result = tas.list_articles(TENANT_A, keywords=['BRICS'])
        assert 'a4' not in ids(result), 'the unrelated traffic story must be filtered out'

    def test_no_configured_keywords_shows_everything(self, articles):
        """The feed must not be blank before anything has been configured."""
        assert len(tas.list_articles(TENANT_A, keywords=[])['articles']) == 6
        assert len(tas.list_articles(TENANT_A, keywords=None)['articles']) == 6

    def test_blank_entries_in_the_configured_set_are_ignored(self, articles):
        assert len(tas.list_articles(TENANT_A, keywords=['', '   '])['articles']) == 6

    def test_restriction_is_case_insensitive(self, articles):
        assert ids(tas.list_articles(TENANT_A, keywords=['brics'])) == ['a1', 'a2', 'a3', 'a6']

    def test_restriction_matches_unicode_keywords(self, articles):
        assert ids(tas.list_articles(TENANT_A, keywords=['తెలంగాణ'])) == ['a5']

    def test_configured_keywords_are_matched_literally(self, articles):
        articles(TENANT_A).docs.append(article(TENANT_A, 'a7', title='Section 302 (IPC)'))
        assert ids(tas.list_articles(TENANT_A, keywords=['(IPC)'])) == ['a7']

    # ── Search lifts the restriction ─────────────────────────────────────────

    def test_search_overrides_the_configured_restriction(self, articles):
        """The whole point of the search box: find something nobody added a
        keyword for. 'traffic' matches no configured keyword, and must still
        be findable."""
        result = tas.list_articles(TENANT_A, search='traffic', keywords=['BRICS'])
        assert ids(result) == ['a4']

    def test_search_can_reach_every_article_regardless_of_keywords(self, articles):
        result = tas.list_articles(TENANT_A, search='Unrelated', keywords=['BRICS', 'Modi'])
        assert ids(result) == ['a4']

    def test_an_explicit_keyword_overrides_the_configured_restriction(self, articles):
        """Picking one keyword from the dropdown narrows to exactly that one,
        not to it AND the whole configured set."""
        result = tas.list_articles(TENANT_A, keyword='తెలంగాణ', keywords=['BRICS'])
        assert ids(result) == ['a5']

    def test_search_and_explicit_keyword_still_and_together(self, articles):
        articles(TENANT_A).docs.append(
            article(TENANT_A, 'a8', title='BRICS summit', content='Delhi traffic diverted'),
        )
        result = tas.list_articles(TENANT_A, search='traffic', keyword='BRICS', keywords=['Modi'])
        assert ids(result) == ['a8']

    # ── Tenancy ──────────────────────────────────────────────────────────────

    def test_the_restriction_never_crosses_tenants(self, articles):
        a = tas.list_articles(TENANT_A, keywords=['BRICS'])
        b = tas.list_articles(TENANT_B, keywords=['BRICS'])
        assert ids(a) == ['a1', 'a2', 'a3', 'a6']
        assert ids(b) == ['b1']

    def test_pagination_totals_reflect_the_restriction(self, articles):
        result = tas.list_articles(TENANT_A, keywords=['BRICS'], page=1, limit=2)
        assert result['pagination']['total'] == 4
        assert len(result['articles']) == 2
