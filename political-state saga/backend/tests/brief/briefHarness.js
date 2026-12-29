/**
 * briefHarness.js — buildBrief, standing up against two tenants' data, with no database.
 *
 * WHY THERE IS NO DATABASE
 * ─────────────────────────
 * There is no mongodb-memory-server in this project and adding one is an install.
 * Instead the eight models are replaced with fakes that hold rows in memory and APPLY
 * THE FILTER THEY ARE GIVEN — equality, $gte, $lte, $ne, $in, dotted paths, and a real
 * sort for findOne. That matters: a fake that ignored the filter and returned everything
 * would make a tenant-isolation test pass while proving nothing at all, which is worse
 * than having no test.
 *
 * WHY IT IS A MODULE AND NOT PART OF THE TEST FILE
 * ─────────────────────────────────────────────────
 * Two callers need it:
 *   · tests/brief/briefTenancy.test.js   — the assertions
 *   · src/scripts/capture-brief-fixture.js — writes the frontend's render fixture
 *
 * The frontend's panel and report tests run against REAL buildBrief output rather than a
 * payload somebody typed out. A hand-written fixture is a guess at the contract, and a
 * guess is how `finding.evidence` came to be described as a string while the backend
 * returned an object — both renderers were then built to match the guess, and the page
 * crashed on every real brief. Regenerate with:  npm run fixture:brief
 *
 * Requiring this file REPLACES the models in require.cache for the whole process. It is
 * test support: the only two things that may require it are the test file beside it and
 * the capture script, which refuses to load unless it was run directly. No server code
 * may import it, and nothing does.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const Module = require('module');

/* ════════════════════════════════════════════════════════════════════════════════════
   a filter matcher good enough to be honest
   ════════════════════════════════════════════════════════════════════════════════════ */

const dig = (doc, dotted) => dotted.split('.').reduce((o, k) => (o == null ? o : o[k]), doc);

const cmp = (value, condition) => {
  if (condition && typeof condition === 'object' && !(condition instanceof Date)
      && !Array.isArray(condition)) {
    for (const [op, operand] of Object.entries(condition)) {
      if (op === '$gte' && !(value >= operand)) return false;
      if (op === '$lte' && !(value <= operand)) return false;
      if (op === '$ne' && value === operand) return false;
      if (op === '$in' && !operand.includes(value)) return false;
      if (!['$gte', '$lte', '$ne', '$in'].includes(op)) {
        throw new Error(`test matcher does not implement ${op} — add it rather than ignoring it`);
      }
    }
    return true;
  }
  return value === condition;
};

const matches = (doc, filter) => Object.entries(filter || {})
  .every(([field, condition]) => cmp(dig(doc, field), condition));

const clone = (r) => JSON.parse(JSON.stringify(r));

/** Sort rows by a `{field: 1|-1}` spec, the way mongoose's `.sort()` would. */
const sortRows = (rows, spec) => {
  const entries = Object.entries(spec || {});
  if (!entries.length) return rows;
  return [...rows].sort((a, b) => {
    for (const [field, dir] of entries) {
      const av = dig(a, field);
      const bv = dig(b, field);
      if (av === bv) continue;
      return (av > bv ? 1 : -1) * (dir < 0 ? -1 : 1);
    }
    return 0;
  });
};

