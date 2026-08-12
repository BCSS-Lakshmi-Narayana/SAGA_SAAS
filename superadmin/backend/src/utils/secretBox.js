const crypto = require('crypto');

/**
 * Symmetric encryption for secrets that have to be stored and read back.
 *
 * An AWS secret access key cannot be hashed like a password — the server needs
 * the original to sign requests — so it is encrypted at rest instead. That way a
 * dump of the database (or one of the backups this very feature produces) does
 * not hand over the keys to the bucket those backups live in.
 *
 * AES-256-GCM rather than CBC: GCM authenticates the ciphertext, so a tampered
 * value fails to decrypt instead of silently yielding garbage that then gets
 * sent to AWS as a credential.
 */

const ALGORITHM = 'aes-256-gcm';
// Fixed salt: the key must derive identically on every boot or yesterday's
// secrets stop decrypting. Confidentiality here rests on the passphrase, and a
// per-value random salt would have to be stored beside the value anyway.
const SALT = 'saga-superadmin-secretbox-v1';

/**
 * The passphrase behind the key. BACKUP_SECRETS_KEY is the intended source;
 * JWT_SECRET is accepted as a fallback so the feature works on an existing
 * install without new configuration, at the cost of tying two secrets together.
 */
const passphrase = () =>
  process.env.BACKUP_SECRETS_KEY || process.env.JWT_SECRET || 'saga-super-admin-development-only';

// scryptSync is deliberately slow, so the derived key is memoised per passphrase
// rather than recomputed on every encrypt/decrypt.
const keyCache = new Map();
const keyFor = (secret) => {
  if (!keyCache.has(secret)) keyCache.set(secret, crypto.scryptSync(secret, SALT, 32));
  return keyCache.get(secret);
};

const isEncrypted = (value) => typeof value === 'string' && value.startsWith('enc:v1:');

/**
 * "enc:v1:<iv>:<authTag>:<ciphertext>", all base64. The version prefix means a
 * future algorithm change can still read today's values.
 */
const encrypt = (plaintext) => {
  if (plaintext === null || plaintext === undefined || plaintext === '') return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, keyFor(passphrase()), iv);
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
};

/**
 * Returns the plaintext, or null when the value cannot be read — a wrong
 * passphrase, a truncated value, or tampering. Null rather than a throw because
 * every caller's sensible response is the same: treat the credential as not
 * configured and say so, not crash the request.
 */
const decrypt = (value) => {
  if (!isEncrypted(value)) return value || null;
  try {
    const [, , ivB64, tagB64, dataB64] = value.split(':');
    const decipher = crypto.createDecipheriv(ALGORITHM, keyFor(passphrase()), Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
};

/**
 * A safe echo of a secret for the UI: enough to recognise which key is stored,
 * not enough to use it. Short values are hidden entirely rather than mostly
 * revealed.
 */
const mask = (plaintext) => {
  const value = String(plaintext || '');
  if (!value) return '';
  if (value.length <= 8) return '••••••••';
  return `••••••••${value.slice(-4)}`;
};

module.exports = { encrypt, decrypt, mask, isEncrypted };
