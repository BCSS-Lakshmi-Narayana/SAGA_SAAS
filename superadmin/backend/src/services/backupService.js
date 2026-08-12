const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { Readable, Transform } = require('stream');
const archiver = require('archiver');
const mongoose = require('mongoose');
const { EJSON } = require('bson');

/**
 * Database backup engine.
 *
 * Dumps a whole database to a zip of one Extended-JSON file per collection, plus
 * a manifest describing what's inside. Extended JSON (canonical mode) is used
 * rather than plain JSON because it round-trips the BSON types Mongo actually
 * stores — ObjectId, Date, Decimal128, Long — which plain JSON.stringify would
 * flatten into strings and numbers and quietly corrupt on any future restore.
 *
 * Everything streams: a cursor feeds a generator, the generator feeds the zip
 * entry, the zip feeds the file. Nothing holds a collection in memory, so the
 * size of the database only costs time and disk, never heap.
 */

// Deliberately outside public/ — index.js statically serves public/uploads, and a
// database dump is the last thing that should be reachable without a token.
const BACKEND_ROOT = path.resolve(__dirname, '../..');
const DEFAULT_STORAGE_DIR = path.join(BACKEND_ROOT, 'storage/backups');

/**
 * Where archives are written.
 *
 * Overridable because backups belong on a different volume from the application
 * on any real server — the whole point of a backup is to survive the disk the
 * app is on. A relative value is resolved against the backend directory rather
 * than the working directory, so the location doesn't change depending on where
 * the process happened to be started from.
 *
 * Read on each call rather than captured at import so tests can drive it.
 */
const storageDir = () => {
  const configured = String(process.env.BACKUP_STORAGE_DIR || '').trim();
  if (!configured) return DEFAULT_STORAGE_DIR;
  return path.isAbsolute(configured) ? path.resolve(configured) : path.resolve(BACKEND_ROOT, configured);
};

// Mongo's own bookkeeping databases. Backing them up would capture cluster
// metadata and credentials, not tenant data, so they never appear in the picker.
const SYSTEM_DBS = new Set(['admin', 'local', 'config']);

