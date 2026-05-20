/**
 * De-duplication state manager.
 * Tracks last fetched timestamps per tenant + target and decides due items.
 */

class Deduplicator {
  constructor() {
    this.lastFetchedAt = new Map();
  }

  _key({ tenantName, moduleName, platform, target, category }) {
    return [tenantName, moduleName, platform, String(target || '').toLowerCase(), String(category || '')].join('|');
  }

  isDue({ tenantName, moduleName, platform, target, category = '', intervalMinutes = 60, now = Date.now() }) {
    const key = this._key({ tenantName, moduleName, platform, target, category });
    const last = this.lastFetchedAt.get(key) || 0;
    const intervalMs = Math.max(1, Number(intervalMinutes || 60)) * 60 * 1000;
    return now - last >= intervalMs;
  }

  markFetched({ tenantName, moduleName, platform, target, category = '', at = Date.now() }) {
    const key = this._key({ tenantName, moduleName, platform, target, category });
    this.lastFetchedAt.set(key, at);
  }

  markFetchedForEntries(entries, at = Date.now()) {
    for (const entry of entries) {
      this.markFetched({
        tenantName: entry.tenantName,
        moduleName: entry.moduleName,
        platform: entry.platform,
        target: entry.target,
        category: entry.category,
        at
      });
    }
  }

  dueEntries(entries, now = Date.now()) {
    return entries.filter((entry) => this.isDue({ ...entry, now }));
  }
}

module.exports = new Deduplicator();
