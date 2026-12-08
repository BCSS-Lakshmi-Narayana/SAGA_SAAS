/**
 * Delete overly broad keywords that are leaking irrelevant content.
 *
 * The terms to delete are supplied by the operator — nothing client-specific
 * is hardcoded, because keywords are per-tenant.
 *
 * Run:
 *   node scripts/cleanup-broad-keywords.js "BJP Telangana" "#SomeHashtag"
 *   node scripts/cleanup-broad-keywords.js --file ./broad-keywords.json
 *   BROAD_KEYWORDS="term one,term two" node scripts/cleanup-broad-keywords.js
 *
 * --file accepts a JSON array of strings, or a newline-separated text file.
 * Add --dry-run to list what would be deleted without deleting it.
 */
require('dotenv').config();
const fs = require('fs');
const mongoose = require('mongoose');

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function readListFile(file) {
  const raw = fs.readFileSync(file, 'utf8');
  if (raw.trim().startsWith('[')) {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  }
  return raw.split(/\r?\n/);
}

function collectKeywords(argv) {
  const out = [];
  const fileIdx = argv.indexOf('--file');
  if (fileIdx !== -1 && argv[fileIdx + 1]) out.push(...readListFile(argv[fileIdx + 1]));
  if (process.env.BROAD_KEYWORDS) out.push(...process.env.BROAD_KEYWORDS.split(','));
  // Bare positional args, skipping flags and the --file value
  argv.forEach((a, i) => {
    if (a.startsWith('--')) return;
    if (i > 0 && argv[i - 1] === '--file') return;
    out.push(a);
  });
  return [...new Set(out.map((k) => String(k).trim()).filter(Boolean))];
}

async function run() {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes('--dry-run');
  const keywords = collectKeywords(argv);

  if (!keywords.length) {
    console.error(
      'No keywords given. Pass them as arguments, via --file <path>, or in BROAD_KEYWORDS.\n' +
      'Nothing was deleted.'
    );
    process.exit(1);
  }

  const mongoUri = process.env.MONGODB_URI;
  if (!mongoUri) {
    console.error('MONGODB_URI not set in environment.');
    process.exit(1);
  }
  await mongoose.connect(mongoUri);
  console.log('Connected to MongoDB');

  const Keyword = require('../src/models/Keyword');

  // Case-insensitive exact match for each supplied keyword
  const filter = {
    keyword: { $in: keywords.map((k) => new RegExp(`^${escapeRegex(k)}$`, 'i')) },
  };

  if (dryRun) {
    const matches = await Keyword.find(filter).select('keyword').lean();
    console.log(`\n[dry-run] ${matches.length} keyword(s) would be deleted:`);
    matches.forEach((k) => console.log('  -', k.keyword));
  } else {
    const result = await Keyword.deleteMany(filter);
    console.log(`Deleted ${result.deletedCount} of ${keywords.length} supplied keyword(s)`);
  }

  // Show remaining keywords
  const remaining = await Keyword.find({ is_active: true }).select('keyword').lean();
  console.log(`\nRemaining ${remaining.length} keywords:`);
  remaining.forEach((k) => console.log('  -', k.keyword));

  await mongoose.disconnect();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
