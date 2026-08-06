/**
 * Profile-screenshot OCR for the influencer "Social Accounts" section.
 *
 * Extracts the FOLLOWER count (and platform, when the name is on screen) from a
 * profile screenshot. Order of preference:
 *   1) PaddleOCR microservice (superadmin/ocr-service) — accurate, uses box geometry
 *      so "155" above the word "followers" is matched correctly.
 *   2) tesseract.js, if installed — a keyword-anchored "<n> followers" match only.
 *
 * IMPORTANT: this NEVER fabricates numbers. If nothing can be read, it returns 0s so
 * the influencer types the real values in — a wrong auto-fill is worse than a blank.
 * (The previous version invented 15,400 followers / 3.4% engagement / derived
 * impressions, which is why a real 155-follower profile came back as nonsense.)
 */

// Normalise "12.3k"/"1.2m"/"1,234" -> integer. Unit must not run into a word.
const UNIT = { k: 1e3, m: 1e6, b: 1e9 };
const normalize = (numStr, unit) => {
  const n = parseFloat(String(numStr).replace(/,/g, ''));
  if (Number.isNaN(n)) return 0;
  return Math.round(n * (unit ? UNIT[unit.toLowerCase()] || 1 : 1));
};

const PLATFORMS = [
  ['instagram', 'Instagram'], ['youtube', 'YouTube'], ['youtu.be', 'YouTube'],
  ['twitter', 'Twitter'], ['x.com', 'Twitter'], ['facebook', 'Facebook'],
  ['linkedin', 'LinkedIn'], ['tiktok', 'TikTok'],
];

const detectPlatform = (text) => {
  const t = (text || '').toLowerCase();
  for (const [key, name] of PLATFORMS) if (t.includes(key)) return name;
  return '';
};

// Only accept a follower number that is anchored to the word followers/subscribers/fans.
const followersFromText = (text) => {
  const m = (text || '').match(/([\d][\d,\.]*)\s*(k|m|b)?\s*(followers|subscribers|fans)/i);
  return m ? normalize(m[1], m[2]) : 0;
};

const ocrService = {
  extractProfileDetails: async (filePath /*, fileName */) => {
    // 1) PaddleOCR microservice — preferred (geometry-aware, accurate).
    try {
      const { extractPostMetrics } = require('./postMetricsOcr');
      const r = await extractPostMetrics(filePath);
      if (r.ok) {
        const m = r.metrics || {};
        const followerCount = Number(m.followers) || followersFromText(r.text);
        return {
          platform: r.platform || detectPlatform(r.text),
          username: r.username || '',
          displayName: r.name || '',
          bio: r.bio || '',
          postsCount: Number(m.posts) || 0,
          followerCount,                 // 0 if the profile didn't expose it
          followingCount: Number(m.following) || 0,
          engagementRate: 0,             // not derivable from a profile screenshot
          avgImpressions: 0,             // ditto — the user fills these in
          lastSyncDate: new Date().toISOString(),
          detectedText: r.text || '',
          source: 'rapidocr',
        };
      }
    } catch (err) {
      console.warn('[ocrService] PaddleOCR path unavailable:', err.message);
    }

    // 2) tesseract.js fallback (only if the package is installed).
    let detectedText = '';
    try {
      const { createWorker } = require('tesseract.js');
      const worker = await createWorker();
      const ret = await worker.recognize(filePath);
      detectedText = (ret.data && ret.data.text) || '';
      await worker.terminate();
    } catch (err) {
      console.warn('[ocrService] Tesseract unavailable:', err.message);
    }

    return {
      platform: detectPlatform(detectedText),
      username: '',
      displayName: '',
      bio: '',
      postsCount: 0,
      followerCount: followersFromText(detectedText),
      followingCount: 0,
      engagementRate: 0,
      avgImpressions: 0,
      lastSyncDate: new Date().toISOString(),
      detectedText: detectedText || 'Could not read the screenshot — please enter the values manually.',
      source: detectedText ? 'tesseract' : 'none',
    };
  },
};

module.exports = ocrService;
