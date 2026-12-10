/**
 * rosterImport.js — turn a roster FILE into PoliticalEntity rows.
 *
 * Onboarding step 4 has three entry paths (tracker D9) and they all land here:
 *
 *   • per-state template   (JSON)        — review-and-correct
 *   • CSV / Excel export   (CSV)         — a party desk's own spreadsheet
 *   • manual CRUD          (Super Admin) — corrections and by-elections
 *
 * All three produce the SAME normalized rows and all three are checked by the SAME gate
 * (rosterValidator). A template cannot install something the CSV path would have rejected,
 * which is the only way three entry paths stay trustworthy.
 *
 * PURE. Parsing and normalisation here, no database. The writer lives in
 * scripts/seed-tenant-roster.js, which calls `prepare()` and then persists what it returns.
 *
 * ═══ THE WARNING THIS FILE EXISTS TO ENFORCE ═════════════════════════════════════════
 * The clone's roster header says: "⚠ ALIGNMENT IS STATE-SPECIFIC. Never copy an alignment
 * table between deployments." BJP is the ally in one state and the opposition in the next.
 *
 * So `alignment` is NEVER inferred from a party name, a well-known fact, or another tenant.
 * It comes from exactly one place: the tenant's own `ally_party_codes` /
 * `opposition_party_codes`, or an explicit `alignment` on the row. A party the tenant has
 * not classified produces an ERROR, not a guess.
 * ════════════════════════════════════════════════════════════════════════════════════
 */

const { PRIORITY } = require('../../config/rosterPriority');

/** Column aliases, so a party desk's own spreadsheet headers usually just work. */
const COLUMN_ALIASES = {
  key: ['key', 'id', 'slug', 'entity_key'],
  canonical: ['canonical', 'name', 'full_name', 'leader', 'leader_name', 'entity'],
  type: ['type', 'entity_type'],
  alignment: ['alignment', 'camp', 'side'],
  priority: ['priority', 'rank'],
  party: ['party', 'party_code'],
  alliance: ['alliance', 'bloc'],
  role: ['role', 'designation', 'position'],
  constituency: ['constituency', 'ac', 'seat', 'assembly_constituency'],
  district: ['district'],
  scope: ['scope', 'level'],
  aliases: ['aliases', 'alias', 'other_names', 'nicknames'],
  handles: ['handles', 'handle', 'twitter', 'x', 'x_handle'],
  is_primary_target: ['is_primary_target', 'primary_target', 'primary'],
  is_secondary_target: ['is_secondary_target', 'secondary_target', 'secondary'],
  derived: ['derived'],
  // Per-seat profile fields (T3.1). Aliased like the rest so a party desk's own
  // spreadsheet usually imports without being rewritten first.
  contact_email: ['contact_email', 'email', 'mail'],
  contact_phone: ['contact_phone', 'phone', 'mobile', 'contact'],
  notes: ['notes', 'note', 'remarks'],
  priority_categories: ['priority_categories', 'priority_category', 'categories'],
  escalation_to: ['escalation_to', 'escalation', 'escalate_to'],
};

/**
 * Role text -> a priority rung, so a spreadsheet need not carry numbers.
 *
 * ORDER IS LOAD-BEARING: FIRST MATCH WINS, SO NARROWER PATTERNS COME FIRST.
 * "Deputy Chief Minister" contains "Chief Minister", and "Minister for Roads" contains
 * "Minister". With the broad patterns first, every Deputy CM was ranked as the CM - and
 * priority is what decides which entity a post naming several people is scored on, so that
 * silently re-points verdicts at the wrong person. Pinned by a test asserting the whole
 * ladder is strictly ordered.
 */
const ROLE_PRIORITY = [
  // narrowest first
  [/\bdeputy\s*chief\s*minister\b|\bdy\.?\s*cm\b|\bdeputy\s*cm\b/i, PRIORITY.DEPUTY_CHIEF_MINISTER],
  [/\bchief\s*minister\b|^\s*cm\s*$/i, PRIORITY.CHIEF_MINISTER],
  [/\bparty\s*(chief|president)\b|\bnational\s*president\b/i, PRIORITY.PARTY_CHIEF],
  [/\bstate\s*president\b/i, PRIORITY.STATE_PRESIDENT],
  [/\bleader of (the )?opposition\b|\blop\b/i, PRIORITY.OPPOSITION_LEADER],
  [/\b(cabinet\s*)?minister\b/i, PRIORITY.CABINET_MINISTER],
  [/\bmp\b|\bmember of parliament\b/i, PRIORITY.MP],
  [/\bmla\b|\bmember of legislative\b/i, PRIORITY.MLA],
];

