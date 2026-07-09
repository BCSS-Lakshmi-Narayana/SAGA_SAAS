const profileFetcher = require('../profileFetcher');

async function runCycle(tenantConnector) {
  return profileFetcher.runAllPlatformsCycle(tenantConnector);
}

module.exports = {
  runCycle
};
