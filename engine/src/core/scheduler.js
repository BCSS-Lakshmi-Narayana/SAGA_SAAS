const tenantConnector = require('./tenantConnector');
const profileFetcher = require('../modules/profileFetcher');
const eventFetcher = require('../modules/eventFetcher');
const grievanceFetcher = require('../modules/grievanceFetcher');
const telegramModule = require('../modules/telegram');
const mediaBackfillModule = require('../modules/media_backfill');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class EngineScheduler {
  constructor() {
    this.running = false;
    this.loops = [];
  }

  async start() {
    if (this.running) return;
    this.running = true;

    await tenantConnector.initialize();
    await tenantConnector.refreshAll();

    // Each platform gets its own independent loop so they never block each other.
    for (const platform of profileFetcher.PLATFORMS) {
      this.loops.push(this.startLoop(`profile:${platform}`, 60 * 1000, async () => {
        await tenantConnector.refreshAll();
        await profileFetcher.runPlatformCycle(platform, tenantConnector);
      }));
    }

    for (const platform of eventFetcher.PLATFORMS) {
      this.loops.push(this.startLoop(`event:${platform}`, 120 * 1000, async () => {
        await tenantConnector.refreshAll();
        await eventFetcher.runPlatformCycle(platform, tenantConnector);
      }));
    }

    // Grievances: X and Facebook always; Instagram/YouTube only if Punjab-style keyword strategies exist.
    const grievancePlatforms = ['x', 'facebook'];
    for (const platform of grievancePlatforms) {
      this.loops.push(this.startLoop(`grievance:${platform}`, 120 * 1000, async () => {
        await tenantConnector.refreshAll();
        await grievanceFetcher.runPlatformCycle(platform, tenantConnector);
      }));
    }

    const telegramTick = Number(process.env.ENGINE_TELEGRAM_TICK_MS || 180000);
    this.loops.push(this.startLoop('telegram', telegramTick, async () => {
      await tenantConnector.refreshAll();
      await telegramModule.runCycle(tenantConnector);
    }));

    const mediaTick = Number(process.env.ENGINE_MEDIA_BACKFILL_TICK_MS || 45000);
    this.loops.push(this.startLoop('media_backfill', mediaTick, async () => {
      await mediaBackfillModule.runCycle(tenantConnector);
    }));

    console.log('[Engine] Scheduler started');
  }

  async startLoop(name, tickMs, fn) {
    console.log(`[Engine] Starting ${name} loop (tick=${Math.floor(tickMs / 1000)}s)`);
    let active = true;

    (async () => {
      while (active && this.running) {
        const startedAt = Date.now();
        try {
          await fn();
        } catch (err) {
          console.error(`[Engine:${name}] cycle error: ${err.message}`);
        }

        const elapsed = Date.now() - startedAt;
        const waitMs = Math.max(1000, tickMs - elapsed);
        await sleep(waitMs);
      }
    })();

    return {
      stop: () => {
        active = false;
      }
    };
  }

  async stop() {
    this.running = false;
    for (const loop of this.loops) {
      try {
        loop.stop();
      } catch (_) {
        // ignore
      }
    }
    this.loops = [];
    await tenantConnector.shutdown();
    console.log('[Engine] Scheduler stopped');
  }
}

module.exports = new EngineScheduler();
