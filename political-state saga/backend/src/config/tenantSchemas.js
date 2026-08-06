/**
 * Registry of every schema that holds tenant-scoped data.
 *
 * Models are no longer compiled once on a single global connection — each tenant
 * has its own database, so each schema has to be compiled once *per tenant
 * connection*. Model files register themselves here (via models/tenantModel.js)
 * and the connection factory compiles the whole set the first time it opens a
 * tenant's database.
 *
 * Compiling the whole set eagerly, rather than on first use, is deliberate:
 * populate() resolves a ref through the connection's own model registry, so a
 * connection that only knows about Alert cannot populate a ref to User.
 */
const schemas = new Map();

/** Called by tenantModel() as each model file is required. */
const register = (name, schema) => {
  if (schemas.has(name) && schemas.get(name) !== schema) {
    throw new Error(`[tenantSchemas] two different schemas registered as "${name}"`);
  }
  schemas.set(name, schema);
  return schema;
};

/** Compile every registered schema onto a connection. Idempotent. */
const compileAll = (connection) => {
  for (const [name, schema] of schemas) {
    if (!connection.models[name]) connection.model(name, schema);
  }
  return connection;
};

/** Build every collection and index on a connection — used when provisioning. */
const syncAllIndexes = async (connection) => {
  compileAll(connection);
  const results = [];
  for (const name of schemas.keys()) {
    try {
      await connection.models[name].createCollection().catch(() => {}); // may already exist
      await connection.models[name].syncIndexes();
      results.push({ model: name, ok: true });
    } catch (err) {
      results.push({ model: name, ok: false, error: err.message });
    }
  }
  return results;
};

const names = () => Array.from(schemas.keys());
const size = () => schemas.size;
const get = (name) => schemas.get(name);

module.exports = { register, compileAll, syncAllIndexes, names, size, get };
