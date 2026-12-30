/**
 * recommendations.js — what the brief actually recommends, scanned from the data.
 *
 * ═══ WHY THIS IS NOT A LIST OF `if` STATEMENTS ═══════════════════════════════════════
 * The first version of this brief had a fixed set of rules: one `if` per finding, each
 * with a template sentence. That design can only ever produce as many findings as rules
 * were written, and it says the same thing however the data moves — the biggest issue in
 * the window loses to a smaller one simply because a rule for the smaller one was written
 * first.
 *
 * This scans EVERY entity the brief holds — each issue, district, leader, outlet, threat
 * cluster and spreading post — scores each on what the numbers actually are, and ranks
 * them against each other. Two things follow from that:
 *
 *   1. IMPACT IS COMPUTED, NOT ASSIGNED. Severity is derived from the score, so ordering
 *      reflects the window rather than the order the scanners happen to run in.
 *   2. THEMES COME FROM THE CRITICISM ITSELF — the words that actually recur in the
 *      opposing posts. "Water supply" accompanied by what people are saying about it is
 *      a finding; "Water supply, 70 posts" is a count.
 *
 * ═══ LANGUAGES ══════════════════════════════════════════════════════════════════════
 * Term extraction runs over English, Telugu, Kannada and Devanagari. Telugu is not
 * optional here: both live state tenants are Telugu-speaking, and a theme extractor that
 * tokenises only Latin script would report that criticism has no recurring subject for
 * exactly the tenants that have the most of it.
 *
 * ═══ WHAT IS MEASURED AND WHAT IS WRITTEN ═══════════════════════════════════════════
 * Every number, count, share, ranking, theme, quote and link on these rows comes from the
 * database. ONLY `action` can be generated — only when ADVICE_ENABLED is on — and
 * `action_source` records which it was on every single row, so the screen can say "a model
 * wrote this line" instead of presenting it as a system conclusion. Each scanner writes a
 * measured fallback action, which is what ships when generation is off, slow, unusable, or
 * the row is not eligible: deliberately specific where the numbers allow it and
 * deliberately vague where they do not, because an honest fallback does not pretend to
 * know the grievance.
 *
 * ═══ WHY SOME ROWS NEVER REACH THE MODEL ════════════════════════════════════════════
 * A caveat is about OUR data, not about public opinion: an empty roster, an unanalysed
 * window, untagged districts. The fix is a configuration or operations step that is
 * already known exactly, and there is no public evidence for a model to reason from.
 * Sending those to a model spends GPU time paraphrasing a known instruction and risks it
 * inventing a political action for what is a wiring problem. They carry
 * `action_generatable: false` and are excluded from generation.
 *
 * ═══ LABELS ═════════════════════════════════════════════════════════════════════════
 * Nothing in this file decides a verdict. It is handed rows whose labels were already
 * resolved by services/stance/labels.js and counts them (RULE 1 / RULE D).
 */

const { LABELS } = require('../stance/labels');

/* ════════════════════════════════════════════════════════════════════════════════════
   term extraction
   ════════════════════════════════════════════════════════════════════════════════════ */

/**
 * Function words that carry no subject matter. A theme list that surfaces "the" and
 * "ಮತ್ತು" is noise with the shape of a finding.
 */
