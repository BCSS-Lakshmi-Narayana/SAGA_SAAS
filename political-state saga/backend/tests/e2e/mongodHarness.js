/**
 * A private MongoDB for one test: temporary folder, free local port, stopped at the end.
 * `mongod` is undefined when it is not installed; set MONGOD_BIN to point at it.
 */
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');

const findMongod = () => {
  if (process.env.MONGOD_BIN) return process.env.MONGOD_BIN;
  const roots = process.platform === 'win32' ? 'C:/Program Files/MongoDB/Server' : null;
  if (roots && fs.existsSync(roots)) {
    const hit = fs.readdirSync(roots).sort().reverse().map((v) => path.join(roots, v, 'bin/mongod.exe')).find(fs.existsSync);
    if (hit) return hit;
  }
  return ['/usr/bin/mongod', '/usr/local/bin/mongod', '/opt/homebrew/bin/mongod'].find(fs.existsSync);
};
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

const mongod = findMongod();

/** @returns {{port:number, stop:Function}} */
const startMongod = async (extra = []) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saga-mongod-'));
  const port = await freePort();
  const server = spawn(mongod, ['--dbpath', dir, '--port', String(port), '--bind_ip', '127.0.0.1', '--quiet', ...extra], { stdio: 'ignore' });
  const stopped = new Promise((r) => { server.once('exit', r); });
  return { port, stop: async () => { server.kill(); await stopped; fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } };
};

const uri = (port, login, db) => `mongodb://${login}@127.0.0.1:${port}/${db}?authSource=${db}`;

/** The logins the server guide creates: an admin, the provisioner and the registry's own. */
const createLogins = async (MongoClient, port) => {
  // The first user can be made without logging in.
  const c = new MongoClient(`mongodb://127.0.0.1:${port}/`, { serverSelectionTimeoutMS: 30000 });
  await c.connect();
  await c.db('admin').command({ createUser: 'root', pwd: 'root-pass', roles: ['root'] });
  await c.close();
  const root = new MongoClient(uri(port, 'root:root-pass', 'admin'));
  await root.connect();
  await root.db('admin').command({ createUser: 'saga_provisioner', pwd: 'provisioner-pass', roles: ['userAdminAnyDatabase', 'dbAdminAnyDatabase'] });
  await root.db('saga-super-admin').command({ createUser: 'saga_registry', pwd: 'registry-pass', roles: [{ role: 'readWrite', db: 'saga-super-admin' }] });
  await root.db('admin').command({ createUser: 'saga_superadmin', pwd: 'superadmin-pass', roles: [{ role: 'readWrite', db: 'saga-super-admin' }] });
  // Another application on the same server.
  await root.db('clone_app').collection('voters').insertOne({ name: 'not ours' });
  await root.close();
};

const appEnv = (port) => ({
  TENANT_DB_MODE: 'per-tenant', TENANT_DB_PREFIX: 'state_tenant_', DB_NAME: 'saga-super-admin',
  MONGODB_URI: uri(port, 'saga_registry:registry-pass', 'saga-super-admin'), TENANT_DB_ADMIN_URI: uri(port, 'saga_provisioner:provisioner-pass', 'admin'),
  PLATFORM_SECRETS_KEY: 'test-secrets-key', TENANT_DB_READER: 'saga_superadmin',
});

/** Every model, as the running server has them: provisioning builds what is registered. */
const loadModels = () => {
  const dir = path.resolve(__dirname, '../../src/models');
  for (const f of fs.readdirSync(dir)) if (f.endsWith('.js')) require(path.join(dir, f));
};

module.exports = { mongod, startMongod, uri, createLogins, appEnv, loadModels };