/**
 * The roles a UI may offer, with the rung each one lands on.
 *
 * These are LABELS FOR THE REGEXES ABOVE, kept in the same file so the two cannot drift —
 * a dropdown offering a label the matcher does not recognise would silently store the
 * default rung (OTHER) and quietly re-point which entity a post is scored on. A test
 * asserts every label here resolves, through normalizeRow, to the priority it claims.
 *
 * Not exhaustive: `role` stays free text, because a CSV carries whatever the client's
 * spreadsheet says and an unlisted role is a legitimate OTHER.
 */
const ROLE_OPTIONS = [
  { label: 'Chief Minister', priority: PRIORITY.CHIEF_MINISTER },
  { label: 'Deputy Chief Minister', priority: PRIORITY.DEPUTY_CHIEF_MINISTER },
  { label: 'Party President', priority: PRIORITY.PARTY_CHIEF },
  { label: 'National President', priority: PRIORITY.PARTY_CHIEF },
  { label: 'Cabinet Minister', priority: PRIORITY.CABINET_MINISTER },
  { label: 'Union Minister', priority: PRIORITY.CABINET_MINISTER },
  { label: 'State President', priority: PRIORITY.STATE_PRESIDENT },
  { label: 'Leader of the Opposition', priority: PRIORITY.OPPOSITION_LEADER },
  { label: 'Member of Parliament', priority: PRIORITY.MP },
  { label: 'MLA', priority: PRIORITY.MLA },
];

const slugify = (v) => String(v || '')
  .toLowerCase().trim()
  .replace(/[.'"]/g, '')
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/^-+|-+$/g, '')
  .slice(0, 60);

/** Split a multi-value cell. `|` first because a name can legitimately contain a comma. */
const splitList = (v) => {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  const raw = String(v || '').trim();
  if (!raw) return [];
  const sep = raw.includes('|') ? '|' : (raw.includes(';') ? ';' : ',');
  return raw.split(sep).map((x) => x.trim()).filter(Boolean);
};

/**
 * A minimal RFC-4180 CSV reader: quoted fields, embedded commas, embedded newlines and
 * doubled quotes. Written out rather than taken as a dependency because a roster CSV is
 * hand-made and WILL contain a quoted "Lastname, Firstname" and native script, and a naive
 * `split(',')` turns those into silently wrong rows.
 */
const parseCsv = (text) => {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const src = String(text || '').replace(/^﻿/, ''); // strip a BOM from Excel

  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 1; } else { quoted = false; }
      } else field += c;
      continue;
    }
    if (c === '"') { quoted = true; continue; }
    if (c === ',') { row.push(field); field = ''; continue; }
    if (c === '\r') continue;
    if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue; }
    field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }

  const nonEmpty = rows.filter((r) => r.some((c) => String(c).trim() !== ''));
  if (!nonEmpty.length) return [];

  const header = nonEmpty[0].map((h) => String(h || '').trim().toLowerCase().replace(/\s+/g, '_'));
  return nonEmpty.slice(1).map((r) => {
    const obj = {};
    header.forEach((h, idx) => { obj[h] = r[idx] === undefined ? '' : r[idx]; });
    return obj;
  });
};

/** Read a value from a row under any of its accepted column names. */
const pick = (row, field) => {
  for (const name of COLUMN_ALIASES[field] || [field]) {
    if (row[name] !== undefined && String(row[name]).trim() !== '') return row[name];
  }
  return undefined;
};

const asBool = (v) => {
  if (typeof v === 'boolean') return v;
  return /^(1|true|yes|y|primary|secondary)$/i.test(String(v || '').trim());
};

/** Parse a handles cell: "@a|@b" or [{platform,handle,status,evidence}] or "x:@a". */
const parseHandles = (v) => {
  if (Array.isArray(v) && v.length && typeof v[0] === 'object') {
    return v.map((h) => ({
      platform: String(h.platform || 'x').toLowerCase(),
      handle: String(h.handle || '').trim(),
      // Unverified unless evidence was supplied. "Empty is better than guessed - a wrong
      // handle silently mis-attributes every post from it."
      status: h.status || (String(h.evidence || '').trim() ? 'verified' : 'unverified'),
      evidence: String(h.evidence || ''),
    })).filter((h) => h.handle);
  }
  return splitList(v).map((item) => {
    const m = /^([a-z]+)\s*:\s*(.+)$/i.exec(item);
    const platform = m ? m[1].toLowerCase() : 'x';
    const handle = (m ? m[2] : item).trim();
    return { platform, handle, status: 'unverified', evidence: '' };
  }).filter((h) => h.handle);
};

