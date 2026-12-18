/**
 * Load a tenant's monitored keywords and profiles from JSON files, through the
 * same endpoints Super Admin's "Add" buttons call. So every row gets what a manual
 * add gets: identity resolution, the linked POI, the first scan, language
 * validation, ownership and the audit entry.
 *
 * Needs the state backend running (PORT, default 8002) and SUPER_ADMIN_SERVICE_KEY in .env.
 *
 *   node src/scripts/seed-tenant-watchlist.js --tenant jsp \
 *     --keywords rosters/andhra-pradesh-jsp.keywords.min.json \
 *     --sources  rosters/andhra-pradesh-jsp.sources.min.json  [--dry-run]
 *
 * Keywords file: { groups: { <name>: ["term", ...] } }.
 * Sources file:  [{ platform, identifier, display_name, category, priority, evidence, ... }].
 *
 * Anything already present is reported and left alone. Each new profile triggers
 * one scan, which is a paid fetch, so run --dry-run first.
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const connectDB = require('../config/db');
const Tenant = require('../models/Tenant');

const argv = process.argv.slice(2);
const arg = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const SLUG = arg('--tenant');
const KW_FILE = arg('--keywords');
const SRC_FILE = arg('--sources');
const DRY = argv.includes('--dry-run');
const BASE = `http://localhost:${process.env.PORT || 8002}/api/super-admin`;
const readJson = (p) => JSON.parse(fs.readFileSync(path.resolve(p), 'utf8'));

const languageOf = (kw) => {
  if (kw.startsWith('#')) return 'all';
  if (/[ఀ-౿]/.test(kw)) return 'te';
  return /[ऀ-ॿ]/.test(kw) ? 'hi' : 'en';
};

const post = async (url, body) => {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'x-service-key': process.env.SUPER_ADMIN_SERVICE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, message: data.message };
};

// "Y S Jagan Mohan Reddy (YSRCP president)" -> "Y S Jagan Mohan Reddy"
const realNameOf = (s) => String(s.display_name || s.identifier).replace(/\s*\(.*\)\s*$/, '').trim();

const keywordBody = (kw) => ({
  keyword: kw, kind: kw.startsWith('#') ? 'hashtag' : 'keyword', category: 'other',
  language: languageOf(kw), is_party_wide: true, weight: 75,
});

const sourceBody = (s) => ({
  platform: String(s.platform).toLowerCase(),
  identifier: s.identifier,
  display_name: s.display_name,
  category: s.category || 'unknown',
  priority: ['high', 'medium', 'low'].includes(s.priority) ? s.priority : 'medium',
  follower_count: String(s.follower_count || s.followers || ''),
  is_active: s.monitor !== false,
  is_party_wide: true,
  poiData: {
    realName: realNameOf(s),
    aliasNames: [],
    briefSummary: [s.side && `Side: ${s.side}`, s.group && `Group: ${s.group}`, s.evidence]
      .filter(Boolean).join('. '),
  },
});

const run = async (label, items, url, toBody, name) => {
  let added = 0; const notAdded = [];
  for (const item of items) {
    const body = toBody(item);
    if (DRY) { console.log(`  would add ${name(body)}`); added += 1; continue; }
    const r = await post(url, body);
    if (r.ok) { added += 1; console.log(`  added ${name(body)}`); } else notAdded.push(`${name(body)}: ${r.status} ${r.message || ''}`);
  }
  console.log(`${label}: file ${items.length} | ${DRY ? 'would add' : 'added'} ${added} | not added ${notAdded.length}`);
  notAdded.forEach((x) => console.log(`  not added: ${x}`));
};

(async () => {
  if (!SLUG || (!KW_FILE && !SRC_FILE)) {
    console.error('usage: --tenant <slug> [--keywords <file>] [--sources <file>] [--dry-run]');
    process.exit(1);
  }
  if (!process.env.SUPER_ADMIN_SERVICE_KEY) throw new Error('SUPER_ADMIN_SERVICE_KEY is not set');
  await connectDB();
  const tenant = await Tenant.findOne({ $or: [{ slug: SLUG }, { id: SLUG }] }).lean();
  await mongoose.disconnect();
  if (!tenant) throw new Error(`no tenant "${SLUG}"`);
  console.log(`tenant ${tenant.slug} (${tenant.id}) via ${BASE}${DRY ? '  DRY RUN, nothing written' : ''}`);
  const t = `${BASE}/tenants/${tenant.id}`;

  if (KW_FILE) {
    const terms = [...new Set(Object.values(readJson(KW_FILE).groups || {}).flat().map((k) => String(k).trim()).filter(Boolean))];
    await run('keywords', terms, `${t}/keywords`, keywordBody, (b) => `${b.keyword} [${b.language}]`);
  }
  if (SRC_FILE) {
    await run('profiles', readJson(SRC_FILE), `${t}/profiles`, sourceBody, (b) => `${b.platform} ${b.identifier}`);
  }
})().catch(async (e) => {
  console.error('failed:', e.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
