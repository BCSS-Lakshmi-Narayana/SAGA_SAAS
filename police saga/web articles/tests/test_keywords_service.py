"""
services/keywords_service.py — validation, normalization, Unicode handling,
uniqueness and per-tenant isolation.

Runs against tests/fake_mongo.py rather than a live MongoDB, keeping this
offline like the rest of tests/. The fake implements the real semantics of the
query and update operators the service relies on, so the uniqueness rules are
genuinely exercised rather than assumed.
"""

import pytest

from services import keywords_service as ks
from tests.fake_mongo import DuplicateKeyError, FakeTenantCollections

TENANT_A = 'tenant-a-uuid'
TENANT_B = 'tenant-b-uuid'


@pytest.fixture
def collections(monkeypatch):
    """A separate fake collection per tenant, wired in place of the real
    tenant-routed one."""
    fake = FakeTenantCollections()
    monkeypatch.setattr(ks, 'get_keywords_collection', fake)
    monkeypatch.setattr(ks, 'DuplicateKeyError', DuplicateKeyError)
    for tenant in (TENANT_A, TENANT_B):
        ks.ensure_indexes(tenant)
    return fake


def values(tenant, language=None):
    out = []
    for section in ks.list_keywords(tenant)['languages']:
        if language and section['language'] != language:
            continue
        out.extend(k['value'] for k in section['keywords'])
    return out


# ── Normalization ────────────────────────────────────────────────────────────

class TestNormalization:
    def test_trims_and_collapses_whitespace(self):
        assert ks.normalize_text('  BRICS  ') == 'BRICS'
        assert ks.normalize_text('New   Delhi') == 'New Delhi'
        assert ks.normalize_text('\tModi\n') == 'Modi'

    def test_is_deterministic(self):
        assert ks.normalize_text(' BRICS ') == ks.normalize_text('BRICS')
        assert ks.match_key('BRICS') == ks.match_key('brics') == 'brics'

    def test_preserves_telugu_and_hindi_unchanged(self):
        for value in ('తెలంగాణ', 'కాంగ్రెస్', 'ఎన్నికలు', 'ప్రభుత్వం', 'कांग्रेस'):
            assert ks.normalize_text(f'  {value} ') == value
            # A caseless script has nothing to fold — the key IS the value.
            assert ks.match_key(value) == value

    def test_does_not_strip_non_ascii(self):
        assert ks.normalize_text('తెలంగాణ') != ''
        assert '?' not in ks.normalize_text('తెలంగాణ')

    def test_keyword_ids_are_stable_and_distinct(self):
        assert ks.keyword_id('English', 'BRICS') == ks.keyword_id('English', 'brics')
        assert ks.keyword_id('English', 'BRICS') != ks.keyword_id('Telugu', 'BRICS')
        assert ks.keyword_id('English', 'BRICS') != ks.keyword_id('English', 'Modi')

    def test_keyword_id_separator_prevents_collisions(self):
        assert ks.keyword_id('en', 'glishx') != ks.keyword_id('english', 'x')


# ── Languages ────────────────────────────────────────────────────────────────

