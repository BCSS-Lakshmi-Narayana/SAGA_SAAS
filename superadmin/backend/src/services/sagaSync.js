const axios = require('axios');

const POLITICAL_SAGA_API = process.env.POLITICAL_SAGA_API || 'http://localhost:3000';
const POLICE_SAGA_API = process.env.POLICE_SAGA_API || 'http://localhost:3001';
const STATE_SAGA_API = process.env.STATE_SAGA_API || 'http://localhost:3002';
const SERVICE_KEY = process.env.SUPER_ADMIN_SERVICE_KEY || 'change-me-service-key';

const apiFor = (type) => (type === 'political' ? POLITICAL_SAGA_API : type === 'state' ? STATE_SAGA_API : POLICE_SAGA_API);
const svcHeaders = () => ({ 'x-service-key': SERVICE_KEY, 'Content-Type': 'application/json' });

// Push a results summary (and optional status) back to the originating tenant's
// ViralCampaign in its Saga DB, so the client sees the outcome of the request they
// raised. Best-effort: never throw into the caller's request path.
const pushViralResults = async (sourceType, sourceRequestId, { results, status } = {}) => {
  try {
    if (!['political', 'state', 'police'].includes(sourceType) || !sourceRequestId) return;
    const body = {};
    if (results) body.results = results;
    if (status) body.status = status;
    if (!Object.keys(body).length) return;
    await axios.put(`${apiFor(sourceType)}/api/super-admin/viral-campaigns/${sourceRequestId}`, body, {
      headers: svcHeaders(), timeout: 8000,
    });
  } catch (err) {
    console.error('[sagaSync:pushViralResults]', err.response?.data?.message || err.message);
  }
};

module.exports = { pushViralResults, apiFor, svcHeaders };
