"""
Per-tenant language tests for the engine.

    python -m unittest test_languages -v

No Mongo and no network: the two loaders that touch the database are stubbed, and
process_feed is replaced with a recorder. What is under test is the decision —
which languages this tenant has, which feeds that selects, and what language an
article is filed under — not the fetching.

The guarantee these exist to protect: a client's configured languages decide what
the engine goes and gets, and nothing is ever labelled English merely because its
language could not be identified.
"""

import unittest
from unittest import mock

import tenant_languages as TL
import political_rss as R
from political_config import RSS_FEEDS


def tenant_doc(state=None, political=None):
    doc = {}
    if state is not None:
        doc['state_config'] = {'monitoring_languages': state}
    if political is not None:
        doc['political_config'] = {'monitoring_languages': political}
    return doc


class FakeDB:
    """Minimal stand-in for get_db()[collection].find_one()."""

    def __init__(self, doc):
        self._doc = doc

    def __getitem__(self, _name):
        return self

    def find_one(self, *_a, **_kw):
        return self._doc


# ── A. the resolver and its pure helpers ─────────────────────────────────────

class TestResolver(unittest.TestCase):

    def setUp(self):
        TL._cache['value'] = None
        TL._cache['at'] = 0.0

    def test_a1_script_resolves_to_the_clients_language(self):
        self.assertEqual(TL.detect_script_language('ਵੋਟ ਪਾਓ', ['pa', 'en']), 'pa')

    def test_a2_script_the_client_does_not_monitor_is_unknown_not_english(self):
        # The old engine returned 'en' here. 'unknown' and 'en' are different
        # claims and only one of them is true.
        self.assertEqual(TL.detect_script_language('ਵੋਟ ਪਾਓ', ['te', 'en']), 'unknown')

    def test_a3_same_script_different_answer_per_client(self):
        self.assertEqual(TL.detect_script_language('सभा', ['hi', 'en']), 'hi')
        self.assertEqual(TL.detect_script_language('सभा', ['mr', 'en']), 'mr')

    def test_a4_no_script_is_not_the_same_as_unplaceable(self):
        self.assertEqual(TL.detect_script_language('election rally', ['pa', 'en']), '')

    def test_a5_an_unlisted_code_labels_as_itself(self):
        self.assertEqual(TL.label_for('pa'), 'Punjabi')
        self.assertEqual(TL.label_for('zz'), 'ZZ')
        self.assertEqual(TL.label_for('unknown'), 'Unknown')

    def test_a6_primary_prefers_english_then_the_first_configured(self):
        self.assertEqual(TL.primary_code(['pa', 'en']), 'en')
        self.assertEqual(TL.primary_code(['pa', 'hi']), 'pa')
        self.assertEqual(TL.primary_code([]), 'en')

    def test_a7_state_config_wins_and_reports_its_source(self):
        with mock.patch.object(TL, 'TENANT_ID', 'tenant-punjab'), \
             mock.patch('DB.mongo_connect.get_registry_db', return_value=FakeDB(
                 tenant_doc(state=['pa', 'en'], political=['te']))):
            got = TL.load_tenant_languages(force=True)
        self.assertEqual(got['codes'], ['pa', 'en'])
        self.assertEqual(got['source'], 'state_config')
        self.assertTrue(got['configured'])

    def test_a8_falls_back_to_political_config(self):
        with mock.patch.object(TL, 'TENANT_ID', 't'), \
             mock.patch('DB.mongo_connect.get_registry_db', return_value=FakeDB(
                 tenant_doc(political=['te', 'en']))):
            got = TL.load_tenant_languages(force=True)
        self.assertEqual(got['codes'], ['te', 'en'])
        self.assertEqual(got['source'], 'political_config')

    def test_a9_unconfigured_tenant_says_so(self):
        with mock.patch.object(TL, 'TENANT_ID', 't'), \
             mock.patch('DB.mongo_connect.get_registry_db', return_value=FakeDB({})):
            got = TL.load_tenant_languages(force=True)
        self.assertEqual(got['codes'], ['en'])
        self.assertFalse(got['configured'])

    def test_a10_wildcard_is_not_a_language_and_dupes_collapse(self):
        with mock.patch.object(TL, 'TENANT_ID', 't'), \
             mock.patch('DB.mongo_connect.get_registry_db', return_value=FakeDB(
                 tenant_doc(state=['PA', 'all', 'pa', ' en ']))):
            got = TL.load_tenant_languages(force=True)
        self.assertEqual(got['codes'], ['pa', 'en'])

    def test_a11_a_db_failure_does_not_pass_as_configuration(self):
        with mock.patch.object(TL, 'TENANT_ID', 't'), \
             mock.patch('DB.mongo_connect.get_registry_db', side_effect=RuntimeError('no mongo')):
            got = TL.load_tenant_languages(force=True)
        self.assertEqual(got['codes'], ['en'])
        self.assertFalse(got['configured'])

    def test_a12_state_slug_from_either_config_and_unknown_keeps_all(self):
        with mock.patch.object(TL, 'TENANT_ID', 't'), \
             mock.patch('DB.mongo_connect.get_registry_db', return_value=FakeDB(
                 {'political_config': {'state': 'ANDHRA PRADESH'}})):
            self.assertEqual(TL.load_tenant_state(), 'andhra-pradesh')
        with mock.patch.object(TL, 'TENANT_ID', 't'), \
             mock.patch('DB.mongo_connect.get_registry_db', return_value=FakeDB(
                 {'state_config': {'state_slug': 'telangana'}, 'political_config': {'state': 'X'}})):
            self.assertEqual(TL.load_tenant_state(), 'telangana')
        with mock.patch.object(TL, 'TENANT_ID', 't'), \
             mock.patch('DB.mongo_connect.get_registry_db', side_effect=RuntimeError('no mongo')):
            self.assertEqual(TL.load_tenant_state(), '')


