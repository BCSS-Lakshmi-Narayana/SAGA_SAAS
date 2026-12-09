/**
 * briefReportController — the data behind the exported reports.
 *
 * GET /api/brief/leader-report?from&to[&leader][&handle]
 * GET /api/brief/political-report?type=executive|politician&from&to[&leader]
 *
 * ═══ THE ONE RULE THIS FILE FOLLOWS ══════════════════════════════════════════════════
 * IT DOES NOT COMPUTE ITS OWN ROLLUPS.
 *
 * Every figure comes from briefController.buildBrief — the same function that serves the
 * dashboard. A report that disagrees with the screen it was generated from is the exact
 * failure this subsystem keeps having, and the only reliable way to prevent it is for the
 * two to share one implementation rather than two that are meant to match.
 *
 * What this file adds is the material a DOCUMENT needs and a dashboard does not:
 *   · quotes, so a finding can be read in the words that produced it
 *   · who drives support and who drives criticism, by account
 *   · an emotion profile
 *   · a peer benchmark, so one leader's number has something to sit against
 *
 * PORTED FROM: clone controllers/leaderReportController.js (734 lines) and
 * services/politicalReportService.js (1,587). Both rebuilt their own aggregation on top
 * of the clone's, which is why `classifyVoice` had to be exported and shared there —
 * sharing the whole payload instead makes that unnecessary.
 */

const Grievance = require('../models/Grievance');
const { withTenant } = require('../utils/tenantFilter');
const { getEngine } = require('../services/stance/tenantEngineContext');
const { classifierFor } = require('../services/brief/voiceRegistry');
const { getGrievanceStance, LABELS, isSided } = require('../services/stance/labels');
const { buildBrief, resolveWindow, netScore, engagementOf } = require('./briefController');

/** How many quotes a report carries per issue. Enough to be evidence, few enough to read. */
const QUOTES_PER_ISSUE = 3;

/** Accounts listed as drivers. A longer list stops being a finding and becomes a dump. */
const DRIVERS_PER_SIDE = 8;

/**
 * Pull the report's supporting material in one pass.
 *
 * Re-reads mentions because `buildBrief` deliberately does not return raw post text for
 * the whole window — the dashboard does not need it and the payload would be enormous.
 * A report does need it, so it is fetched here, for the report's window only.
 */