class TestLanguages:
    def test_add_language_creates_an_empty_section(self, collections):
        out = ks.add_language(TENANT_A, 'English')
        assert out['language'] == 'English'
        assert out['count'] == 0
        assert out['keywords'] == []
        assert out['enabled'] is True

    def test_duplicate_language_is_rejected(self, collections):
        ks.add_language(TENANT_A, 'English')
        with pytest.raises(ks.KeywordError) as exc:
            ks.add_language(TENANT_A, 'English')
        assert exc.value.status_code == 409

    def test_duplicate_language_is_case_insensitive(self, collections):
        ks.add_language(TENANT_A, 'English')
        with pytest.raises(ks.KeywordError):
            ks.add_language(TENANT_A, '  english  ')

    def test_empty_language_is_rejected(self, collections):
        for bad in ('', '   ', None):
            with pytest.raises(ks.KeywordError, match='Language is required'):
                ks.add_language(TENANT_A, bad)

    def test_overlong_language_is_rejected(self, collections):
        with pytest.raises(ks.KeywordError, match='at most'):
            ks.add_language(TENANT_A, 'x' * (ks.MAX_LANGUAGE_LENGTH + 1))

    def test_language_cap_is_enforced(self, collections):
        for n in range(ks.MAX_LANGUAGES_PER_TENANT):
            ks.add_language(TENANT_A, f'Language{n}')
        with pytest.raises(ks.KeywordError, match='languages are supported'):
            ks.add_language(TENANT_A, 'OneTooMany')

    def test_remove_language_removes_only_that_language(self, collections):
        ks.add_keyword(TENANT_A, 'English', 'BRICS')
        ks.add_keyword(TENANT_A, 'Telugu', 'తెలంగాణ')
        ks.add_keyword(TENANT_A, 'Hindi', 'कांग्रेस')

        removed = ks.remove_language(TENANT_A, 'Telugu')

        assert removed['language'] == 'Telugu'
        assert removed['removed_keywords'] == 1
        remaining = {s['language'] for s in ks.list_keywords(TENANT_A)['languages']}
        assert remaining == {'English', 'Hindi'}
        assert values(TENANT_A) == ['BRICS', 'कांग्रेस']

    def test_remove_unknown_language_is_404(self, collections):
        with pytest.raises(ks.KeywordError) as exc:
            ks.remove_language(TENANT_A, 'Klingon')
        assert exc.value.status_code == 404


# ── Keywords ─────────────────────────────────────────────────────────────────

class TestKeywords:
    def test_add_keyword_creates_the_language_section(self, collections):
        out = ks.add_keyword(TENANT_A, 'English', 'BRICS')
        assert out['value'] == 'BRICS'
        assert out['language'] == 'English'
        assert out['id'] == ks.keyword_id('English', 'BRICS')
        assert values(TENANT_A, 'English') == ['BRICS']

    def test_add_keyword_trims_whitespace(self, collections):
        ks.add_keyword(TENANT_A, 'English', '   BRICS   ')
        assert values(TENANT_A, 'English') == ['BRICS']

    def test_empty_keyword_is_rejected(self, collections):
        for bad in ('', '   ', '\t\n', None):
            with pytest.raises(ks.KeywordError, match='Keyword is required'):
                ks.add_keyword(TENANT_A, 'English', bad)

    def test_overlong_keyword_is_rejected(self, collections):
        with pytest.raises(ks.KeywordError, match='at most'):
            ks.add_keyword(TENANT_A, 'English', 'x' * (ks.MAX_KEYWORD_LENGTH + 1))

    def test_duplicate_keyword_is_rejected(self, collections):
        ks.add_keyword(TENANT_A, 'English', 'BRICS')
        with pytest.raises(ks.KeywordError) as exc:
            ks.add_keyword(TENANT_A, 'English', 'BRICS')
        assert exc.value.status_code == 409
        assert values(TENANT_A, 'English') == ['BRICS']

    def test_duplicate_keyword_is_case_insensitive(self, collections):
        ks.add_keyword(TENANT_A, 'English', 'BRICS')
        with pytest.raises(ks.KeywordError, match='already exists'):
            ks.add_keyword(TENANT_A, 'English', 'brics')
        assert values(TENANT_A, 'English') == ['BRICS']

    def test_same_keyword_in_a_different_language_is_allowed(self, collections):
        ks.add_keyword(TENANT_A, 'English', 'Telangana')
        ks.add_keyword(TENANT_A, 'Telugu', 'Telangana')
        assert values(TENANT_A, 'English') == ['Telangana']
        assert values(TENANT_A, 'Telugu') == ['Telangana']

    def test_unicode_keywords_round_trip(self, collections):
        for value in ('తెలంగాణ', 'కాంగ్రెస్', 'ఎన్నికలు', 'ప్రభుత్వం'):
            ks.add_keyword(TENANT_A, 'Telugu', value)
        assert values(TENANT_A, 'Telugu') == ['తెలంగాణ', 'కాంగ్రెస్', 'ఎన్నికలు', 'ప్రభుత్వం']

    def test_duplicate_unicode_keyword_is_rejected(self, collections):
        ks.add_keyword(TENANT_A, 'Telugu', 'తెలంగాణ')
        with pytest.raises(ks.KeywordError, match='already exists'):
            ks.add_keyword(TENANT_A, 'Telugu', '  తెలంగాణ  ')

    def test_keyword_cap_per_language_is_enforced(self, collections):
        for n in range(ks.MAX_KEYWORDS_PER_LANGUAGE):
            ks.add_keyword(TENANT_A, 'English', f'kw{n}')
        with pytest.raises(ks.KeywordError, match='keywords per language'):
            ks.add_keyword(TENANT_A, 'English', 'one-too-many')

    def test_remove_keyword_by_id(self, collections):
        added = ks.add_keyword(TENANT_A, 'English', 'BRICS')
        ks.add_keyword(TENANT_A, 'English', 'Modi')

        removed = ks.remove_keyword(TENANT_A, added['id'])

        assert removed['value'] == 'BRICS'
        assert values(TENANT_A, 'English') == ['Modi']

    def test_remove_unicode_keyword_by_id(self, collections):
        added = ks.add_keyword(TENANT_A, 'Telugu', 'తెలంగాణ')
        ks.add_keyword(TENANT_A, 'Telugu', 'ఎన్నికలు')

        ks.remove_keyword(TENANT_A, added['id'])

        assert values(TENANT_A, 'Telugu') == ['ఎన్నికలు']

    def test_removing_a_keyword_keeps_the_arrays_in_step(self, collections):
        ks.add_keyword(TENANT_A, 'English', 'BRICS')
        ks.add_keyword(TENANT_A, 'English', 'Modi')
        ks.remove_keyword(TENANT_A, ks.keyword_id('English', 'BRICS'))

        doc = collections(TENANT_A).find_one({'tenant_id': TENANT_A})
        assert doc['keywords'] == ['Modi']
        assert doc['keyword_keys'] == ['modi']
        # Re-adding must now be allowed: a stale key would have blocked it.
        ks.add_keyword(TENANT_A, 'English', 'BRICS')
        assert values(TENANT_A, 'English') == ['Modi', 'BRICS']

    def test_remove_unknown_keyword_is_404(self, collections):
        with pytest.raises(ks.KeywordError) as exc:
            ks.remove_keyword(TENANT_A, 'deadbeefdeadbeef')
        assert exc.value.status_code == 404

    def test_remove_keyword_requires_an_id(self, collections):
        with pytest.raises(ks.KeywordError, match='Keyword id is required'):
            ks.remove_keyword(TENANT_A, '')


