"""
Political Saga configuration for Blura Engine.
RSS feeds, keywords, category rules — covering Indian national politics and
Telangana state news.

Anything client-specific is supplied per tenant, not hardcoded here:
  • relevance keywords come from Mongo (`rsskeywords`, scoped to TENANT_ID)
  • the languages a tenant monitors come from Mongo (`tenants`), and the feed
    list below is FILTERED by them at run time — see political_rss.run_all_feeds
  • leader/constituency feeds (TENANT_NEWS_QUERIES) and keyword feeds are built
    in political_rss, which is the module that knows those languages

The feeds below are deliberately static. Each carries the language it publishes
in, and that tag is what the per-tenant filter reads, so a feed added here needs
a correct `language` or it will be skipped for everyone who does not monitor the
language it claims.
"""

# ── RSS Feeds ──────────────────────────────────────────────────────────────────
RSS_FEEDS = [
    # ── National English ────────────────────────────────────────
    {"url": "https://www.ndtv.com/feed/india-news",                         "source_name": "NDTV India",               "language": "en"},
    {"url": "https://timesofindia.indiatimes.com/rssfeeds/-2128936835.cms", "source_name": "Times of India National",  "language": "en"},
    {"url": "https://www.hindustantimes.com/feeds/rss/india-news/rssfeed.xml", "source_name": "Hindustan Times India", "language": "en"},
    {"url": "https://www.thehindu.com/news/national/feeder/default.rss",    "source_name": "The Hindu National",       "language": "en"},
    {"url": "https://www.theprint.in/feed/",                                "source_name": "The Print",                "language": "en"},
    {"url": "https://scroll.in/feed",                                       "source_name": "Scroll India",             "language": "en"},
    {"url": "https://www.indiatoday.in/rss/1206514",                        "source_name": "India Today",              "language": "en"},
    {"url": "https://www.news18.com/rss/politics/politics.xml",             "source_name": "News18 Politics",          "language": "en"},
    {"url": "https://www.business-standard.com/rss/politics-and-economy-0.rss", "source_name": "Business Standard Politics", "language": "en"},
    {"url": "https://www.livemint.com/rss/politics",                        "source_name": "LiveMint Politics",        "language": "en"},

    # ── Telangana English ────────────────────────────────────────
    {"url": "https://telanganatoday.com/feed",                              "source_name": "Telangana Today",          "language": "en", "state": "telangana"},
    {"url": "https://timesofindia.indiatimes.com/city/hyderabad/rss.cms",   "source_name": "TOI Hyderabad",            "language": "en", "state": "telangana"},
    {"url": "https://www.thehindu.com/news/national/telangana/feeder/default.rss", "source_name": "The Hindu Telangana", "language": "en", "state": "telangana"},
    {"url": "https://www.deccanchronicle.com/rss/feed.xml",                 "source_name": "Deccan Chronicle",         "language": "en"},
    {"url": "https://www.thehansindia.com/rss/feed.xml",                    "source_name": "Hans India",               "language": "en"},
    {"url": "https://www.thenewsminute.com/feed",                           "source_name": "The News Minute",          "language": "en"},
    {"url": "https://www.ndtv.com/telangana-news/rss",                      "source_name": "NDTV Telangana",           "language": "en", "state": "telangana"},
    {"url": "https://www.news18.com/rss/india/telangana.xml",               "source_name": "News18 Telangana",         "language": "en", "state": "telangana"},

    # ── Hindi National ───────────────────────────────────────────
    {"url": "https://www.amarujala.com/rss/india.xml",                      "source_name": "Amar Ujala National",      "language": "hi"},
    {"url": "https://www.jagran.com/rss/news-national.xml",                 "source_name": "Dainik Jagran National",   "language": "hi"},
    {"url": "https://www.bhaskar.com/rss-feed/1061/",                       "source_name": "Dainik Bhaskar",           "language": "hi"},
    {"url": "https://navbharattimes.indiatimes.com/rss.cms",                "source_name": "Navbharat Times",          "language": "hi"},
    {"url": "https://hindi.news18.com/rss/khabar/india-news.xml",           "source_name": "News18 Hindi National",    "language": "hi"},
    {"url": "https://hindi.theprint.in/feed/",                              "source_name": "The Print Hindi",          "language": "hi"},

    # ── Telugu ───────────────────────────────────────────────────
    {"url": "https://www.eenadu.net/telugu-news-rss.aspx",                  "source_name": "Eenadu",                   "language": "te"},
    {"url": "https://www.andhrajyothy.com/rss.xml",                         "source_name": "Andhra Jyothy",            "language": "te"},
    {"url": "https://www.ntv.co.in/rss/telangana.xml",                      "source_name": "NTV Telugu Telangana",     "language": "te", "state": "telangana"},
    {"url": "https://www.tv9telugu.com/rss",                                "source_name": "TV9 Telugu",               "language": "te"},

    # ── Google News (national politics + Telangana) ─
    {"url": "https://news.google.com/rss/search?q=India+politics+BJP+Congress+when:30d&hl=en-IN&gl=IN&ceid=IN:en",          "source_name": "Google News – India Politics",       "language": "en", "follow_redirect": True},
    {"url": "https://news.google.com/rss/search?q=Telangana+BJP+news+when:30d&hl=en-IN&gl=IN&ceid=IN:en",                   "source_name": "Google News – Telangana BJP",        "language": "en", "follow_redirect": True, "state": "telangana"},
    {"url": "https://news.google.com/rss/search?q=Telangana+Congress+BRS+news+when:30d&hl=en-IN&gl=IN&ceid=IN:en",          "source_name": "Google News – Telangana Congress",   "language": "en", "follow_redirect": True, "state": "telangana"},
    {"url": "https://news.google.com/rss/search?q=Telangana+government+scheme+development+when:30d&hl=en-IN&gl=IN&ceid=IN:en", "source_name": "Google News – Telangana Dev",    "language": "en", "follow_redirect": True, "state": "telangana"},
    {"url": "https://news.google.com/rss/search?q=Hyderabad+news+today+when:7d&hl=en-IN&gl=IN&ceid=IN:en",                  "source_name": "Google News – Hyderabad",            "language": "en", "follow_redirect": True, "state": "telangana"},
    {"url": "https://news.google.com/rss/search?q=Rajnath+Singh+OR+Amit+Shah+OR+Modi+India+when:7d&hl=en-IN&gl=IN&ceid=IN:en", "source_name": "Google News – BJP Leaders",       "language": "en", "follow_redirect": True},
    {"url": "https://news.google.com/rss/search?q=India+parliament+Lok+Sabha+Rajya+Sabha+when:7d&hl=en-IN&gl=IN&ceid=IN:en","source_name": "Google News – Parliament",            "language": "en", "follow_redirect": True},
    {"url": "https://news.google.com/rss/search?q=India+election+assembly+when:30d&hl=en-IN&gl=IN&ceid=IN:en",              "source_name": "Google News – Elections",            "language": "en", "follow_redirect": True},
    {"url": "https://news.google.com/rss/search?q=Telangana+crime+police+when:30d&hl=en-IN&gl=IN&ceid=IN:en",               "source_name": "Google News – Telangana Crime",      "language": "en", "follow_redirect": True, "state": "telangana"},
    {"url": "https://news.google.com/rss/search?q=Telangana+farmers+agriculture+when:30d&hl=en-IN&gl=IN&ceid=IN:en",        "source_name": "Google News – Telangana Farm",       "language": "en", "follow_redirect": True, "state": "telangana"},
    {"url": "https://news.google.com/rss/search?q=%E0%B0%A4%E0%B1%86%E0%B0%B2%E0%B0%82%E0%B0%97%E0%B0%BE%E0%B0%A3+%E0%B0%B5%E0%B0%BE%E0%B0%B0%E0%B1%8D%E0%B0%A4+when:7d&hl=te&gl=IN&ceid=IN:te", "source_name": "Google News – తెలంగాణ",  "language": "te", "follow_redirect": True, "state": "telangana"},
    {"url": "https://news.google.com/rss/search?q=%E0%A4%A4%E0%A5%87%E0%A4%B2%E0%A4%82%E0%A4%97%E0%A4%BE%E0%A4%A8%E0%A4%BE+%E0%A4%B0%E0%A4%BE%E0%A4%9C%E0%A4%A8%E0%A5%80%E0%A4%A4%E0%A4%BF+when:7d&hl=hi-IN&gl=IN&ceid=IN:hi", "source_name": "Google News – तेलंगाना हिंदी", "language": "hi", "follow_redirect": True},
    {"url": "https://news.google.com/rss/search?q=India+corruption+scam+fraud+political+when:30d&hl=en-IN&gl=IN&ceid=IN:en","source_name": "Google News – India Corruption",     "language": "en", "follow_redirect": True},
    {"url": "https://news.google.com/rss/search?q=India+protest+agitation+farmers+when:7d&hl=en-IN&gl=IN&ceid=IN:en",      "source_name": "Google News – India Protests",       "language": "en", "follow_redirect": True},
]

