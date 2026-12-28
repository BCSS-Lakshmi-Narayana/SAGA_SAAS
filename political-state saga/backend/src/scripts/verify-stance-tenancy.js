#!/usr/bin/env node
/**
 * READ-ONLY verification of the stance pipeline against the real databases.
 *
 *     node src/scripts/verify-stance-tenancy.js
 *     node src/scripts/verify-stance-tenancy.js --tenant <slug-or-id>
 *     node src/scripts/verify-stance-tenancy.js --mirror-limit 2000
 *
 * WRITES NOTHING. Every query is a find/count/aggregate. Safe to run against production,
 * which is the point — the things it checks are things that only go wrong with real data.
 *
 * The pure logic is covered by `npm run test:stance` (227 cases, no database). This script
 * covers the four things a unit test structurally cannot:
 *
 *   1. ROSTER GATE       — does each tenant's REAL roster pass rosterValidator?
 *   2. ENGINE PER TENANT — does getEngine() build a distinct, non-empty engine for each,
 *                          and does it still throw with no tenant in scope?
 *   3. ISOLATION         — feed one fixed text through every tenant's engine. Two tenants
 *                          with different camps MUST disagree. If they all agree, something
 *                          is still reading a global roster.
 *   4. MIRROR            — does Content.political agree with Grievance.analysis?
 *                          (tracker D2 / risk R23 — the failure with no error message)
 *
 * Exit code is non-zero if any check fails, so it can gate a deploy.
 */
require('dotenv').config();
const mongoose = require('mongoose');

const { runWithTenant } = require('../config/tenantContext');
const { openTenant } = require('../config/tenantConnections');

