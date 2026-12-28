#!/usr/bin/env node
/**
 * READ-ONLY audit of each tenant's configuration and data separation.
 *
 *     node src/scripts/audit-tenant-config.js
 *     node src/scripts/audit-tenant-config.js --tenant <slug-or-id>
 *
 * WRITES NOTHING: only find / count / distinct. Secrets are checked for presence
 * and that they decrypt; their values are never printed.
 *
 * Per tenant it reports:
 *   CONFIG    status, domain, state slug and its map, seats, languages,
 *             client_in_power, roster gate, X handles, keywords, BluGate, users.
 *   ISOLATION (per-tenant mode) every collection in the tenant's database:
 *             rows with another tenant's tenant_id, and rows with none.
 *
 * Exit code is 1 if any check FAILs. WARN is "not finished yet", not a defect.
 * The stance engine itself is checked by `npm run verify:stance-tenancy`.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const { openTenant, dbNameFor, isPerTenant } = require('../config/tenantConnections');

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : null;
};
const ONLY = arg('--tenant');

let failures = 0;
const MARKS = { ok: 'ok  ', warn: 'WARN', fail: 'FAIL', info: '    ' };
const line = (severity, check, detail = '') => {
  if (severity === 'fail') failures += 1;
  console.log(`  ${MARKS[severity]}  ${check}${detail ? ` — ${detail}` : ''}`);
};

(async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set');
  await mongoose.connect(uri, process.env.DB_NAME ? { dbName: process.env.DB_NAME } : undefined);

  const Tenant = require('../models/Tenant');
  const mapReference = require('../services/mapReferenceService');
  const { validateRoster } = require('../services/stance/rosterValidator');
  const { decryptSecret } = require('../utils/platformSecrets');

  const filter = ONLY ? { $or: [{ slug: ONLY }, { id: ONLY }] } : {};
  const tenants = await Tenant.find(filter)
    .select('id slug name type status domain db_name state_config political_config onboarding admin_user_id '
      + 'location_config.state_slug location_config.region_type location_config.assembly_segments.name')
    .lean();

  const perTenant = isPerTenant();
  console.log(`\nmode=${perTenant ? 'per-tenant' : 'shared'}  registry=${mongoose.connection.name}  tenants=${tenants.length}\n`);
  const knownIds = new Set(tenants.map((t) => t.id));

  for (const t of tenants) {
    const label = `${t.slug} (${t.type || '?'}, ${t.status || '?'})`;
    console.log(`TENANT ${label}  id=${t.id}${perTenant ? `  db=${dbNameFor(t)}` : ''}`);
    const scope = { tenant_id: t.id };
    const db = (await openTenant(t)).db;
    const col = (name) => db.collection(name);

    /* ── CONFIG ─────────────────────────────────────────────────────────── */
    line(['active', 'trial'].includes(t.status) ? 'ok' : 'warn', 'status', t.status);
    line(t.domain ? 'ok' : 'warn', 'domain', t.domain || 'not set');

    const cfg = (t.type === 'state' ? t.state_config : t.political_config) || {};
    if (t.type === 'state') {
      const slug = t.state_config?.state_slug;
      const map = slug ? mapReference.resolveStatewide(slug) : null;
      line(map ? 'ok' : 'fail', 'state slug', slug ? `${slug}${map ? ` → ${map.assembly_segments.length} seats in map` : ' has NO map data'}` : 'not set');
    }
    const seats = t.location_config?.assembly_segments?.length || 0;
    line(seats ? 'ok' : 'fail', 'seats in location_config', `${seats}${t.location_config?.state_slug ? ` (${t.location_config.state_slug}, ${t.location_config.region_type})` : ''}`);

    const langs = (t.state_config?.monitoring_languages?.length ? t.state_config.monitoring_languages : t.political_config?.monitoring_languages) || [];
    line(langs.length ? 'ok' : 'warn', 'monitoring languages', langs.length ? langs.join(', ') : 'not set — app falls back to English only');

    // Stored in political_config for both types (superAdminRosterController); unset reads as true.
    const inPower = t.political_config?.client_in_power;
    line('info', 'client_in_power', inPower === undefined ? 'not set (engine treats as TRUE: in power)' : String(inPower));
    line('info', 'party', cfg.party_name || '—');

    // Roster: same gate the import uses.
    const entities = await col('politicalentities').find({ ...scope, active: true }).toArray();
    if (!entities.length) {
      line(t.onboarding?.roster_set ? 'fail' : 'warn', 'roster', `0 entities${t.onboarding?.roster_set ? ' but roster_set is true' : ''}`);
    } else {
      const v = validateRoster({ entities, config: t.political_config || {} });
      line(v.ok ? 'ok' : 'fail', 'roster gate',
        `${v.stats.entities} entities, ${v.stats.allies} ally / ${v.stats.opposition} opp / ${v.stats.neutral} neutral`
        + `${v.errors?.length ? `; errors: ${v.errors.map((e) => e.code || e).join(', ')}` : ''}`);
      const handles = entities.reduce((n, e) => n + (Array.isArray(e.handles) ? e.handles.length : 0), 0);
      line(handles ? 'ok' : 'warn', 'roster handles', String(handles));
    }

    const xSources = await col('sources').countDocuments({ ...scope, platform: 'x', is_active: true });
    const allSources = await col('sources').countDocuments({ ...scope, is_active: true });
    line(allSources ? 'ok' : 'warn', 'active sources', `${allSources} (X: ${xSources})`);
    const keywords = await col('keywords').countDocuments({ ...scope, is_active: true });
    line(keywords ? 'ok' : 'warn', 'active keywords', String(keywords));

    const bg = await col('blugate_config').findOne(scope);
    if (!bg) {
      line('warn', 'BluGate', 'not configured — every platform scan fails closed');
    } else {
      const readable = (v) => { try { return !!(v && decryptSecret(v)); } catch (e) { return false; } };
      const keyOk = readable(bg.blugate_api_key);
      const codeOk = readable(bg.client_code);
      const on = Object.entries(bg.platforms || {}).filter(([, v]) => v).map(([k]) => k);
      line(keyOk && codeOk && bg.is_active !== false ? 'ok' : 'fail', 'BluGate',
        `key ${keyOk ? 'set' : 'MISSING/UNREADABLE'}, client code ${codeOk ? 'set' : 'MISSING/UNREADABLE'}, `
        + `${bg.is_active === false ? 'switched OFF, ' : ''}platforms: ${on.join(', ') || 'none'}${bg.base_url ? ', own base_url' : ''}`);
    }

    const users = await col('users').countDocuments(scope);
    const admins = await col('users').countDocuments({ ...scope, role: 'admin' });
    line(admins ? 'ok' : 'fail', 'users', `${users} (admins: ${admins})`);
    if (t.admin_user_id) {
      const adminRow = await col('users').countDocuments({ ...scope, id: t.admin_user_id });
      line(adminRow ? 'ok' : 'fail', 'admin_user_id', adminRow ? 'found' : 'points at no user');
    }

    /* ── ISOLATION ──────────────────────────────────────────────────────── */
    if (perTenant) {
      const collections = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name)
        .filter((n) => !n.startsWith('system.'));
      let clean = 0;
      for (const name of collections.sort()) {
        const foreign = await col(name).distinct('tenant_id', { tenant_id: { $exists: true, $nin: [t.id, null, ''] } });
        const missing = await col(name).countDocuments({ $or: [{ tenant_id: { $exists: false } }, { tenant_id: null }, { tenant_id: '' }] });
        if (foreign.length) {
          const n = await col(name).countDocuments({ tenant_id: { $in: foreign } });
          const named = foreign.map((id) => tenants.find((x) => x.id === id)?.slug || (knownIds.has(id) ? id : `${id} (unknown)`));
          line('fail', `isolation: ${name}`, `${n} rows of other tenants: ${named.join(', ')}`);
        } else if (missing) {
          line('warn', `isolation: ${name}`, `${missing} rows with no tenant_id`);
        } else {
          clean += 1;
        }
      }
      line('ok', 'isolation', `${clean}/${collections.length} collections hold only this tenant's rows`);
    }
    console.log('');
  }

  if (!perTenant) console.log('Shared mode: every tenant reads one database, so the isolation scan is skipped.\n');
  console.log(failures ? `${failures} check(s) FAILED.` : 'No failures.');
  await mongoose.disconnect();
  process.exit(failures ? 1 : 0);
})().catch(async (err) => {
  console.error('[audit-tenant-config]', err.message);
  try { await mongoose.disconnect(); } catch (e) { /* ignore */ }
  process.exit(2);
});
