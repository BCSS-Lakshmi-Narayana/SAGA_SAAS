"""
Police Saga configuration for Blura Engine.
RSS feeds and keywords focused on Hyderabad Police, Telangana crime, and law enforcement.
"""

RSS_FEEDS = [
    # ── Hyderabad / Telangana English ───────────────────────────────────────
    {"url": "https://telanganatoday.com/feed",                                  "source_name": "Telangana Today",           "language": "en"},
    {"url": "https://timesofindia.indiatimes.com/city/hyderabad/rss.cms",       "source_name": "TOI Hyderabad",             "language": "en"},
    {"url": "https://www.thehindu.com/news/national/telangana/feeder/default.rss","source_name": "The Hindu Telangana",      "language": "en"},
    {"url": "https://www.deccanchronicle.com/rss/feed.xml",                     "source_name": "Deccan Chronicle",          "language": "en"},
    {"url": "https://www.thehansindia.com/rss/feed.xml",                        "source_name": "Hans India",                "language": "en"},
    {"url": "https://www.thenewsminute.com/feed",                               "source_name": "The News Minute",           "language": "en"},
    {"url": "https://www.ndtv.com/telangana-news/rss",                          "source_name": "NDTV Telangana",            "language": "en"},
    {"url": "https://www.news18.com/rss/india/telangana.xml",                   "source_name": "News18 Telangana",          "language": "en"},
    # ── National crime / police ─────────────────────────────────────────────
    {"url": "https://www.ndtv.com/feed/india-news",                             "source_name": "NDTV India",                "language": "en"},
    {"url": "https://timesofindia.indiatimes.com/rssfeeds/-2128936835.cms",     "source_name": "Times of India National",   "language": "en"},
    {"url": "https://www.theprint.in/feed/",                                    "source_name": "The Print",                 "language": "en"},
    # ── Hindi ───────────────────────────────────────────────────────────────
    {"url": "https://www.amarujala.com/rss/india.xml",                          "source_name": "Amar Ujala",                "language": "hi"},
    {"url": "https://navbharattimes.indiatimes.com/rss.cms",                    "source_name": "Navbharat Times",           "language": "hi"},
    # ── Telugu ──────────────────────────────────────────────────────────────
    {"url": "https://www.eenadu.net/telugu-news-rss.aspx",                      "source_name": "Eenadu",                    "language": "te"},
    {"url": "https://www.ntv.co.in/rss/telangana.xml",                          "source_name": "NTV Telugu Telangana",      "language": "te"},
    {"url": "https://www.tv9telugu.com/rss",                                    "source_name": "TV9 Telugu",                "language": "te"},
    {"url": "https://www.andhrajyothy.com/rss.xml",                             "source_name": "Andhra Jyothy",             "language": "te"},
    # ── Google News — Hyderabad Police & Crime ──────────────────────────────
    {"url": "https://news.google.com/rss/search?q=Hyderabad+police+crime+when:7d&hl=en-IN&gl=IN&ceid=IN:en",              "source_name": "GNews – Hyd Police",        "language": "en", "follow_redirect": True},
    {"url": "https://news.google.com/rss/search?q=Telangana+police+arrest+when:7d&hl=en-IN&gl=IN&ceid=IN:en",            "source_name": "GNews – Telangana Police",  "language": "en", "follow_redirect": True},
    {"url": "https://news.google.com/rss/search?q=Hyderabad+murder+robbery+theft+when:7d&hl=en-IN&gl=IN&ceid=IN:en",     "source_name": "GNews – Hyd Crime",         "language": "en", "follow_redirect": True},
    {"url": "https://news.google.com/rss/search?q=Hyderabad+rape+assault+harassment+when:7d&hl=en-IN&gl=IN&ceid=IN:en",  "source_name": "GNews – Hyd Crimes II",     "language": "en", "follow_redirect": True},
    {"url": "https://news.google.com/rss/search?q=Telangana+crime+FIR+chargesheet+when:7d&hl=en-IN&gl=IN&ceid=IN:en",   "source_name": "GNews – Telangana Crime",   "language": "en", "follow_redirect": True},
    {"url": "https://news.google.com/rss/search?q=Hyderabad+cyberabad+rachakonda+police+when:7d&hl=en-IN&gl=IN&ceid=IN:en","source_name": "GNews – Commissionerates","language": "en", "follow_redirect": True},
    {"url": "https://news.google.com/rss/search?q=Hyderabad+drug+trafficking+gang+when:7d&hl=en-IN&gl=IN&ceid=IN:en",    "source_name": "GNews – Drugs & Gangs",     "language": "en", "follow_redirect": True},
    {"url": "https://news.google.com/rss/search?q=Hyderabad+accident+road+death+when:3d&hl=en-IN&gl=IN&ceid=IN:en",      "source_name": "GNews – Hyd Accidents",     "language": "en", "follow_redirect": True},
    {"url": "https://news.google.com/rss/search?q=Telangana+law+order+protest+lathi+when:7d&hl=en-IN&gl=IN&ceid=IN:en",  "source_name": "GNews – Law & Order",       "language": "en", "follow_redirect": True},
    {"url": "https://news.google.com/rss/search?q=POCSO+Telangana+Hyderabad+when:30d&hl=en-IN&gl=IN&ceid=IN:en",         "source_name": "GNews – POCSO",             "language": "en", "follow_redirect": True},
    {"url": "https://news.google.com/rss/search?q=హైదరాబాద్+పోలీసు+నేరం+when:7d&hl=te&gl=IN&ceid=IN:te",             "source_name": "GNews – హైదరాబాద్ Telugu","language": "te", "follow_redirect": True},
]

