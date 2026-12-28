/**
 * One database login per tenant.
 *
 * Each tenant's database gets its own MongoDB user, allowed to read and write that
 * database and nothing else, with a random 32-byte password. MongoDB itself then
 * keeps tenants apart: a bug, a wrong query or a leaked tenant login cannot reach
 * another tenant's data, because that login has no rights there.
 *
 *   TENANT_DB_ADMIN_URI   login that may create users and drop databases. Used only
 *                         here, for the moment it is needed, never to serve requests.
 *                         Setting it turns the feature on (with TENANT_DB_MODE=per-tenant).
 *   TENANT_DB_READER      optional. The superadmin app's own login, a user of the `admin`
 *                         database. It is given read access to each tenant's database as
 *                         that is created (backups need it), and to nothing else.
 *   MONGODB_URI           login of the control plane: the tenant registry only.
 *
 * The MongoDB server may hold databases of other applications. Everything here refuses
 * a database whose name does not start with TENANT_DB_PREFIX.
 *
 * Users are created inside the tenant's own database, so `authSource` is that
 * database — the same convention as the single-client apps (MONGODB_OPERATIONS.md).
 */
const crypto = require('crypto');
const mongoose = require('mongoose');
const TenantDbCredential = require('../models/TenantDbCredential');
const { encryptSecret, decryptSecret } = require('../utils/platformSecrets');

const { MongoClient } = mongoose.mongo;
const PASSWORD_BYTES = 32;
const USER_EXISTS = 51003;
const USER_NOT_FOUND = 11;
const UNAUTHORIZED = 13;

const adminUri = () => String(process.env.TENANT_DB_ADMIN_URI || '').trim();
const registryDb = () => String(process.env.DB_NAME || '').trim() || 'saga-super-admin';
const readerUser = () => String(process.env.TENANT_DB_READER || '').trim();
const prefix = () => String(process.env.TENANT_DB_PREFIX || 'saga_tenant_').trim();

/** Only a database made for a tenant may be handed out, changed or removed here. */
const assertTenantDatabase = (dbName) => {
  const name = String(dbName || '');
  if (!prefix() || !name.startsWith(prefix()) || name === prefix() || name === registryDb()) {
    throw new Error(`[tenantDbUsers] refused: "${name}" is not a tenant database (its name must start with "${prefix()}")`);
  }
};

/** Superadmin's read access to one tenant database. */
const setReader = (client, dbName, on) => (readerUser()
  ? client.db('admin').command({ [on ? 'grantRolesToUser' : 'revokeRolesFromUser']: readerUser(), roles: [{ role: 'read', db: dbName }] })
  : null);

const newPassword = () => crypto.randomBytes(PASSWORD_BYTES).toString('hex');
const usernameFor = (tenant, dbName) => `${String(tenant.slug || dbName).replace(/[^A-Za-z0-9_-]/g, '_')}_app`;

/** The admin address with another login: same server and options, only that database. */
const uriFor = ({ username, password, dbName }) => {
  const m = adminUri().match(/^(mongodb(?:\+srv)?:\/\/)(?:[^@/]*@)?([^/?]+)(?:\/[^?]*)?(?:\?(.*))?$/);
  if (!m) throw new Error('TENANT_DB_ADMIN_URI is not a MongoDB address');
  const options = String(m[3] || '').split('&').filter((o) => o && !/^authSource=/i.test(o));
  options.push(`authSource=${encodeURIComponent(dbName)}`);
  return `${m[1]}${encodeURIComponent(username)}:${encodeURIComponent(password)}@${m[2]}/${encodeURIComponent(dbName)}?${options.join('&')}`;
};

const withClient = async (uri, fn) => {
  const client = new MongoClient(uri, { maxPoolSize: 2, serverSelectionTimeoutMS: 15000 });
  try {
    await client.connect();
    return await fn(client);
  } finally {
    await client.close().catch(() => {});
  }
};
const withAdmin = (fn) => withClient(adminUri(), fn);

/**
 * Prove the login does what it should: it can write its own database, holds no other
 * right, and is refused by the registry. The last check also catches a server that
 * runs without access control, where every login would open everything.
 */
const verifyLogin = (uri, dbName) => withClient(uri, async (client) => {
  const own = client.db(dbName);
  const { authInfo } = await own.command({ connectionStatus: 1 });
  const roles = authInfo.authenticatedUserRoles || [];
  if (roles.length !== 1 || roles[0].role !== 'readWrite' || roles[0].db !== dbName) {
    throw new Error(`the login for "${dbName}" has rights beyond its own database`);
  }
  await own.collection('_access_check').insertOne({ at: new Date() });
  await own.collection('_access_check').drop();
  try {
    await client.db(registryDb()).collection('tenants').findOne({}, { projection: { _id: 1 } });
  } catch (error) {
    if (error.code === UNAUTHORIZED) return;
    throw error;
  }
  throw new Error('the database server does not enforce access control: a tenant login could read the tenant registry');
});

