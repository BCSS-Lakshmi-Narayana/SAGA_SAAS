/**
 * Per-tenant database connections.
 *
 * Every tenant gets its own database on the same server, opened in one of two ways:
 *
 *   own login     TENANT_DB_ADMIN_URI is set. Each tenant connects as its own
 *                 database user (services/tenantDbUsers.js), so MongoDB refuses
 *                 anything outside that tenant's database. Costs a small pool per
 *                 tenant; idle sockets are closed.
 *   shared login  `useDb` on the process's own connection: one set of sockets, and
 *                 only this code keeps tenants apart.
 *
 * Always open a tenant with `await openTenant(tenant)`; it covers both.
 *
 * TENANT_DB_MODE controls the switchover:
 *   shared      → every tenant reads the database this process connected to.
 *                 Today's behaviour; the tenant_id filters do the isolating.
 *   per-tenant  → each tenant reads its own database.
 *
 * Keeping both modes behind one flag means the routing can be deployed, watched
 * and rolled back without another release, and the migration can be verified
 * against a running system before anything depends on it.
 */
const mongoose = require('mongoose');
const tenantSchemas = require('./tenantSchemas');

const MODE = String(process.env.TENANT_DB_MODE || 'shared').trim().toLowerCase();
const PREFIX = String(process.env.TENANT_DB_PREFIX || 'saga_tenant_').trim();

const isPerTenant = () => MODE === 'per-tenant';

/** Whether each tenant has its own database login. */
const hasOwnLogins = () => isPerTenant() && !!String(process.env.TENANT_DB_ADMIN_URI || '').trim();

// Mongo rejects / \ . " $ * < > : | ? in database names and caps them at 63 bytes.
const sanitize = (value) => String(value || '').replace(/[/\\. "$*<>:|?]/g, '_').slice(0, 63);

/**
 * Which database a tenant's data lives in. An explicit db_name on the tenant
 * record always wins, so a tenant can be moved without a code change; otherwise
 * it is derived from the slug, which is already unique and URL-safe.
 */
const dbNameFor = (tenant) => {
  if (!tenant) return null;
  if (tenant.db_name) return sanitize(tenant.db_name);
  const key = tenant.slug || tenant.id;
  if (!key) return null;
  return sanitize(`${PREFIX}${key}`);
};

const cache = new Map(); // dbName -> connection

/**
 * The connection a tenant's models should be compiled on. In shared mode this is
 * always the default connection, which is what makes the flag a no-op until it
 * is flipped. With own logins it only returns a tenant that openTenant has opened:
 * logging in takes a round trip, which a synchronous call cannot wait for.
 */
const forTenant = (tenant) => {
  if (!isPerTenant()) return mongoose.connection;

  const dbName = dbNameFor(tenant);
  if (!dbName) throw new Error('[tenantConnections] cannot resolve a database name for the tenant');

  const cached = cache.get(dbName);
  if (cached) return cached;
  if (hasOwnLogins()) throw new Error(`[tenantConnections] "${dbName}" is not open yet — use openTenant`);

  // useCache keeps one logical connection per database on the shared pool.
  const connection = mongoose.connection.useDb(dbName, { useCache: true });
  tenantSchemas.compileAll(connection);
  cache.set(dbName, connection);
  console.log(`[tenantConnections] opened "${dbName}" (${tenantSchemas.size()} models)`);
  return connection;
};

const opening = new Map(); // dbName -> promise, so parallel requests share one login

/** Open (once) and return a tenant's connection. */
const openTenant = async (tenant) => {
  if (!hasOwnLogins()) return forTenant(tenant);

  const dbName = dbNameFor(tenant);
  if (!dbName) throw new Error('[tenantConnections] cannot resolve a database name for the tenant');
  if (cache.has(dbName)) return cache.get(dbName);
  if (!opening.has(dbName)) {
    opening.set(dbName, (async () => {
      // Required here: tenantDbUsers reads a model, and models read this file.
      const uri = await require('../services/tenantDbUsers').connectionStringFor(tenant, dbName);
      const connection = mongoose.createConnection(uri, {
        maxPoolSize: Number(process.env.TENANT_DB_POOL_SIZE) || 10,
        minPoolSize: 0,
        maxIdleTimeMS: 5 * 60 * 1000,
        serverSelectionTimeoutMS: 15000,
      });
      try {
        await connection.asPromise();
      } catch (error) {
        await connection.close().catch(() => {});
        throw new Error(`[tenantConnections] cannot open "${dbName}": ${error.message}`);
      }
      tenantSchemas.compileAll(connection);
      cache.set(dbName, connection);
      console.log(`[tenantConnections] opened "${dbName}" with its own login (${tenantSchemas.size()} models)`);
      return connection;
    })().finally(() => opening.delete(dbName)));
  }
  return opening.get(dbName);
};

// Work already running keeps its connection: a changed password does not end
// sessions that are logged in, so the old one is closed only after this long.
const RETIRE_AFTER_MS = 10 * 60 * 1000;

/** Log a tenant in again after its password changed. */
const reopenTenant = async (tenant) => {
  const dbName = dbNameFor(tenant);
  const old = cache.get(dbName);
  cache.delete(dbName);
  const connection = await openTenant(tenant);
  if (old && old !== connection) setTimeout(() => old.close().catch(() => {}), RETIRE_AFTER_MS).unref();
  return connection;
};

/** Forget a tenant's connection, for a tenant that is being removed. */
const closeTenant = async (tenant) => {
  const dbName = dbNameFor(tenant);
  const connection = cache.get(dbName);
  cache.delete(dbName);
  if (connection && hasOwnLogins()) await connection.close().catch(() => {});
};

/** The current connection to the same database, for work that outlives a password change. */
const latest = (connection) => (connection && cache.get(connection.name)) || connection;

/** Open a database by name without a tenant record — provisioning and migrations. */
const forDbName = (dbName) => {
  const name = sanitize(dbName);
  if (!name) throw new Error('[tenantConnections] a database name is required');
  const cached = cache.get(name);
  if (cached) return cached;
  const connection = mongoose.connection.useDb(name, { useCache: true });
  tenantSchemas.compileAll(connection);
  cache.set(name, connection);
  return connection;
};

const stats = () => ({ mode: MODE, ownLogins: hasOwnLogins(), prefix: PREFIX, open: cache.size, databases: Array.from(cache.keys()) });

module.exports = {
  openTenant, reopenTenant, closeTenant, latest, forTenant, forDbName, dbNameFor, isPerTenant, hasOwnLogins, sanitize, stats, MODE,
};