# ── Document shape ───────────────────────────────────────────────────────────

class TestDocumentShape:
    def test_stored_document_matches_the_agreed_schema(self, collections):
        ks.add_keyword(TENANT_A, 'English', 'BRICS')
        doc = collections(TENANT_A).find_one({'tenant_id': TENANT_A})

        assert doc['tenant_id'] == TENANT_A
        assert doc['language'] == 'English'
        assert doc['keywords'] == ['BRICS']
        assert doc['enabled'] is True
        assert doc['created_at'] is not None
        assert doc['updated_at'] is not None

    def test_every_document_carries_its_tenant_id(self, collections):
        ks.add_keyword(TENANT_A, 'English', 'BRICS')
        ks.add_keyword(TENANT_A, 'Telugu', 'తెలంగాణ')
        for doc in collections(TENANT_A).docs:
            assert doc['tenant_id'] == TENANT_A

    def test_no_analysis_fields_are_stored(self, collections):
        """A keyword is a literal string, never a score or a model output."""
        ks.add_keyword(TENANT_A, 'English', 'BRICS')
        doc = collections(TENANT_A).find_one({'tenant_id': TENANT_A})
        for field in ('sentiment', 'sentiment_score', 'embedding', 'vector',
                      'classification', 'llm_score', 'analysis'):
            assert field not in doc


# ── Disabled configuration ───────────────────────────────────────────────────