# ── Per-tenant leader / constituency feeds ────────────────────────────────
# TENANT_NEWS_QUERIES is still read, but the feeds are built in
# political_rss.build_tenant_query_feeds, once per language the tenant monitors.
# They were built here with a fixed &hl=en-IN, which searched only the English
# edition however the client was configured; this module cannot see the tenant's
# languages, so the construction moved rather than the setting.

# ── Relevance filter keywords (any 1 match = relevant) ───────────────────────
# Intentionally empty. political_rss.load_relevance_keywords() is the live path:
# it reads the tenant's own 'rsskeywords' from Mongo scoped to TENANT_ID, with no
# static fallback on purpose, so one tenant never matches another's terms. The
# name is kept because political_rss imports it.
POLITICAL_RELEVANCE_KEYWORDS = []

# ── Category classification keywords ─────────────────────────────────────────
CATEGORY_KEYWORDS = {
    'crime': [
        # English
        'crime', 'murder', 'theft', 'robbery', 'rape', 'assault', 'arrested', 'gangster',
        'drug', 'drugs', 'narcotics', 'smuggling', 'fraud', 'scam', 'kidnap', 'extortion',
        'police', 'fir', 'case registered', 'nabbed', 'caught', 'crime branch',
        'corruption', 'bribery', 'embezzlement', 'money laundering', 'disproportionate assets',
        # Hindi
        'हत्या', 'गिरफ्तार', 'चोरी', 'डकैती', 'नशा', 'अपराध', 'बलात्कार', 'धोखाधड़ी',
        'तस्करी', 'भ्रष्टाचार', 'रिश्वत', 'घोटाला', 'पुलिस', 'एफआईआर',
        # Telugu
        'హత్య', 'అరెస్ట్', 'దొంగతనం', 'నేరం', 'అవినీతి', 'లంచం', 'పోలీస్', 'ఎఫ్ఐఆర్',
    ],
    'politics': [
        # English
        'politics', 'political', 'election', 'vote', 'bjp', 'congress', 'brs', 'trs', 'aimim',
        'mla', 'mp', 'minister', 'cabinet', 'assembly', 'parliament', 'rally', 'campaign',
        'modi', 'amit shah', 'kcr', 'revanth', 'kejriwal',
        'lok sabha', 'vidhan sabha', 'constituency', 'manifesto', 'party', 'governance',
        'opposition', 'ruling', 'coalition', 'alliance', 'seat', 'candidate',
        # Hindi
        'राजनीति', 'चुनाव', 'मंत्री', 'विधायक', 'कांग्रेस', 'भाजपा', 'बीआरएस',
        'मुख्यमंत्री', 'प्रधानमंत्री', 'विधानसभा', 'लोकसभा', 'सरकार', 'नेता',
        'विपक्ष', 'सत्ता', 'गठबंधन',
        # Telugu
        'రాజకీయం', 'ఎన్నికలు', 'మంత్రి', 'ఎమ్మెల్యే', 'కాంగ్రెస్', 'భాజపా', 'బీఆర్ఎస్',
        'ముఖ్యమంత్రి', 'ప్రధానమంత్రి', 'విధానసభ', 'లోక్‌సభ', 'ప్రభుత్వం', 'నాయకుడు',
    ],
    'development': [
        # English
        'development', 'infrastructure', 'project', 'scheme', 'highway', 'bridge',
        'metro', 'flyover', 'smart city', 'industrial', 'investment', 'tender',
        'construction', 'inaugurate', 'launch', 'upgrade', 'fund released',
        'mission', 'welfare', 'yojana', 'pradhan mantri', 'swachh bharat',
        # Hindi
        'विकास', 'परियोजना', 'योजना', 'सड़क', 'पुल', 'निर्माण', 'उद्घाटन',
        'मिशन', 'कल्याण', 'प्रधानमंत्री', 'स्वच्छ भारत',
        # Telugu
        'అభివృద్ధి', 'ప్రాజెక్ట్', 'పథకం', 'రోడ్డు', 'వంతెన', 'నిర్మాణం', 'ప్రారంభం',
    ],
    'agriculture': [
        # English
        'farmer', 'farmers', 'agriculture', 'crop', 'paddy', 'cotton', 'soybean',
        'msp', 'minimum support price', 'kisan', 'harvest', 'irrigation', 'drought',
        'rytu bandhu', 'pm kisan', 'loan waiver', 'mandi', 'procurement',
        # Hindi
        'किसान', 'खेती', 'फसल', 'एमएसपी', 'सिंचाई', 'मंडी', 'कृषि', 'कर्जमाफी',
        # Telugu
        'రైతు', 'వ్యవసాయం', 'పంట', 'నీటిపారుదల', 'మద్దతు ధర', 'రైతుబంధు',
    ],
    'health': [
        # English
        'hospital', 'health', 'disease', 'dengue', 'malaria', 'cancer',
        'doctor', 'vaccination', 'outbreak', 'epidemic', 'patient', 'surgery',
        'health department', 'aarogya setu', 'ayushman bharat',
        # Hindi
        'अस्पताल', 'स्वास्थ्य', 'बीमारी', 'डॉक्टर', 'टीकाकरण', 'मरीज', 'डेंगू',
        # Telugu
        'ఆసుపత్రి', 'ఆరోగ్యం', 'వ్యాధి', 'వైద్యుడు', 'టీకా', 'రోగి',
    ],
    'education': [
        # English
        'school', 'education', 'university', 'college', 'student', 'teacher',
        'exam', 'result', 'scholarship', 'admission', 'cbse', 'board', 'iit', 'nit',
        # Hindi
        'स्कूल', 'शिक्षा', 'विश्वविद्यालय', 'कॉलेज', 'छात्र', 'शिक्षक',
        'परीक्षा', 'परिणाम', 'छात्रवृत्ति',
        # Telugu
        'పాఠశాల', 'విద్య', 'విశ్వవిద్యాలయం', 'కళాశాల', 'విద్యార్థి', 'ఉపాధ్యాయుడు',
    ],
    'law_order': [
        # English
        'law', 'order', 'curfew', 'protest', 'agitation', 'strike', 'bandh',
        'section 144', 'tear gas', 'lathi charge', 'riot', 'unrest', 'demonstration',
        'crackdown', 'operation', 'nia', 'cbi', 'ed', 'enforcement directorate',
        # Hindi
        'कानून व्यवस्था', 'कर्फ्यू', 'विरोध', 'आंदोलन', 'हड़ताल', 'बंद',
        'दंगा', 'प्रदर्शन', 'एनआईए', 'सीबीआई', 'ईडी',
        # Telugu
        'చట్టం సభ్యత్వం', 'కర్ఫ్యూ', 'నిరసన', 'ఆందోళన', 'సమ్మె', 'బంద్', 'అల్లర్లు',
    ],
    'accident': [
        # English
        'accident', 'crash', 'collision', 'fire', 'explosion', 'flood', 'disaster',
        'injured', 'dead', 'killed', 'casualty', 'rescue', 'relief',
        'road accident', 'train accident', 'building collapse',
        # Hindi
        'हादसा', 'दुर्घटना', 'आग', 'विस्फोट', 'बाढ़', 'आपदा', 'घायल', 'मृत',
        # Telugu
        'ప్రమాదం', 'ఘటన', 'అగ్ని', 'పేలుడు', 'వరదలు', 'గాయపడ్డారు', 'మృతి',
    ],
    'sports': [
        # English
        'sports', 'cricket', 'ipl', 'football', 'kabaddi', 'badminton',
        'olympics', 'commonwealth', 'tournament', 'championship', 'medal',
        'player', 'coach', 'stadium', 'match',
        # Hindi
        'खेल', 'क्रिकेट', 'आईपीएल', 'फुटबॉल', 'टूर्नामेंट', 'मेडल',
        # Telugu
        'క్రీడలు', 'క్రికెట్', 'ఐపీఎల్', 'ఫుట్‌బాల్', 'టోర్నమెంట్', 'మెడల్',
    ],
    'culture': [
        # English
        'culture', 'festival', 'heritage', 'religion', 'temple', 'mosque', 'church',
        'art', 'music', 'dance', 'bonalu', 'bathukamma', 'ugadi', 'dasara',
        'telangana culture', 'telugu culture',
        # Hindi
        'संस्कृति', 'त्योहार', 'विरासत', 'धर्म', 'मंदिर', 'कला', 'संगीत',
        # Telugu
        'సంస్కృతి', 'పండుగ', 'వారసత్వం', 'మతం', 'దేవాలయం', 'కళ', 'సంగీతం',
        'బోనాలు', 'బతుకమ్మ', 'ఉగాది', 'దసరా',
    ],
}

