const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

// ─── On-prem, tenant-isolated local storage (replaces AWS S3) ──────────────
// Telegram media lives under storage/<tenant_id>/telegram-media/... and is
// served by the /files route (tenant resolved from the request subdomain).
const STORAGE_DIR = process.env.FILE_STORAGE_DIR || path.join(__dirname, '..', '..', 'storage');
const safeTenant = (t) => (String(t || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'unknown');

const TELEGRAM_FOLDER = 'telegram-media';

/**
 * Write a Telegram media buffer to on-prem local storage (tenant-scoped).
 * Name kept as uploadToS3 for backwards compatibility with callers.
 */
const uploadToS3 = async (buffer, key, _contentType = 'application/octet-stream', tenantId = null) => {
    const absPath = path.join(STORAGE_DIR, safeTenant(tenantId), key);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    await fs.promises.writeFile(absPath, buffer);

    const url = `/files/${key.split('/').map(encodeURIComponent).join('/')}`;
    return { url, key };
};

/**
 * Check if a file already exists on disk (tenant-scoped).
 */
const existsInS3 = async (key, tenantId = null) => {
    try {
        await fs.promises.access(path.join(STORAGE_DIR, safeTenant(tenantId), key), fs.constants.F_OK);
        return true;
    } catch (err) {
        return false;
    }
};

/**
 * Generate a consistent storage key for Telegram media.
 */
const getTelegramS3Key = (groupId, messageId, fileId, extension = 'dat') => {
    return `${TELEGRAM_FOLDER}/${groupId}/${messageId}_${fileId}.${extension}`;
};

module.exports = {
    uploadToS3,
    existsInS3,
    getTelegramS3Key
};
