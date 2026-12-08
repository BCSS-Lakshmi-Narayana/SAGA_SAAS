#!/usr/bin/env node
/**
 * CI guard for the rules that cannot be enforced by a type system.
 *
 *   node src/scripts/check-stance-writers.js
 *
 * Exits non-zero on a violation, so it can sit in CI next to the lint step.
 *
 * WHY A GREP AND NOT A TEST
 * ─────────────────────────
 * Each rule below protects against a mistake that produces NO error, NO log line and NO
 * failing test — a plausible-looking wrong number. A test can only catch code it calls; a
 * grep catches code nobody thought to call.
 *
 * RULE A — only mirror.js writes Content.political stance fields (tracker D2, risk R23).
 *          Two copies of one verdict can drift, and then a tenant's "supportive %" depends
 *          on which screen you open.
 *
 * RULE B — nothing reads Keyword kind:'handle' (tracker D11, risk R25). Handles live in
 *          Source. A ported query filtering on kind:'handle' silently matches zero rows,
 *          so monitoring just stops.
 *
 * RULE C — no module-scope roster import. This is the single line that made the Karnataka
 *          clone un-tenantable; re-adding it would reintroduce one global roster.
 *
 * RULE D — nothing re-derives a supportive/opposing label outside labels.js (RULE 1).
 */

const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');
const violations = [];

/** Files allowed to break a given rule, relative to src/. */
const ALLOWED = {
  A: ['services/stance/mirror.js', 'scripts/check-stance-writers.js', 'scripts/backfill-content-political.js'],
  B: ['scripts/check-stance-writers.js'],
  C: ['scripts/check-stance-writers.js'],
  D: ['services/stance/labels.js', 'scripts/check-stance-writers.js'],
};

const RULES = [
  {
    id: 'A',
    // A write to political.stance / .beneficiary / .client_sentiment / .relevance_score,
    // in either dotted-$set or object-literal form.
    pattern: /['"`]political\.(stance|beneficiary|client_sentiment|relevance_score)['"`]\s*:|political\s*:\s*\{[^}]*\b(stance|beneficiary|client_sentiment)\s*:/,
    /**
     * `political.stance: 1` is also how you declare an INDEX, a sort, a projection and a
     * schema path — none of which write anything. Without this the rule fires on
     * models/Content.js's own covering index, which is the thing the mirror EXISTS to keep
     * working. Deciding "is this a write?" by regex alone is not possible, so the read and
     * metadata contexts are named explicitly instead.
     */
    skipIf: /\.index\(|createIndex|\.sort\(|\.select\(|\.distinct\(|\$project|\$group|\$exists|\$match|new mongoose\.Schema/,
    message: 'writes Content.political stance fields directly — route it through services/stance/mirror.js writeVerdict()',
  },
  {
    id: 'B',
    pattern: /kind\s*:\s*['"`]handle['"`]/,
    message: "reads Keyword kind:'handle', which no longer exists (tracker D11) — monitored handles live in the Source model",
  },
  {
    id: 'C',
    pattern: /require\(['"`][^'"`]*(politicalEntities|politicalData)['"`]\)/,
    message: 'imports a roster at module scope — get it per tenant from services/stance/tenantEngineContext.getEngine()',
  },
  {
    id: 'D',
    pattern: /['"`]supportive['"`]\s*:|=\s*['"`]supportive['"`]|\?\s*['"`]supportive['"`]/,
    message: "re-derives a 'supportive' label — import it from services/stance/labels.js so every screen agrees",
  },
];

const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      walk(full);
      continue;
    }
    if (!entry.name.endsWith('.js')) continue;

    const rel = path.relative(SRC, full).split(path.sep).join('/');
    const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);

    for (const rule of RULES) {
      if ((ALLOWED[rule.id] || []).includes(rel)) continue;
      lines.forEach((line, i) => {
        // Skip comments — the rules are explained in prose all over this codebase.
        const code = line.replace(/\/\/.*$/, '').replace(/^\s*\*.*$/, '');
        if (rule.skipIf && rule.skipIf.test(code)) return;
        if (rule.pattern.test(code)) {
          violations.push({ rule: rule.id, file: rel, line: i + 1, text: line.trim().slice(0, 110), message: rule.message });
        }
      });
    }
  }
};

walk(SRC);

if (!violations.length) {
  console.log('✓ stance writer/reader rules hold across src/');
  process.exit(0);
}

console.error(`\n✗ ${violations.length} violation(s):\n`);
for (const v of violations) {
  console.error(`  [RULE ${v.rule}] src/${v.file}:${v.line}`);
  console.error(`      ${v.text}`);
  console.error(`      → ${v.message}\n`);
}
process.exit(1);