# ── B. what the engine does with it ──────────────────────────────────────────

class TestArticleLanguage(unittest.TestCase):

    def test_b1_gurmukhi_for_a_punjab_client_is_punjabi(self):
        self.assertEqual(R.detect_language('ਪੰਜਾਬ ਵਿੱਚ ਚੋਣ', ['pa', 'en']), 'pa')

    def test_b2_gurmukhi_for_a_telugu_client_is_unknown_never_english(self):
        self.assertEqual(R.detect_language('ਪੰਜਾਬ ਵਿੱਚ ਚੋਣ', ['te', 'en']), 'unknown')

    def test_b3_latin_is_english_only_when_english_is_monitored(self):
        self.assertEqual(R.detect_language('Assembly election result', ['pa', 'en']), 'en')
        self.assertEqual(R.detect_language('Assembly election result', ['pa']), 'unknown')

    def test_b4_telugu_still_works(self):
        self.assertEqual(R.detect_language('తెలంగాణ ఎన్నికలు', ['te', 'en']), 'te')


class TestArticleFiling(unittest.TestCase):

    def test_b22_script_beats_the_feeds_own_label(self):
        # A Telugu item inside a feed the config labels English.
        self.assertEqual(
            R.resolve_article_language('తెలంగాణ ఎన్నికలు', 'en', ['te', 'en']), 'te')

    def test_b23_the_label_stands_when_there_is_no_script(self):
        # Romanized Telugu: Latin characters, so no script evidence. The feed
        # said Telugu and the client monitors Telugu, so Telugu it is.
        self.assertEqual(
            R.resolve_article_language('Telangana ennikalu', 'te', ['te', 'en']), 'te')

    def test_b24_a_label_the_client_does_not_monitor_is_not_honoured(self):
        self.assertEqual(
            R.resolve_article_language('Some headline', 'hi', ['pa']), 'unknown')

    def test_b24b_latin_falls_to_english_only_when_no_label_applies(self):
        # Feed labelled Telugu, client does not monitor Telugu, but does monitor
        # English: the label cannot be honoured, so English is the last resort.
        self.assertEqual(
            R.resolve_article_language('Some headline', 'te', ['pa', 'en']), 'en')

    def test_b24c_a_foreign_script_is_unknown_whatever_the_label_says(self):
        # Tamil text in a feed labelled English, for a Punjab client: we know it
        # is not Punjabi and not English, so neither may be claimed.
        self.assertEqual(
            R.resolve_article_language('தேர்தல் முடிவு', 'en', ['pa', 'en']), 'unknown')

    def test_b25_translation_covers_every_language_but_english(self):
        self.assertTrue(R.needs_translation('pa'))
        self.assertTrue(R.needs_translation('te'))
        self.assertFalse(R.needs_translation('en'))

    def test_b26_an_unidentified_article_is_not_sent_for_translation(self):
        self.assertFalse(R.needs_translation('unknown'))
        self.assertFalse(R.needs_translation(''))