/** A stand-in for a tenant-routed mongoose model. */
const fakeModel = (rows, log) => ({
  find(filter, projection) {
    log.push({ op: 'find', filter });
    // Only what was asked for comes back, as from the database: a field left out of the
    // projection must be missing here too, or a panel reading it looks fine only in tests.
    const pick = (r) => {
      if (!projection) return clone(r);
      const o = {};
      for (const f of Object.keys(projection)) {
        const path = f.split('.'); let from = r;
        for (const k of path) from = from === undefined || from === null ? undefined : from[k];
        if (from === undefined) continue;
        let to = o;
        for (const k of path.slice(0, -1)) { to[k] = to[k] || {}; to = to[k]; }
        to[path[path.length - 1]] = clone(from);
      }
      return o;
    };
    const out = rows.filter((r) => matches(r, filter));
    return { lean: async () => out.map(pick) };
  },
  /**
   * `findOne().sort().lean()` — the chain `counts.earliest_seen` uses. The sort is real,
   * because "the oldest post this tenant holds" is the whole point of the call and a fake
   * that returned the first row in insertion order would pass while answering a different
   * question.
   */
  findOne(filter) {
    log.push({ op: 'findOne', filter });
    const out = rows.filter((r) => matches(r, filter));
    const chain = {
      sort: (spec) => {
        const sorted = sortRows(out, spec);
        return { lean: async () => (sorted.length ? clone(sorted[0]) : null) };
      },
      lean: async () => (out.length ? clone(out[0]) : null),
    };
    return chain;
  },
  async countDocuments(filter) {
    log.push({ op: 'countDocuments', filter });
    return rows.filter((r) => matches(r, filter)).length;
  },
});

/* ════════════════════════════════════════════════════════════════════════════════════
   two tenants, deliberately disjoint
   ════════════════════════════════════════════════════════════════════════════════════ */

const DAY = 86400000;
// Today at 12:00 UTC: buildBrief's window runs back from the real clock, so a fixed
// date here drops the seeded rows out of the window as the calendar moves on.
const NOW = new Date(Math.floor(Date.now() / DAY) * DAY + DAY / 2);
const ago = (d) => new Date(NOW.getTime() - d * DAY);

/**
 * Every value below is unique to its tenant — handle, topic, district, outlet, leader.
 * That is what makes the leak check at the end meaningful: a single shared string would
 * make a genuine cross-tenant leak indistinguishable from a coincidence.
 */
const TENANTS = {
  alpha: {
    id: 'tenant-alpha',
    ownHandle: 'alphaleader',
    oppHandle: 'alpharival',
    publicHandle: 'alphacitizen',
    topic: 'AlphaWaterSupply',
    // A second topic, seeded across both halves of the window, so issue movement is
    // measurable for one issue and honestly unmeasurable for the other.
    topic2: 'AlphaRoads',
    district: 'Alphapur',
    seat: 'Alphapur East',
    outlet: 'Alpha Herald',
    leader: 'Alpha Leader',
    rival: 'Alpha Rival',
    state: 'Alphastan',
    party: 'Alpha Party',
    rivalParty: 'Alpha Rival Party',
    marker: 'ALPHAONLY',
  },
  beta: {
    id: 'tenant-beta',
    ownHandle: 'betaleader',
    oppHandle: 'betarival',
    publicHandle: 'betacitizen',
    topic: 'BetaRoads',
    topic2: 'BetaPower',
    district: 'Betapur',
    seat: 'Betapur West',
    outlet: 'Beta Times',
    leader: 'Beta Leader',
    rival: 'Beta Rival',
    state: 'Betastan',
    party: 'Beta Party',
    rivalParty: 'Beta Rival Party',
    marker: 'BETAONLY',
  },
};

const mention = (t, i, {
  stance, handle, topic, district, engagement = 5, days = 3, target = null, text = null,
}) => ({
  tenant_id: t.id,
  post_date: ago(days),
  platform: 'x',
  tweet_url: `https://example.test/${t.id}/${i}`,
  engagement: { likes: engagement, retweets: 0, replies: 0, quotes: 0 },
  is_active: true,
  posted_by: { handle, display_name: `${handle} name` },
  content: { text: text || `${t.marker} post ${i} about ${topic}` },
  analysis: {
    topic,
    stance,
    client_sentiment: stance === 'anti_client' ? 'negative' : 'positive',
    stance_source: 'matrix',
    analyzed_at: ago(days),
    target_entity_canonical: target || t.leader,
  },
  detected_location: { district },
});

