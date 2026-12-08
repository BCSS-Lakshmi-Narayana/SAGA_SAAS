/**
 * Delete grievances that do NOT contain any of the operator-supplied relevant
 * terms. Use it to clear garbage accumulated before a keyword filter was fixed.
 *
 * The term list is supplied by the operator — nothing client-specific is
 * hardcoded, because relevance terms are per-tenant.
 *
 * Run:
 *   node scripts/cleanup-garbage-grievances.js --dry-run "term one" "term two"
 *   node scripts/cleanup-garbage-grievances.js --file ./relevant-terms.json
 *   RELEVANT_TERMS="term one,term two" node scripts/cleanup-garbage-grievances.js
 *
 * --file accepts a JSON array of strings, or a newline-separated text file.
 * WARNING: This DELETES documents. Review the --dry-run output first.
 */
require('dotenv').config();
const fs = require('fs');
const mongoose = require('mongoose');

function readListFile(file) {
  const raw = fs.readFileSync(file, 'utf8');
  if (raw.trim().startsWith('[')) {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  }
  return raw.split(/\r?\n/);
}

// A grievance is considered "relevant" if its text contains ANY of these terms.
// Everything else is garbage and will be deleted.
function collectTerms(argv) {
  const out = [];
  const fileIdx = argv.indexOf('--file');
  if (fileIdx !== -1 && argv[fileIdx + 1]) out.push(...readListFile(argv[fileIdx + 1]));
  if (process.env.RELEVANT_TERMS) out.push(...process.env.RELEVANT_TERMS.split(','));
  argv.forEach((a, i) => {
    if (a.startsWith('--')) return;
    if (i > 0 && argv[i - 1] === '--file') return;
    out.push(a);
  });
  return [...new Set(out.map((t) => String(t).trim()).filter(Boolean))];
}

const ARGV = process.argv.slice(2);
const RELEVANT_TERMS = collectTerms(ARGV);

const DRY_RUN = ARGV.includes('--dry-run');

async function run() {
  if (!RELEVANT_TERMS.length) {
    console.error(
      'No relevant terms given. Pass them as arguments, via --file <path>, or in\n' +
      'RELEVANT_TERMS. Without them every grievance would count as garbage, so\n' +
      'nothing was deleted.'
    );
    process.exit(1);
  }
  console.log(`Matching against ${RELEVANT_TERMS.length} relevant term(s)`);

  const mongoUri = process.env.MONGODB_URI;
  if (!mongoUri) {
    console.error('MONGODB_URI not set in environment.');
    process.exit(1);
  }
  await mongoose.connect(mongoUri);
  console.log('Connected to MongoDB');

  const Grievance = require('../src/models/Grievance');

  const allGrievances = await Grievance.find({}).select('_id content.text tweet_id platform tagged_account').lean();
  console.log(`Total grievances in DB: ${allGrievances.length}`);

  const toDelete = [];

  for (const g of allGrievances) {
    const text = String(g.content?.text || g.content?.full_text || '').toLowerCase().normalize('NFKC');
    const isRelevant = RELEVANT_TERMS.some(term => text.includes(term.toLowerCase().normalize('NFKC')));

    if (!isRelevant) {
      toDelete.push({
        _id: g._id,
        tweet_id: g.tweet_id,
        text: String(g.content?.text || '').substring(0, 100),
        platform: g.platform,
        tagged_account: g.tagged_account
      });
    }
  }

  console.log(`\nGarbage grievances to DELETE: ${toDelete.length}`);

  if (toDelete.length > 0) {
    console.log('\nFirst 10 examples of what will be deleted:');
    toDelete.slice(0, 10).forEach(g => {
      console.log(`  [${g.platform}] ${g.text}... (tagged: ${g.tagged_account})`);
    });
  }

  if (DRY_RUN) {
    console.log('\nDRY RUN — no deletions performed. Remove --dry-run to actually delete.');
    await mongoose.disconnect();
    return;
  }

  if (toDelete.length === 0) {
    console.log('Nothing to delete.');
    await mongoose.disconnect();
    return;
  }

  const idsToDelete = toDelete.map(g => g._id);
  const result = await Grievance.deleteMany({ _id: { $in: idsToDelete } });
  console.log(`\nDeleted ${result.deletedCount} garbage grievances`);

  await mongoose.disconnect();
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
