const deduplicator = require('../deduplicator');
const { isModuleEnabled } = require('../tenants/pipelines');

function normalizeGroupIdentifier(group) {
  return String(group?.username || group?.invite_link || group?.telegram_id || group?.id || '').trim();
}

function buildPlans(tenants) {
  const plans = [];

  for (const tenant of tenants) {
    if (!isModuleEnabled(tenant.name, 'telegram')) continue;

    const settings = tenant.settings || {};
    const enabled = settings?.api_config?.telegram?.enabled !== false;
    if (!enabled) continue;

    const intervalMinutes = Number(settings?.api_config?.telegram?.sync_interval || 3);
    const groups = tenant.telegramGroups || [];

    for (const group of groups) {
      const identifier = normalizeGroupIdentifier(group);
      if (!identifier) continue;

      plans.push({
        tenantName: tenant.name,
        moduleName: 'telegram',
        platform: 'telegram',
        target: identifier,
        category: '',
        intervalMinutes,
        group
      });
    }
  }

  return plans;
}

function toTempItem(group) {
  return {
    module: 'telegram',
    platform: 'telegram',
    source_identifier: normalizeGroupIdentifier(group),
    source_display_name: group?.title || group?.username || group?.telegram_id || 'telegram_group',
    raw_data: {
      _engine_meta: {
        source: 'telegram_group_sync',
        action: 'sync',
        fetched_at: new Date().toISOString()
      },
      group
    }
  };
}

async function runCycle(tenantManager) {
  const plans = buildPlans(tenantManager.getAllTenants());
  const duePlans = deduplicator.dueEntries(plans);

  let scanned = 0;
  let distributed = 0;

  for (const plan of duePlans) {
    try {
      const item = toTempItem(plan.group);
      scanned += 1;
      await tenantManager.writeTempContent(plan.tenantName, [item]);
      distributed += 1;
      deduplicator.markFetched(plan);
    } catch (err) {
      console.error(`[TelegramFetcher] ${plan.tenantName}/${plan.target} failed: ${err.message}`);
    }
  }

  console.log(`[TelegramFetcher] scanned=${scanned}, distributed=${distributed}`);
  return { scanned, distributed };
}

module.exports = {
  runCycle
};