# ── Relevance keywords (≥1 match = accept article) ─────────────────────────
POLICE_RELEVANCE_KEYWORDS = [
    # Hyderabad police commissionerates
    'hyderabad police', 'cyberabad police', 'rachakonda police',
    'hyderabad city police', 'telangana police', 'dcp', 'cp hyderabad',
    # Crime types
    'murder', 'robbery', 'theft', 'burglary', 'kidnapping', 'abduction',
    'rape', 'sexual assault', 'molestation', 'harassment', 'eve teasing',
    'acid attack', 'domestic violence', 'dowry', 'honor killing',
    'drug trafficking', 'narcotics', 'ganja', 'mdma', 'cocaine',
    'extortion', 'blackmail', 'fraud', 'cyber crime', 'online fraud',
    'cheating', 'forgery', 'counterfeit', 'hawala', 'money laundering',
    'gang', 'gangster', 'rowdy', 'goonda', 'organised crime',
    'arms', 'weapon', 'pistol', 'bomb', 'explosives',
    # Police actions
    'arrested', 'arrest', 'detained', 'remanded', 'fir', 'chargesheet',
    'encounter', 'nabbed', 'caught', 'busted', 'crackdown',
    'police action', 'police operation', 'raid', 'seized', 'seized drugs',
    # Locations — Hyderabad areas
    'hyderabad', 'secunderabad', 'cyberabad', 'rachakonda',
    'old city', 'jubilee hills', 'banjara hills', 'hitech city',
    'kukatpally', 'uppal', 'lb nagar', 'dilsukhnagar', 'mehdipatnam',
    'malakpet', 'nampally', 'abids', 'begumpet', 'ameerpet',
    'kondapur', 'gachibowli', 'madhapur', 'kompally', 'quthbullapur',
    # Telangana districts
    'karimnagar', 'warangal', 'nizamabad', 'khammam', 'nalgonda',
    'adilabad', 'mahbubnagar', 'medak', 'rangareddy', 'sangareddy',
    # POCSO
    'pocso', 'pocso act', 'pocso case', 'child abuse', 'minor victim',
    # Accidents / disasters
    'accident', 'road accident', 'hit and run', 'drunk driving',
    'fire accident', 'building collapse', 'flood', 'disaster',
    # Law & order
    'protest', 'lathi charge', 'curfew', 'section 144', 'bandh',
    'communal', 'riot', 'tension', 'mob violence',
    # Hindi
    'हैदराबाद', 'तेलंगाना', 'पुलिस', 'गिरफ्तार', 'हत्या',
    'डकैती', 'चोरी', 'बलात्कार', 'ड्रग्स', 'अपराध', 'एफआईआर',
    # Telugu
    'హైదరాబాద్', 'తెలంగాణ', 'పోలీసు', 'అరెస్టు', 'హత్య',
    'దోపిడీ', 'దొంగతనం', 'అత్యాచారం', 'మాదకద్రవ్యాలు', 'నేరం', 'ఎఫ్ఐఆర్',
]

