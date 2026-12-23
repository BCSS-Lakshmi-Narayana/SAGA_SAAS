"""
tenant_languages — which languages THIS tenant works in.

Mirror of backend/src/services/tenantLanguageService.js. The app and the engine
must agree on one answer: the app renders a `pa` bucket only if Super Admin
provisioned `pa`, and the engine must then actually go and fetch Punjabi, or the
bucket stays permanently empty and reads as "no Punjabi coverage exists".

── THE AUTHORITY IS SUPER ADMIN ──────────────────────────────────────────────
`tenants.state_config.monitoring_languages` (falling back to `political_config`),
exactly as the Node service reads it. Nothing here invents a language and nothing
here writes one back.

── WHY THE SCRIPT TABLE IS NOT A LANGUAGE TABLE ──────────────────────────────
A Unicode range identifies a SCRIPT. Devanagari carries Hindi, Marathi, Nepali,
Konkani, Maithili and more, and no range can separate them. The tenant's own list
is the tiebreaker: Devanagari is Hindi for a Hindi client and Marathi for a
Marathi one. A script this client does not monitor returns 'unknown' rather than
being forced into a language they never asked for.

pymongo is imported INSIDE load_tenant_languages so the pure helpers above it can
be imported and tested without a database or a driver installed.
"""

import os
import re

# Tenant this engine instance runs for. One process per tenant; see political_rss.
TENANT_ID = os.getenv('TENANT_ID', '').strip()

# How long a resolved list is reused within one process. The scrape loop calls
# load_tenant_languages(force=True) at the top of every cycle, so a Super Admin
# change lands on the next cycle without a restart; the TTL only covers repeated
# calls inside a single cycle.
TTL_SECONDS = int(os.getenv('TENANT_LANGUAGES_TTL', '300') or 300)

# Readable names. PRESENTATION ONLY — adding a code here grants nothing and
# omitting one forbids nothing. An unlisted code is shown as itself, uppercased,
# never remapped to English.
DISPLAY_NAMES = {
    'en': 'English',   'hi': 'Hindi',      'te': 'Telugu',    'ta': 'Tamil',
    'kn': 'Kannada',   'ml': 'Malayalam',  'mr': 'Marathi',   'bn': 'Bengali',
    'gu': 'Gujarati',  'pa': 'Punjabi',    'or': 'Odia',      'as': 'Assamese',
    'ur': 'Urdu',      'ne': 'Nepali',     'sd': 'Sindhi',    'ks': 'Kashmiri',
    'kok': 'Konkani',  'mni': 'Manipuri',  'sat': 'Santali',  'doi': 'Dogri',
    'mai': 'Maithili', 'brx': 'Bodo',      'hne': 'Chhattisgarhi',
    'bho': 'Bhojpuri', 'sa': 'Sanskrit',
}

# "We could not tell." Kept distinct from every real language: filing an
# unidentified article as English hides it behind the English filter.
UNKNOWN_CODE = 'unknown'

# 'all' is a keyword wildcard, not a language a document can be written in.
WILDCARD_CODE = 'all'

# Script -> the languages that use it. Devanagari LAST: it is the broadest, and
# several of the ranges above share diacritics with it.
SCRIPTS = [
    (re.compile(r'[\u0A00-\u0A7F]'), ['pa']),                                 # Gurmukhi
    (re.compile(r'[\u0C00-\u0C7F]'), ['te']),                                 # Telugu
    (re.compile(r'[\u0B80-\u0BFF]'), ['ta']),                                 # Tamil
    (re.compile(r'[\u0C80-\u0CFF]'), ['kn']),                                 # Kannada
    (re.compile(r'[\u0D00-\u0D7F]'), ['ml']),                                 # Malayalam
    (re.compile(r'[\u0A80-\u0AFF]'), ['gu']),                                 # Gujarati
    (re.compile(r'[\u0B00-\u0B7F]'), ['or']),                                 # Odia
    (re.compile(r'[\u0980-\u09FF]'), ['bn', 'as', 'mni']),                    # Bengali-Assamese
    (re.compile(r'[\u1C50-\u1C7F]'), ['sat']),                                # Ol Chiki
    (re.compile(r'[\u0600-\u06FF\u0750-\u077F]'), ['ur', 'ks', 'sd']),        # Perso-Arabic
    (re.compile(r'[\u0900-\u097F]'),
     ['hi', 'mr', 'ne', 'kok', 'mai', 'bho', 'hne', 'doi', 'brx', 'sa']),     # Devanagari
]


def normalize_code(raw) -> str:
    return str(raw or '').strip().lower()