/** 24 public mentions, a handful from our own and the opposition's accounts, plus news. */
const seed = (t) => {
  const mentions = [];
  let i = 0;
  // Public: 6 opposing, 3 supportive, 3 neutral — a clear negative net, above the floor.
  for (let k = 0; k < 6; k += 1) {
    mentions.push(mention(t, i += 1, { stance: 'anti_client', handle: t.publicHandle, topic: t.topic, district: t.district, engagement: 50 + k }));
  }
  for (let k = 0; k < 3; k += 1) {
    mentions.push(mention(t, i += 1, { stance: 'pro_client', handle: t.publicHandle, topic: t.topic, district: t.district }));
  }
  for (let k = 0; k < 3; k += 1) {
    mentions.push(mention(t, i += 1, { stance: 'neutral', handle: t.publicHandle, topic: t.topic, district: t.district }));
  }
  // Our own account and the opposition's — must be excluded from the public figure.
  mentions.push(mention(t, i += 1, { stance: 'pro_client', handle: t.ownHandle, topic: t.topic, district: t.district }));
  mentions.push(mention(t, i += 1, { stance: 'pro_client', handle: t.ownHandle, topic: t.topic, district: t.district }));
  mentions.push(mention(t, i += 1, { stance: 'anti_client', handle: t.oppHandle, topic: t.topic, district: t.district }));
  // Previous window, so the trend has a baseline.
  for (let k = 0; k < 8; k += 1) {
    mentions.push(mention(t, i += 1, { stance: 'pro_client', handle: t.publicHandle, topic: t.topic, district: t.district, days: 40 }));
  }

  /**
   * TOPIC 2 — seeded deliberately across BOTH halves of the window, and improving.
   *
   * `topic` above sits entirely in the recent half, so its movement is honestly
   * unmeasurable; this one is scored on both sides of the midpoint. Having one of each is
   * the point: it pins that the brief reports a direction only where the data carries one
   * rather than defaulting to "stable".
   *
   * The repeated word "pothole" is there so the theme extractor has something real to
   * find — a theme list is only meaningful if the criticism actually recurs.
   */
  for (let k = 0; k < 5; k += 1) {
    mentions.push(mention(t, i += 1, {
      stance: 'anti_client', handle: t.publicHandle, topic: t.topic2, district: t.district,
      days: 25, text: `${t.marker} the pothole on the main road is still open ${k}`,
    }));
  }
  mentions.push(mention(t, i += 1, { stance: 'pro_client', handle: t.publicHandle, topic: t.topic2, district: t.district, days: 25 }));
  mentions.push(mention(t, i += 1, { stance: 'anti_client', handle: t.publicHandle, topic: t.topic2, district: t.district, days: 3, text: `${t.marker} one pothole left` }));
  for (let k = 0; k < 5; k += 1) {
    mentions.push(mention(t, i += 1, { stance: 'pro_client', handle: t.publicHandle, topic: t.topic2, district: t.district, days: 3 }));
  }
  // The opposition publishing on topic 2 — share of voice, which sentiment cannot see.
  mentions.push(mention(t, i += 1, { stance: 'anti_client', handle: t.oppHandle, topic: t.topic2, district: t.district, days: 3 }));
  mentions.push(mention(t, i += 1, { stance: 'anti_client', handle: t.oppHandle, topic: t.topic2, district: t.district, days: 25 }));

  /**
   * Posts about the PARTIES rather than a person, and carrying no topic — so the party
   * rollup has rows and `coverage.topic_pct` is below 100, which is the realistic case.
   */
  mentions.push(mention(t, i += 1, { stance: 'pro_client', handle: t.publicHandle, topic: null, district: t.district, target: t.party }));
  mentions.push(mention(t, i += 1, { stance: 'pro_client', handle: t.publicHandle, topic: null, district: t.district, target: t.party }));
  mentions.push(mention(t, i += 1, { stance: 'anti_client', handle: t.publicHandle, topic: null, district: t.district, target: t.party }));
  for (let k = 0; k < 3; k += 1) {
    mentions.push(mention(t, i += 1, { stance: 'anti_client', handle: t.publicHandle, topic: null, district: t.district, target: t.rivalParty }));
  }

  /**
   * OUT OF THE PRINCIPAL'S SCOPE — statewide chatter.
   *
   * Another district, nobody the roster knows named in the text, attributed to a rival
   * party. These are the rows the brief used to count as though they were about him:
   * every default figure must exclude them, and `?scope=state` must bring them back.
   * They are strongly adverse, so if the scope ever leaks they move the net visibly
   * rather than hiding inside a rounding difference.
   */
  for (let k = 0; k < 4; k += 1) {
    mentions.push(mention(t, i += 1, {
      stance: 'anti_client', handle: t.publicHandle, topic: t.topic,
      district: `${t.marker} Faraway`, target: t.rivalParty,
      text: `${t.marker} statewide chatter ${k} about nobody in particular`,
    }));
  }

  // Names our party while its subject is nobody on the roster, away from the leader's seat.
  mentions.push(mention(t, i += 1, {
    stance: 'pro_client', handle: t.publicHandle, topic: null,
    district: `${t.marker} Faraway`, target: 'Somebody Else', text: `volunteers of ${t.party} cleaned the lake`,
  }));
  // Our own account naming the party is publicity, not the public.
  mentions.push(mention(t, i += 1, {
    stance: 'pro_client', handle: t.ownHandle, topic: null,
    district: `${t.marker} Faraway`, target: t.party, text: `${t.party} rally today`,
  }));

  const news = Array.from({ length: 4 }, (_, k) => ({
    tenant_id: t.id,
    published_date: ago(2),
    source_name: t.outlet,
    source_domain: `${t.marker.toLowerCase()}.test`,
    source_url: `https://${t.marker.toLowerCase()}.test/${k}`,
    title: `${t.marker} headline ${k}`,
    analysis: {
      stance: k === 0 ? 'pro_client' : 'anti_client',
      category: 'Civic',
      stance_source: 'matrix',
      analyzed_at: ago(2),
      target_entity_canonical: t.leader,
    },
    detected_location: { district: t.district },
  }));

  /**
   * Three alerts covering the three states the threat panel distinguishes: one with a
   * legal route, one hostile with no route, and one nobody has looked at. A single alert
   * would make `legal_ready`, `hostile` and `untriaged` indistinguishable.
   */
  const alerts = [
    {
      tenant_id: t.id,
      created_at: ago(1),
      id: `${t.id}-alert-1`,
      alert_type: 'velocity',
      risk_level: 'high',
      status: 'open',
      title: `${t.marker} alert`,
      threat_details: { intent: `${t.marker}_incitement` },
      legal_sections: ['153A'],
      // Attributed to the principal: the scope's first rule.
      political: {
        stance: 'anti_client', needs_review: true, stance_source: 'matrix',
        analyzed_at: ago(1), target_entity_canonical: t.leader,
      },
    },
    {
      tenant_id: t.id,
      created_at: ago(1),
      id: `${t.id}-alert-2`,
      alert_type: 'abuse',
      risk_level: 'critical',
      status: 'reviewing',
      title: `${t.marker} alert 2 naming ${t.leader}`,
      threat_details: { intent: `${t.marker}_abuse` },
      violated_policies: ['hateful_conduct'],
      political: { stance: 'anti_client' },
    },
    {
      tenant_id: t.id,
      created_at: ago(1),
      id: `${t.id}-alert-3`,
      alert_type: 'other',
      // High risk but NO stated intent, so `hostile` and `high_risk` differ structurally
      // rather than by coincidence — the two are different findings.
      risk_level: 'high',
      title: `${t.marker} alert 3`,
      political: {
        stance: 'neutral', stance_source: 'matrix', analyzed_at: ago(1),
        target_entity_canonical: t.leader,
      },
    },
    /**
     * As most alerts really are: the title names only the account, no verdict was copied, and
     * both what was said and the verdict are on the post.
     */
    {
      tenant_id: t.id, created_at: ago(1), id: `${t.id}-alert-4`, alert_type: 'ai_risk', risk_level: 'low', status: 'active',
      title: 'LOW Risk: @someone', description: 'Routine content analysis complete.', content_id: `${t.id}-post-4`, threat_details: {},
    },
    {
      tenant_id: t.id, created_at: ago(1), id: `${t.id}-alert-5`, alert_type: 'ai_risk', risk_level: 'low', status: 'active',
      title: 'LOW Risk: @someone', description: 'Routine content analysis complete.', content_id: `${t.id}-post-5`, threat_details: {},
    },
  ];

  const contents = [
    { tenant_id: t.id, id: `${t.id}-post-4`, text: `${t.marker} thanks ${t.leader} for the lake`, political: { stance: 'pro_client' } },
    { tenant_id: t.id, id: `${t.id}-post-5`, text: `${t.marker} the weather is fine`, political: { stance: 'anti_client' } },
  ];

  const events = [{ tenant_id: t.id, created_at: ago(5), title: `${t.marker} event` }];
  return { mentions, news, alerts, contents, events };
};