# ── District / location mapping ───────────────────────────────────────────────
LOCATION_KEYWORDS = {
    'Karimnagar':           ['karimnagar', 'కరీంనగర్', 'करीमनगर'],
    'Rajanna Sircilla':     ['rajanna sircilla', 'sircilla', 'రాజన్న సిరిసిల్ల', 'సిరిసిల్ల'],
    'Jagtial':              ['jagtial', 'జగిత్యాల'],
    'Peddapalli':           ['peddapalli', 'పెద్దపల్లి'],
    'Hyderabad':            ['hyderabad', 'హైదరాబాద్', 'हैदराबाद'],
    'Secunderabad':         ['secunderabad', 'సికిందరాబాద్'],
    'Rangareddy':           ['rangareddy', 'ranga reddy', 'రంగారెడ్డి'],
    'Medchal-Malkajgiri':   ['medchal', 'malkajgiri', 'మేడ్చల్', 'మల్కాజ్‌గిరి'],
    'Warangal':             ['warangal', 'వరంగల్', 'वारंगल'],
    'Hanamkonda':           ['hanamkonda', 'హనమకొండ'],
    'Khammam':              ['khammam', 'ఖమ్మం'],
    'Bhadradri Kothagudem': ['bhadradri', 'kothagudem', 'భద్రాద్రి కొత్తగూడెం'],
    'Nizamabad':            ['nizamabad', 'నిజామాబాద్', 'निजामाबाद'],
    'Kamareddy':            ['kamareddy', 'కామారెడ్డి'],
    'Mahbubnagar':          ['mahbubnagar', 'మహబూబ్‌నగర్'],
    'Nalgonda':             ['nalgonda', 'నల్గొండ'],
    'Suryapet':             ['suryapet', 'సూర్యాపేట'],
    'Sangareddy':           ['sangareddy', 'సంగారెడ్డి'],
    'Medak':                ['medak', 'మెదక్'],
    'Adilabad':             ['adilabad', 'ఆదిలాబాద్'],
    'Nirmal':               ['nirmal', 'నిర్మల్'],
    'Mancherial':           ['mancherial', 'మంచిర్యాల'],
    'Siddipet':             ['siddipet', 'సిద్దిపేట'],
    'Jangaon':              ['jangaon', 'జనగాం'],
    'Yadadri Bhuvanagiri':  ['yadadri', 'bhuvanagiri', 'యాదాద్రి', 'భువనగిరి'],
    'Vikarabad':            ['vikarabad', 'వికారాబాద్'],
    'Narayanpet':           ['narayanpet', 'నారాయణపేట'],
    'Wanaparthy':           ['wanaparthy', 'వనపర్తి'],
    'Nagarkurnool':         ['nagarkurnool', 'నాగర్‌కర్నూల్'],
    'Mahabubabad':          ['mahabubabad', 'మహబూబాబాద్'],
    'Mulugu':               ['mulugu', 'ములుగు'],
    'Kumuram Bheem':        ['kumuram bheem', 'asifabad', 'కుమురం భీం', 'ఆసిఫాబాద్'],
    'Jogulamba Gadwal':     ['gadwal', 'జోగులాంబ గద్వాల'],
    'Jayashankar':          ['jayashankar', 'bhupalpally', 'జయశంకర్', 'భూపాలపల్లి'],
}

# ── Telangana centroid lat/lng ────────────────────────────────────────────────
TELANGANA_LAT = 17.8495
TELANGANA_LNG = 79.1151
