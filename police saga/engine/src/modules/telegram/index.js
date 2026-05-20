const telegramFetcher = require('../telegramFetcher');

async function runCycle(tenantConnector) {
  return telegramFetcher.runCycle(tenantConnector);
}

module.exports = {
  runCycle
};
