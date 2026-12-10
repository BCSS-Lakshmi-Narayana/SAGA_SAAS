/**
 * tenantModel(name, schema) — a model that follows the tenant in scope.
 *
 * Model files export one of these instead of `mongoose.model(...)`. What comes
 * back looks and behaves like a Mongoose model (`Alert.find()`, `new Alert()`,
 * `Alert.schema`, `Alert.aggregate()`), but every property access is resolved
 * against the connection for the tenant currently in AsyncLocalStorage. That is
 * what lets ~230 existing call sites in this backend keep working untouched
 * while the data underneath them moves to a database per tenant.
 *
 * In shared mode the resolution always lands on the default connection, so
 * requiring this changes nothing until TENANT_DB_MODE is flipped.
 */
const mongoose = require('mongoose');
const tenantSchemas = require('../config/tenantSchemas');
const { isPerTenant } = require('../config/tenantConnections');
const { getConnection } = require('../config/tenantContext');
const { mojibakeGuardPlugin } = require('../utils/textEncoding');

const resolveModel = (name, schema) => {
  const connection = getConnection();

  if (!connection) {
    // Per-tenant mode with no tenant in scope means work that forgot to declare
    // which tenant it is for. Falling back to the default connection would read
    // and — worse — write the wrong database, so refuse instead.
    if (isPerTenant()) {
      throw new Error(
        `[tenantModel] "${name}" was used outside a tenant context. ` +
        'Wrap the work in runWithTenant({ tenant, tenantId, connection }, fn) — ' +
        'see config/tenantContext.js.'
      );
    }
    return mongoose.models[name] || mongoose.model(name, schema);
  }

  return connection.models[name] || connection.model(name, schema);
};

const tenantModel = (name, schema) => {
  // Mojibake repair on every write path, for every tenant-scoped model.
  //
  // Attached here rather than in ~55 model files because the plugin lives on the
  // schema OBJECT, and the same schema object is compiled onto every tenant
  // connection (see config/tenantSchemas.js). One line therefore covers every model
  // on every tenant, and a model added later gets it without anyone remembering to.
  //
  // Must run before the schema is compiled. tenantModel() is called at module load,
  // while connection.model() happens when a tenant's database is first opened, so
  // the ordering holds.
  if (!schema.__mojibakeGuarded) {
    schema.plugin(mojibakeGuardPlugin);
    // Non-enumerable: schemas get walked and cloned in places, and this is
    // bookkeeping rather than schema content.
    Object.defineProperty(schema, '__mojibakeGuarded', { value: true, enumerable: false });
  }

  tenantSchemas.register(name, schema);

  // A function target so `new Alert(...)` and `Alert(...)` both stay possible.
  return new Proxy(function tenantModelProxy() {}, {
    get(_target, prop, receiver) {
      if (prop === '__isTenantModel') return true;
      if (prop === '__modelName') return name;
      if (prop === 'schema') return schema; // available without a tenant in scope
      const model = resolveModel(name, schema);
      const value = Reflect.get(model, prop, receiver);
      // Statics and query builders read `this`, so keep them bound to the model
      // they came from rather than the proxy.
      return typeof value === 'function' ? value.bind(model) : value;
    },
    set(_target, prop, value) {
      resolveModel(name, schema)[prop] = value;
      return true;
    },
    has(_target, prop) {
      return prop in resolveModel(name, schema);
    },
    ownKeys() {
      return Reflect.ownKeys(resolveModel(name, schema));
    },
    getOwnPropertyDescriptor(_target, prop) {
      const d = Reflect.getOwnPropertyDescriptor(resolveModel(name, schema), prop);
      return d ? { ...d, configurable: true } : undefined;
    },
    getPrototypeOf() {
      return Object.getPrototypeOf(resolveModel(name, schema));
    },
    construct(_target, args) {
      const Model = resolveModel(name, schema);
      return new Model(...args);
    },
    apply(_target, _thisArg, args) {
      const Model = resolveModel(name, schema);
      return new Model(...args);
    },
  });
};

module.exports = tenantModel;
module.exports.tenantModel = tenantModel;