const DATA = { alpha: seed(TENANTS.alpha), beta: seed(TENANTS.beta) };
const ALL = {
  mentions: [...DATA.alpha.mentions, ...DATA.beta.mentions],
  news: [...DATA.alpha.news, ...DATA.beta.news],
  alerts: [...DATA.alpha.alerts, ...DATA.beta.alerts],
  contents: [...DATA.alpha.contents, ...DATA.beta.contents],
  events: [...DATA.alpha.events, ...DATA.beta.events],
};

/* ════════════════════════════════════════════════════════════════════════════════════
   per-tenant engines
   ════════════════════════════════════════════════════════════════════════════════════ */

const engineFor = (t) => {
  const entityList = [
    { key: 'leader', canonical: t.leader, alignment: 'ally', role: 'president', type: 'person',
      handles: [t.ownHandle], aliases: [`${t.marker} Leader`],
      // The brief is scoped to the principal: his seat and his home district are what
      // "or his constituency" means, so the fake roster has to carry them.
      constituency: t.seat, district: t.district },
    { key: 'rival', canonical: t.rival, alignment: 'opposition', role: 'president', type: 'person',
      handles: [t.oppHandle], aliases: [] },
    /**
     * A second leader on OUR side, so the ministers rollup has a row that is not the
     * principal — the principal is reported in its own block and must not appear twice.
     */
    { key: 'deputy', canonical: `${t.marker} Deputy`, alignment: 'ally', role: 'deputy',
      type: 'person', handles: [], aliases: [] },
    // The parties, so the party rollup and its rival list are roster-driven.
    { key: 'ourparty', canonical: t.party, alignment: 'ally', type: 'party', party: `${t.marker.toLowerCase()}p`, handles: [], aliases: [] },
    // An alliance partner is on our side and is still not our party.
    { key: 'partnerparty', canonical: `${t.marker} Partner Front`, alignment: 'ally', type: 'party', party: 'ppf', handles: [], aliases: [] },
    { key: 'rivalparty', canonical: t.rivalParty, alignment: 'opposition', type: 'party', handles: [], aliases: [] },
    // Padding so the registry clears its usable floor of five handles, which is what the
    // real thing requires before it will claim it can separate our voice from the public.
    ...Array.from({ length: 5 }, (_, k) => ({
      key: `pad${k}`, canonical: `${t.marker} Pad ${k}`, alignment: 'ally',
      handles: [`${t.marker.toLowerCase()}pad${k}`], aliases: [],
    })),
  ];
  const entities = Object.fromEntries(entityList.map((e) => [e.key, e]));
  return {
    entityList,
    entities,
    primaryTargetKey: 'leader',
    // As the real engine gives it: a party code. No tenant has clientPartyKey set.
    clientPartyCode: `${t.marker.toUpperCase()}P`,
    clientInPower: false,
    stateName: t.state,
    resolveEntityKey: (name) => entityList.find(
      (e) => String(e.canonical).toLowerCase() === String(name).toLowerCase(),
    )?.key || null,
    /**
     * The tenant's alias index, as the real engine exposes it. A stub returning []
     * would make the scope fall through to the district rule and prove nothing about
     * name matching; a stub returning everything would prove nothing at all.
     */
    aliasMatches: (text) => {
      const hay = String(text || '').toLowerCase();
      return entityList
        .filter((e) => [e.canonical, ...(e.aliases || [])]
          .some((a) => a && hay.includes(String(a).toLowerCase())))
        .map((e) => ({
          alias: e.canonical, entityKeys: [e.key], ambiguous: false, length: e.canonical.length,
        }));
    },
    entityForHandle: (h) => {
      const raw = String(h || '').trim().toLowerCase().replace(/^@+/, '');
      return entityList.find(
        (e) => (e.handles || []).some((x) => String(x).toLowerCase() === raw),
      ) || null;
    },
  };
};

