/**
 * Super Admin — political roster CRUD (onboarding step 4, tracker M1.21).
 *
 * The browser-facing half of what `scripts/seed-tenant-roster.js` does from the CLI, and it
 * shares that script's services rather than reimplementing them: `rosterImport.prepare` /
 * `normalizeRow` for parsing and `rosterValidator.validateRoster` for the gate. A second copy
 * of the camp rules is the one thing this subsystem must never have — the rules are what
 * decide whether a verdict is inverted, and two copies drift silently.
 *
 * THREE RULES THIS FILE ENFORCES, ALL LEARNED THE HARD WAY
 * ────────────────────────────────────────────────────────
 * 1. EVERY WRITE IS RE-NORMALISED SERVER-SIDE.
 *    /preview hands the browser parsed rows, the user edits them, and /commit sends them
 *    back. Those rows are now client input. They go through `normalizeRow` against the
 *    tenant's own camp lists again, so a hand-edited or forged `alignment` cannot bypass
 *    "alignment is NEVER inferred, only derived from this tenant's camps".
 *
 * 2. THE GATE JUDGES THE PROJECTED ROSTER, NOT THE PAYLOAD.
 *    A CSV of 119 MLAs carries no primary target. Validating the upload alone would reject
 *    it; validating what the roster BECOMES is the question that matters.
 *
 * 3. `onboarding.roster_set` IS SET BY THE GATE, NEVER BY THE CALLER.
 *    That flag is what the app reads to decide a tenant may be analysed. A roster with a
 *    camp error does not fail loudly — it produces well-formed WRONG verdicts for every
 *    post. So a failing gate forces the flag to false even if it was true before.
 */
const Tenant = require('../models/Tenant');
const PoliticalEntity = require('../models/PoliticalEntity');
const { prepare, normalizeRow, ROLE_OPTIONS } = require('../services/stance/rosterImport');
const { validateRoster } = require('../services/stance/rosterValidator');
const { syncCandidatesFromRoster } = require('../services/rosterCandidateSync');
const engineCtx = require('../services/stance/tenantEngineContext');
const mapRef = require('../services/mapReferenceService');
// The SAME seat list the booth-roll importer resolves. Sharing it is the point: an entity's
// constituency string is then byte-identical to `Booth.constituency_name`, so the two can be
// joined exactly instead of by fuzzy name matching — which would break on the real collisions
// the importer already works around (Andhra has two seats that both reduce to "Prathipadu").
const { resolveTenantSeats } = require('./boothImportController');

/* ─── helpers ────────────────────────────────────────────────────────────────────────── */

/**
 * The tenant's live roster. The `tenantId` router param has already entered this tenant's
 * database context, so this reads from the right place without being told.
 */
const loadExisting = (tenantId) =>
  PoliticalEntity.find({ tenant_id: tenantId, active: true }).lean();

/** What the roster WOULD look like after this write. See rule 2. */
const project = (existing, rows, mode) => {
  const byKey = new Map();
  if (mode !== 'replace') for (const e of existing) byKey.set(e.key, e);
  for (const r of rows) byKey.set(r.key, r);
  return [...byKey.values()];
};

/** Gate findings, flattened for the UI. Errors block a commit; warnings do not. */
/**
 * Constituencies this tenant can pick from.
 *
 * ACs come from the booth-import seat list; PCs from the state map index, because an MP holds
 * a parliamentary seat made of several ACs and picking one AC for them would be simply wrong.
 * Degrades to empty lists rather than failing the whole roster screen.
 */
const constituencyOptions = async (tenant) => {
  const out = { acs: [], pcs: [] };
  try {
    const scope = await resolveTenantSeats(tenant.id);
    out.acs = (scope.seats || []).map((s) => ({
      name: s.constituency, district: s.district || '', ac_no: s.ac_no ?? null,
    }));
  } catch (err) {
    console.error('[constituencyOptions] assembly segments unavailable:', err.message);
  }
  try {
    const loc = tenant.location_config || {};
    const slug = loc.state_slug || tenant.state_config?.state_slug || '';
    const index = slug ? mapRef.getStateIndex(slug) : null;
    out.pcs = ((index && index.pcs) || [])
      .map((p) => (p.pc_name || '').trim())
      .filter((n) => n && n !== '(unassigned)')
      .map((name) => ({ name }));
  } catch (err) {
    console.error('[constituencyOptions] parliamentary seats unavailable:', err.message);
  }
  return out;
};