def label_for(code) -> str:
    c = normalize_code(code)
    if not c:
        return ''
    if c == UNKNOWN_CODE:
        return 'Unknown'
    if c == WILDCARD_CODE:
        return 'All languages'
    return DISPLAY_NAMES.get(c, c.upper())


def detect_script_language(text: str, allowed_codes=()) -> str:
    """The language `text` is written in, as far as its script can say.

    Returns a code from `allowed_codes` when the script belongs to one of them,
    UNKNOWN_CODE when the script is identified but this client monitors none of
    its languages, and '' when the text is in no listed script at all (Latin,
    digits, punctuation) — which is a different fact from "unplaceable".
    """
    t = str(text or '')
    allowed = [normalize_code(c) for c in allowed_codes]
    for pattern, codes in SCRIPTS:
        if not pattern.search(t):
            continue
        for c in codes:
            if c in allowed:
                return c
        return UNKNOWN_CODE
    return ''


def primary_code(codes) -> str:
    """The code to use when one must be picked and nothing identifies the text.

    English when the client monitors it (the common case for Latin text and for
    wildcard keywords), otherwise their first configured language.
    """
    codes = [normalize_code(c) for c in codes if normalize_code(c)]
    if 'en' in codes:
        return 'en'
    return codes[0] if codes else 'en'


_cache = {'value': None, 'at': 0.0}


def load_tenant_state() -> str:
    """This tenant's state as a slug ('andhra-pradesh'), or '' when unknown.

    Feeds tagged with a "state" are fetched only for a tenant in that state; an
    unknown state keeps every feed rather than silently narrowing coverage.
    """
    if not TENANT_ID:
        return ''
    try:
        from DB.mongo_connect import get_registry_db
        doc = get_registry_db()['tenants'].find_one(
            {'id': TENANT_ID},
            {'state_config.state_slug': 1, 'state_config.state': 1, 'political_config.state': 1},
        ) or {}
        sc = doc.get('state_config') or {}
        raw = sc.get('state_slug') or sc.get('state') or (doc.get('political_config') or {}).get('state') or ''
        return re.sub(r'[^a-z0-9]+', '-', str(raw).strip().lower()).strip('-')
    except Exception as e:
        print(f'[STATE] Could not read the state for tenant={TENANT_ID}: {e}. Keeping every feed.')
        return ''


def load_tenant_languages(force: bool = False) -> dict:
    """This tenant's languages: {'codes', 'configured', 'source'}.

    `configured: False` means nobody provisioned this tenant and the list is a
    fallback to English. Reported rather than hidden so the log can say so — an
    engine silently scraping English for a Punjab client is a provisioning gap,
    not a fact about their coverage.
    """
    import time
    if not force and _cache['value'] is not None and (time.time() - _cache['at']) < TTL_SECONDS:
        return _cache['value']

    fallback = {'codes': ['en'], 'configured': False, 'source': 'fallback'}
    value = fallback

    if not TENANT_ID:
        print('[LANG] TENANT_ID not set — defaulting to English only. '
              'Set TENANT_ID so the engine reads this tenant\'s monitoring_languages.')
    else:
        try:
            from DB.mongo_connect import get_registry_db
            doc = get_registry_db()['tenants'].find_one(
                {'id': TENANT_ID},
                {'state_config.monitoring_languages': 1,
                 'political_config.monitoring_languages': 1},
            ) or {}

            # state_config first: a state tenant is provisioned through it, and a
            # tenant converted from political to state carries both.
            from_state = (doc.get('state_config') or {}).get('monitoring_languages')
            from_political = (doc.get('political_config') or {}).get('monitoring_languages')
            raw = from_state if isinstance(from_state, list) and from_state else (
                from_political if isinstance(from_political, list) and from_political else [])

            codes, seen = [], set()
            for c in (normalize_code(x) for x in raw):
                if c and c != WILDCARD_CODE and c not in seen:
                    seen.add(c)
                    codes.append(c)

            if codes:
                value = {
                    'codes': codes,
                    'configured': True,
                    'source': 'state_config' if (isinstance(from_state, list) and from_state)
                              else 'political_config',
                }
            else:
                print(f'[LANG] tenant={TENANT_ID} has no monitoring_languages configured — '
                      'falling back to English only. Set it in Super Admin.')
        except Exception as e:
            # A database hiccup must not silently narrow coverage to English and
            # look like configuration, so it says which it was.
            print(f'[LANG] Could not read monitoring_languages for tenant={TENANT_ID}: {e}. '
                  'Falling back to English only for this cycle.')

    _cache['value'] = value
    _cache['at'] = time.time()
    return value