const ENGINES = { 'tenant-alpha': engineFor(TENANTS.alpha), 'tenant-beta': engineFor(TENANTS.beta) };

/* ════════════════════════════════════════════════════════════════════════════════════
   load briefController with the models replaced
   ════════════════════════════════════════════════════════════════════════════════════ */

const SRC = path.resolve(__dirname, '../../src');
const queryLog = [];
let currentTenant = null;

const stub = (relative, exports) => {
  const resolved = require.resolve(path.join(SRC, relative));
  const m = new Module(resolved);
  m.exports = exports;
  m.loaded = true;
  require.cache[resolved] = m;
};

stub('models/Grievance', fakeModel(ALL.mentions, queryLog));
stub('models/NewsArticle', fakeModel(ALL.news, queryLog));
stub('models/Alert', fakeModel(ALL.alerts, queryLog));
stub('models/Content', fakeModel(ALL.contents, queryLog));
stub('models/Event', fakeModel(ALL.events, queryLog));
stub('models/CampaignSuggestion', fakeModel([], queryLog));
stub('models/POI', fakeModel([], queryLog));
stub('models/Comment', fakeModel([], queryLog));
stub('models/EngagerAnalysis', fakeModel([], queryLog));
stub('services/stance/tenantEngineContext', {
  getEngine: async () => {
    const e = ENGINES[currentTenant];
    // The real one throws without a tenant rather than falling back to a default roster.
    if (!e) throw new Error('no tenant in scope');
    return e;
  },
});
/**
 * Advice generation is stubbed OFF, not stubbed out. These tests assert the written
 * action lines and the action_source bookkeeping; a test that called a model would be
 * testing the model, and would need a GPU to run.
 */
stub('services/recommendationAdviceService', {
  ENABLED: false,
  adviseAll: async (rows) => { for (const r of rows) r.action_source = 'template'; return rows; },
  adviceStats: () => ({ breaker_open: false }),
});

const { buildBrief } = require(path.join(SRC, 'controllers/briefController'));

/** A request as the middleware would have left it. */
const reqFor = (t, query = {}) => {
  currentTenant = t ? t.id : null;
  return {
    tenantId: t ? t.id : undefined,
    tenant: t ? { political_config: { politician_name: t.leader, party_name: t.party, state: t.state, position_title: 'Party President' } } : undefined,
    query: { days: 30, ...query },
  };
};

module.exports = {
  buildBrief,
  reqFor,
  TENANTS,
  DATA,
  ALL,
  ENGINES,
  queryLog,
  SRC,
};