const gatherEvidence = async (req, { from, to }, { leader, handle }) => {
  const engine = await getEngine();
  const voiceOf = classifierFor(engine);

  const rows = await Grievance.find(
    withTenant(req, { post_date: { $gte: from, $lte: to }, is_active: { $ne: false } }),
    {
      post_date: 1, platform: 1, tweet_url: 1, engagement: 1,
      'posted_by.handle': 1, 'posted_by.display_name': 1, 'content.text': 1,
      'analysis.topic': 1, 'analysis.stance': 1, 'analysis.client_sentiment': 1,
      'analysis.emotion': 1, 'analysis.emotional_intensity': 1,
      'analysis.language_detected': 1, 'analysis.stance_rationale': 1,
      'analysis.target_entity_canonical': 1, 'analysis.target_entity': 1,
      'detected_location.district': 1,
    },
  ).lean();

  const leaderLc = leader ? String(leader).toLowerCase() : null;
  const handleLc = handle ? String(handle).replace(/^@+/, '').toLowerCase() : null;

  const quotesByIssue = new Map();
  const driverMap = new Map();
  const emotions = new Map();
  const languages = new Map();
  let organicTotal = 0;

  for (const m of rows) {
    if (leaderLc) {
      const t = m.analysis?.target_entity_canonical || m.analysis?.target_entity || '';
      if (String(t).toLowerCase() !== leaderLc) continue;
    }
    const h = String(m.posted_by?.handle || '').replace(/^@+/, '').toLowerCase();
    if (handleLc && h !== handleLc) continue;

    const { voice } = voiceOf(m.posted_by?.handle, m.posted_by?.display_name);

    /**
     * ORGANIC ONLY, for the same reason the dashboard does it: our own accounts and the
     * opposition's would otherwise supply the quotes AND the emotion profile, and a
     * report would quote the comms team back at the client as public opinion.
     */
    if (voice !== 'organic') continue;
    organicTotal += 1;

    const { label } = getGrievanceStance(m);

    // ── quotes, best-evidence first ────────────────────────────────────────────────
    const topic = m.analysis?.topic || 'Other';
    const list = quotesByIssue.get(topic) || [];
    list.push({
      text: String(m.content?.text || '').slice(0, 400),
      handle: m.posted_by?.handle || null,
      label,
      /**
       * The matrix's own reasoning, not an earlier pass's. A quote printed under a label
       * with reasoning that argues against it is worse than no reasoning at all.
       */
      rationale: m.analysis?.stance_rationale || '',
      engagement: engagementOf(m.engagement),
      district: m.detected_location?.district || null,
      url: m.tweet_url || null,
      posted_at: m.post_date,
    });
    quotesByIssue.set(topic, list);

    // ── drivers ───────────────────────────────────────────────────────────────────
    if (h && isSided(label)) {
      const d = driverMap.get(h) || {
        handle: h,
        display_name: m.posted_by?.display_name || null,
        supportive: 0,
        opposing: 0,
        engagement: 0,
        posts: 0,
      };
      d[label] += 1;
      d.posts += 1;
      d.engagement += engagementOf(m.engagement);
      driverMap.set(h, d);
    }

    // ── emotion + language ────────────────────────────────────────────────────────
    const emo = m.analysis?.emotion;
    if (emo && typeof emo === 'string') emotions.set(emo, (emotions.get(emo) || 0) + 1);
    const lang = m.analysis?.language_detected;
    if (lang) languages.set(lang, (languages.get(lang) || 0) + 1);
  }

  /**
   * Quotes are ranked by engagement, not recency.
   *
   * A report has room for three per issue, and the three that travelled furthest are the
   * ones the client's own audience actually saw. The most recent three are an accident of
   * when the export ran.
   */
  const quotes = [...quotesByIssue.entries()].map(([topic, list]) => ({
    topic,
    total: list.length,
    quotes: list.sort((a, b) => b.engagement - a.engagement).slice(0, QUOTES_PER_ISSUE),
  })).sort((a, b) => b.total - a.total);

  const drivers = [...driverMap.values()];
  const rank = (side) => drivers
    .filter((d) => d[side] > 0)
    .sort((a, b) => (b[side] - a[side]) || (b.engagement - a.engagement))
    .slice(0, DRIVERS_PER_SIDE)
    .map((d) => ({ ...d, net: netScore(d.supportive, d.opposing) }));

  return {
    organic_total: organicTotal,
    quotes,
    drivers: { supporting: rank(LABELS.SUPPORTIVE), criticising: rank(LABELS.OPPOSING) },
    emotion: [...emotions.entries()]
      .map(([emotion, total]) => ({
        emotion,
        total,
        share: organicTotal ? Math.round((total / organicTotal) * 100) : null,
      }))
      .sort((a, b) => b.total - a.total),
    languages: [...languages.entries()]
      .map(([language, total]) => ({ language, total }))
      .sort((a, b) => b.total - a.total),
  };
};

/**
 * The sections both reports share with the dashboard.
 *
 * ONE list, used by both endpoints. When the two were enumerated separately a section
 * added to the brief reached whichever report its author happened to remember, and the
 * same export under two names quietly carried different material. Everything here is
 * the dashboard's own object, unmodified — the reports emphasise differently, they do
 * not recompute.
 */
const sharedSections = (brief) => ({
  headline: brief.headline,
  trend: brief.trend,
  counts: brief.counts,
  combined: brief.combined,
  by_source: brief.by_source,
  coverage: brief.coverage,
  voice: brief.voice,
  issues: brief.issues,
  issue_min: brief.issue_min,
  issue_tracking: brief.issue_tracking,
  issue_quotes: brief.issue_quotes,
  topic_timeline: brief.topic_timeline,
  timeline: brief.timeline,
  districts: brief.districts,
  geo_coverage: brief.geo_coverage,
  media: brief.media,
  narrative: brief.narrative,
  alerts: brief.alerts_panel,
  threats: brief.threats,
  leaders: brief.leaders,
  principal_sentiment: brief.principal_sentiment,
  ministers: brief.ministers,
  opposition_leaders: brief.opposition_leaders,
  party: brief.party,
  leader_profile: brief.leader_profile,
  findings: brief.findings,
  advice: brief.advice,
  spreading: brief.spreading,
});

