const { isModuleEnabled } = require('../tenants/pipelines');
const { enrichTextWithUrlCards } = require('../utils/urlEnrichment');

const BATCH_SIZE = Number(process.env.ENGINE_MEDIA_BACKFILL_BATCH_SIZE || 20);

function extractText(rawData) {
  if (!rawData) return '';
  return String(rawData.text || rawData.full_text || rawData.caption || rawData.message || rawData.description || '').trim();
}

async function enrichOneItem(tempItem, TempContent) {
  const rawData = tempItem.raw_data || {};
  if (Array.isArray(rawData.url_cards) && rawData.url_cards.length > 0) return false;

  const text = extractText(rawData);
  if (!text) return false;

  const urlCards = await enrichTextWithUrlCards(text);
  if (!urlCards || urlCards.length === 0) return false;

  await TempContent.updateOne(
    { _id: tempItem._id, status: 'pending' },
    {
      $set: {
        raw_data: {
          ...rawData,
          url_cards: urlCards,
          _engine_meta: {
            ...(rawData._engine_meta || {}),
            media_backfilled_at: new Date().toISOString()
          }
        }
      }
    }
  );

  return true;
}

async function runCycle(tenantManager) {
  const tenants = tenantManager.getAllTenants();

  let scanned = 0;
  let enriched = 0;

  for (const tenant of tenants) {
    if (!isModuleEnabled(tenant.name, 'media_backfill')) continue;

    const TempContent = tenant.models?.TempContent;
    if (!TempContent) continue;

    const pending = await TempContent.find({ status: 'pending' })
      .sort({ created_at: 1 })
      .limit(BATCH_SIZE)
      .lean();

    for (const item of pending) {
      scanned += 1;
      try {
        const changed = await enrichOneItem(item, TempContent);
        if (changed) enriched += 1;
      } catch (err) {
        console.warn(`[MediaBackfiller] ${tenant.name}/${item._id} failed: ${err.message}`);
      }
    }
  }

  console.log(`[MediaBackfiller] scanned=${scanned}, enriched=${enriched}`);
  return { scanned, enriched };
}

module.exports = {
  runCycle
};