class TestDisabledConfiguration:
    def test_disabled_section_is_still_listed_for_the_admin_screen(self, collections):
        ks.add_keyword(TENANT_A, 'English', 'BRICS')
        collections(TENANT_A).find_one({'tenant_id': TENANT_A})['enabled'] = False

        sections = ks.list_keywords(TENANT_A)['languages']

        assert len(sections) == 1
        assert sections[0]['enabled'] is False
        assert sections[0]['count'] == 1

    def test_disabled_section_is_not_offered_for_filtering(self, collections):
        ks.add_keyword(TENANT_A, 'English', 'BRICS')
        ks.add_keyword(TENANT_A, 'Telugu', 'తెలంగాణ')
        collections(TENANT_A).find_one({'language_key': 'english'})['enabled'] = False

        filterable = [k['value'] for k in ks.filterable_keywords(TENANT_A)]

        assert filterable == ['తెలంగాణ']


# ── Tenant isolation ─────────────────────────────────────────────────────────

class TestTenantIsolation:
    """The scenario from the brief, asserted in both directions."""

    @pytest.fixture(autouse=True)
    def two_tenants(self, collections):
        ks.add_keyword(TENANT_A, 'English', 'BRICS')
        ks.add_keyword(TENANT_A, 'Telugu', 'తెలంగాణ')
        ks.add_keyword(TENANT_B, 'English', 'Elections')
        return collections

    def test_tenant_a_sees_only_its_own_keywords(self):
        assert sorted(values(TENANT_A)) == sorted(['BRICS', 'తెలంగాణ'])
        assert 'Elections' not in values(TENANT_A)

    def test_tenant_b_sees_only_its_own_keywords(self):
        assert values(TENANT_B) == ['Elections']
        assert 'BRICS' not in values(TENANT_B)
        assert 'తెలంగాణ' not in values(TENANT_B)

    def test_each_tenant_has_its_own_language_sections(self):
        assert {s['language'] for s in ks.list_keywords(TENANT_A)['languages']} == {'English', 'Telugu'}
        assert {s['language'] for s in ks.list_keywords(TENANT_B)['languages']} == {'English'}

    def test_the_same_keyword_may_exist_for_both_tenants_independently(self):
        ks.add_keyword(TENANT_B, 'English', 'BRICS')  # must not clash with A's
        assert 'BRICS' in values(TENANT_B)
        assert values(TENANT_A, 'English') == ['BRICS']

    def test_one_tenant_cannot_remove_another_tenants_keyword(self):
        """B asks to delete the id of A's keyword — ids are hashes, so it is a
        valid-looking id, and it must still not resolve inside B's data."""
        a_keyword_id = ks.keyword_id('English', 'BRICS')
        with pytest.raises(ks.KeywordError) as exc:
            ks.remove_keyword(TENANT_B, a_keyword_id)
        assert exc.value.status_code == 404
        assert values(TENANT_A, 'English') == ['BRICS']

    def test_one_tenant_cannot_remove_another_tenants_language(self):
        with pytest.raises(ks.KeywordError) as exc:
            ks.remove_language(TENANT_B, 'Telugu')  # only A has Telugu
        assert exc.value.status_code == 404
        assert values(TENANT_A, 'Telugu') == ['తెలంగాణ']

    def test_removing_a_language_in_one_tenant_leaves_the_other_intact(self):
        ks.add_keyword(TENANT_B, 'Telugu', 'ఎన్నికలు')
        ks.remove_language(TENANT_B, 'Telugu')

        assert values(TENANT_A, 'Telugu') == ['తెలంగాణ']
        assert values(TENANT_B) == ['Elections']

    def test_every_read_is_scoped_by_tenant_id(self, collections):
        """Belt and braces: even if two tenants shared one physical collection
        (shared mode), the tenant_id filter alone must separate them."""
        shared = collections(TENANT_A)
        for doc in collections(TENANT_B).docs:
            shared.docs.append(doc)

        # Both tenants now resolve to the same collection object.
        collections.by_tenant[TENANT_B] = shared

        assert sorted(values(TENANT_A)) == sorted(['BRICS', 'తెలంగాణ'])
        assert values(TENANT_B) == ['Elections']
