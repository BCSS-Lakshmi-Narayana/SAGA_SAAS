require('dotenv').config();

try {
  require('dns').setServers(['8.8.8.8', '8.8.4.4']);
} catch (e) {
  // Ignore DNS config failure
}

const orchestrator = require('./orchestrator');

async function main() {
  try {
    console.log('[Engine] Booting centralized multi-tenant content engine...');
    await orchestrator.start();
  } catch (err) {
    console.error(`[Engine] Failed to start: ${err.message}`);
    process.exit(1);
  }
}

process.on('SIGINT', async () => {
  console.log('[Engine] SIGINT received. Shutting down...');
  await orchestrator.stop();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  console.log('[Engine] SIGTERM received. Shutting down...');
  await orchestrator.stop();
  process.exit(0);
});

main();
