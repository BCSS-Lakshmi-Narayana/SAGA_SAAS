#!/usr/bin/env node
/**
 * One-time index migration: widen Keyword's unique key to the full scope.
 *
 *     node src/scripts/migrate-keyword-kind-scope-index.js --dry-run     ← ALWAYS first
 *     node src/scripts/migrate-keyword-kind-scope-index.js
 *
 * WHY
 * ───
 * `Keyword` gained `kind` ('keyword' | 'hashtag') and `constituency`. The old unique index
 * { tenant_id, keyword } forbids exactly the two things those fields were added for:
 *
 *   • the same word as both a keyword and a hashtag
 *   • one tenant tracking "water shortage" in two different constituencies
 *
 * Both currently fail with E11000. The new key is
 * { tenant_id, keyword, kind, constituency }, named `uniq_keyword_per_scope`.
 *
 * SWEEPS EVERY TENANT DATABASE. In per-tenant mode each tenant has its own `keywords`
 * collection with its own copy of the old index, so a single-database migration (the
 * pattern of the older migrate-keyword-tenant-unique-index.js, written before the split)
 * would fix one tenant and silently leave the rest broken.
 *
 * SAFE TO RE-RUN. Creating an index that already exists is a no-op, and the old index is
 * only dropped once the new one is in place.
 *
 * ⚠ It can FAIL LOUDLY on a tenant that already has rows the new key does not permit —
 * two rows differing only in a field that did not exist before. That is correct: those rows
 * need a human decision, not a silent pick. The script reports them and moves on to the
 * next tenant, changing nothing for that one.
 */
require('dotenv').config();
const mongoose = require('mongoose');

const DRY = process.argv.includes('--dry-run');
const NEW_KEY = { tenant_id: 1, keyword: 1, kind: 1, constituency: 1 };
const NEW_NAME = 'uniq_keyword_per_scope';

const isOldKey = (idx) => {
  const k = idx.key || {};
  const names = Object.keys(k);
  return idx.unique && names.length === 2 && k.tenant_id === 1 && k.keyword === 1;
};

/** Rows that would collide under the new key — reported, never auto-resolved. */
const findCollisions = async (col) => col.aggregate([
  {
    $group: {
      _id: {
        tenant_id: '$tenant_id',
        keyword: '$keyword',
        kind: { $ifNull: ['$kind', 'keyword'] },
        constituency: { $ifNull: ['$constituency', null] },
      },
      n: { $sum: 1 },
      ids: { $push: '$id' },
    },
  },
  { $match: { n: { $gt: 1 } } },
  { $limit: 25 },
]).toArray();

const migrateCollection = async (label, col) => {
  const before = await col.indexes();
  const old = before.filter(isOldKey);
  const already = before.some((i) => i.name === NEW_NAME);
  const count = await col.countDocuments();

  console.log(`\n-- ${label}  (${count} keyword rows)`);
  console.log(`   indexes: ${before.map((i) => i.name).join(', ')}`);

  const collisions = await findCollisions(col);
  if (collisions.length) {
    console.error(`   FAIL: ${collisions.length} group(s) of rows would violate the new unique key.`);
    for (const c of collisions) {
      console.error(`       ${JSON.stringify(c._id)}  x${c.n}  ids=${c.ids.slice(0, 4).join(',')}`);
    }
    console.error('   SKIPPED - de-duplicate these rows by hand, then re-run. Nothing was changed.');
    return { label, ok: false, reason: `${collisions.length} colliding group(s)` };
  }

  if (DRY) {
    console.log(`   [dry-run] would ${already ? 'keep' : 'create'} ${NEW_NAME}`
      + `${old.length ? ` and drop ${old.map((i) => i.name).join(', ')}` : ''}`);
    return { label, ok: true, dryRun: true };
  }

  // New index FIRST: if this fails, the collection is left exactly as it was, still unique.
  if (!already) {
    await col.createIndex(NEW_KEY, { unique: true, name: NEW_NAME });
    console.log(`   created ${NEW_NAME}`);
  } else {
    console.log(`   ${NEW_NAME} already present`);
  }

  for (const idx of old) {
    await col.dropIndex(idx.name);
    console.log(`   dropped legacy ${idx.name}`);
  }
  if (!old.length) console.log('   no legacy { tenant_id, keyword } index to drop');

  return { label, ok: true };
};

