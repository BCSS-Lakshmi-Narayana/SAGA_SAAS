/**
 * A tenant's database, seen and managed from superadmin.
 *
 * Reached only through routes/superAdminRoutes.js (service key), never by a tenant.
 * The password leaves this server in one place, connectionString, and every such
 * request is written to the login's own history.
 */
const Tenant = require('../models/Tenant');
const TenantDbCredential = require('../models/TenantDbCredential');
const tenantDbUsers = require('../services/tenantDbUsers');
const { openTenant, reopenTenant, dbNameFor, isPerTenant, hasOwnLogins } = require('../config/tenantConnections');

const HISTORY = 50;

const record = (tenant, req, action) => TenantDbCredential.updateOne({ tenant_id: tenant.id }, {
  $push: { history: { $each: [{ at: new Date(), by: String(req.headers['x-super-admin'] || 'superadmin').slice(0, 120), action }], $slice: -HISTORY } },
});

/** Runs a handler with the tenant loaded, and turns a failure into a plain message. */
const withTenant = (name, handler) => async (req, res) => {
  try {
    const tenant = await Tenant.findOne({ id: req.params.tenantId }).select('id slug name type status db_name db_provisioned_at').lean();
    if (!tenant) return res.status(404).json({ message: 'Tenant not found' });
    if (name !== 'get' && !hasOwnLogins()) {
      return res.status(409).json({ message: 'Separate tenant logins are not switched on (TENANT_DB_ADMIN_URI is not set)' });
    }
    return await handler(req, res, tenant);
  } catch (error) {
    console.error(`[tenantDatabase:${name}]`, error.message);
    return res.status(500).json({ message: error.message });
  }
};

const describe = async (tenant) => {
  const login = hasOwnLogins() ? await tenantDbUsers.getLogin(tenant) : null;
  const out = {
    own_login: hasOwnLogins(),
    db_name: isPerTenant() ? dbNameFor(tenant) : null,
    username: login?.username || null,
    created_at: login?.created_at || null,
    password_set_at: login?.password_set_at || null,
    history: (login?.history || []).slice(-10).reverse(),
    reachable: false,
  };
  if (hasOwnLogins() && !login) return { ...out, message: 'This tenant has no database login yet' };
  try {
    const stats = await (await openTenant(tenant)).db.stats();
    return { ...out, reachable: true, collections: stats.collections, documents: stats.objects, size_mb: Math.round((stats.storageSize + stats.indexSize) / 1048576 * 10) / 10 };
  } catch (error) {
    return { ...out, message: error.message };
  }
};

module.exports = {
  // GET /api/super-admin/tenants/:tenantId/database
  get: withTenant('get', async (req, res, tenant) => res.json({ database: await describe(tenant) })),

  // POST /api/super-admin/tenants/:tenantId/database/login — for a tenant made before logins existed
  createLogin: withTenant('createLogin', async (req, res, tenant) => {
    await tenantDbUsers.ensureTenantLogin(tenant, dbNameFor(tenant));
    await record(tenant, req, 'login created');
    res.json({ database: await describe(tenant) });
  }),

  // POST /api/super-admin/tenants/:tenantId/database/rotate-password
  rotatePassword: withTenant('rotatePassword', async (req, res, tenant) => {
    await tenantDbUsers.rotatePassword(tenant, dbNameFor(tenant));
    await reopenTenant(tenant);
    await record(tenant, req, 'password changed');
    res.json({ database: await describe(tenant) });
  }),

  // POST /api/super-admin/tenants/:tenantId/database/connection-string — for MongoDB Compass
  connectionString: withTenant('connectionString', async (req, res, tenant) => {
    const uri = await tenantDbUsers.connectionStringFor(tenant, dbNameFor(tenant));
    await record(tenant, req, 'connection string shown');
    res.set('Cache-Control', 'no-store');
    // File paths in the address are this server's own; Compass asks for its copy of the file.
    res.json({ connection_string: uri.replace(/([?&])(tlsCAFile|tlsCertificateKeyFile)=[^&]*&?/gi, '$1').replace(/[?&]$/, '') });
  }),
};