// Mongo forbids these in a database name; rejecting them here means a crafted
// name can never reach client().db() or the filesystem. The null character is
// written as an escape rather than as a literal byte — a raw NUL in a source
// file makes every tool treat it as binary.
const INVALID_DB_NAME = /[/\\. "$*<>:|?\0]/;

// Ceiling on the combined on-disk size of one backup's databases. Read on each
// call rather than captured at import so the limit can be raised in the
// environment without a code change, and so tests can drive it.
const DEFAULT_MAX_TOTAL_BYTES = 3 * 1024 * 1024 * 1024; // 3 GB
const maxTotalBytes = () => {
  const configured = Number(process.env.BACKUP_MAX_TOTAL_BYTES);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_MAX_TOTAL_BYTES;
};

// Sizes appear in errors the admin reads, so they are spelled out rather than
// printed as raw byte counts.
const formatBytes = (bytes) => {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
};

const getClient = () => mongoose.connection.getClient();

const ensureStorageDir = async () => {
  const dir = storageDir();
  try {
    await fsp.mkdir(dir, { recursive: true });
  } catch (err) {
    // Windows reports a missing drive letter as ENOENT on "\\?", which tells the
    // operator nothing at all. Name the directory, and name the setting that
    // chose it, so the fix is obvious from the message alone.
    const source = process.env.BACKUP_STORAGE_DIR ? 'BACKUP_STORAGE_DIR' : 'the default location';
    throw new Error(
      `Cannot create the backup directory "${dir}" (set by ${source}): ${err.code || err.message}. ` +
      'Check that the drive exists and the path is writable.'
    );
  }
  return dir;
};

/**
 * Confirms at boot that the configured directory exists and can actually be
 * written to.
 *
 * A misspelled path or a volume that isn't mounted is otherwise not discovered
 * until a schedule fires at 2am and fails — and a backup system that quietly
 * stopped working is worse than one that was never set up. Reports rather than
 * throws: the rest of the Super Admin should still start.
 */
const verifyStorage = async () => {
  const dir = storageDir();
  const custom = dir !== DEFAULT_STORAGE_DIR;
  try {
    await fsp.mkdir(dir, { recursive: true });
    const probe = path.join(dir, `.write-probe-${process.pid}`);
    await fsp.writeFile(probe, 'ok');
    await fsp.rm(probe, { force: true });
    console.log(`[backups] Archive storage ready at ${dir}${custom ? ' (BACKUP_STORAGE_DIR)' : ''}`);
    return { ok: true, dir, custom };
  } catch (err) {
    console.error(`[backups] CANNOT WRITE TO ARCHIVE STORAGE at ${dir}: ${err.message}`);
    console.error('[backups] Backups will fail until this is fixed (check BACKUP_STORAGE_DIR).');
    return { ok: false, dir, custom, error: err.message };
  }
};

/**
 * Every database on the cluster this Super Admin is connected to — its own, and
 * each per-tenant database the saga backends created alongside it.
 *
 * listDatabases needs a cluster-level privilege the connection string may not
 * carry. Rather than failing the whole screen, fall back to the one database we
 * can always see (our own) and let the caller surface the reason.
 */
const listDatabases = async () => {
  const client = getClient();
  let databases;

  try {
    const result = await client.db().admin().listDatabases();
    databases = (result.databases || [])
      .filter((d) => !SYSTEM_DBS.has(d.name))
      .map((d) => ({ name: d.name, size_on_disk: d.sizeOnDisk || 0 }));
  } catch (err) {
    const current = mongoose.connection.name;
    return {
      databases: current ? [{ name: current, size_on_disk: 0 }] : [],
      partial: true,
      reason: `Could not enumerate databases (${err.message}). Showing only the Super Admin database.`,
    };
  }

  // Collection counts are per-database round trips, so they run together and any
  // one of them may fail (a database can be dropped between the two calls)
  // without costing the rest of the list.
  await Promise.all(
    databases.map(async (entry) => {
      try {
        const cols = await client.db(entry.name).listCollections({}, { nameOnly: true }).toArray();
        entry.collection_count = cols.filter((c) => !c.name.startsWith('system.')).length;
      } catch {
        entry.collection_count = null;
      }
    })
  );

  databases.sort((a, b) => a.name.localeCompare(b.name));
  return { databases, partial: false, reason: '' };
};

/**
 * Vets a requested selection: which names aren't real databases, and how much
 * data they add up to against the size ceiling.
 *
 * Both answers come from one listDatabases() call. That call fans out a
 * round trip per database for its collection count, so asking it twice — once to
 * check the names and again to add up the sizes — would double the cost of every
 * create request.
 */
const validateSelection = async (dbNames) => {
  const wanted = [...new Set((dbNames || []).map((n) => String(n || '').trim()).filter(Boolean))];
  const limit = maxTotalBytes();
  const malformed = wanted.filter((n) => INVALID_DB_NAME.test(n) || SYSTEM_DBS.has(n));
  if (malformed.length) return { names: wanted, unknown: malformed, total: 0, limit, withinLimit: true };

  const { databases } = await listDatabases();
  const sizes = new Map(databases.map((d) => [d.name, d.size_on_disk || 0]));
  const unknown = wanted.filter((n) => !sizes.has(n));
  const total = wanted.reduce((sum, n) => sum + (sizes.get(n) || 0), 0);

  // A total of zero means the cluster wouldn't tell us the sizes (the fallback
  // path in listDatabases), not that the databases are empty. Failing open there
  // is the right way round: the limit exists to stop a runaway job, and blocking
  // every backup because a privilege is missing would be the worse failure.
  return { names: wanted, unknown, total, limit, withinLimit: total <= limit };
};

// A filesystem-safe, collision-proof archive name. The backup id is appended
// because two snapshots of one database within the same second are legitimate.
// A multi-database archive is named for the count — stringing the names together
// would blow past the filesystem's limit on a wide selection.
const archiveNameFor = (dbNames, backupId) => {
  const targets = Array.isArray(dbNames) ? dbNames : [dbNames];
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const label = targets.length === 1
    ? String(targets[0]).replace(/[^a-zA-Z0-9._-]/g, '_')
    : `${targets.length}-databases`;
  return `${label}_${stamp}_${String(backupId).slice(0, 8)}.zip`;
};

// Resolves a stored file_name to an absolute path in the CURRENT storage
// directory — where a new archive gets written. file_name is ours, but it
// round-trips through the database and a request parameter, so the basename is
// re-taken rather than trusted: nothing can escape the directory.
const resolveArchivePath = (fileName, dir = storageDir()) => {
  if (!fileName) return null;
  const base = path.resolve(dir);
  const resolved = path.resolve(base, path.basename(String(fileName)));
  return resolved.startsWith(base) ? resolved : null;
};

/**
 * Finds an archive that already exists, checking the previous default location
 * as well as the configured one.
 *
 * Pointing BACKUP_STORAGE_DIR at a new volume would otherwise strand every
 * archive taken before the change: the rows would still list, but downloading
 * one would report the file missing. Reads look in both places; writes only ever
 * go to the configured directory, so the old location drains as those backups
 * are deleted rather than being written to again.
 */
const locateArchive = (fileName) => {
  if (!fileName) return null;
  const candidates = [storageDir(), DEFAULT_STORAGE_DIR];
  for (const dir of new Set(candidates)) {
    const candidate = resolveArchivePath(fileName, dir);
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return null;
};

/**
 * A collection as one JSON array of Extended-JSON documents, produced lazily so
 * the archive pulls documents at the speed it can compress them.
 */
const collectionEntryStream = (db, name, onDocument) => {
  // Read from a secondary where the cluster has one. A dump is a full scan of
  // every collection, which would otherwise pull the entire database through the
  // primary's cache and evict the working set the live apps are relying on.
  // "Preferred" rather than "secondary" so a single-node deployment still works.
  const cursor = db.collection(name).find({}, { readPreference: 'secondaryPreferred' });
  async function* generate() {
    yield '[\n';
    let first = true;
    for await (const doc of cursor) {
      yield `${first ? '' : ',\n'}${EJSON.stringify(doc, { relaxed: false })}`;
      first = false;
      onDocument();
    }
    yield '\n]\n';
  }
  return Readable.from(generate());
};

/**
 * Appends one entry and waits for the archive to finish consuming it.
 *
 * Archiver would happily queue every collection at once, but then each entry's
 * document counter would still be zero when the manifest is written. Feeding one
 * at a time keeps the manifest honest and bounds how many open cursors the dump
 * holds against the cluster.
 */
/**
 * Runs `worker` over `items` a few at a time. Used only for metadata reads: they
 * are round-trip-bound rather than data-bound, so issuing them one at a time
 * makes a database of mostly-empty collections cost far more in latency than in
 * work. The limit keeps a wide database from opening hundreds of sockets at once.
 */
const mapWithLimit = async (items, limit, worker) => {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index]);
    }
  });
  await Promise.all(runners);
  return results;
};