(async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set');

  const mode = String(process.env.TENANT_DB_MODE || 'shared').toLowerCase();
  console.log(`mode=${mode}  dry-run=${DRY}`);

  /**
   * mongoose.connect, NOT createConnection: models/Tenant.js registers on the DEFAULT
   * connection, so `Tenant.find()` on a createConnection-only process buffers for 10s and
   * then throws. The tenant lookup has to go through the model (OWNED_TYPES scoping), so the
   * default connection is the one that must be open.
   */
  await mongoose.connect(uri, process.env.DB_NAME ? { dbName: process.env.DB_NAME } : undefined);
  const platform = mongoose.connection;
  const results = [];

  if (mode !== 'per-tenant') {
    // Shared mode: one keywords collection for everybody.
    results.push(await migrateCollection(`${platform.name} (shared)`, platform.db.collection('keywords')));
  } else {
    /**
     * Through the MODEL, not the raw collection: models/Tenant.js scopes every query to
     * OWNED_TYPES (['political','state']), which is what keeps police tenants out of this
     * app's reach. A raw `db.collection('tenants')` read does not, and that is exactly how
     * `police_tenant_t-scan` ended up in this script's list once already.
     */
    const Tenant = require('../models/Tenant');
    const tenants = await Tenant.find({}).select('id slug db_name status type').lean();
    console.log(`found ${tenants.length} owned tenants (types: ${Tenant.OWNED_TYPES.join(', ')})`);

    /**
     * dbNameFor and PREFIX come from config/tenantConnections, which is the ONLY definition
     * of how a tenant maps to a database name. An earlier draft of this script re-typed the
     * sanitize regex by hand and silently dropped a backslash from its character class — a
     * duplicated rule that is 99% right is worse than an import.
     */
    const { dbNameFor } = require('../config/tenantConnections');
    const prefix = String(process.env.TENANT_DB_PREFIX || 'saga_tenant_');

    for (const t of tenants) {
      const label = `${t.slug || t.id}`;
      const dbName = dbNameFor(t);

      /**
       * Guards independent of the model. `db_name` is stored data and could name any
       * database on the cluster, so neither the type nor the prefix is taken on trust from
       * a single source.
       */
      if (!dbName) {
        console.error(`\n-- [${label}]  SKIPPED - no resolvable database name`);
        results.push({ label, ok: false, reason: 'no resolvable database name' });
        continue;
      }
      if (!Tenant.OWNED_TYPES.includes(t.type)) {
        console.error(`\n-- ${dbName}  [${label}]  REFUSED (type="${t.type}")`);
        console.error('   not a tenant type this app owns.');
        results.push({ label: dbName, ok: false, reason: `unowned tenant type "${t.type}"` });
        continue;
      }
      if (!dbName.startsWith(prefix)) {
        console.error(`\n-- ${dbName}  [${label}]  REFUSED`);
        console.error(`   database is outside TENANT_DB_PREFIX="${prefix}" - not this app's to migrate.`);
        results.push({ label: dbName, ok: false, reason: `outside prefix "${prefix}"` });
        continue;
      }

      const conn = await mongoose.createConnection(uri, { dbName }).asPromise();
      try {
        const cols = await conn.db.listCollections({ name: 'keywords' }).toArray();
        if (!cols.length) {
          console.log(`\n-- ${dbName}  no keywords collection, skipping`);
          results.push({ label: dbName, ok: true, skipped: 'no collection' });
        } else {
          results.push(await migrateCollection(`${dbName}  [${t.slug || t.id}]`, conn.db.collection('keywords')));
        }
      } catch (err) {
        console.error(`\n-- ${dbName}  ERROR ${err.message}`);
        results.push({ label: dbName, ok: false, reason: err.message });
      } finally {
        await conn.close();
      }
    }
  }

  await mongoose.disconnect();

  const failed = results.filter((r) => !r.ok);
  console.log(`\n================  ${results.length - failed.length} ok, ${failed.length} needing attention  ================`);
  for (const f of failed) console.log(`  ${f.label}: ${f.reason}`);
  if (DRY) console.log('\nDry run - nothing was changed. Re-run without --dry-run to apply.');
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