const gatePayload = (gate) => ({
  ok: gate.ok,
  stats: gate.stats,
  errors: gate.errors.map((e) => ({ code: e.code, message: e.message, detail: e.detail || null })),
  warnings: gate.warnings.map((w) => ({ code: w.code, message: w.message, detail: w.detail || null })),
});

/**
 * Re-normalise client rows against the tenant's config. See rule 1.
 * Returns writable rows and the ones that could not be saved, never a mix.
 */
const renormalize = (rawRows, tenantId, config) => {
  const rows = [];
  const rejected = [];
  const errors = [];
  const warnings = [];

  (rawRows || []).forEach((raw, index) => {
    const out = normalizeRow(raw, { tenantId, config, source: 'ui', index });
    errors.push(...out.errors);
    warnings.push(...out.warnings);
    if (out.row && !out.errors.length) rows.push(out.row);
    else rejected.push({ index, canonical: (raw && raw.canonical) || '', errors: out.errors });
  });

  return { rows, rejected, errors, warnings };
};

/**
 * Persist the gate's verdict onto the tenant and drop the cached engine.
 *
 * Without the invalidate, a roster edit takes up to STANCE_ENGINE_CACHE_TTL_MS to appear —
 * which reads as "my change did nothing" and invites a second, conflicting edit.
 */
const finishWrite = async (tenantId, gate, configPatch) => {
  const set = {};
  if (configPatch) {
    for (const [k, v] of Object.entries(configPatch)) set[`political_config.${k}`] = v;
  }
  set['political_config.roster_as_of'] = new Date();
  set['onboarding.roster_set'] = !!gate.ok;            // rule 3
  if (gate.ok) set['onboarding.roster_validated_at'] = new Date();

  await Tenant.updateOne({ id: tenantId }, { $set: set });
  engineCtx.invalidate(tenantId);
  // The prompts name the client party, leaders and camps from the roster.
  require('../services/clientProfile').invalidateClientContext(tenantId);

  // Candidates follow the roster. A failed sync must not undo a saved roster: report it.
  try {
    const sync = await syncCandidatesFromRoster(tenantId);
    console.log(`[roster] candidates synced for ${tenantId}: ${JSON.stringify(sync)}`);
    return sync;
  } catch (err) {
    console.error(`[roster] candidate sync failed for ${tenantId}:`, err.message);
    return { error: err.message };
  }
};

/**
 * Upsert rows, dating any camp change rather than overwriting it.
 *
 * An alignment flip silently rewrites the meaning of every future verdict about that entity,
 * so it has to leave a trail (risk R24). Returns the changes so the UI can show them.
 */
const upsertRows = async (tenantId, rows, existing) => {
  const campChanges = [];
  let upserted = 0;

  const ops = [];
  for (const r of rows) {
    const prev = existing.find((e) => e.key === r.key);
    const update = { ...r, updated_at: new Date() };

    if (prev && prev.alignment && prev.alignment !== r.alignment) {
      update.alignment_previous = prev.alignment;
      update.alignment_changed_at = new Date();
      campChanges.push({ key: r.key, canonical: r.canonical, from: prev.alignment, to: r.alignment });
    }

    ops.push({ updateOne: {
      filter: { tenant_id: tenantId, key: r.key },
      update: { $set: update, $setOnInsert: { created_at: new Date() } },
      upsert: true,
    } });
    upserted += 1;
  }
  // One round trip: a full state roster (~275 rows) row by row can outrun the 30 s proxy timeout.
  if (ops.length) await PoliticalEntity.bulkWrite(ops, { ordered: true });

  return { upserted, campChanges };
};