/**
 * Normalise one source row into a PoliticalEntity.
 *
 * @returns {{row:object|null, errors:Array<string>, warnings:Array<string>}}
 */
const normalizeRow = (raw, { tenantId, config, source, index }) => {
  const errors = [];
  const warnings = [];
  const at = `row ${index + 1}`;

  const canonical = String(pick(raw, 'canonical') || '').trim();
  if (!canonical) {
    errors.push(`${at}: no name — every entity needs a canonical name`);
    return { row: null, errors, warnings };
  }

  const key = slugify(pick(raw, 'key') || canonical);
  if (!key) {
    errors.push(`${at} ("${canonical}"): the name produces no usable key — give an explicit \`key\``);
    return { row: null, errors, warnings };
  }

  const type = String(pick(raw, 'type') || 'person').toLowerCase().trim();
  if (!['person', 'party', 'institution', 'scheme'].includes(type)) {
    errors.push(`${at} ("${canonical}"): type "${type}" is not one of person|party|institution|scheme`);
  }

  const party = pick(raw, 'party') ? String(pick(raw, 'party')).toLowerCase().trim() : null;
  const alliance = pick(raw, 'alliance') ? String(pick(raw, 'alliance')).trim() : null;

  /* ─── ALIGNMENT: explicit, or from THIS tenant's camp lists. Never guessed. ───────── */
  const allyCodes = new Set((config.ally_party_codes || []).map((c) => String(c).toUpperCase().trim()));
  const oppCodes = new Set((config.opposition_party_codes || []).map((c) => String(c).toUpperCase().trim()));
  let alignment = pick(raw, 'alignment') ? String(pick(raw, 'alignment')).toLowerCase().trim() : null;

  if (alignment && !['ally', 'opposition', 'neutral'].includes(alignment)) {
    errors.push(`${at} ("${canonical}"): alignment "${alignment}" is not ally|opposition|neutral`);
    alignment = null;
  }

  if (!alignment) {
    if (type === 'institution') {
      // The police, the EC, a High Court, a Governor. Attacking them is neither pro nor
      // anti, for ANY tenant, which is the one alignment that does not vary.
      alignment = 'neutral';
      warnings.push(`${at} ("${canonical}"): institution with no alignment given — defaulted to neutral`);
    } else {
      const code = String(party || '').toUpperCase();
      if (allyCodes.has(code)) alignment = 'ally';
      else if (oppCodes.has(code)) alignment = 'opposition';
      else if ((code === 'IND' || code === 'INDEPENDENT') && config.independent_ally_regex) {
        let rx = null;
        try { rx = new RegExp(config.independent_ally_regex, 'i'); } catch (e) { rx = null; }
        if (rx && alliance) {
          alignment = rx.test(alliance) ? 'ally' : 'opposition';
        }
      }
    }
  }

  if (!alignment) {
    const hint = party
      ? `add "${String(party).toUpperCase()}" to this tenant's ally_party_codes or opposition_party_codes`
      : 'give the row a `party`, an explicit `alignment`, or `type=institution` if it is the '
        + 'police / Election Commission / a court (those are neutral for every tenant)';
    errors.push(`${at} ("${canonical}"): cannot determine a camp. party="${party || 'none'}" is in neither `
      + `ally_party_codes [${[...allyCodes].join(',') || 'UNSET'}] nor opposition_party_codes `
      + `[${[...oppCodes].join(',') || 'UNSET'}]. Fix: ${hint}. `
      + 'A camp is NEVER inferred from a party name here — BJP is the ally in one state and the '
      + 'opposition in the next, so a guess would invert every verdict about this entity.');
  }

  /* ─── priority: explicit number, else from the role text, else a type default ─────── */
  let priority = Number(pick(raw, 'priority'));
  if (!Number.isFinite(priority)) {
    const role = String(pick(raw, 'role') || '');
    const hit = ROLE_PRIORITY.find(([rx]) => rx.test(role));
    if (hit) priority = hit[1];
    else if (type === 'party') priority = PRIORITY.PARTY;
    else if (type === 'institution') priority = PRIORITY.INSTITUTION;
    else if (type === 'scheme') priority = PRIORITY.SCHEME;
    else priority = PRIORITY.OTHER;
  }

  const aliases = [...new Set(splitList(pick(raw, 'aliases')))];
  const derived = asBool(pick(raw, 'derived'));

  if (!aliases.length && type === 'person' && !derived) {
    warnings.push(`${at} ("${canonical}"): no aliases. Only the exact name will match — `
      + 'nicknames, initials and native script will be invisible.');
  }

  return {
    row: {
      tenant_id: tenantId,
      key,
      canonical,
      type,
      alignment,
      priority,
      scope: String(pick(raw, 'scope') || 'state').toLowerCase(),
      party,
      alliance,
      role: pick(raw, 'role') ? String(pick(raw, 'role')).trim() : null,
      constituency: pick(raw, 'constituency') ? String(pick(raw, 'constituency')).trim() : null,
      district: pick(raw, 'district') ? String(pick(raw, 'district')).trim() : null,
      aliases,
      handles: parseHandles(pick(raw, 'handles')),
      is_primary_target: asBool(pick(raw, 'is_primary_target')),
      is_secondary_target: asBool(pick(raw, 'is_secondary_target')),
      derived,
      source,
      active: true,
      // Per-seat profile (T3.1). Carried through here so an edit in the roster UI
      // actually persists — the write path normalises before saving, so a field
      // this function drops is a field the form appears to save and does not.
      contact_email: pick(raw, 'contact_email') ? String(pick(raw, 'contact_email')).trim().toLowerCase() : null,
      contact_phone: pick(raw, 'contact_phone') ? String(pick(raw, 'contact_phone')).trim() : null,
      notes: pick(raw, 'notes') ? String(pick(raw, 'notes')).trim() : '',
      priority_categories: splitList(pick(raw, 'priority_categories')),
      escalation_to: splitList(pick(raw, 'escalation_to')),
    },
    errors,
    warnings,
  };
};