/**
 * GET /api/brief/leader-report
 *
 * The monitoring report for one leader, or for everyone combined when no leader is given.
 * Built from the individual posts, so every figure can be traced to the rows behind it.
 */
const getLeaderReport = async (req, res) => {
  try {
    const window = resolveWindow(req.query);
    const leader = String(req.query.leader || '').trim() || null;
    const handle = String(req.query.handle || '').trim().replace(/^@+/, '') || null;

    const [brief, evidence] = await Promise.all([
      buildBrief(req),
      gatherEvidence(req, window, { leader, handle }),
    ]);

    res.json({
      report: 'leader',
      generated_at: new Date(),
      window: brief.window,
      principal: brief.principal,
      subject: leader
        ? { kind: 'leader', name: leader }
        : { kind: 'all', name: brief.principal.name },
      handle,

      // Shared with the dashboard — same numbers, one implementation.
      ...sharedSections(brief),

      // Report-only material.
      ...evidence,
    });
  } catch (err) {
    console.error('[brief/leader-report]', err);
    res.status(500).json({ message: err.message });
  }
};

/**
 * GET /api/brief/political-report?type=executive|politician
 *
 * `executive`  — the whole picture, for the principal's office
 * `politician` — one leader, with a peer benchmark
 *
 * Both are the same data; `type` decides what is emphasised and what the peer set is, so
 * the frontend builder does not have to ask for two different endpoints.
 */
const getPoliticalReport = async (req, res) => {
  try {
    const type = ['executive', 'politician'].includes(String(req.query.type))
      ? String(req.query.type)
      : 'executive';
    const window = resolveWindow(req.query);
    const leader = String(req.query.leader || '').trim() || null;

    if (type === 'politician' && !leader) {
      return res.status(400).json({
        message: 'type=politician needs a leader. Without one the report has no subject, '
          + 'and an empty-subject report reads as "nothing was said about this leader".',
      });
    }

    const [brief, evidence] = await Promise.all([
      buildBrief(req),
      gatherEvidence(req, window, { leader, handle: null }),
    ]);

    /**
     * The peer benchmark.
     *
     * A single leader's net score means little alone — −20 is bad in a calm window and
     * good in a hostile one. The peers are the leaders on the SAME SIDE with enough
     * volume to compare, so the subject is measured against colleagues rather than
     * against opponents, who are scored on a different question entirely.
     */
    let benchmark = null;
    if (type === 'politician') {
      const subject = brief.leaders.find(
        (l) => String(l.name).toLowerCase() === leader.toLowerCase(),
      ) || null;
      const side = subject ? subject.alignment : null;
      const peers = brief.leaders.filter(
        (l) => l.confident
          && l.net !== null
          // A party is not a colleague. `leaders` carries both and flags which is which,
          // so a benchmark that forgot to check would rank a minister against their party.
          && !l.is_party
          && String(l.name).toLowerCase() !== leader.toLowerCase()
          && (!side || l.alignment === side),
      );
      const nets = peers.map((p) => p.net).sort((a, b) => a - b);
      benchmark = {
        subject,
        /**
         * Reported even when it is empty, with the reason. A report that silently omits a
         * benchmark looks like one where the leader has no peers, rather than one where
         * nobody else cleared the volume floor.
         */
        peers: peers.slice(0, 10),
        peer_count: peers.length,
        median_net: nets.length ? nets[Math.floor(nets.length / 2)] : null,
        comparable: peers.length >= 2,
        reason: peers.length >= 2 ? null : 'not enough peers above the volume floor',
        side,
      };
    }

    return res.json({
      report: type,
      generated_at: new Date(),
      window: brief.window,
      principal: brief.principal,
      subject: leader ? { kind: 'leader', name: leader } : { kind: 'state', name: brief.principal.name },

      ...sharedSections(brief),
      modules: brief.modules,

      benchmark,
      ...evidence,
    });
  } catch (err) {
    console.error('[brief/political-report]', err);
    return res.status(500).json({ message: err.message });
  }
};

module.exports = {
  getLeaderReport,
  getPoliticalReport,
  // for tests
  sharedSections,
  gatherEvidence,
  QUOTES_PER_ISSUE,
  DRIVERS_PER_SIDE,
};
