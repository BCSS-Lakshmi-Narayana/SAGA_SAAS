/**
 * Everything in the platform that stores files, and where each one puts them.
 *
 * One S3 connection serves the whole Super Admin; this registry is what lets a
 * module be switched to it independently of the others. Adding a consumer is an
 * entry here plus a call to storageService.uploadFile(<key>, …) — no new
 * settings screen, no second set of credentials, and the module appears in the
 * Storage page automatically.
 *
 * `default_prefix` keeps each module in its own folder so a bucket policy or a
 * lifecycle rule can target one kind of file without touching the rest.
 */
const STORAGE_MODULES = [
  {
    key: 'backups',
    label: 'Database backups',
    description: 'Archives produced by manual and scheduled backups.',
    default_prefix: 'saga-backups',
    // Backups are the one case where the local copy is normally removed: they
    // are large, and keeping both defeats the point of moving them off the box.
    supports_delete_local: true,
    default_delete_local: true,
    default_enabled: false,
  },
  {
    key: 'influencer_media',
    label: 'Campaign content',
    description: 'Images and video uploaded against influencer campaigns.',
    default_prefix: 'influencer-media',
    supports_delete_local: true,
    default_delete_local: false,
    default_enabled: false,
  },
  {
    key: 'influencer_docs',
    label: 'Creator documents',
    description: 'Onboarding paperwork — PAN, bank proof and similar.',
    default_prefix: 'influencer-docs',
    supports_delete_local: true,
    default_delete_local: false,
    default_enabled: false,
    // Read through short-lived signed links rather than a public path, because
    // these are identity documents.
    private: true,
  },
  {
    key: 'influencer_proofs',
    label: 'Post proofs',
    description: 'Screenshots creators submit as proof of posting.',
    default_prefix: 'influencer-proofs',
    supports_delete_local: true,
    default_delete_local: false,
    default_enabled: false,
  },
  {
    key: 'chat_attachments',
    label: 'Chat attachments',
    description: 'Files exchanged in creator conversations.',
    default_prefix: 'chat-attachments',
    supports_delete_local: true,
    default_delete_local: false,
    default_enabled: false,
  },
];

const STORAGE_MODULE_KEYS = STORAGE_MODULES.map((m) => m.key);
const storageModule = (key) => STORAGE_MODULES.find((m) => m.key === key) || null;

module.exports = { STORAGE_MODULES, STORAGE_MODULE_KEYS, storageModule };
