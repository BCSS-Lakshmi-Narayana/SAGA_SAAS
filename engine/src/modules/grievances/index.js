const grievanceFetcher = require('../grievanceFetcher');

async function runCycle(tenantConnector) {
  return grievanceFetcher.runCycle(tenantConnector);
}

module.exports = {
  runCycle
};
