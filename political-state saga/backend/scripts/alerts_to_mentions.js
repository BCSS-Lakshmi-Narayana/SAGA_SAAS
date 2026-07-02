#!/usr/bin/env node
/**
 * MULTI-TENANT ALERTS → GRIEVANCES INTAKE
 * ────────────────────────────────────────────────────────────────
 * Reads every un-processed Alert, checks each against ALL active tenants'
 * keywords, and promotes to Grievances for matching tenants only.
 *
 * Usage:
 *   node scripts/alerts_to_mentions.js                  # full batch (default)
 *   node scripts/alerts_to_mentions.js --limit 200      # bigger batch
 *   node scripts/alerts_to_mentions.js --dry-run        # don't write, just report
 *
 * Idempotent: alerts already in processed_by_tenants are skipped.
 * To re-process, clear that field manually.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../src/config/db');
const { runBatch } = require('../src/services/tenantAwareAlertsService');

const argv = process.argv.slice(2);
const flag = (k) => argv.includes(k);
const arg = (k, fallback = null) => {
    const i = argv.indexOf(k);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const opts = {
    limit: parseInt(arg('--limit', '50'), 10),
    dryRun: flag('--dry-run')
};

(async () => {
    console.log('\n╔════════════════════════════════════════════════════════════╗');
    console.log('║  MULTI-TENANT ALERTS → GRIEVANCES INTAKE                   ║');
    console.log('║  Alerts → Tenant Keywords → Grievances (per-tenant)        ║');
    console.log('╚════════════════════════════════════════════════════════════╝');
    console.log(`Mode: ${opts.dryRun ? 'DRY-RUN' : 'WRITE'}`);
    console.log(`Limit: ${opts.limit}`);

    await connectDB();
    const t0 = Date.now();
    const stats = await runBatch(opts);
    const took = ((Date.now() - t0) / 1000).toFixed(1);

    console.log('\n┌─────── INTAKE SUMMARY ────────┐');
    console.log(`│  alerts processed   : ${String(stats.total_alerts_processed).padStart(5)} │`);
    console.log(`│  grievances created : ${String(stats.total_grievances_created).padStart(5)} │`);
    console.log(`│  rejected           : ${String(stats.total_rejected).padStart(5)} │`);
    console.log(`│  errors             : ${String(stats.errors?.length || 0).padStart(5)} │`);
    console.log(`└── ${took}s ─────────────────────┘`);

    if (stats.alerts_results && stats.alerts_results.length > 0) {
        console.log('\nFirst few alert results:');
        for (const result of stats.alerts_results.slice(0, 5)) {
            const promoted = result.promoted_count || 0;
            const rejected = result.rejected_count || 0;
            console.log(`  • alert=${result.alert_id}: ${promoted} promoted, ${rejected} rejected`);
            if (result.results_by_tenant) {
                for (const tenantResult of result.results_by_tenant) {
                    console.log(`    - tenant=${tenantResult.tenant_id}: ${tenantResult.decision}`);
                }
            }
        }
    }

    await mongoose.disconnect();
    process.exit(0);
})().catch((err) => {
    console.error('\n✖ Multi-tenant alerts intake crashed:', err);
    process.exit(1);
});
