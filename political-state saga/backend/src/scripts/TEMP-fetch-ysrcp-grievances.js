/**
 * TEMPORARY — delete once keywords are managed from the UI.
 *
 * Seeds the tenant's keywords, then runs the APP'S OWN keyword→grievance fetch
 * (grievanceService.fetchKeywordGrievances) so the Mentions / Grievance Management
 * screen has real data.
 *
 * This is deliberately not a hand-written insert into `grievances`: going through
 * the service means each post gets the same classification, risk scoring and
 * location matching the live pipeline applies, so what appears on screen is what
 * the product would really produce — not a fixture that only looks right.
 *
 *   node src/scripts/TEMP-fetch-ysrcp-grievances.js --keywords-only
 *   node src/scripts/TEMP-fetch-ysrcp-grievances.js
 *
 * Note: the fetch calls Ollama once per post, and the whole platform shares 2
 * slots — so this is slow by design. It runs in the default 'routine' lane.
 */

const mongoose = require('mongoose');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
require('dotenv').config({ path: path.join(__dirname, '../../.env') });

const Tenant = require('../models/Tenant');
const Keyword = require('../models/Keyword');
const Grievance = require('../models/Grievance');
const { runWithTenant } = require('../config/tenantContext');
const { openTenant, dbNameFor } = require('../config/tenantConnections');
const { fetchKeywordGrievances } = require('../services/grievanceService');

const argv = process.argv.slice(2);
const KEYWORDS_ONLY = argv.includes('--keywords-only');
const SLUG = (() => { const i = argv.indexOf('--tenant'); return i >= 0 && argv[i + 1] ? argv[i + 1] : 'ysrcp'; })();

const log = (m) => console.log(`[fetch:${SLUG}] ${m}`);

const KEYWORDS = [
  'ysrcp', 'ycp', 'jagan', 'jagan mohan reddy', 'ys jagan',
  'జగన్', 'వైసీపీ',
];

const main = async () => {
  await mongoose.connect(process.env.MONGODB_URI, {
    // The app resolves its shared database from DB_NAME, not from the URI path.
    // Omitting it here would silently connect to `test` and find no tenants.
    dbName: process.env.DB_NAME || undefined,
  });
  log(`connected: ${mongoose.connection.name}`);

  const tenant = await Tenant.findOne({ slug: SLUG }).lean();
  if (!tenant) {
    log(`no tenant with slug "${SLUG}" — nothing to do`);
    await mongoose.disconnect();
    return;
  }
  log(`tenant ${tenant.slug} (${tenant.id}) → ${dbNameFor(tenant)}`);

  await runWithTenant({ tenant, tenantId: tenant.id, connection: await openTenant(tenant) }, async () => {
    for (const k of KEYWORDS) {
      await Keyword.updateOne(
        { tenant_id: tenant.id, keyword: k },
        { $setOnInsert: { id: uuidv4(), tenant_id: tenant.id, keyword: k, weight: 60, category: 'political', is_active: true } },
        { upsert: true }
      );
    }
    log(`keywords active: ${await Keyword.countDocuments({ tenant_id: tenant.id, is_active: true })}`);

    if (KEYWORDS_ONLY) { log('--keywords-only, stopping here'); return; }

    const before = await Grievance.countDocuments({ tenant_id: tenant.id });
    log(`grievances before: ${before} — fetching X (this calls Ollama per post, be patient)…`);

    const res = await fetchKeywordGrievances('twitter', tenant.id);

    const after = await Grievance.countDocuments({ tenant_id: tenant.id });
    log(`result: ${JSON.stringify(res)}`);
    log(`grievances after: ${after} (+${after - before})`);
  });

  await mongoose.disconnect();
  log('done');
};

main().catch(async (err) => {
  console.error(`[fetch:${SLUG}] fatal:`, err.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