class TestKeywordGrouping(unittest.TestCase):

    def test_b5_a_keyword_goes_to_the_language_it_is_filed_under(self):
        got = R.group_keywords_by_language(
            [{'keyword': 'ਵੋਟ', 'language': 'pa'}, {'keyword': 'poll', 'language': 'en'}],
            ['pa', 'en'])
        self.assertEqual(got, {'pa': ['ਵੋਟ'], 'en': ['poll']})

    def test_b6_a_wildcard_keyword_is_placed_by_its_script(self):
        got = R.group_keywords_by_language(
            [{'keyword': 'ਵੋਟ', 'language': 'all'}], ['pa', 'en'])
        self.assertEqual(got, {'pa': ['ਵੋਟ']})

    def test_b7_a_wildcard_latin_keyword_goes_to_the_default_edition(self):
        got = R.group_keywords_by_language(
            [{'keyword': 'rally', 'language': 'all'}], ['pa', 'en'])
        self.assertEqual(got, {'en': ['rally']})

    def test_b8_a_keyword_in_a_dropped_language_is_never_discarded(self):
        # 'ta' was removed from this client's config. The term still has to be
        # searched for — losing it silently would look like the keyword was saved
        # and simply never matched anything.
        got = R.group_keywords_by_language(
            [{'keyword': 'kovai', 'language': 'ta'}], ['pa', 'en'])
        self.assertEqual(got, {'en': ['kovai']})

    def test_b9_blank_language_does_not_crash_or_vanish(self):
        got = R.group_keywords_by_language(
            [{'keyword': 'poll'}, {'keyword': '', 'language': 'pa'}], ['pa', 'en'])
        self.assertEqual(got, {'en': ['poll']})