const STOPWORDS = new Set([
  // ── English ──
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'have', 'has', 'had',
  'not', 'are', 'was', 'were', 'will', 'would', 'been', 'being', 'they',
  'them', 'their', 'there', 'then', 'than', 'what', 'when', 'which', 'who',
  'whom', 'how', 'why', 'all', 'any', 'can', 'her', 'his', 'its', 'our',
  'out', 'you', 'your', 'about', 'after', 'again', 'also', 'into', 'more',
  'most', 'over', 'such', 'only', 'other', 'some', 'these', 'those', 'very',
  'just', 'like', 'make', 'made', 'need', 'now', 'one', 'two', 'said',
  'says', 'say', 'get', 'got', 'new', 'even', 'much', 'many', 'still',
  'https', 'http', 'www', 'com', 'amp',
  // ── Telugu — the live tenants' language ──
  'మరియు', 'ఈ', 'ఆ', 'ఇది', 'అది', 'వారు', 'వారి', 'మా', 'మీ', 'నా',
  'లేదు', 'ఉంది', 'ఉన్న', 'అని', 'కానీ', 'కూడా', 'మీద', 'గురించి',
  'చేసిన', 'చేసి', 'చేయడం', 'అయింది', 'ఇప్పుడు', 'ఒక', 'అన్ని', 'ఏమి',
  'ఎలా', 'నేను', 'మేము', 'మీరు', 'అతను', 'ఆమె', 'తమ', 'కోసం', 'నుండి',
  'వరకు', 'తో', 'కి', 'లో', 'పై', 'అయితే', 'ఎందుకు', 'ఏది', 'చాలా',
  // ── Kannada ──
  'ಮತ್ತು', 'ಈ', 'ಆ', 'ಇದು', 'ಅದು', 'ಇವರು', 'ಅವರು', 'ಅವರ', 'ನಮ್ಮ', 'ನಿಮ್ಮ',
  'ಅವರಿಗೆ', 'ಇಲ್ಲ', 'ಇದೆ', 'ಇತ್ತು', 'ಎಂದು', 'ಎಂಬ', 'ಆದರೆ', 'ಹಾಗೂ', 'ಮೇಲೆ',
  'ಬಗ್ಗೆ', 'ಮಾಡಿದ', 'ಮಾಡಿ', 'ಮಾಡುವ', 'ಮಾಡಲು', 'ಆಗಿದೆ', 'ಆಗಿ', 'ಇಂದು', 'ಈಗ',
  'ಒಂದು', 'ಎಲ್ಲ', 'ಎಲ್ಲಾ', 'ಯಾವ', 'ಏನು', 'ಹೇಗೆ', 'ಸಹ', 'ಕೂಡ', 'ಅಲ್ಲ', 'ನಾನು',
  'ನಾವು', 'ನೀವು', 'ಅವನು', 'ಅವಳು', 'ತಮ್ಮ', 'ಹೇಳಿದರು', 'ಎಂದರು', 'ಬೇಕು',
  // ── Devanagari ──
  'के', 'का', 'की', 'को', 'में', 'से', 'है', 'हैं', 'था', 'थे', 'थी',
  'और', 'पर', 'यह', 'वह', 'कि', 'भी', 'नहीं', 'हो', 'ही', 'तो', 'लिए',
  'कर', 'किया', 'करने', 'रहा', 'रहे', 'रही', 'गया', 'गई', 'गए', 'एक',
  'अब', 'जो', 'तक', 'साथ', 'बाद', 'हुआ', 'हुई', 'दिया', 'क्या', 'कुछ',
  'सभी', 'अपने', 'इस', 'उस', 'वे', 'हम', 'आप', 'मैं',
]);

/**
 * Latin runs of 4+, Indic runs of 3+.
 *
 * Indic scripts pack more meaning per character, so a three-character Telugu or Kannada
 * run is a word while a three-character Latin run is usually "the". Telugu (0C00–0C7F)
 * is first because it is the script these tenants actually post in.
 */
const TOKEN_RX = /[A-Za-z]{4,}|[ఀ-౿]{3,}|[ಀ-೿]{3,}|[ऀ-ॿ]{3,}/g;

const tokenise = (text) => {
  const clean = String(text || '')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/@[\w.]+/g, ' ')
    .replace(/#/g, ' ')
    /**
     * Danda and double danda are Devanagari full stops and stick to the word before them,
     * so "है।" never matches the stopword "है". Telugu and Kannada use the same two marks
     * in older text, so stripping them here covers all three scripts.
     */
    .replace(/[।॥]/g, ' ');
  return (clean.match(TOKEN_RX) || [])
    .map((w) => w.toLowerCase())
    .filter((w) => !STOPWORDS.has(w));
};

/**
 * The words that recur across a set of posts, most frequent first.
 *
 * Counted once per POST, not once per occurrence: otherwise a single account repeating
 * itself sets the theme for the whole issue.
 */
