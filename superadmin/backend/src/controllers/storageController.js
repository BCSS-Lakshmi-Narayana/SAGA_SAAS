const StorageSetting = require('../models/StorageSetting');
const storageService = require('../services/storageService');
const { STORAGE_MODULES } = require('../config/storageModules');
const secretBox = require('../utils/secretBox');
const logger = require('../utils/logger');

/**
 * Platform file storage settings — one S3 connection, switched on per module.
 *
 * The secret access key is the reason this file is careful: it is encrypted
 * before it is written, never included in a response, and left untouched when
 * the form is saved without re-entering it.
 */

// The secret is replaced by a masked hint. Everything else is safe to show —
// bucket, region and prefixes are not credentials, and hiding them would make
// the screen impossible to verify at a glance.
const shape = (doc) => ({
  provider: doc.provider || 'local',
  bucket: doc.bucket || '',
  region: doc.region || '',
  access_key_id: doc.access_key_id || '',
  // Tells the UI a key is stored without revealing anything that would help
  // reconstruct it.
  secret_access_key_set: !!doc.secret_access_key,
  secret_access_key_hint: doc.secret_access_key ? secretBox.mask(secretBox.decrypt(doc.secret_access_key)) : '',
  modules: STORAGE_MODULES.map((mod) => {
    const configured = doc.modules?.get?.(mod.key) || {};
    return {
      key: mod.key,
      label: mod.label,
      description: mod.description,
      supports_delete_local: mod.supports_delete_local !== false,
      private: !!mod.private,
      enabled: !!configured.enabled,
      prefix: configured.prefix ?? mod.default_prefix,
      delete_local_after_upload: !!configured.delete_local_after_upload,
    };
  }),
  last_test_at: doc.last_test_at,
  last_test_ok: doc.last_test_ok,
  last_test_message: doc.last_test_message || '',
  updated_at: doc.updated_at,
  updated_by: doc.updated_by,
});

/**
 * Applies a request body to a settings document.
 *
 * The secret is only written when the caller actually supplied a new one. A form
 * that renders a masked placeholder would otherwise save that placeholder as the
 * key the moment anyone edited an unrelated field — so absent, empty, or
 * mask-shaped all mean "leave it alone".
 */
const applyBody = (settings, body) => {
  if (body.provider !== undefined) settings.provider = body.provider === 's3' ? 's3' : 'local';
  if (body.bucket !== undefined) settings.bucket = String(body.bucket).trim();
  if (body.region !== undefined) settings.region = String(body.region).trim();
  if (body.access_key_id !== undefined) settings.access_key_id = String(body.access_key_id).trim();
  // `endpoint` and `force_path_style` are deliberately absent: this platform
  // talks to Amazon S3, and a custom endpoint redirects every upload on it. It
  // is not something to leave one text box away from a mistyped hostname.

  const secret = body.secret_access_key;
  if (typeof secret === 'string' && secret.trim() && !secret.includes('•')) {
    settings.secret_access_key = secretBox.encrypt(secret.trim());
  }
  // An explicit null is the one way to clear a stored key — needed when moving
  // to an instance role, where no key should be present at all.
  if (secret === null) settings.secret_access_key = '';

  // Only the modules named in the body are touched, so a caller can flip one
  // switch without having to send the whole set back.
  if (body.modules && typeof body.modules === 'object') {
    for (const mod of STORAGE_MODULES) {
      const incoming = Array.isArray(body.modules)
        ? body.modules.find((m) => m.key === mod.key)
        : body.modules[mod.key];
      if (!incoming) continue;

      const current = settings.modules.get(mod.key) || {};
      // No `bucket` here on purpose — a module cannot name its own. Anything a
      // caller sends is ignored rather than stored where nothing would read it.
      settings.modules.set(mod.key, {
        enabled: incoming.enabled !== undefined ? !!incoming.enabled : !!current.enabled,
        prefix: incoming.prefix !== undefined
          ? String(incoming.prefix).trim().replace(/^\/+|\/+$/g, '')
          : (current.prefix ?? mod.default_prefix),
        delete_local_after_upload: mod.supports_delete_local === false
          ? false
          : (incoming.delete_local_after_upload !== undefined
            ? !!incoming.delete_local_after_upload
            : !!current.delete_local_after_upload),
      });
    }
  }

  return settings;
};

const validate = (settings) => {
  if (settings.provider !== 's3') return null;
  if (!settings.bucket) return 'Enter the S3 bucket name.';
  if (!settings.region) return 'Enter the AWS region, for example ap-south-1.';
  // One without the other is always a mistake: a key id cannot sign without its
  // secret, and a secret is unusable without its id. Neither is valid — that is
  // the instance-role case, and it is allowed.
  const hasId = !!settings.access_key_id;
  const hasSecret = !!settings.secret_access_key;
  if (hasId !== hasSecret) {
    return hasId
      ? 'Enter the secret access key that goes with this access key ID.'
      : 'Enter the access key ID that goes with this secret, or clear the secret to use an instance role.';
  }
  return null;
};

module.exports = {
  getStorageSettings: async (req, res) => {
    try {
      const settings = await StorageSetting.getSettings();
      res.json({ ok: true, settings: shape(settings) });
    } catch (error) {
      logger.error('getStorageSettings', error);
      res.status(500).json({ ok: false, message: error.message });
    }
  },

  updateStorageSettings: async (req, res) => {
    try {
      const settings = await StorageSetting.getSettings();
      applyBody(settings, req.body || {});

      const problem = validate(settings);
      if (problem) return res.status(400).json({ ok: false, message: problem });

      // Verified before it is saved, not after. Storing credentials that don't
      // work leaves the next unattended job to discover it — by which time the
      // operator has moved on believing storage is configured.
      if (settings.provider === 's3') {
        const test = await storageService.testConnection(settings);
        settings.last_test_at = new Date();
        settings.last_test_ok = test.ok;
        settings.last_test_message = test.message;
        if (!test.ok) return res.status(400).json({ ok: false, message: test.message, test_failed: true });
      }

      settings.updated_at = new Date();
      settings.updated_by = {
        id: req.superAdmin?.id,
        email: req.superAdmin?.email,
        full_name: req.superAdmin?.full_name,
      };
      await settings.save();

      res.json({ ok: true, settings: shape(settings) });
    } catch (error) {
      logger.error('updateStorageSettings', error);
      res.status(500).json({ ok: false, message: error.message });
    }
  },

  /**
   * Tests the values currently in the form without saving them, so an operator
   * can iterate on a typo rather than committing each attempt.
   */
  testStorageSettings: async (req, res) => {
    try {
      const stored = await StorageSetting.getSettings();
      // A plain copy, never saved. applyBody's rules carry over — including "a
      // masked secret means keep the stored one" — so testing without re-typing
      // the key genuinely tests the key that is saved.
      const candidate = applyBody({ ...stored.toObject(), modules: stored.modules }, req.body || {});
      const result = await storageService.testConnection(candidate);
      res.json({ ok: result.ok, message: result.message });
    } catch (error) {
      logger.error('testStorageSettings', error);
      res.status(500).json({ ok: false, message: error.message });
    }
  },
};