class TestFeedBuilding(unittest.TestCase):

    def test_b10_keyword_feeds_use_the_language_s_own_edition(self):
        with mock.patch.object(R, 'load_keyword_docs',
                               return_value=[{'keyword': 'ਵੋਟ', 'language': 'pa'}]):
            feeds = R.build_keyword_feeds(['pa', 'en'])
        self.assertEqual(len(feeds), 1)
        self.assertIn('hl=pa', feeds[0]['url'])
        self.assertIn('ceid=IN%3Apa', feeds[0]['url'].replace(':', '%3A'))
        self.assertEqual(feeds[0]['language'], 'pa')

    def test_b11_english_keeps_the_regional_english_edition(self):
        with mock.patch.object(R, 'load_keyword_docs',
                               return_value=[{'keyword': 'poll', 'language': 'en'}]):
            feeds = R.build_keyword_feeds(['pa', 'en'])
        self.assertIn('hl=en-IN', feeds[0]['url'])

    def test_b12_no_keywords_means_no_keyword_feeds(self):
        with mock.patch.object(R, 'load_keyword_docs', return_value=[]):
            self.assertEqual(R.build_keyword_feeds(['pa', 'en']), [])

    def test_b13_the_cap_does_not_starve_a_language(self):
        # Two languages, four batches each, cap of 2: both must appear. A plain
        # concatenation would spend the whole cap on the first language.
        docs = ([{'keyword': f'ਕ{i}', 'language': 'pa'} for i in range(24)]
                + [{'keyword': f'k{i}', 'language': 'en'} for i in range(24)])
        with mock.patch.object(R, 'load_keyword_docs', return_value=docs), \
             mock.patch.object(R, 'MAX_KEYWORD_FEEDS', 2):
            feeds = R.build_keyword_feeds(['pa', 'en'])
        self.assertEqual(len(feeds), 2)
        self.assertEqual({f['language'] for f in feeds}, {'pa', 'en'})

    def test_b14_batching_splits_long_keyword_lists(self):
        docs = [{'keyword': f'k{i}', 'language': 'en'} for i in range(13)]
        with mock.patch.object(R, 'load_keyword_docs', return_value=docs), \
             mock.patch.object(R, 'KEYWORDS_PER_FEED', 6), \
             mock.patch.object(R, 'MAX_KEYWORD_FEEDS', 0):
            feeds = R.build_keyword_feeds(['en'])
        self.assertEqual(len(feeds), 3)

    def test_b15_tenant_query_feeds_cover_every_configured_language(self):
        with mock.patch.dict('os.environ', {'TENANT_NEWS_QUERIES': 'Some Leader'}):
            feeds = R.build_tenant_query_feeds(['pa', 'en'])
        self.assertEqual(len(feeds), 2)
        self.assertEqual({f['language'] for f in feeds}, {'pa', 'en'})
        self.assertTrue(any('hl=pa' in f['url'] for f in feeds))

    def test_b16_locale_mapping(self):
        self.assertEqual(R.google_news_locale('en'), ('en-IN', 'IN:en'))
        self.assertEqual(R.google_news_locale('pa'), ('pa', 'IN:pa'))

    def test_b17_accept_language_follows_the_client(self):
        self.assertTrue(R.accept_language_header(['pa', 'en']).startswith('pa'))
        self.assertIn('en-IN', R.accept_language_header(['en', 'pa']))


class TestFeedSelection(unittest.TestCase):

    def _run(self, codes):
        seen = []
        with mock.patch.object(R, 'load_tenant_languages',
                               return_value={'codes': codes, 'configured': True,
                                             'source': 'state_config'}), \
             mock.patch.object(R, 'load_keyword_docs', return_value=[]), \
             mock.patch.dict('os.environ', {'TENANT_NEWS_QUERIES': ''}), \
             mock.patch.object(R, 'process_feed',
                               side_effect=lambda cfg, allowed=None: seen.append(cfg) or 0), \
             mock.patch.object(R.time, 'sleep'):
            R.run_all_feeds()
        return seen

    def test_b18_a_telugu_feed_is_not_fetched_for_a_punjab_client(self):
        seen = self._run(['pa', 'en'])
        self.assertEqual({f['language'] for f in seen}, {'en'})
        self.assertTrue(any(f['language'] == 'te' for f in RSS_FEEDS),
                        'fixture check: config should still carry Telugu feeds')

    def test_b19_a_telugu_client_gets_the_telugu_feeds(self):
        seen = self._run(['te', 'en'])
        self.assertEqual({f['language'] for f in seen}, {'te', 'en'})

    def test_b20_a_client_monitoring_only_hindi_gets_only_hindi(self):
        seen = self._run(['hi'])
        self.assertEqual({f['language'] for f in seen}, {'hi'})

    def test_b21_nothing_matching_means_nothing_fetched(self):
        # No configured feed is Punjabi and the tenant has no keywords: the engine
        # must fetch nothing rather than fall back to somebody else's language.
        seen = self._run(['pa'])
        self.assertEqual(seen, [])


if __name__ == '__main__':
    unittest.main()
