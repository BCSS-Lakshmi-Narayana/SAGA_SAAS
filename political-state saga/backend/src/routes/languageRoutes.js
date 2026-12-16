/**
 * /api/languages — the languages THIS client works in.
 *
 * One read, used by every picker and label in the app: the news language filter,
 * the monitoring-keyword picker, the event keyword picker, and the article card's
 * language chip. Before this, each of those carried its own fixed list and they
 * disagreed with one another and with the tenant's provisioning.
 *
 * Read-only on purpose. The list is owned by Super Admin
 * (`state_config.monitoring_languages`), exactly like `location_config` — a
 * tenant's own admin cannot grant themselves a language the deployment does not
 * collect, because nothing downstream would be ingesting it.
 */
const express = require('express');
const router  = express.Router();
const { protect } = require('../middleware/authMiddleware');
const { resolveTenantLanguages } = require('../services/tenantLanguageService');

router.get('/', protect, async (req, res) => {
  try {
    const { languages, codes, configured, source } = await resolveTenantLanguages(req.tenantId);
    res.json({
      languages,
      codes,
      /**
       * `configured: false` means nobody set this client's languages and the list
       * below is a fallback to English. Returned rather than hidden so a screen
       * can say "not configured" instead of presenting the fallback as a choice
       * the client made.
       */
      configured,
      source,
    });
  } catch (err) {
    console.error('[Languages] resolve error:', err);
    res.status(500).json({ message: 'Failed to load languages' });
  }
});

module.exports = router;