const appendEntry = (archive, source, name) =>
  new Promise((resolve, reject) => {
    const onEntry = (entry) => {
      if (entry.name !== name) return;
      cleanup();
      resolve();
    };
    const onError = (err) => { cleanup(); reject(err); };
    const cleanup = () => {
      archive.removeListener('entry', onEntry);
      archive.removeListener('error', onError);
    };

    archive.on('entry', onEntry);
    archive.on('error', onError);
    archive.append(source, { name });
  });

/**
 * Writes the archive for every database in `dbNames` and returns what went into
 * it. Throws on any failure — the caller records that against the backup row.
 *
 * Databases are dumped one after another, not in parallel. Concurrency here
 * would not make the job meaningfully faster — the bottleneck is the cluster's
 * read throughput and a single zip stream that can only be written sequentially
 * anyway — but it would multiply the scan load landing on the cluster at any one
 * moment. Sequential keeps the footprint to one open cursor for the whole run.
 */
const createArchive = async (dbNames, filePath, { maxBytes = maxTotalBytes() } = {}) => {
  const client = getClient();
  const targets = Array.isArray(dbNames) ? dbNames : [dbNames];

  await ensureStorageDir();

  const output = fs.createWriteStream(filePath);
  // Level 6, not 9. On JSON text the extra levels buy a couple of percent of
  // ratio for roughly double the CPU time, which is a bad trade on a dump that
  // is already competing with live traffic for the same box.
  const archive = archiver('zip', { zlib: { level: 6 } });

  // The selection check that ran before this used the cluster's reported sizes,
  // which are an estimate: compressed on disk, measured before the dump started,
  // and unavailable at all on a cluster that won't answer listDatabases. This
  // counts the bytes actually being written and stops the job dead if they pass
  // the ceiling, so a wrong estimate costs a failed backup rather than a full
  // disk. It sits between the archive and the file so nothing lands unmeasured.
  let written = 0;
  const meter = new Transform({
    transform(chunk, _enc, done) {
      written += chunk.length;
      if (written > maxBytes) {
        done(new Error(
          `Backup aborted: the archive passed the ${formatBytes(maxBytes)} limit. ` +
          'Back these databases up in smaller batches.'
        ));
        return;
      }
      done(null, chunk);
    },
  });

  // Rejects the moment any stage of the pipeline gives up. The append loop below
  // waits on archiver's 'entry' event, which simply stops arriving once the
  // pipeline is broken — without something to race against, a failure part-way
  // through would hang the dump forever instead of failing it.
  const failed = new Promise((_, reject) => {
    output.on('error', reject);
    meter.on('error', reject);
    archive.on('error', reject);
    // ENOENT warnings are non-fatal in archiver; nothing here appends from disk,
    // so treat every warning as a genuine failure rather than shipping a
    // half-written archive that looks complete.
    archive.on('warning', reject);
  });
  // The race below handles this rejection, but only once it has started. Attach a
  // sink now so an error arriving first is never an unhandled rejection.
  failed.catch(() => {});

  // Resolves only once the bytes are on disk, so file_size below is the real size.
  const closed = new Promise((resolve) => output.on('close', resolve));

  archive.pipe(meter).pipe(output);

  const manifest = {
    format: 'saga-superadmin-backup',
    version: 2,
    db_names: targets,
    created_at: new Date().toISOString(),
    encoding: 'mongodb-extended-json-canonical',
    databases: [],
  };

  let documentCount = 0;
  let collectionCount = 0;
  const perDatabase = [];

  const writeEverything = async () => {
    for (const dbName of targets) {
      const db = client.db(dbName);
      const collections = (await db.listCollections({}, { nameOnly: false }).toArray())
        // Views hold no documents of their own (dumping one would duplicate its
        // source), and system.* is server-managed.
        .filter((c) => c.type !== 'view' && !c.name.startsWith('system.'))
        .sort((a, b) => a.name.localeCompare(b.name));

      const entry = { name: dbName, collections: [], document_count: 0 };

      // Documents alone would restore into a collection with no indexes and
      // default options — correct data, but a rebuilt database that performs
      // nothing like the one that was backed up. Recorded rather than applied:
      // the manifest describes the snapshot, it doesn't perform the restore.
      // Gathered up front and in parallel because these are pure metadata reads.
      const indexSpecs = new Map(
        await mapWithLimit(collections, 16, async ({ name }) => {
          try {
            return [name, await db.collection(name).indexes()];
          } catch {
            return [name, []];
          }
        })
      );

      for (const { name, options } of collections) {
        let count = 0;
        const stream = collectionEntryStream(db, name, () => { count += 1; });
        // Entries are namespaced by database, so one archive can hold several
        // without their collections colliding.
        await appendEntry(archive, stream, `${dbName}/${name}.json`);

        entry.collections.push({
          name,
          document_count: count,
          file: `${dbName}/${name}.json`,
          options: options || {},
          indexes: indexSpecs.get(name) || [],
        });
        entry.document_count += count;
        documentCount += count;
      }

      collectionCount += collections.length;
      manifest.databases.push(entry);
      perDatabase.push({
        name: dbName,
        collection_count: collections.length,
        document_count: entry.document_count,
      });
    }

    // Last, so its counts are the ones actually written rather than a forecast.
    manifest.document_count = documentCount;
    manifest.collection_count = collectionCount;
    await appendEntry(archive, Buffer.from(JSON.stringify(manifest, null, 2)), 'manifest.json');

    await archive.finalize();
    await closed;
  };

  try {
    await Promise.race([writeEverything(), failed]);
  } catch (err) {
    // Abort rather than leave a truncated zip that the listing would offer for
    // download; the partial file is removed by the caller's failure path.
    archive.abort();
    throw err;
  }

  const { size } = await fsp.stat(filePath);
  return {
    collection_count: collectionCount,
    document_count: documentCount,
    file_size: size,
    databases: perDatabase,
  };
};

// Best-effort: a missing file is the desired end state, so only real errors
// surface. Both locations are swept — deleting a backup taken before the storage
// directory moved must still remove its file, not just its row.
const removeArchive = async (fileName) => {
  if (!fileName) return;
  for (const dir of new Set([storageDir(), DEFAULT_STORAGE_DIR])) {
    const target = resolveArchivePath(fileName, dir);
    if (target) await fsp.rm(target, { force: true });
  }
};

module.exports = {
  DEFAULT_STORAGE_DIR,
  storageDir,
  verifyStorage,
  maxTotalBytes,
  listDatabases,
  validateSelection,
  archiveNameFor,
  resolveArchivePath,
  locateArchive,
  createArchive,
  removeArchive,
};

// Kept as a property so existing callers reading backupService.STORAGE_DIR still
// work, but evaluated on access rather than frozen at import — otherwise it would
// report the default even when BACKUP_STORAGE_DIR points somewhere else.
Object.defineProperty(module.exports, 'STORAGE_DIR', {
  enumerable: true,
  get: storageDir,
});
