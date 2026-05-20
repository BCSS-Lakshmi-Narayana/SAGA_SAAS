const mediaBackfiller = require('../mediaBackfiller');

async function runCycle(tenantConnector) {
  return mediaBackfiller.runCycle(tenantConnector);
}

module.exports = {
  runCycle
};
