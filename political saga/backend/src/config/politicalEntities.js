/**
 * politicalEntities.js
 * ─────────────────────────────────────────────────────────────────────
 * Knowledge graph of political entities relevant to the Bandi Sanjay Kumar
 * (BSK) monitoring platform. Used by `politicalContextService` to:
 *   1. Detect which entities a piece of content actually mentions.
 *   2. Decide whether the content is "about BSK" or about an opponent
 *      (so the downstream sentiment engine can score it relative to BSK).
 *
 * Aliases include:
 *   • English variants & honorifics
 *   • Telugu (Telangana primary language)
 *   • Hindi
 *   • Common transliterations / Romanized spellings
 *   • Slang / nicknames / hostile nicknames
 *   • Official handles / hashtags
 *
 * `alignment` values:
 *   'ally'        — pro-BSK (BSK himself, BJP, NDA partners). Attacks
 *                   on these = anti-BSK. Praise = pro-BSK.
 *   'opposition'  — opposed to BSK / BJP (BRS, INC, MIM, etc.). Attacks
 *                   on these usually = pro-BSK indirect. Praise = anti-BSK
 *                   indirect.
 *   'neutral'     — civic entities (police, ECI, courts) where political
 *                   alignment doesn't auto-translate.
 */

const POLITICAL_ENTITIES = {
    // ═══════════════════════════════════════════════════════════════
    // PRIMARY TARGET — BANDI SANJAY KUMAR
    // ═══════════════════════════════════════════════════════════════
    bsk: {
        canonical: 'Bandi Sanjay Kumar',
        type: 'person',
        party: 'bjp',
        role: 'MP Karimnagar; MoS Home Affairs; ex-BJP Telangana President',
        alignment: 'ally',
        priority: 100,
        aliases: [
            // English
            'bandi sanjay kumar', 'bandi sanjay', 'bandi sanjay garu',
            'sanjay kumar bandi', 'bsk',
            // Handles & hashtags
            '@bandisanjay_bjp', '@bandisanjay', 'bandisanjay_bjp',
            '#bandisanjay', '#bandisanjaykumar', '#bsk',
            // Honorifics / nicknames (supportive)
            'sanjay anna', 'bandi anna', 'sanjay bhai',
            'mp karimnagar', 'karimnagar mp',
            'mos home', 'minister of state home',
            // Hostile nicknames / slang (commonly used by opponents)
            'bandi gadu', 'sanjay gadu', 'bjp bandi',
            // Telugu
            'బండి సంజయ్', 'బండి సంజయ్ కుమార్', 'బండి సంజయ్ గారు',
            'సంజయ్ అన్న', 'బండి అన్న',
            // Hindi
            'बंडी संजय', 'बंडी संजय कुमार', 'संजय कुमार बंडी',
        ],
    },

    bsk_son: {
        canonical: 'Bandi Bhageerath',
        type: 'person',
        party: 'bjp',
        role: 'Son of BSK; named in POCSO case',
        // Attacks on the son are typically used to damage BSK politically,
        // so we treat the son as an extension of the BSK target.
        alignment: 'ally',
        priority: 95,
        aliases: [
            'bandi bhageerath', 'bandi bhagirath', 'bandi bageerath',
            'sai bhagirath', 'sai bhageerath',
            'bsk son', 'bandi son', 'sanjay son', 'sanjay kumar son',
            '#bandibhageerath', '#bandibhagirath', '#bandison',
            'బండి భగీరథ', 'బండి భాగీరథ', 'సాయి భగీరథ',
            'बंडी भगीरथ', 'साई भगीरथ',
        ],
    },

    // ═══════════════════════════════════════════════════════════════
    // ALLIES (BJP & NDA)
    // ═══════════════════════════════════════════════════════════════
    bjp_telangana: {
        canonical: 'BJP Telangana',
        type: 'party',
        party: 'bjp',
        alignment: 'ally',
        priority: 80,
        aliases: [
            'bjp telangana', 'bjp4telangana', '@bjp4telangana', '#bjptelangana',
            'bjp karimnagar', 'bjp4karimnagar',
            'telangana bjp',
            'tsbjp', 'ts bjp',
            'బిజెపి తెలంగాణ', 'తెలంగాణ బిజెపి', 'భాజపా',
            'भाजपा तेलंगाना', 'तेलंगाना भाजपा',
        ],
    },
    bjp_national: {
        canonical: 'BJP',
        type: 'party',
        party: 'bjp',
        alignment: 'ally',
        priority: 70,
        aliases: [
            'bjp', 'bharatiya janata party', '@bjp4india', '#bjp',
            'kamalam', 'lotus party',
            'భారతీయ జనతా పార్టీ', 'బిజెపి', 'కమలం',
            'भारतीय जनता पार्टी', 'भाजपा',
        ],
    },
    modi: {
        canonical: 'Narendra Modi',
        type: 'person',
        party: 'bjp',
        role: 'Prime Minister of India',
        alignment: 'ally',
        priority: 75,
        aliases: [
            'narendra modi', 'modi ji', 'modi', '@narendramodi',
            '#modi', '#namo', 'namo', 'pm modi', 'prime minister modi',
            'modi gadu', // hostile slang
            'మోదీ', 'నరేంద్ర మోదీ', 'మోదీ గారు',
            'मोदी', 'नरेंद्र मोदी', 'मोदी जी',
        ],
    },
    amit_shah: {
        canonical: 'Amit Shah',
        type: 'person',
        party: 'bjp',
        role: 'Union Home Minister',
        alignment: 'ally',
        priority: 70,
        aliases: [
            'amit shah', 'amitshah', '@amitshah', '#amitshah',
            'shah ji', 'home minister shah',
            'amit shah gadu',
            'అమిత్ షా', 'అమిత్ షా గారు',
            'अमित शाह',
        ],
    },
    kishan_reddy: {
        canonical: 'G Kishan Reddy',
        type: 'person',
        party: 'bjp',
        role: 'BJP Telangana President',
        alignment: 'ally',
        priority: 70,
        aliases: [
            'kishan reddy', 'g kishan reddy', 'kishanreddybjp', '@kishanreddybjp',
            'కిషన్ రెడ్డి', 'जी किशन रेड्डी',
        ],
    },

    // ═══════════════════════════════════════════════════════════════
    // OPPOSITION — BRS / TRS (KCR's party)
    // ═══════════════════════════════════════════════════════════════
    brs: {
        canonical: 'BRS (Bharat Rashtra Samithi)',
        type: 'party',
        party: 'brs',
        alignment: 'opposition',
        priority: 80,
        aliases: [
            'brs', 'trs', 'bharat rashtra samithi', 'telangana rashtra samithi',
            'pink party', '@brsparty', '#brs', '#trs',
            'car party', 'car symbol',
            'బిఆర్‌ఎస్', 'తెలంగాణ రాష్ట్ర సమితి', 'భారత రాష్ట్ర సమితి',
            'बीआरएस', 'टीआरएस',
        ],
    },
    kcr: {
        canonical: 'K Chandrashekar Rao',
        type: 'person',
        party: 'brs',
        role: 'BRS President, Ex-CM Telangana',
        alignment: 'opposition',
        priority: 85,
        aliases: [
            'kcr', 'k chandrashekar rao', 'chandrashekar rao', 'chandrasekhar rao',
            '@kcrbrs', '#kcr', 'kcr garu', 'ex cm kcr', 'former cm kcr',
            'kcr gadu', 'farmhouse cm', 'farm house cm',
            'కెసిఆర్', 'కె చంద్రశేఖర్ రావు', 'చంద్రశేఖర్ రావు', 'కేసీఆర్',
            'केसीआर', 'के चंद्रशेखर राव',
        ],
    },
    ktr: {
        canonical: 'KT Rama Rao',
        type: 'person',
        party: 'brs',
        role: 'BRS Working President',
        alignment: 'opposition',
        priority: 80,
        aliases: [
            'ktr', 'kt rama rao', 'kalvakuntla taraka rama rao',
            '@ktrbrs', '@ktrtrs', '#ktr',
            'ktr gadu', 'pink prince',
            'కెటిఆర్', 'కేటీఆర్', 'కల్వకుంట్ల తారక రామారావు',
            'केटीआर',
        ],
    },
    kavitha: {
        canonical: 'K Kavitha',
        type: 'person',
        party: 'brs',
        role: 'BRS MLC',
        alignment: 'opposition',
        priority: 70,
        aliases: [
            'k kavitha', 'kavitha brs', 'kalvakuntla kavitha', '@kavithakalvakuntla',
            'kavitha gaaru', 'kavitha garu', 'liquor scam kavitha',
            'కవిత', 'కల్వకుంట్ల కవిత',
            'कविता',
        ],
    },

    // ═══════════════════════════════════════════════════════════════
    // OPPOSITION — INDIAN NATIONAL CONGRESS (Telangana ruling party)
    // ═══════════════════════════════════════════════════════════════
    inc: {
        canonical: 'Indian National Congress',
        type: 'party',
        party: 'inc',
        alignment: 'opposition',
        priority: 80,
        aliases: [
            'congress', 'indian national congress', 'inc', '@inctelangana',
            'tpcc', 'telangana congress', '#congress', 'hand party', 'haath party',
            'congress gadu', 'pappu party',
            'కాంగ్రెస్', 'భారత జాతీయ కాంగ్రెస్', 'తెలంగాణ కాంగ్రెస్',
            'कांग्रेस', 'भारतीय राष्ट्रीय कांग्रेस',
        ],
    },
    revanth: {
        canonical: 'Revanth Reddy',
        type: 'person',
        party: 'inc',
        role: 'CM Telangana, TPCC President',
        alignment: 'opposition',
        priority: 90,
        aliases: [
            'revanth reddy', 'a revanth reddy', 'anumula revanth reddy',
            '@revanth_anumula', '#revanthreddy', 'cm revanth',
            'revanth gadu', 'revanth anna',
            'రేవంత్ రెడ్డి', 'అనుముల రేవంత్ రెడ్డి', 'సిఎం రేవంత్',
            'रेवंत रेड्डी',
        ],
    },
    rahul_gandhi: {
        canonical: 'Rahul Gandhi',
        type: 'person',
        party: 'inc',
        alignment: 'opposition',
        priority: 70,
        aliases: [
            'rahul gandhi', '@rahulgandhi', '#rahulgandhi', 'pappu',
            'rahul baba', 'rahul gadu',
            'రాహుల్ గాంధీ', 'राहुल गांधी',
        ],
    },

    // ═══════════════════════════════════════════════════════════════
    // OPPOSITION — AIMIM (Owaisi)
    // ═══════════════════════════════════════════════════════════════
    aimim: {
        canonical: 'AIMIM',
        type: 'party',
        party: 'aimim',
        alignment: 'opposition',
        priority: 75,
        aliases: [
            'aimim', 'mim', 'majlis', 'all india majlis e ittehadul muslimeen',
            '@aimim_national', '#aimim',
            'మజ్లిస్', 'ఎంఐఎం',
            'मजलिस', 'एमआईएम',
        ],
    },
    owaisi: {
        canonical: 'Asaduddin Owaisi',
        type: 'person',
        party: 'aimim',
        role: 'AIMIM Chief, MP Hyderabad',
        alignment: 'opposition',
        priority: 75,
        aliases: [
            'asaduddin owaisi', 'asad owaisi', 'owaisi', '@asadowaisi',
            '#owaisi', 'owaisi gadu',
            'అసదుద్దీన్ ఒవైసీ', 'ఒవైసీ',
            'असदुद्दीन ओवैसी', 'ओवैसी',
        ],
    },

    // ═══════════════════════════════════════════════════════════════
    // NEUTRAL CIVIC ENTITIES (no auto-translation of sentiment)
    // ═══════════════════════════════════════════════════════════════
    telangana_police: {
        canonical: 'Telangana Police',
        type: 'institution',
        alignment: 'neutral',
        priority: 40,
        aliases: [
            'telangana police', 'ts police', 'cyberabad police', 'hyderabad police',
            '@tspolice', '@cyberabadpolice', '@hydcitypolice',
            'తెలంగాణ పోలీస్', 'తెలంగాణ పోలీసులు',
            'तेलंगाना पुलिस',
        ],
    },
    ghmc: {
        canonical: 'GHMC',
        type: 'institution',
        alignment: 'neutral',
        priority: 30,
        aliases: [
            'ghmc', 'greater hyderabad municipal corporation', '@ghmconline',
            'జీహెచ్‌ఎంసీ', 'जीएचएमसी',
        ],
    },
};

/**
 * Build a flat, lowercase-keyed reverse index from alias → entity key.
 * Tokens are sorted longest-first so multi-word matches win over
 * shorter substrings.
 */
const buildAliasIndex = () => {
    const entries = [];
    for (const [key, ent] of Object.entries(POLITICAL_ENTITIES)) {
        for (const alias of ent.aliases) {
            entries.push({
                alias: String(alias).toLowerCase().trim(),
                entityKey: key,
            });
        }
    }
    entries.sort((a, b) => b.alias.length - a.alias.length);
    return entries;
};

const ALIAS_INDEX = buildAliasIndex();

const PRIMARY_TARGET_KEY = 'bsk';

const isAlly       = (key) => POLITICAL_ENTITIES[key]?.alignment === 'ally';
const isOpposition = (key) => POLITICAL_ENTITIES[key]?.alignment === 'opposition';
const isNeutral    = (key) => POLITICAL_ENTITIES[key]?.alignment === 'neutral';
const isBskTarget  = (key) => key === 'bsk' || key === 'bsk_son';

module.exports = {
    POLITICAL_ENTITIES,
    ALIAS_INDEX,
    PRIMARY_TARGET_KEY,
    isAlly,
    isOpposition,
    isNeutral,
    isBskTarget,
};
