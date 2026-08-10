const fs = require('fs');
const axios = require('axios');

/**
 * Client for the PaddleOCR screenshot service (superadmin/ocr-service).
 *
 * It reads a post screenshot from disk, sends it as base64 to the Python service,
 * and returns the extracted metrics { likes, comments, views, reach, shares,
 * followers } plus the detected platform.
 *
 * IMPORTANT: this never throws. If the OCR service is offline or slow, it returns
 * { ok:false, metrics:{} } so the influencer "Log Post" flow keeps working with
 * plain manual entry — OCR is a convenience pre-fill, not a hard dependency.
 */
const OCR_SERVICE_URL = (process.env.OCR_SERVICE_URL || 'http://localhost:8089').replace(/\/+$/, '');
const OCR_TIMEOUT_MS = Number(process.env.OCR_TIMEOUT_MS) || 30000;

const extractPostMetrics = async (filePath) => {
  try {
    const image_base64 = fs.readFileSync(filePath).toString('base64');
    const { data } = await axios.post(
      `${OCR_SERVICE_URL}/extract-metrics`,
      { image_base64 },
      { timeout: OCR_TIMEOUT_MS, headers: { 'Content-Type': 'application/json' } },
    );
    return {
      ok: true,
      platform: data?.platform || '',
      username: data?.username || '',
      name: data?.name || '',
      bio: data?.bio || '',
      metrics: data?.metrics || {},
      text: data?.text || '',
    };
  } catch (err) {
    console.warn('[postMetricsOcr] OCR service unavailable — falling back to manual entry:', err.code || err.message);
    return { ok: false, platform: '', username: '', name: '', bio: '', metrics: {}, text: '', error: err.message };
  }
};

module.exports = { extractPostMetrics, OCR_SERVICE_URL };
