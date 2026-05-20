const eventFetcher = require('../eventFetcher');

async function runCycle(tenantConnector) {
  return eventFetcher.runCycle(tenantConnector);
}

module.exports = {
  runCycle
};