/**
 * Parse + normalise a whole file.
 *
 * @param {object} args
 * @param {string} args.text      file contents
 * @param {string} args.format    'csv' | 'json'
 * @param {string} args.tenantId
 * @param {object} args.config    Tenant.political_config
 * @returns {{rows:Array, rejected:Array, errors:Array, warnings:Array, config:object|null}}
 *          `rows` are safe to write; `rejected` carry their own errors and must not be.
 *          `config` is any `political_config` patch the file carried (a template may ship
 *          the camp lists alongside the roster); null when the file is roster-only.
 */
const prepare = ({ text, format, tenantId, config = {} }) => {
  if (!tenantId) throw new Error('[rosterImport] prepare requires a tenantId');

  let records = [];
  let configPatch = null;
  let effectiveConfig = config;

  if (format === 'json') {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      return { rows: [], rejected: [], errors: [`the file is not valid JSON: ${err.message}`], warnings: [], config: null };
    }
    if (Array.isArray(parsed)) {
      records = parsed;
    } else {
      records = parsed.entities || parsed.roster || [];
      if (parsed.political_config) {
        configPatch = parsed.political_config;
        // The template's camp lists must be in force while its own rows are normalised, or
        // every row fails "cannot determine a camp" on a fresh tenant.
        effectiveConfig = { ...config, ...configPatch };
      }
    }
  } else if (format === 'csv') {
    records = parseCsv(text);
  } else {
    return { rows: [], rejected: [], errors: [`unsupported format "${format}" — use .json or .csv`], warnings: [], config: null };
  }

  if (!Array.isArray(records) || !records.length) {
    return { rows: [], rejected: [], errors: ['the file contains no entity rows'], warnings: [], config: configPatch };
  }

  const rows = [];
  const rejected = [];
  const errors = [];
  const warnings = [];

  records.forEach((raw, index) => {
    const r = normalizeRow(raw, { tenantId, config: effectiveConfig, source: format === 'csv' ? 'csv_import' : 'template', index });
    errors.push(...r.errors);
    warnings.push(...r.warnings);
    /**
     * `rows` carries only rows that are safe to WRITE. A row whose camp could not be
     * determined is kept separately rather than mixed in: an entity with alignment null
     * fails the schema's `required`, and if it somehow got through it would never score —
     * a leader silently absent from every rollup. Callers show `rejected` for review.
     */
    if (!r.row) return;
    if (r.errors.length) rejected.push({ index, row: r.row, errors: r.errors });
    else rows.push(r.row);
  });

  // Duplicate keys inside ONE file are a file problem, caught before any write.
  const seen = new Map();
  for (const r of rows) {
    if (seen.has(r.key)) {
      errors.push(`duplicate key "${r.key}" in the file: "${seen.get(r.key)}" and "${r.canonical}". `
        + 'Give one of them an explicit, different `key`.');
    } else seen.set(r.key, r.canonical);
  }

  return { rows, rejected, errors, warnings, config: configPatch };
};

module.exports = { prepare, normalizeRow, parseCsv, slugify, splitList, parseHandles, COLUMN_ALIASES, ROLE_PRIORITY, ROLE_OPTIONS };
