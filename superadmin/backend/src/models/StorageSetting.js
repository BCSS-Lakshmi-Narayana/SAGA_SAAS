const mongoose = require('mongoose');
const { STORAGE_MODULES } = require('../config/storageModules');

/**
 * Platform-wide file storage: one S3 connection, switched on per module.
 *
 * A single document, because there is one answer to "which bucket does this
 * platform use" and a collection with one row is easier to reason about than a
 * key/value settings table. Credentials live here once rather than being
 * repeated per module — a second copy is a second thing to rotate and a second
 * thing to leak.
 */
// Every module goes to the platform bucket; only the folder inside it differs.
// There is deliberately no per-module bucket: a second bucket would mean a second
// set of permissions to get right, and nothing here needed one.
const moduleSettingSchema = new mongoose.Schema({
  _id: false,
  enabled: { type: Boolean, default: false },
  prefix: { type: String, default: '' },
  delete_local_after_upload: { type: Boolean, default: false },
});

const storageSettingSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'default', unique: true, required: true },

    // local → files stay on the server's disk (the original behaviour).
    // s3    → modules that are switched on upload to the bucket.
    provider: { type: String, enum: ['local', 's3'], default: 'local' },

    bucket: { type: String, default: '', trim: true },
    region: { type: String, default: 'ap-south-1', trim: true },

    access_key_id: { type: String, default: '', trim: true },
    // Encrypted at rest (see utils/secretBox); never returned to a browser.
    secret_access_key: { type: String, default: '' },

    // For pointing at something other than Amazon S3 — MinIO, Wasabi, Spaces, or
    // a fake bucket in a test. NOT settable from the settings screen or the API:
    // a custom endpoint silently redirects every upload the platform makes, which
    // is not a thing to leave one text box away from a typo. Left in the schema
    // because the S3 client still honours it, so an operator can set it directly
    // if they genuinely run S3-compatible storage — a deliberate act, by someone
    // with database access, rather than a stray click.
    endpoint: { type: String, default: '', trim: true },
    force_path_style: { type: Boolean, default: false },

    // Keyed by the module keys in config/storageModules. Mixed rather than a
    // fixed shape so registering a new consumer needs no schema migration.
    modules: { type: Map, of: moduleSettingSchema, default: () => new Map() },

    last_test_at: Date,
    last_test_ok: { type: Boolean, default: null },
    last_test_message: { type: String, default: '' },

    updated_by: { id: String, email: String, full_name: String },
    updated_at: { type: Date, default: Date.now },
  },
  { collection: 'storage_settings' }
);

const StorageSetting = mongoose.model('StorageSetting', storageSettingSchema);

/**
 * Carries over the backup-only settings this feature started life as.
 *
 * The first version stored one document in `backup_storage_settings` describing
 * where backups went. Rather than asking an operator to re-enter credentials
 * they already saved, that document is folded into the platform settings the
 * first time these are read, and its bucket details become the `backups` module.
 */
const migrateLegacyBackupSettings = async (settings) => {
  if (settings.provider === 's3' || settings.modules?.size) return settings;

  const legacy = await mongoose.connection
    .collection('backup_storage_settings')
    .findOne({ key: 'default' })
    .catch(() => null);

  if (!legacy || legacy.provider !== 's3') return settings;

  settings.provider = 's3';
  settings.bucket = legacy.bucket || '';
  settings.region = legacy.region || settings.region;
  settings.access_key_id = legacy.access_key_id || '';
  settings.secret_access_key = legacy.secret_access_key || '';
  settings.endpoint = legacy.endpoint || '';
  settings.force_path_style = !!legacy.force_path_style;
  settings.modules.set('backups', {
    enabled: true,
    prefix: legacy.prefix || 'saga-backups',
    delete_local_after_upload: legacy.delete_local_after_upload !== false,
  });
  await settings.save();
  console.log('[storage] Migrated backup storage settings into platform storage settings');
  return settings;
};

/**
 * The settings document, created on first use with an entry for every
 * registered module so the screen has something to render.
 *
 * upsert rather than find-then-create: two simultaneous requests would otherwise
 * both decide it was missing and race to insert.
 */
const getSettings = async () => {
  const settings = await StorageSetting.findOneAndUpdate(
    { key: 'default' },
    { $setOnInsert: { key: 'default' } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );

  // Fill in modules registered since this document was written, so a new
  // consumer appears without anyone having to touch the database.
  let added = false;
  for (const mod of STORAGE_MODULES) {
    if (!settings.modules.get(mod.key)) {
      settings.modules.set(mod.key, {
        enabled: mod.default_enabled ?? false,
        prefix: mod.default_prefix,
        delete_local_after_upload: mod.default_delete_local ?? false,
      });
      added = true;
    }
  }
  if (added) await settings.save();

  return migrateLegacyBackupSettings(settings);
};

module.exports = StorageSetting;
module.exports.getSettings = getSettings;