const themesOf = (docs, limit = 4, { exclude = '', names = [] } = {}) => {
  /**
   * `exclude` is the label the themes will be printed UNDER — a topic or a district.
   *
   * "Water Supply: recurring in the criticism — water, supply" tells a reader nothing
   * they did not get from the heading, and it crowds out the word that would have: the
   * scheme, the amount, the thing that actually broke. So a term that is part of the
   * heading is dropped rather than ranked.
   */
  const skip = new Set(names);
  const label = String(exclude || '').toLowerCase();
  if (label) {
    skip.add(label.replace(/[^a-z0-9]/g, ''));
    for (const w of label.split(/[^a-z0-9]+/).filter(Boolean)) skip.add(w);
  }

  const freq = new Map();
  for (const d of docs) {
    for (const w of new Set(tokenise(d.content?.text))) {
      if (skip.has(w)) continue;
      freq.set(w, (freq.get(w) || 0) + 1);
    }
  }
  return [...freq.entries()]
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([term, posts]) => ({ term, posts }));
};

/* ════════════════════════════════════════════════════════════════════════════════════
   scoring
   ════════════════════════════════════════════════════════════════════════════════════ */

/**
 * Impact: the volume of opposition, weighted by how one-sided it is and how far it has
 * travelled.
 *
 * Reach is CAPPED. How fast something is moving argues for answering it today, but it
 * must not let a handful of viral posts outrank an issue the public has genuinely turned
 * against — the cap is what keeps a loud minority from setting the agenda.
 */
const REACH_CAP = 35;
const RISING_BONUS = 25;
const impactOf = ({ adverse = 0, share = 0, reach = 0, rising = false }) => Math.round(
  (adverse * (0.5 + share)) + Math.min(REACH_CAP, reach / 120) + (rising ? RISING_BONUS : 0),
);

const severityFor = (impact) => {
  if (impact >= 80) return 'critical';
  if (impact >= 40) return 'serious';
  if (impact >= 15) return 'warning';
  return 'info';
};

/** Engagement, summed over the four public signals. */
const engagementOf = (e) => (e?.likes || 0) + (e?.retweets || 0) + (e?.replies || 0) + (e?.quotes || 0);

const pctOf = (part, whole) => (whole ? Math.round((part / whole) * 100) : 0);

/** The loudest few posts from a set, as plain text for the advice prompt. */
const topQuotes = (posts, n = 3) => posts
  .slice()
  .sort((a, b) => engagementOf(b.engagement) - engagementOf(a.engagement))
  .slice(0, n)
  .map((d) => String(d.content?.text || '').replace(/\s+/g, ' ').slice(0, 320))
  .filter(Boolean);

/* ════════════════════════════════════════════════════════════════════════════════════
   the scan
   ════════════════════════════════════════════════════════════════════════════════════ */

/**
 * Build the ranked recommendations for one window.
 *
 * Pure: every input is already computed, nothing is fetched, nothing reads tenant state.
 * That is what lets the whole engine be tested without a database.
 *
 * The returned shape is the one recommendationAdviceService reads directly —
 * `headline`, `detail`, `themes[].term`, `quotes[]`, `evidence{}` — so no adapter sits
 * between the two and nothing can be lost in translating one to the other.
 *
 * @returns {object[]} ranked, worst first, with anything positive last
 */
