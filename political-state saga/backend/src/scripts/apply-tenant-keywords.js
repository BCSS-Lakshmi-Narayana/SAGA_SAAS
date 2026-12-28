/**
 * Apply a curated keyword set to a tenant, and retire the ambiguous ones.
 *
 *   node src/scripts/apply-tenant-keywords.js --tenant ysrcp --dry-run
 *   node src/scripts/apply-tenant-keywords.js --tenant ysrcp
 *
 * WHY THIS EXISTS
 * ---------------
 * Keyword choice is a data-quality decision, not a detail. The `ycp` keyword was
 * collecting York College of Pennsylvania posts and an Indonesian telco's support
 * replies into an Andhra Pradesh political tenant; three of them reached the Education
 * topic and produced a campaign about a US law-school partnership. The campaign engine
 * was working correctly on incorrectly collected data.
 *
 * The rule this encodes: a keyword must be unambiguous ON ITS OWN, because the fetch has
 * no notion of who the tenant is. Bare acronyms and bare first names are not — "ycp" and
 * "jagan" both collide ("Jagan Metal Mart" was collected as well). So they are replaced
 * by explicit hashtags, handles, and multi-word phrases.
 *
 * Ambiguous keywords are DEACTIVATED (is_active:false), never deleted, so the change is
 * reversible and the history of what was collected stays explicable.
 */

const mongoose = require('mongoose');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
require('dotenv').config({ path: path.join(__dirname, '../../.env') });

const Tenant = require('../models/Tenant');
const Keyword = require('../models/Keyword');
const { runWithTenant } = require('../config/tenantContext');
const { openTenant } = require('../config/tenantConnections');

const argv = process.argv.slice(2);
const DRY_RUN = argv.includes('--dry-run');
const SLUG = (() => { const i = argv.indexOf('--tenant'); return i >= 0 && argv[i + 1] ? argv[i + 1] : 'ysrcp'; })();

const log = (m) => console.log(`[keywords:${SLUG}] ${m}`);

/**
 * Per-tenant keyword sets.
 *
 * `weight` is the tenant's own relevance signal; party/leader names outrank
 * second-tier figures so a post naming only a district secretary does not score like one
 * naming the party president.
 */
const SETS = {
  ysrcp: {
    retire: [
      // Collides with York College of Pennsylvania (@ycp) and an Indonesian telco handle.
      'ycp',
      // Collides with businesses and other people named Jagan — "Jagan Metal Mart" was
      // collected under this. The leader is covered by the phrases below.
      'jagan',
    ],
    keywords: [
      // ── party, unambiguous ───────────────────────────────────────────────
      { keyword: 'ysrcp', weight: 90 },                    // distinctive; all 3 variants are safe
      { keyword: 'YSR Congress Party', weight: 90 },
      { keyword: 'YSR Congress', weight: 85 },
      { keyword: 'YCP party', weight: 80 },
      { keyword: '#ycp', weight: 80 },                     // hashtag ONLY — never the bare word
      { keyword: '#ysrcp', weight: 85 },

      // ── party leader ─────────────────────────────────────────────────────
      { keyword: 'Jagan Mohan Reddy', weight: 90 },
      { keyword: 'YS Jagan Mohan Reddy', weight: 90 },
      { keyword: 'YS Jagan', weight: 85 },
      { keyword: '@ysjagan', weight: 85 },                 // handle ONLY
      { keyword: '#ysjagan', weight: 80 },
      { keyword: 'Jagan Anna', weight: 70 },

      // ── senior figures seen in this tenant's own feed ────────────────────
      { keyword: 'Botsa Satyanarayana', weight: 70 },
      { keyword: 'Vijayasai Reddy', weight: 70 },
      { keyword: 'Sajjala Ramakrishna Reddy', weight: 65 },
      { keyword: 'Peddireddy Ramachandra Reddy', weight: 65 },
      { keyword: 'Perni Nani', weight: 65 },

      // ── Telugu script ────────────────────────────────────────────────────
      // Telugu terms do not collide with English brand names, so bare words are safe.
      { keyword: 'వైసీపీ', weight: 85 },
      { keyword: 'వైఎస్ఆర్ కాంగ్రెస్', weight: 85 },
      { keyword: 'జగన్ మోహన్ రెడ్డి', weight: 85 },
      { keyword: 'వైఎస్ జగన్', weight: 85 },
      { keyword: 'జగన్', weight: 75 },
    ],
  },
};

const main = async () => {
  const set = SETS[SLUG];
  if (!set) {
    log(`no curated keyword set defined for "${SLUG}" — add one to SETS in this file`);
    process.exit(1);
  }

  await mongoose.connect(process.env.MONGODB_URI, { dbName: process.env.DB_NAME || undefined });
  const tenant = await Tenant.findOne({ slug: SLUG }).lean();
  if (!tenant) { log(`no tenant with slug "${SLUG}"`); await mongoose.disconnect(); return; }
  log(`tenant ${tenant.slug} (${tenant.id}) dryRun=${DRY_RUN}`);

  await runWithTenant({ tenant, tenantId: tenant.id, connection: await openTenant(tenant) }, async () => {
    const before = await Keyword.find({ tenant_id: tenant.id }).select('keyword is_active').lean();
    log(`existing: ${before.length} (${before.filter((k) => k.is_active).length} active)`);

    // 1 ── retire the ambiguous ones (soft, reversible)
    for (const k of set.retire) {
      const existing = before.find((b) => String(b.keyword).toLowerCase() === k.toLowerCase());
      if (!existing) { log(`  retire "${k}": not present, skipping`); continue; }
      if (!existing.is_active) { log(`  retire "${k}": already inactive`); continue; }
      if (!DRY_RUN) {
        await Keyword.updateOne({ tenant_id: tenant.id, keyword: existing.keyword }, { $set: { is_active: false } });
      }
      log(`  RETIRED "${k}" (is_active=false, not deleted)`);
    }

    // 2 ── upsert the curated set
    let added = 0;
    let updated = 0;
    for (const { keyword, weight } of set.keywords) {
      const existing = before.find((b) => String(b.keyword).toLowerCase() === keyword.toLowerCase());
      if (existing) {
        if (!DRY_RUN) {
          await Keyword.updateOne({ tenant_id: tenant.id, keyword: existing.keyword }, { $set: { is_active: true, weight } });
        }
        updated += 1;
      } else {
        if (!DRY_RUN) {
          await Keyword.create({
            id: uuidv4(), tenant_id: tenant.id, keyword, weight,
            category: 'other', language: /[ఀ-౿]/.test(keyword) ? 'te' : 'en', is_active: true,
          });
        }
        added += 1;
        log(`  + ${keyword}  (weight ${weight})`);
      }
    }

    log(`added ${added}, re-activated/updated ${updated}, retired ${set.retire.length}`);

    if (!DRY_RUN) {
      const active = await Keyword.find({ tenant_id: tenant.id, is_active: true }).select('keyword weight').sort({ weight: -1 }).lean();
      log(`now active: ${active.length}`);
      active.forEach((k) => log(`   ${String(k.weight).padStart(3)}  ${k.keyword}`));
    }
  });

  await mongoose.disconnect();
  log('done');
};

main().catch(async (err) => {
  console.error(`[keywords:${SLUG}] fatal:`, err.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
