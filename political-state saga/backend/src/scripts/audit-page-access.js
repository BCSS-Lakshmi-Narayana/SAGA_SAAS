/**
 * Who loses access when page/feature RBAC starts enforcing?
 *
 * WHY THIS EXISTS
 * ---------------
 * The page and feature guards in middleware/rbacMiddleware.js were allow-all stubs for
 * the whole life of the project: the sidebar hid links correctly, but the API served
 * anyone who asked. They now enforce. For an ADMIN nothing changes — admin grants are
 * computed from ALL_PAGES, so they hold every page. For everyone else, whatever is in
 * their PagePermission record (or their role's defaults) is suddenly load-bearing.
 *
 * A user whose record was never filled in has been using the app on the strength of the
 * stub. Enforcing will 403 them, and the first anyone hears of it is a support call. So
 * this reports what WOULD happen, before deploying, per tenant, per user.
 *
 * READ-ONLY. No writes, no LLM calls.
 *
 * Usage:
 *   node src/scripts/audit-page-access.js
 *   node src/scripts/audit-page-access.js --tenant=<id>
 *   node src/scripts/audit-page-access.js --verbose      # list every page per user
 *
 * Exit code is 0 always — this reports, it does not gate a deploy.
 */

require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../config/db');

require('../models/User');
require('../models/PagePermission');

const { forEachTenant } = require('../config/tenantContext');
const { resolveUserPermissions } = require('../services/rbacService');
const { ALL_PAGES } = require('../config/rbacConfig');

const argv = process.argv.slice(2);
const flag = (name, fallback = null) => {
  const hit = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  const eq = hit.indexOf('=');
  return eq === -1 ? true : hit.slice(eq + 1);
};
const ONLY_TENANT = flag('tenant');
const VERBOSE = Boolean(flag('verbose'));

/** The pages a working user almost certainly needs; losing these is the painful case. */
const CORE = ['/dashboard', '/grievances', '/alerts', '/events', '/intelligence-dashboard'];

const main = async () => {
  if (!process.env.MONGODB_URI) {
    console.error('MONGODB_URI is not set.');
    return;
  }
  await connectDB();

  const Tenant = require('../models/Tenant');
  const tenants = await Tenant.find(ONLY_TENANT ? { id: ONLY_TENANT } : {}).lean();
  if (!tenants.length) {
    console.log(ONLY_TENANT ? `No tenant with id "${ONLY_TENANT}".` : 'No tenants found.');
    return;
  }

  console.log('');
  console.log('audit-page-access  READ-ONLY');
  console.log(`  tenants : ${tenants.map((t) => t.slug || t.id).join(', ')}`);

  const atRisk = [];
  let totalUsers = 0;

  await forEachTenant(tenants, async (tenant) => {
    const User = mongoose.model('User');
    const users = await User.find({}).select('email role name is_active').lean();
    console.log(`\n═══ ${tenant.id} — ${users.length} user(s) ═══`);

    for (const user of users) {
      totalUsers += 1;
      let resolved;
      try {
        resolved = await resolveUserPermissions({ ...user, id: user._id, tenant_id: tenant.id });
      } catch (err) {
        console.log(`  !! ${user.email} — could not resolve permissions: ${err.message}`);
        atRisk.push({ tenant: tenant.id, email: user.email, reason: 'resolution failed' });
        continue;
      }

      const enabled = Object.entries(resolved.permissions || {})
        .filter(([, v]) => v && v.enabled)
        .map(([p]) => p);

      if (resolved.is_admin) {
        console.log(`  ok  ${user.email} (${user.role}) — ADMIN, holds all ${ALL_PAGES.length} pages`);
        continue;
      }

      const missingCore = CORE.filter((p) => !enabled.includes(p));
      const line = `${user.email} (${user.role})${user.is_active === false ? ' [inactive]' : ''}`;

      if (!enabled.length) {
        console.log(`  !!  ${line} — NO pages enabled: will be 403d everywhere`);
        atRisk.push({ tenant: tenant.id, email: user.email, reason: 'no pages enabled' });
      } else if (missingCore.length >= CORE.length - 1) {
        console.log(`  !   ${line} — only ${enabled.length} page(s): ${enabled.join(', ')}`);
        atRisk.push({ tenant: tenant.id, email: user.email, reason: `only ${enabled.join(', ')}` });
      } else {
        console.log(`  ok  ${line} — ${enabled.length} page(s)`);
      }
      if (VERBOSE) console.log(`        enabled: ${enabled.join(', ') || '(none)'}`);
    }
  });

  console.log('\n──────────────────────────────────────────────────────────────');
  console.log(`${totalUsers} user(s) across ${tenants.length} tenant(s).`);
  if (!atRisk.length) {
    console.log('No non-admin user would lose working access. Safe to enforce.');
  } else {
    console.log(`${atRisk.length} user(s) would be left with little or no access:`);
    atRisk.forEach((u) => console.log(`  · ${u.tenant}  ${u.email}  — ${u.reason}`));
    console.log('\nFix by granting their pages in Access Management BEFORE deploying,');
    console.log('or set RBAC_PAGE_ENFORCE=false to postpone enforcement and restart.');
  }
};

main()
  .catch((err) => { console.error(err); })
  .finally(async () => { await mongoose.disconnect(); process.exit(0); });