const arg = (name, fallback = null) => {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const ONLY = arg('--tenant');
const MIRROR_LIMIT = Number(arg('--mirror-limit', '500'));

const results = [];

/**
 * `verdict` is 'ok' | 'warn' | 'fail', or a boolean for the plain pass/fail checks.
 *
 * The distinction is the whole point of this script's exit code: a tenant that has not been
 * onboarded yet is NOT a defect (WARN), but a tenant whose `roster_set` flag claims it HAS
 * been, over an empty or gate-failing roster, is (FAIL) — the UI says "done" and every post
 * scores neutral.
 */
const MARKS = { ok: 'ok  ', warn: 'WARN', fail: 'FAIL' };
const record = (check, tenant, verdict, detail) => {
  const severity = typeof verdict === 'boolean' ? (verdict ? 'ok' : 'fail') : verdict;
  results.push({ check, tenant, severity, detail });
  console.log(`  ${MARKS[severity] || '????'}  ${check}`
    + `${tenant ? ` [${tenant}]` : ''}${detail ? ` — ${detail}` : ''}`);
};

/** One fixed post, run through every tenant. Deliberately names BOTH major camps. */
const PROBE = {
  stage3: {
    candidate_actors: [{ text: 'the state government' }],
    sentiment_target: 'the state government',
    target_tone: 'negative',
    generic_sentiment: 'negative',
    confidence: 0.85,
  },
  ctx: { mode: 'about_target', mentioned_entities: [] },
};

(async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set');

  await mongoose.connect(uri, process.env.DB_NAME ? { dbName: process.env.DB_NAME } : undefined);

  // Required after the connection, so the models bind to a live mongoose.
  const Tenant = require('../models/Tenant');
  const PoliticalEntity = require('../models/PoliticalEntity');
  const Grievance = require('../models/Grievance');
  const Content = require('../models/Content');
  const engineCtx = require('../services/stance/tenantEngineContext');
  const { validateRoster } = require('../services/stance/rosterValidator');
  const { analyze } = require('../services/stance/stancePipeline');

  const filter = { status: 'active' };
  if (ONLY) {
    delete filter.status;
    Object.assign(filter, { $or: [{ slug: ONLY }, { id: ONLY }] });
  }

  const tenants = await Tenant.find(filter).select('id slug name type political_config onboarding').lean();
  console.log(`\nmode=${process.env.TENANT_DB_MODE || 'shared'}  tenants=${tenants.length}`
    + `${ONLY ? `  (filtered to "${ONLY}")` : ''}\n`);

  if (!tenants.length) {
    console.log('No tenants matched. Nothing to verify.');
    await mongoose.disconnect();
    process.exit(0);
  }

  /* ─── CHECK 2a: no tenant in scope must still be fatal ─────────────────────────── */
  console.log('CHECK: getEngine() refuses to run without a tenant');
  try {
    await engineCtx.getEngine();
    record('no-context throws', null, false, 'it RESOLVED — a global roster fallback has been reintroduced');
  } catch (err) {
    record('no-context throws', null, /outside a tenant context/.test(err.message), err.message.slice(0, 60));
  }

  const verdicts = new Map(); // tenant slug -> generic-probe stance
  const engines = new Map(); // tenant slug -> engine, kept for the cross-tenant probe below

  for (const t of tenants) {
    const label = t.slug || t.id;
    const context = { tenant: t, tenantId: t.id, connection: await openTenant(t) };

    console.log(`\nTENANT ${label}  (${t.type || 'unknown type'})`);

    await runWithTenant(context, async () => {
      /* ─── CHECK 1: the real roster passes the gate ──────────────────────────── */
      let entities = [];
      try {
        entities = await PoliticalEntity.find({ tenant_id: t.id, active: true }).lean();
      } catch (err) {
        record('roster readable', label, false, err.message.slice(0, 80));
        return;
      }

      if (!entities.length) {
        const onboarded = !!(t.onboarding && t.onboarding.roster_set);
        record('roster present', label, onboarded ? 'fail' : 'warn',
          `0 entities — ${onboarded
            ? 'roster_set is TRUE but the collection is empty: the UI reports this tenant as '
              + 'onboarded, and every post it ingests scores neutral with no error anywhere'
            : 'not yet onboarded (onboarding.roster_set is false) - expected before seeding'}`);
      } else {
        const v = validateRoster({ entities, config: (t.political_config || {}) });
        record('roster gate', label, v.ok,
          `${v.stats.entities} entities / ${v.stats.aliases} aliases, `
          + `${v.stats.allies} ally / ${v.stats.opposition} opp / ${v.stats.neutral} neutral, `
          + `${v.errors.length} error(s), ${v.warnings.length} warning(s)`);
        for (const e of v.errors) console.log(`          ERROR ${e.code}: ${e.message.slice(0, 110)}`);
        for (const w of v.warnings) console.log(`          warn  ${w.code}`);

        // roster_set must reflect reality, or the UI says "done" over a broken roster.
        const flagged = !!(t.onboarding && t.onboarding.roster_set);
        // Flagged over a FAILING roster is the dangerous direction: analysis is on and the
        // verdicts are wrong. A passing roster that was never flagged only means analysis
        // is still switched off, which is visible and harmless.
        record('roster_set agrees with the gate', label,
          flagged === v.ok ? 'ok' : (flagged ? 'fail' : 'warn'),
          `roster_set=${flagged}, gate=${v.ok ? 'pass' : 'fail'}`);
      }

      /* ─── CHECK 2b: the engine builds for this tenant ───────────────────────── */
      let engine = null;
      try {
        engineCtx.invalidate(t.id); // force a real read, not a cached one
        engine = await engineCtx.getEngine();
        engines.set(label, engine);
        // A bound-but-empty engine is not a failure, it is an un-seeded tenant. A bound
        // engine carrying ANOTHER tenant's id is the leak this whole port exists to prevent.
        const bound = engine.tenantId === t.id;
        record('engine builds', label,
          bound ? (engine.stats.entities ? 'ok' : 'warn') : 'fail',
          `${engine.stats.entities} entities, ${engine.stats.aliases} aliases, `
          + `primary=${engine.primaryTargetKey || 'NONE'}`
          + (bound ? '' : ` - WRONG TENANT: engine.tenantId=${engine.tenantId}`));
      } catch (err) {
        record('engine builds', label, false, err.message.slice(0, 90));
      }

      /* ─── CHECK 3: the probe verdict, for the isolation comparison ──────────── */
      if (engine && engine.stats.entities) {
        try {
          const a = analyze(engine, PROBE.stage3, PROBE.ctx);
          verdicts.set(label, `${a.stance}/${a.beneficiary}/${a.client_sentiment}`);
          record('probe scored', label, true, `"the state government" negative -> ${a.stance}`);
        } catch (err) {
          record('probe scored', label, false, err.message.slice(0, 90));
        }
      }

      /* ─── CHECK 4: the mirror agrees with the master ────────────────────────── */
      try {
        const scored = await Grievance.countDocuments({ tenant_id: t.id, 'analysis.stance': { $exists: true, $ne: null } });
        if (!scored) {
          record('mirror consistency', label, true, 'no scored posts yet — nothing to compare');
        } else {
          const rows = await Grievance.find({
            tenant_id: t.id,
            'analysis.stance': { $exists: true, $ne: null },
            content_id: { $exists: true, $ne: null },
          }).select('id content_id analysis.stance analysis.beneficiary analysis.client_sentiment')
            .limit(MIRROR_LIMIT).lean();

          const ids = rows.map((r) => r.content_id);
          const contents = await Content.find({ tenant_id: t.id, content_id: { $in: ids } })
            .select('content_id political.stance political.beneficiary political.client_sentiment').lean();
          const byId = new Map(contents.map((c) => [c.content_id, c.political || {}]));

          const mismatches = [];
          let compared = 0;
          for (const g of rows) {
            const p = byId.get(g.content_id);
            if (!p) continue; // no mirror row — not a drift, just not mirrored
            compared += 1;
            const a = g.analysis || {};
            if (p.stance !== a.stance || p.beneficiary !== a.beneficiary || p.client_sentiment !== a.client_sentiment) {
              mismatches.push({ id: g.id, master: a.stance, mirror: p.stance });
            }
          }
          record('mirror consistency', label, mismatches.length === 0,
            `${compared} of ${scored} scored posts compared, ${mismatches.length} mismatched`);
          for (const m of mismatches.slice(0, 8)) {
            console.log(`          DRIFT ${m.id}: master=${m.master} mirror=${m.mirror}`);
          }
        }
      } catch (err) {
        record('mirror consistency', label, false, err.message.slice(0, 90));
      }
    });
  }

  /* ─── CHECK 3: isolation, probed where the rosters ACTUALLY differ ──────────────── */

  /**
   * The generic probe is INFORMATIONAL ONLY.
   *
   * It says "the state government", which resolves to whoever governs — the opposition camp
   * for every tenant whose client is out of office. Two opposition-bench tenants therefore
   * agree on it legitimately, and an earlier version of this script reported that agreement
   * as a FAIL, i.e. it failed a deploy over two tenants being correct.
   *
   * Agreement is only suspicious when the rosters say the tenants SHOULD disagree, so that
   * is what the real check below tests.
   */
  console.log('\nisolation — generic probe ("the state government", negative), informational:');
  for (const [label, v] of verdicts) console.log(`          ${label.padEnd(28)} ${v}`);
  if (new Set(verdicts.values()).size === 1 && verdicts.size > 1) {
    console.log('          (identical, which is EXPECTED when every client is on the same side'
      + ' of government — see the discriminating probes below)');
  }

  /**
   * A discriminating probe needs an entity that two tenants BOTH carry and place in
   * DIFFERENT camps. Matched on canonical name, not key: the same party legitimately has
   * different keys per tenant ('bjp-telangana' vs 'bjp-andhra'), and matching on key would
   * silently find nothing and report that as success.
   */
  const SIDES = ['ally', 'opposition'];
  const labels = [...engines.keys()];
  const discriminators = [];

  for (let i = 0; i < labels.length; i += 1) {
    for (let j = i + 1; j < labels.length; j += 1) {
      const [la, lb] = [labels[i], labels[j]];
      const A = engines.get(la);
      const B = engines.get(lb);
      if (!A || !B || !A.entityList || !B.entityList) continue;

      const byCanonical = new Map(B.entityList.map((e) => [String(e.canonical).toLowerCase(), e]));
      for (const ea of A.entityList) {
        const eb = byCanonical.get(String(ea.canonical).toLowerCase());
        if (!eb) continue;
        if (ea.alignment === eb.alignment) continue;
        if (!SIDES.includes(ea.alignment) || !SIDES.includes(eb.alignment)) continue;
        discriminators.push({ la, lb, canonical: ea.canonical, aa: ea.alignment, ab: eb.alignment });
      }
    }
  }

  if (labels.length < 2) {
    record('isolation observable', null, 'warn',
      'only one tenant built an engine — cross-tenant isolation cannot be observed here');
  } else if (!discriminators.length) {
    record('isolation observable', null, 'warn',
      'no entity appears in two tenants in DIFFERENT camps, so no probe can distinguish them. '
      + 'This is legitimate (their rosters may simply not overlap) but it means this run '
      + 'proves nothing about isolation.');
  } else {
    console.log(`\nCHECK: isolation — ${discriminators.length} discriminating entity/entities`);
    const ctx = { mode: 'about_target', mentioned_entities: [] };

    for (const d of discriminators.slice(0, 8)) {
      const stage3 = {
        candidate_actors: [{ text: d.canonical }],
        sentiment_target: d.canonical,
        target_tone: 'negative',
        generic_sentiment: 'negative',
        confidence: 0.9,
      };
      try {
        const va = analyze(engines.get(d.la), stage3, ctx);
        const vb = analyze(engines.get(d.lb), stage3, ctx);
        record(`"${d.canonical}" scores differently per tenant`, null,
          va.stance !== vb.stance ? 'ok' : 'fail',
          `${d.la}(${d.aa})=${va.stance} vs ${d.lb}(${d.ab})=${vb.stance}`);
      } catch (err) {
        record(`"${d.canonical}" scores differently per tenant`, null, 'fail', err.message.slice(0, 90));
      }
    }
  }

  await mongoose.disconnect();

  const failed = results.filter((r) => r.severity === 'fail');
  const warned = results.filter((r) => r.severity === 'warn');
  const passed = results.filter((r) => r.severity === 'ok');
  console.log(`\n================  ${passed.length} passed, ${warned.length} warned, ${failed.length} failed  ================`);
  for (const f of failed) console.log(`  FAIL ${f.check}${f.tenant ? ` [${f.tenant}]` : ''}: ${f.detail}`);
  for (const w of warned) console.log(`  WARN ${w.check}${w.tenant ? ` [${w.tenant}]` : ''}: ${w.detail}`);
  if (warned.length && !failed.length) {
    console.log(`\nWarnings only. Next step is onboarding step 4 - seed each tenant's roster:`);
    console.log('  node src/scripts/seed-tenant-roster.js --tenant <slug> --file <roster.json> --dry-run');
  }
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