const setPassword = (client, dbName, username, password) => client.db(dbName).command({ updateUser: username, pwd: password });

/** Whether the database already holds anything. */
const hasData = async (dbName) => {
  assertTenantDatabase(dbName);
  return withAdmin(async (client) => (await client.db(dbName).listCollections({}, { nameOnly: true }).toArray()).length > 0);
};

/** Create the tenant's login if it has none. Returns its (passwordless) record. */
const ensureTenantLogin = async (tenant, dbName) => {
  if (!tenant?.id || !dbName) throw new Error('[tenantDbUsers] a tenant and its database name are required');
  assertTenantDatabase(dbName);

  const taken = await TenantDbCredential.findOne({ $or: [{ tenant_id: tenant.id }, { db_name: dbName }] }).lean();
  if (taken) {
    if (taken.tenant_id === tenant.id && taken.db_name === dbName) return taken;
    throw new Error(`[tenantDbUsers] "${dbName}" and tenant ${tenant.slug || tenant.id} are already linked elsewhere`);
  }

  const username = usernameFor(tenant, dbName);
  const password = newPassword();
  await withAdmin(async (client) => {
    const db = client.db(dbName);
    const roles = [{ role: 'readWrite', db: dbName }];
    try {
      await db.command({ createUser: username, pwd: password, roles, customData: { tenant_id: tenant.id } });
    } catch (error) {
      // A user without a stored password is of no use to anyone: take it over.
      if (error.code !== USER_EXISTS) throw error;
      await db.command({ updateUser: username, pwd: password, roles, customData: { tenant_id: tenant.id } });
    }
    try {
      await verifyLogin(uriFor({ username, password, dbName }), dbName);
      await setReader(client, dbName, true);
      await TenantDbCredential.create({ tenant_id: tenant.id, db_name: dbName, username, password_enc: encryptSecret(password) });
    } catch (error) {
      await db.command({ dropUser: username }).catch(() => {});
      await Promise.resolve(setReader(client, dbName, false)).catch(() => {});
      throw error;
    }
  });
  console.log(`[tenantDbUsers] ${tenant.slug || tenant.id}: login "${username}" created for "${dbName}"`);
  return TenantDbCredential.findOne({ tenant_id: tenant.id }).lean();
};

/** The address a tenant's own connection uses. Throws when the tenant has no usable login. */
const connectionStringFor = async (tenant, dbName) => {
  assertTenantDatabase(dbName);
  const row = await TenantDbCredential.findOne({ db_name: dbName }).select('+password_enc').lean();
  if (!row) throw new Error(`"${dbName}" has no database login yet`);
  if (tenant?.id && row.tenant_id !== tenant.id) throw new Error(`"${dbName}" belongs to another tenant`);
  const password = decryptSecret(row.password_enc);
  if (!password) throw new Error(`the login of "${dbName}" cannot be decrypted (was PLATFORM_SECRETS_KEY changed?)`);
  return uriFor({ username: row.username, password, dbName });
};

/** A new password for the tenant. Its open connection is replaced by the caller. */
const rotatePassword = async (tenant, dbName) => {
  const row = await TenantDbCredential.findOne({ tenant_id: tenant.id, db_name: dbName }).select('+password_enc').lean();
  if (!row) throw new Error(`"${dbName}" has no database login yet`);
  const password = newPassword();
  await withAdmin(async (client) => {
    await setPassword(client, dbName, row.username, password);
    try {
      await verifyLogin(uriFor({ username: row.username, password, dbName }), dbName);
      await TenantDbCredential.updateOne({ tenant_id: tenant.id }, { $set: { password_enc: encryptSecret(password), password_set_at: new Date() } });
    } catch (error) {
      // Keep the stored password and the real one the same.
      const previous = decryptSecret(row.password_enc);
      if (previous) await setPassword(client, dbName, row.username, previous).catch(() => {});
      throw error;
    }
  });
};

/** Remove the tenant's login, and its database when `dropData` is set. */
const removeTenantDatabase = async (tenant, dbName, { dropData = false } = {}) => {
  assertTenantDatabase(dbName);
  const row = await TenantDbCredential.findOne({ db_name: dbName }).lean();
  if (row && row.tenant_id !== tenant.id) throw new Error(`"${dbName}" belongs to another tenant`);
  await withAdmin(async (client) => {
    const db = client.db(dbName);
    if (dropData) await db.dropDatabase();
    if (row) {
      await db.command({ dropUser: row.username }).catch((error) => { if (error.code !== USER_NOT_FOUND) throw error; });
    }
    // Data that is kept stays readable for a backup; removed data needs no access.
    if (dropData) await setReader(client, dbName, false);
  });
  await TenantDbCredential.deleteOne({ tenant_id: tenant.id, db_name: dbName });
};

const getLogin = (tenant) => TenantDbCredential.findOne({ tenant_id: tenant.id }).lean();

module.exports = {
  ensureTenantLogin, connectionStringFor, rotatePassword, removeTenantDatabase, hasData, getLogin, uriFor, verifyLogin,
};