const superAdminRosterController = {
  /**
   * PUT /tenants/:tenantId/roster/camps   { ally_party_codes, opposition_party_codes, client_in_power }
   *
   * The camp lists are the one thing a roster cannot be built without — every entity's
   * alignment is derived from them — and nothing else in the Super Admin UI can set them.
   *
   * Writes ONLY these three keys, as dotted `$set` paths. The generic tenant-update
   * endpoint replaces `political_config` wholesale, so sending a partial object there
   * would wipe politician_name / party_name / state / keywords / ai_context.
   */
  saveCamps: async (req, res) => {
    try {
      const tenant = req.superAdminTenant;
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

      const clean = (v) => [...new Set(
        (Array.isArray(v) ? v : String(v || '').split(','))
          .map((c) => String(c).toUpperCase().trim())
          .filter(Boolean),
      )];

      const ally = clean(req.body.ally_party_codes);
      const opposition = clean(req.body.opposition_party_codes);

      if (!ally.length) {
        return res.status(400).json({
          message: 'At least one ally party code is needed — without it no entity can be '
            + 'placed in a camp, and every row would be rejected.',
        });
      }

      // A code in both lists makes that party ally AND opposition at once. normalizeRow
      // checks ally first, so the contradiction would silently resolve to "ally" for every
      // entity of that party rather than failing — hence a hard refusal here.
      const both = ally.filter((c) => opposition.includes(c));
      if (both.length) {
        return res.status(400).json({
          message: `${both.join(', ')} ${both.length === 1 ? 'is' : 'are'} in both camps. `
            + 'A party is the ally or the opposition, never both.',
        });
      }

      const config = {
        ...(tenant.political_config || {}),
        ally_party_codes: ally,
        opposition_party_codes: opposition,
        client_in_power: req.body.client_in_power !== false,
      };

      // Existing entities keep the alignment they were stored with — changing the lists does
      // NOT silently re-derive them, because that would rewrite the meaning of every stored
      // verdict without a trace. The gate reports any row that now contradicts its party, and
      // re-committing the roster is what resolves it.
      const entities = await loadExisting(tenant.id);
      const gate = validateRoster({ entities, config });

      await Tenant.updateOne({ id: tenant.id }, {
        $set: {
          'political_config.ally_party_codes': ally,
          'political_config.opposition_party_codes': opposition,
          'political_config.client_in_power': config.client_in_power,
          'onboarding.roster_set': !!gate.ok,
          ...(gate.ok ? { 'onboarding.roster_validated_at': new Date() } : {}),
        },
      });
      engineCtx.invalidate(tenant.id);
      require('../services/clientProfile').invalidateClientContext(tenant.id);

      const contradictions = gate.errors.filter((e) => e.code === 'alignment_contradicts_party');

      res.json({
        ok: true,
        message: 'Camp lists saved',
        config: {
          ally_party_codes: ally,
          opposition_party_codes: opposition,
          client_in_power: config.client_in_power,
        },
        // Non-empty when the change left stored entities on the wrong side of the line.
        contradictions: contradictions.map((e) => ({ code: e.code, message: e.message })),
        gate: gatePayload(gate),
        roster_set: !!gate.ok,
      });
    } catch (error) {
      console.error('[saveCamps]', error);
      res.status(500).json({ message: error.message });
    }
  },

  /* ─── GET /tenants/:tenantId/roster ───────────────────────────────────────────────── */
  getRoster: async (req, res) => {
    try {
      const tenant = req.superAdminTenant;
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

      const entities = await loadExisting(tenant.id);
      const config = tenant.political_config || {};
      const gate = validateRoster({ entities, config });
      const constituencies = await constituencyOptions(tenant);

      res.json({
        ok: true,
        entities,
        config: {
          party_name: config.party_name || '',
          state: config.state || '',
          state_name_native: config.state_name_native || '',
          ally_party_codes: config.ally_party_codes || [],
          opposition_party_codes: config.opposition_party_codes || [],
          independent_ally_regex: config.independent_ally_regex || '',
          client_in_power: config.client_in_power !== false,
          alias_min_length: config.alias_min_length || 3,
          short_alias_max_length: config.short_alias_max_length || 4,
          roster_as_of: config.roster_as_of || null,
        },
        gate: gatePayload(gate),
        // The role ladder, so the UI can offer a dropdown without a second copy of it.
        role_options: ROLE_OPTIONS,
        // { acs: [{name, district, ac_no}], pcs: [{name}] } — same source as booth rolls.
        constituencies,
        roster_set: !!(tenant.onboarding && tenant.onboarding.roster_set),
        roster_validated_at: (tenant.onboarding && tenant.onboarding.roster_validated_at) || null,
      });
    } catch (error) {
      console.error('[getRoster]', error);
      res.status(500).json({ message: error.message });
    }
  },

  /**
   * POST /tenants/:tenantId/roster/preview
   *   { text, format: 'json'|'csv', mode }   — parse a file
   *   { rows, mode }                         — re-check rows already edited in the browser
   *
   * WRITES NOTHING. Parses, normalises and gates so the user can fix the data before it
   * reaches the database — the UI equivalent of the CLI's --dry-run, and the reason the
   * upload flow can be "upload, then edit the parsed fields".
   */
  previewRoster: async (req, res) => {
    try {
      const tenant = req.superAdminTenant;
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

      const { text, format, mode = 'merge', rows } = req.body || {};
      const config = tenant.political_config || {};

      // Rows path: the user edited the parsed fields and wants the gate's verdict before
      // committing. Same re-normalisation and same gate as the commit will apply, so what
      // this returns is what the commit will decide — not a second, looser opinion.
      if (Array.isArray(rows)) {
        if (!rows.length) return res.status(400).json({ message: 'No rows to check.' });
        const norm = renormalize(rows, tenant.id, config);
        const existing = await loadExisting(tenant.id);
        const gate = validateRoster({
          entities: project(existing, norm.rows, mode),
          config,
        });
        return res.json({
          ok: true,
          rows: norm.rows,
          rejected: norm.rejected,
          parseErrors: norm.errors,
          parseWarnings: norm.warnings,
          configPatch: null,
          existingCount: existing.length,
          mode,
          gate: gatePayload(gate),
        });
      }

      if (!text || !String(text).trim()) {
        return res.status(400).json({ message: 'No file content was received.' });
      }
      if (!['json', 'csv'].includes(format)) {
        return res.status(400).json({ message: 'format must be "json" or "csv".' });
      }

      const prepared = prepare({ text: String(text), format, tenantId: tenant.id, config });

      // Only a JSON template carries a political_config patch; CSV inherits the tenant's.
      const effectiveConfig = { ...config, ...(prepared.config || {}) };
      const existing = await loadExisting(tenant.id);
      const gate = validateRoster({
        entities: project(existing, prepared.rows, mode),
        config: effectiveConfig,
      });

      res.json({
        ok: true,
        rows: prepared.rows,
        rejected: prepared.rejected,
        parseErrors: prepared.errors,
        parseWarnings: prepared.warnings,
        configPatch: prepared.config || null,
        existingCount: existing.length,
        mode,
        gate: gatePayload(gate),
      });
    } catch (error) {
      console.error('[previewRoster]', error);
      res.status(500).json({ message: error.message });
    }
  },

  /**
   * POST /tenants/:tenantId/roster/commit   { rows, configPatch, mode, force }
   *
   * `rows` are whatever the user ended up with after editing the preview, so they are
   * re-normalised here (rule 1) before anything is written.
   */
  commitRoster: async (req, res) => {
    try {
      const tenant = req.superAdminTenant;
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

      const { rows: rawRows, configPatch = null, mode = 'merge', force = false } = req.body || {};
      if (!Array.isArray(rawRows) || !rawRows.length) {
        return res.status(400).json({ message: 'No rows to write.' });
      }

      const config = tenant.political_config || {};
      const effectiveConfig = { ...config, ...(configPatch || {}) };

      const norm = renormalize(rawRows, tenant.id, effectiveConfig);
      if (norm.errors.length && !force) {
        return res.status(400).json({
          message: `${norm.errors.length} row(s) are not valid. Nothing was written.`,
          errors: norm.errors,
          rejected: norm.rejected,
        });
      }
      if (!norm.rows.length) {
        return res.status(400).json({ message: 'No writable rows after validation.' });
      }

      const existing = await loadExisting(tenant.id);
      const gate = validateRoster({
        entities: project(existing, norm.rows, mode),
        config: effectiveConfig,
      });

      /**
       * A failing gate blocks the write unless the caller forces it. These are not style
       * warnings: each one yields well-formed WRONG verdicts for every post, with nothing in
       * the output to show it happened. Forcing still leaves roster_set false, so analysis
       * stays off.
       */
      if (!gate.ok && !force) {
        return res.status(422).json({
          message: 'The roster validation gate failed. Nothing was written.',
          gate: gatePayload(gate),
        });
      }

      const { upserted, campChanges } = await upsertRows(tenant.id, norm.rows, existing);

      let deactivated = 0;
      if (mode === 'replace') {
        const keep = norm.rows.map((r) => r.key);
        // Deactivate, never delete: stored verdicts still reference the key they were
        // scored against, and a hard delete would orphan them.
        const out = await PoliticalEntity.updateMany(
          { tenant_id: tenant.id, key: { $nin: keep }, active: true },
          { $set: { active: false, updated_at: new Date() } },
        );
        deactivated = out.modifiedCount || 0;
      }

      const candidates = await finishWrite(tenant.id, gate, configPatch);

      res.json({
        ok: true,
        message: `${upserted} entit${upserted === 1 ? 'y' : 'ies'} saved`
          + (deactivated ? `, ${deactivated} deactivated` : ''),
        upserted,
        deactivated,
        campChanges,
        warnings: norm.warnings,
        gate: gatePayload(gate),
        roster_set: !!gate.ok,
        candidates,
      });
    } catch (error) {
      console.error('[commitRoster]', error);
      res.status(500).json({ message: error.message });
    }
  },

  /* ─── POST /tenants/:tenantId/roster/entity  —  manual add / edit one ─────────────── */
  saveEntity: async (req, res) => {
    try {
      const tenant = req.superAdminTenant;
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

      const entity = req.body && req.body.entity;
      if (!entity) return res.status(400).json({ message: 'No entity supplied.' });

      // The :key route param wins over any key in the body, so an edit cannot silently
      // become an insert under a different key.
      const raw = req.params.key ? { ...entity, key: req.params.key } : entity;

      const config = tenant.political_config || {};
      const norm = renormalize([raw], tenant.id, config);
      if (!norm.rows.length) {
        return res.status(400).json({
          message: 'The entity is not valid.',
          errors: norm.errors.length ? norm.errors : ['the entity could not be normalised'],
        });
      }

      const existing = await loadExisting(tenant.id);
      const gate = validateRoster({
        entities: project(existing, norm.rows, 'merge'),
        config,
      });
      if (!gate.ok && !(req.body && req.body.force)) {
        return res.status(422).json({
          message: 'Saving this entity would break the roster. Nothing was written.',
          gate: gatePayload(gate),
        });
      }

      const { upserted, campChanges } = await upsertRows(tenant.id, norm.rows, existing);
      const candidates = await finishWrite(tenant.id, gate, null);

      res.json({
        ok: true,
        message: `${norm.rows[0].canonical} saved`,
        entity: norm.rows[0],
        upserted,
        campChanges,
        warnings: norm.warnings,
        gate: gatePayload(gate),
        roster_set: !!gate.ok,
        candidates,
      });
    } catch (error) {
      console.error('[saveEntity]', error);
      res.status(500).json({ message: error.message });
    }
  },

  /* ─── DELETE /tenants/:tenantId/roster/entity/:key  —  deactivate ────────────────── */
  deactivateEntity: async (req, res) => {
    try {
      const tenant = req.superAdminTenant;
      if (!tenant) return res.status(404).json({ message: 'Tenant not found' });

      const { key } = req.params;
      const existing = await loadExisting(tenant.id);
      const target = existing.find((e) => e.key === key);
      if (!target) return res.status(404).json({ message: `No active entity "${key}".` });

      /**
       * Removing the primary target leaves the roster with none, which the gate rejects —
       * so warn BEFORE the write rather than leaving the tenant un-analysable and the
       * operator guessing why. Forcing is allowed (you may be mid-swap).
       */
      const remaining = existing.filter((e) => e.key !== key);
      const gate = validateRoster({ entities: remaining, config: tenant.political_config || {} });
      if (!gate.ok && !(req.query.force === 'true')) {
        return res.status(422).json({
          message: `Removing ${target.canonical} would break the roster. Nothing was changed.`,
          gate: gatePayload(gate),
        });
      }

      await PoliticalEntity.updateOne(
        { tenant_id: tenant.id, key },
        { $set: { active: false, updated_at: new Date() } },
      );
      const candidates = await finishWrite(tenant.id, gate, null);

      res.json({
        ok: true,
        message: `${target.canonical} removed from the roster`,
        gate: gatePayload(gate),
        roster_set: !!gate.ok,
        candidates,
      });
    } catch (error) {
      console.error('[deactivateEntity]', error);
      res.status(500).json({ message: error.message });
    }
  },
};

module.exports = superAdminRosterController;