const buildRecommendations = ({
  issues = [],
  issueTracking = [],
  districts = [],
  ourLeaders = [],
  oppositionLeaders = [],
  outlets = [],
  threats = {},
  spreading = [],
  organic = [],
  pub = {},
  press = {},
  voiceRegistry = {},
  geoCoverage = {},
  clientInPower = false,
  minConfident = 40,
  ownNames = [],
} = {}) => {
  const out = [];
  const add = (r) => {
    if (!r || !r.headline) return;
    const ev = r.evidence || {};
    out.push({
      ...r,
      severity: r.severity || severityFor(r.impact || 0),
      themes: r.themes || [],
      quotes: r.quotes || [],
      /**
       * The advice service prints `pro`/`anti`/`opposition`/`ours`; this module counts in
       * the words the screen uses — supportive, opposing, our posts, theirs. Both names
       * are carried on every row so the two surfaces meet here, once, instead of through
       * an adapter in the controller where a renamed field goes missing silently.
       */
      evidence: {
        ...ev,
        ...(ev.supportive !== undefined ? { pro: ev.supportive } : {}),
        ...(ev.opposing !== undefined ? { anti: ev.opposing }
          : ev.adverse !== undefined ? { anti: ev.adverse } : {}),
        ...(ev.opposition_posts !== undefined
          ? { opposition: ev.opposition_posts, ours: ev.our_posts ?? 0 } : {}),
      },
      action_source: 'template',
      // Caveats opt out — see "why some rows never reach the model" above.
      action_generatable: r.action_generatable !== false,
    });
  };

  const opposing = organic.filter((d) => d._label === LABELS.OPPOSING);
  const opposingWhere = (pred) => opposing.filter(pred);

  /* ── 0 ── what the brief cannot see ──────────────────────────────────────────────
   * Reported FIRST and as caveats, because every figure below depends on them. A reader
   * who does not know the voice registry is empty will read the public figure as clean.
   */
  if (voiceRegistry.usable === false) {
    add({
      kind: 'caveat',
      key: 'voice_registry_empty',
      severity: 'caveat',
      impact: 0,
      headline: 'Our own accounts cannot be separated from public opinion',
      metric: String(voiceRegistry.handles ?? 0),
      unit: 'handles on the roster',
      detail: `The roster carries ${voiceRegistry.handles ?? 0} handle(s). Until our own `
        + 'accounts are on it, every public figure in this brief includes whatever those '
        + 'accounts posted.',
      action: "Add the client's own handles to the leader roster before relying on any "
        + 'public figure in this brief.',
      action_generatable: false,
      evidence: { handles: voiceRegistry.handles ?? 0 },
      link: { page: 'roster' },
    });
  }

  if (pub.total && pub.inferred / pub.total > 0.5) {
    add({
      kind: 'caveat',
      key: 'mostly_unscored',
      severity: 'caveat',
      impact: 0,
      headline: 'Most of this window has not been analysed',
      metric: `${pctOf(pub.inferred, pub.total)}%`,
      unit: 'carrying no stored verdict',
      detail: `${pub.inferred} of ${pub.total} public posts carry no stored verdict, so `
        + 'their label was inferred rather than reached by the pipeline.',
      action: 'Re-run the analysis over this window before acting on the split below.',
      action_generatable: false,
      evidence: { inferred: pub.inferred, total: pub.total },
      link: { page: 'mentions', stance: 'unscored' },
    });
  }

  if (!pub.total) {
    add({
      kind: 'caveat',
      key: 'no_public_data',
      severity: 'caveat',
      impact: 0,
      headline: 'No public posts in this window',
      metric: '0',
      unit: 'public posts',
      detail: 'Every figure in this brief is empty because nothing organic was collected, '
        + 'not because opinion was neutral.',
      action: 'Check that collection is running for this window — this is an empty pipe, '
        + 'not a quiet public.',
      action_generatable: false,
      evidence: {},
      link: { page: 'mentions' },
    });
    return out;
  }

  /* ── 1 ── every issue the public is against us on ───────────────────────────── */
  for (const i of issues) {
    if (i.opposing < 5) continue;
    const sided = i.opposing + i.supportive;
    const share = sided ? i.opposing / sided : 0;
    /**
     * A MAJORITY against, not a sizeable minority.
     *
     * The clone's gate was 0.4, which calls an issue adverse while more people support
     * us on it than oppose us — and then prints "40% of those taking a side are against
     * us" as a finding to act on. An evenly split issue belongs in the issues table,
     * where the reader can see both columns, and not in the list of things that have
     * gone wrong. Issues below this line are still reached by the share-of-voice
     * scanner, which asks a different question about them.
     */
    if (share <= 0.5) continue;

    const posts = opposingWhere((d) => d.analysis?.topic === i.topic);
    const reach = posts.reduce((s, d) => s + engagementOf(d.engagement), 0);
    const track = issueTracking.find((t) => t.topic === i.topic);
    const worsening = track?.direction === 'worsening';
    const losingVoice = i.opposition_posts > i.our_posts;
    const themes = themesOf(posts, 4, { exclude: i.topic, names: ownNames });

    add({
      kind: 'issue',
      key: `issue:${i.topic}`,
      topic: i.topic,
      headline: `${i.topic}: ${Math.round(share * 100)}% of those taking a side are against us`,
      metric: String(i.opposing),
      unit: 'opposing posts',
      detail: `${i.opposing} opposing against ${i.supportive} supportive`
        + (themes.length ? `. Recurring in the criticism: ${themes.map((t) => t.term).join(', ')}.` : '.')
        + (worsening ? ' It has worsened across this window.' : '')
        + (losingVoice ? ` The opposition posted ${i.opposition_posts} times on it against our ${i.our_posts}.` : ''),
      action: losingVoice
        ? `Put our position on ${i.topic} on record — we are being out-posted ${i.opposition_posts} to ${i.our_posts}.`
        : worsening
          ? `Find what changed on ${i.topic} in the second half of this window before it sets.`
          : `Brief the department holding ${i.topic} and answer the specific complaints.`,
      themes,
      quotes: topQuotes(posts),
      districts: [...new Set(posts.map((d) => d.detected_location?.district).filter(Boolean))].slice(0, 3),
      evidence: {
        topic: i.topic, total: i.total, supportive: i.supportive, opposing: i.opposing,
        net: i.net, reach, opposition_posts: i.opposition_posts, our_posts: i.our_posts,
      },
      link: { page: 'mentions', topic: i.topic, stance: 'opposing' },
      impact: impactOf({ adverse: i.opposing, share, reach, rising: worsening }),
    });
  }

  /* ── 2 ── every district carrying adverse weight ────────────────────────────── */
  for (const d of districts) {
    const adverse = d.news_adverse + d.social_adverse;
    if (adverse < 3) continue;
    const posts = opposingWhere((m) => m.detected_location?.district === d.district);
    const themes = themesOf(posts, 3, { exclude: d.district, names: ownNames });
    add({
      kind: 'district',
      key: `district:${d.district}`,
      headline: `${d.district}: ${d.pressure}% of local coverage is adverse`,
      metric: `${d.pressure}%`,
      unit: 'adverse',
      detail: `${d.news_adverse} adverse articles and ${d.social_adverse} opposing posts`
        + (themes.length ? `, recurring on ${themes.map((t) => t.term).join(', ')}` : '')
        + '.',
      action: clientInPower
        ? `Send the collector a brief for ${d.district} and place a local response in the district press.`
        : `Put a local response into the ${d.district} press and get our district unit on record.`,
      themes,
      quotes: topQuotes(posts),
      evidence: {
        district: d.district, news: d.news, social: d.social,
        adverse, pressure: d.pressure,
      },
      link: { page: 'district', district: d.district },
      impact: impactOf({ adverse, share: d.pressure / 100 }),
    });
  }

  /* ── 3 ── our own leaders drawing fire ──────────────────────────────────────── */
  for (const m of ourLeaders) {
    if (m.opposing < 5) continue;
    const sided = m.opposing + m.supportive;
    const share = sided ? m.opposing / sided : 0;
    if (share < 0.4) continue;
    const posts = opposingWhere((d) => {
      const t = d.analysis?.target_entity_canonical || d.analysis?.target_entity;
      return t && String(t).toLowerCase() === String(m.name).toLowerCase();
    });
    const themes = themesOf(posts, 3, { exclude: m.name, names: ownNames });
    add({
      kind: 'leader',
      key: `leader:${m.name}`,
      headline: `${m.name} is drawing criticism on our side`,
      metric: String(m.opposing),
      unit: 'opposing posts',
      detail: `${m.opposing} opposing against ${m.supportive} supportive across ${m.total} items`
        + (themes.length ? `, recurring on ${themes.map((t) => t.term).join(', ')}` : '')
        + '.',
      action: `Read what is being said about ${m.name} before they appear publicly again this week.`,
      themes,
      quotes: topQuotes(posts),
      evidence: {
        leader: m.name, total: m.total, supportive: m.supportive,
        opposing: m.opposing, net: m.net,
      },
      link: { page: 'mentions', leader: m.name, stance: 'opposing' },
      impact: impactOf({ adverse: m.opposing, share }),
    });
  }

  /* ── 4 ── outlets whose coverage has turned ─────────────────────────────────── */
  for (const o of outlets) {
    if (o.total < 4 || o.net === null || o.net > -30) continue;
    add({
      kind: 'outlet',
      key: `outlet:${o.outlet}`,
      headline: `${o.outlet} is running against us`,
      metric: String(o.opposing),
      unit: 'adverse articles',
      detail: `${o.opposing} adverse of ${o.total} articles (net ${o.net}).`,
      action: `Get our side into ${o.outlet} — a correction or a placed response, not a complaint.`,
      evidence: { outlet: o.outlet, total: o.total, opposing: o.opposing, net: o.net },
      link: { page: 'articles' },
      impact: impactOf({ adverse: o.opposing, share: Math.abs(o.net) / 100 }),
    });
  }

  /* ── 5 ── hostile content with a route to act on it ─────────────────────────── */
  if (threats.legal_ready > 0 || threats.hostile > 0) {
    const topIntent = (threats.by_intent || [])[0];
    add({
      kind: 'threat',
      key: 'threat_actionable',
      headline: threats.legal_ready > 0
        ? `${threats.legal_ready} alert(s) already carry legal sections`
        : `${threats.hostile} alert(s) carry hostile intent`,
      metric: String(threats.legal_ready || threats.hostile),
      unit: 'alerts',
      detail: `${threats.hostile} hostile of ${threats.total} alerts`
        + (topIntent ? `, most often "${topIntent.intent}"` : '')
        + `. ${threats.untriaged} still untriaged.`,
      action: threats.legal_ready > 0
        ? 'Decide today which of the alerts carrying legal sections are actually pursued.'
        : 'Triage the hostile alerts before the end of the day.',
      evidence: {
        total: threats.total, hostile: threats.hostile,
        legal_ready: threats.legal_ready, policy_ready: threats.policy_ready,
        untriaged: threats.untriaged,
      },
      link: { page: 'alerts' },
      impact: impactOf({ adverse: threats.hostile, share: 0.8 }),
    });
  }

  /* ── 6 ── posts spreading faster than the rest ──────────────────────────────── */
  /**
   * ONE row, not one per post.
   *
   * The clone emitted a finding per travelling post, so the brief opened with two or
   * three rows all headed "an adverse post is spreading", differing only in a number.
   * That is one situation, and a reader scanning a ranked list reads repetition as
   * three separate problems. The loudest post leads and the rest are counted.
   */
  const travelling = spreading.filter((s) => s.label === LABELS.OPPOSING);
  if (travelling.length) {
    const top = travelling[0];
    const others = travelling.length - 1;
    const reach = travelling.reduce((sum, s) => sum + (s.engagement || 0), 0);
    add({
      kind: 'velocity',
      key: 'velocity',
      topic: top.topic || null,
      headline: others > 0
        ? `${travelling.length} adverse posts are spreading`
        : 'An adverse post is spreading',
      metric: String(reach),
      unit: others > 0 ? 'engagements across them' : 'engagements',
      detail: `${top.engagement} engagements on the loudest`
        + (top.topic ? ` — it is about ${top.topic}` : '')
        + (top.handle ? `, from @${top.handle}` : '')
        + (others > 0 ? `. ${others} more adverse post(s) are also travelling.` : '.'),
      action: `Decide today whether the post carrying ${top.engagement} engagements is answered or left alone — it is already travelling.`,
      quotes: travelling.slice(0, 3).map((s) => s.text).filter(Boolean),
      evidence: {
        engagement: top.engagement, handle: top.handle, topic: top.topic,
        url: top.url, travelling: travelling.length, total_engagement: reach,
      },
      link: { page: 'mentions', stance: 'opposing' },
      impact: impactOf({ adverse: 5, share: 1, reach: top.engagement, rising: true }),
    });
  }

  /* ── 7 ── issues the opposition owns because we are silent ──────────────────── */
  for (const i of issues) {
    if (out.some((r) => r.kind === 'issue' && r.topic === i.topic)) continue;
    if (i.opposition_posts < 3 || i.opposition_posts <= i.our_posts * 2) continue;
    add({
      kind: 'coverage',
      key: `coverage:${i.topic}`,
      topic: i.topic,
      headline: `${i.topic} is being talked about by them, not by us`,
      metric: `${i.opposition_posts}:${i.our_posts}`,
      unit: 'posts, them to us',
      detail: `The opposition posted ${i.opposition_posts} times on ${i.topic}; we posted `
        + `${i.our_posts}. Public opinion on it is currently net ${i.net === null ? 'unscored' : i.net}.`,
      action: `Put something on record about ${i.topic} this week — the subject is theirs by default while we say nothing.`,
      evidence: {
        topic: i.topic, opposition_posts: i.opposition_posts,
        our_posts: i.our_posts, net: i.net,
      },
      link: { page: 'mentions', topic: i.topic },
      impact: impactOf({ adverse: i.opposition_posts, share: 0.5 }),
    });
  }

  /* ── 8 ── press out of step with the public ─────────────────────────────────── */
  if (pub.net !== null && press.net !== null && Math.abs(press.net - pub.net) >= 30
      && pub.took_side >= 10 && press.took_side >= 5) {
    const pressKinder = press.net > pub.net;
    add({
      kind: 'press',
      key: 'press_public_gap',
      headline: pressKinder
        ? 'The press is kinder to us than the public is'
        : 'The press is harder on us than the public is',
      metric: String(Math.abs(press.net - pub.net)),
      unit: 'points apart',
      detail: `Public net ${pub.net} against press net ${press.net}. `
        + (pressKinder
          ? 'Favourable coverage is not reaching the people posting about us.'
          : 'The coverage is ahead of the public mood, which is where a story sets before opinion follows.'),
      action: pressKinder
        ? 'Decide which audience this week\'s response is for — the coverage is not moving the public.'
        : 'Answer the coverage directly before the public mood catches up to it.',
      evidence: { public: pub.net, press: press.net, gap: Math.abs(press.net - pub.net) },
      link: { page: 'articles' },
      impact: impactOf({ adverse: Math.abs(press.net - pub.net) / 2, share: 0.6 }),
    });
  }

  /* ── 9 ── what is working, so it can be repeated ────────────────────────────── */
  const best = issues.filter((i) => i.net !== null && i.supportive >= 5)
    .sort((a, b) => b.net - a.net)[0];
  if (best && best.net > 20) {
    add({
      kind: 'working',
      key: `working:${best.topic}`,
      topic: best.topic,
      severity: 'good',
      headline: `${best.topic} is working for us`,
      metric: String(best.supportive),
      unit: 'supportive posts',
      detail: `${best.supportive} supportive against ${best.opposing} opposing (net ${best.net}).`,
      action: `Keep ${best.topic} in this week's messaging — it is the one subject the public is already with us on.`,
      evidence: {
        topic: best.topic, supportive: best.supportive,
        opposing: best.opposing, net: best.net,
      },
      link: { page: 'mentions', topic: best.topic, stance: 'supportive' },
      impact: 0,
    });
  }

  /* ── 10 ── geography we cannot see ──────────────────────────────────────────── */
  if ((geoCoverage.news_pct || 0) < 20 && (geoCoverage.social_pct || 0) < 20) {
    add({
      kind: 'caveat',
      key: 'weak_geography',
      severity: 'caveat',
      impact: 0,
      headline: 'Almost nothing in this window carries a district',
      metric: `${Math.max(geoCoverage.news_pct || 0, geoCoverage.social_pct || 0)}%`,
      unit: 'located',
      detail: `${geoCoverage.news_pct ?? 0}% of articles and ${geoCoverage.social_pct ?? 0}% `
        + 'of public posts were located, so the district table is indicative only.',
      action: 'Check the location classifier is running over this window before acting on '
        + 'any district finding.',
      action_generatable: false,
      evidence: { news_pct: geoCoverage.news_pct, social_pct: geoCoverage.social_pct },
      link: { page: 'mentions' },
    });
  }

  /**
   * Ranked by impact, with anything positive last and caveats first.
   *
   * Caveats lead because they qualify everything under them. "Good" sinks because a brief
   * that opens with good news gets read as a brief with no bad news.
   */
  const rank = (r) => (r.severity === 'caveat' ? 0 : r.severity === 'good' ? 2 : 1);
  out.sort((a, b) => rank(a) - rank(b) || (b.impact || 0) - (a.impact || 0));
  return out;
};

module.exports = {
  buildRecommendations,
  themesOf,
  tokenise,
  impactOf,
  severityFor,
  engagementOf,
  STOPWORDS,
  TOKEN_RX,
};
