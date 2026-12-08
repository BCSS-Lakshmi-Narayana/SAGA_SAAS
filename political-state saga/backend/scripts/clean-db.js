#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * ╔══════════════════════════════════════════════════════════════════════════╗
 * ║  SAGA — ENTIRE CLUSTER WIPE                                              ║
 * ║                                                                          ║
 * ║  Drops every user database on the connected MongoDB cluster              ║
 * ║  (everything except the system DBs: admin, local, config), then          ║
 * ║  re-seeds platform defaults — the super-admin user, global settings,      ║
 * ║  and any operator-supplied seed keywords (see SEED_KEYWORDS_FILE).       ║
 * ║                                                                          ║
 * ║  USAGE:                                                                  ║
 * ║     CONFIRM=YES node scripts/clean-db.js                                 ║
 * ║     # or                                                                 ║
 * ║     CONFIRM=YES npm run db:clean                                         ║
 * ║                                                                          ║
 * ║  Refuses to run without CONFIRM=YES to prevent accidental wipes.         ║
 * ╚══════════════════════════════════════════════════════════════════════════╝
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const SYSTEM_DBS = new Set(['admin', 'local', 'config']);

const fmt = (n) => (n === 1 ? '1 collection' : `${n} collections`);

async function listDatabases(conn) {
  const admin = conn.connection.db.admin();
  const { databases = [] } = await admin.listDatabases();
  return databases.map((d) => d.name);
}

async function wipeDatabase(conn, dbName) {
  const db = conn.connection.useDb(dbName, { useCache: false });
  const collections = await db.db.listCollections().toArray();
  if (collections.length === 0) {
    console.log(`  ⏭  ${dbName} — empty, skipping`);
    return { dbName, dropped: 0 };
  }
  for (const c of collections) {
    try {
      await db.db.collection(c.name).drop();
    } catch (err) {
      if (err.codeName !== 'NamespaceNotFound') {
        console.warn(`    ! Could not drop ${dbName}.${c.name}: ${err.message}`);
      }
    }
  }
  // Drop the database entirely as well (removes empty db from the cluster)
  try {
    await db.db.dropDatabase();
  } catch (err) {
    console.warn(`    ! Could not drop database ${dbName}: ${err.message}`);
  }
  console.log(`  ✔  ${dbName} — wiped (${fmt(collections.length)})`);
  return { dbName, dropped: collections.length };
}

async function reseedDefaults(conn) {
  console.log('\nRe-seeding platform defaults…');

  // Bind models to the connection so they live in the configured app DB
  const User = require('../src/models/User');
  const Settings = require('../src/models/Settings');
  const Keyword = require('../src/models/Keyword');

  // ─── default admin user ──────────────────────────────────────────
  // Credentials come from the environment only — no credential literals in source.
  // With no DEFAULT_ADMIN_PASSWORD set we generate one and print it once.
  const email = (process.env.DEFAULT_ADMIN_EMAIL || 'admin@saga.local').trim().toLowerCase();
  const full_name = process.env.DEFAULT_ADMIN_NAME || 'SAGA Super Admin';
  const generated = !process.env.DEFAULT_ADMIN_PASSWORD;
  const password = process.env.DEFAULT_ADMIN_PASSWORD || crypto.randomBytes(18).toString('base64url');
  const salt = await bcrypt.genSalt(10);
  const hashed = await bcrypt.hash(password, salt);
  await User.create({ email, password: hashed, full_name, role: 'superadmin', is_active: true });
  console.log(`  ✔  Default admin created: ${email}`);
  if (generated) {
    console.warn(`  !  GENERATED password for ${email}: ${password}`);
    console.warn('     Save it now — it is not stored anywhere and will not be shown again.');
  }

  // ─── global settings ─────────────────────────────────────────────
  await Settings.create({
    id: 'global_settings',
    high_risk_threshold: 70,
    medium_risk_threshold: 40,
    risk_threshold_high: 70,
    risk_threshold_medium: 40,
    monitoring_interval_minutes: 5,
    enable_email_alerts: true,
  });
  console.log('  ✔  Default global settings created');

  // ─── optional seed keywords ──────────────────────────────────────
  // Keywords are tenant-scoped and normally created during tenant onboarding
  // (Super Admin → Keywords), so nothing client-specific is hardcoded here.
  // To seed a baseline set on a fresh cluster, point SEED_KEYWORDS_FILE at a
  // JSON array, or drop one at scripts/seed-keywords.json:
  //   [{ "keyword": "…", "category": "other", "language": "en", "weight": 100 }]
  const seedFile = (process.env.SEED_KEYWORDS_FILE || '').trim()
    || path.join(__dirname, 'seed-keywords.json');
  if (fs.existsSync(seedFile)) {
    let seedKeywords = [];
    try {
      const parsed = JSON.parse(fs.readFileSync(seedFile, 'utf8'));
      seedKeywords = Array.isArray(parsed) ? parsed : (parsed.keywords || []);
    } catch (err) {
      console.warn(`  !  Could not parse ${seedFile}: ${err.message} — skipping keyword seed`);
    }
    if (seedKeywords.length) {
      await Keyword.insertMany(seedKeywords);
      console.log(`  ✔  Seeded ${seedKeywords.length} keyword(s) from ${path.basename(seedFile)}`);
    } else {
      console.log(`  ⏭  ${path.basename(seedFile)} held no keywords — none seeded`);
    }
  } else {
    console.log('  ⏭  No seed keyword file — keywords are created per tenant at onboarding');
  }
}

async function main() {
  if ((process.env.CONFIRM || '').toUpperCase() !== 'YES') {
    console.error(
      '✖ Refusing to run without CONFIRM=YES. This script wipes the ENTIRE Mongo cluster.\n' +
      '  Re-run as:  CONFIRM=YES npm run db:clean'
    );
    process.exit(2);
  }

  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('✖ MONGODB_URI not set in environment.');
    process.exit(1);
  }

  console.log('\n╔══════════════════════════════════════════════════════════════╗');
  console.log('║  SAGA · CLUSTER WIPE                                         ║');
  console.log('╚══════════════════════════════════════════════════════════════╝\n');
  console.log('Connecting to MongoDB cluster…');

  const conn = await mongoose.connect(uri);
  console.log('Connected.\n');

  const dbs = await listDatabases(conn);
  console.log(`Databases on cluster: ${dbs.join(', ')}\n`);

  const targets = dbs.filter((d) => !SYSTEM_DBS.has(d));
  if (targets.length === 0) {
    console.log('Nothing to wipe — cluster has no user databases.');
  } else {
    console.log(`Wiping ${targets.length} database(s)…`);
    for (const dbName of targets) {
      await wipeDatabase(conn, dbName);
    }
  }

  // After wipe, mongoose's default connection is bound to whichever DB the URI
  // implies. If DB_NAME is set we use that; otherwise we fall back to "blura_hub"
  // which is the historical app DB. Reseed inside the configured app DB.
  const appDb = (process.env.DB_NAME && process.env.DB_NAME.trim()) || 'blura_hub';
  await conn.disconnect();

  console.log(`\nReconnecting to app DB "${appDb}" for re-seeding…`);
  await mongoose.connect(uri, { dbName: appDb });
  await reseedDefaults(mongoose);

  await mongoose.disconnect();

  console.log('\n✔ Cluster wiped and platform defaults seeded.');
  console.log('  Next backend boot will additionally seed velocity alert thresholds,');
  console.log('  recurring master-calendar events, and any other on-boot defaults.\n');
}

main().catch((err) => {
  console.error('\n✖ Wipe failed:', err);
  process.exit(1);
});