# ── Category keywords ────────────────────────────────────────────────────────
CATEGORY_KEYWORDS = {
    'crime': [
        'murder', 'homicide', 'killed', 'stabbed', 'shot', 'robbery', 'theft', 'burglary',
        'rape', 'sexual assault', 'molestation', 'kidnapping', 'abduction', 'extortion',
        'fraud', 'cheating', 'forgery', 'cyber crime', 'online fraud', 'drug', 'narcotics',
        'gang', 'gangster', 'rowdy', 'arms', 'weapon', 'arrested', 'fir', 'chargesheet',
        'हत्या', 'डकैती', 'बलात्कार', 'হত্যা',
        'హత్య', 'అరెస్టు', 'దొంగతనం', 'అత్యాచారం',
    ],
    'accident': [
        'accident', 'road accident', 'collision', 'hit and run', 'drunk driving',
        'fire accident', 'building collapse', 'electrocution', 'drowning', 'mishap',
        'అపఘాతం', 'ప్రమాదం',
    ],
    'law_order': [
        'protest', 'agitation', 'lathi charge', 'curfew', 'section 144', 'bandh',
        'communal', 'riot', 'mob', 'violence', 'tension', 'clashes', 'security',
        'బంద్', 'నిరసన',
    ],
    'drugs': [
        'drug', 'narcotics', 'ganja', 'marijuana', 'mdma', 'cocaine', 'heroin',
        'trafficking', 'peddler', 'seized drugs', 'drug bust',
        'మాదకద్రవ్యాలు', 'ड्रग्स',
    ],
    'cyber_crime': [
        'cyber crime', 'online fraud', 'phishing', 'hacking', 'ransomware',
        'digital arrest', 'deepfake fraud', 'sextortion', 'investment scam',
        'cyberabad', 'cyber cell',
    ],
    'pocso': [
        'pocso', 'pocso act', 'child abuse', 'minor victim', 'sexual offence',
        'protection of children',
        'పోక్సో', 'పॉक्सो',
    ],
    'police_operation': [
        'encounter', 'raid', 'crackdown', 'operation', 'nabbed', 'busted',
        'seized', 'confiscated', 'police operation', 'special team',
        'ఆపరేషన్', 'రెయిడ్',
    ],
    'general': [],
}

# ── Location keywords ────────────────────────────────────────────────────────
LOCATION_KEYWORDS = {
    # Hyderabad zones / areas
    'Hyderabad':         ['hyderabad', 'hyd', 'హైదరాబాద్', 'हैदराबाद'],
    'Secunderabad':      ['secunderabad', 'సికింద్రాబాద్'],
    'Cyberabad':         ['cyberabad', 'gachibowli', 'hitech city', 'madhapur', 'kondapur', 'jubilee hills', 'banjara hills'],
    'Rachakonda':        ['rachakonda', 'uppal', 'lb nagar', 'dilsukhnagar', 'kompally', 'hayathnagar'],
    'Old City':          ['old city', 'charminar', 'malakpet', 'nampally', 'abids', 'mehdipatnam', 'tolichowki'],
    # Districts
    'Rangareddy':        ['rangareddy', 'ranga reddy', 'rajendranagar', 'shamshabad'],
    'Medchal-Malkajgiri':['medchal', 'malkajgiri', 'quthbullapur', 'alwal', 'kukatpally', 'ameerpet', 'begumpet'],
    'Karimnagar':        ['karimnagar', 'కరీంనగర్', 'करीमनगर'],
    'Warangal':          ['warangal', 'వరంగల్'],
    'Nizamabad':         ['nizamabad', 'నిజామాబాద్'],
    'Khammam':           ['khammam', 'ఖమ్మం'],
    'Nalgonda':          ['nalgonda', 'నల్గొండ'],
    'Adilabad':          ['adilabad', 'ఆదిలాబాద్'],
    'Mahbubnagar':       ['mahbubnagar', 'మహబూబ్‌నగర్'],
    'Sangareddy':        ['sangareddy', 'సంగారెడ్డి'],
    'Medak':             ['medak', 'మెదక్'],
    'Suryapet':          ['suryapet', 'సూర్యాపేట'],
    'Siddipet':          ['siddipet', 'సిద్దిపేట'],
}

HYDERABAD_LAT = 17.3850
HYDERABAD_LNG = 78.4867
