/**
 * boothImportController
 * ─────────────────────────────────────────────────────────────────────
 * Staged import of a constituency's ECI booth roll, driven from Super Admin.
 *
 * Flow (each step is a separate request so a 250k-row roll never rides in one
 * body, and a dropped connection resumes instead of restarting):
 *
 *   1. POST   .../booth-imports          { constituency, summary[] }
 *                                        → { import_id, expected_parts }
 *   2. POST   .../booth-imports/:id/parts  { parts: [{ part, voters[] }] }
 *                                        → repeat in batches of ~10
 *   3. GET    .../booth-imports/:id      → progress / missing_parts
 *   4. POST   .../booth-imports/:id/commit → goes live atomically
 *   5. DELETE .../booth-imports/:id      → abort + sweep staged rows
 *
 * Rows are staged under a pending `import_id` and are invisible until commit
 * flips Candidate.booth_data.active_import_id — so a re-import next cycle is
 * zero-downtime and never half-visible.
 *
 * The constituency is ALWAYS re-resolved against this tenant's own Candidate
 * documents. The key is derived from the stored seat name, never from the
 * string the browser posted, so an import cannot be aimed at another seat.
 */

const mongoose = require('mongoose');
const Booth = require('../models/Booth');
const Voter = require('../models/Voter');
const BoothRollImport = require('../models/BoothRollImport');
const Candidate = require('../models/Candidate');
const Tenant = require('../models/Tenant');
const mapRef = require('../services/mapReferenceService');
const { withTenant } = require('../utils/tenantFilter');

const MAX_PARTS_PER_BATCH = 40;
const MAX_VOTERS_PER_PART = 5000;
const INSERT_CHUNK = 2000;

/* Electoral rolls only go back so far in digitised form, and a roll can be
 * published for the year ahead — anything outside this is a typo, not a roll. */
const MIN_ROLL_YEAR = 1990;
const maxRollYear = () => new Date().getFullYear() + 1;

const parseRollYear = (v) => {
  if (v === undefined || v === null || v === '') return { year: null };
  const n = Number(v);
  if (!Number.isInteger(n) || n < MIN_ROLL_YEAR || n > maxRollYear()) {
    return { error: `roll_year must be a year between ${MIN_ROLL_YEAR} and ${maxRollYear()}` };
  }
  return { year: n };
};

const normalizeConstituencyKey = (name) =>
  String(name || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]/g, '')
    .trim();

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/* The ECI export carries "Male" / "Female" / "Others" / "Other" and blanks.
 * Normalize on the way in rather than rejecting rows with a schema enum. */
const normalizeGender = (g) => {
  const v = String(g || '').trim().toLowerCase();
  if (v === 'male' || v === 'm') return 'Male';
  if (v === 'female' || v === 'f') return 'Female';
  if (v.includes('third') || v === 'tg') return 'Third';
  if (v.startsWith('other')) return 'Other';
  return 'Unknown';
};

const genderBucket = (canonical) => {
  if (canonical === 'Male') return 'male';
  if (canonical === 'Female') return 'female';
  if (canonical === 'Third') return 'third';
  return 'other';
};

const toNumber = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/* Exact booth metrics from the full roll — gender split, age brackets,
 * avg/median, first-time & senior share, household spread. Single pass.
 * Computed once here at import instead of on every drill-down request. */
const computeBoothMetrics = (rows) => {
  const counts = { male: 0, female: 0, third: 0, other: 0 };
  const age = { '18-29': 0, '30-44': 0, '45-59': 0, '60+': 0, unknown: 0 };
  const houses = new Map();
  const ages = [];
  let ageSum = 0;

  for (const v of rows) {
    counts[genderBucket(v.gender)] += 1;

    const a = Number(v.age);
    if (Number.isFinite(a) && a > 0) {
      ageSum += a;
      ages.push(a);
      if (a < 30) age['18-29'] += 1;
      else if (a < 45) age['30-44'] += 1;
      else if (a < 60) age['45-59'] += 1;
      else age['60+'] += 1;
    } else {
      age.unknown += 1;
    }

    const h = String(v.house_no || '').trim();
    if (h && h !== '-') houses.set(h, (houses.get(h) || 0) + 1);
  }

  ages.sort((a, b) => a - b);
  const total = rows.length;
  const households = houses.size;

  return {
    total,
    counts,
    age,
    avgAge: ages.length ? Math.round(ageSum / ages.length) : null,
    medianAge: ages.length ? ages[Math.floor(ages.length / 2)] : null,
    youngCount: age['18-29'],
    youngPct: total ? Math.round((age['18-29'] / total) * 100) : 0,
    seniorCount: age['60+'],
    seniorPct: total ? Math.round((age['60+'] / total) * 100) : 0,
    households,
    avgPerHousehold: households ? Number((total / households).toFixed(1)) : null,
    // Standard electoral sex ratio: females per 1,000 males.
    genderRatio: counts.male ? Math.round((counts.female / counts.male) * 1000) : null,
  };
};

/**
 * The assembly constituencies this tenant may hold a roll for.
 *
 * A booth roll is always per AC (ECI part numbering is AC-scoped), so the list
 * is exactly the ACs inside the tenant's own configured area — the same
 * `assembly_segments` the map picker wrote to location_config. A political
 * tenant on the HAMIRPUR MP seat gets its 17 segments, an MLA-level tenant gets
 * its single AC, and a state tenant gets every AC in the state.
 *
 * `constituency_key` is always derived against the FULL state list, never
 * against the narrowed one, so a key stays stable if the tenant later widens
 * its area from a PC to the whole state — an existing roll keeps resolving.
 */
const resolveTenantSeats = async (tenantId) => {
  const empty = (state = '', slug = '') => ({
    state, state_slug: slug, level: '', scope: state, seats: [],
  });

  const tenant = await Tenant.findOne({ id: tenantId }).lean();
  if (!tenant) return empty();

  const loc = tenant.location_config || {};
  const slug = loc.state_slug || tenant.state_config?.state_slug || '';
  const stateName =
    loc.state_name || tenant.state_config?.state || tenant.political_config?.state || '';
  if (!slug) return empty(stateName);

  const index = mapRef.getStateIndex(slug);
  if (!index) return empty(stateName, slug);

  const raw = [];
  for (const pc of index.pcs || []) {
    for (const ac of pc.acs || []) {
      const name = (ac.ac_name || '').trim();
      if (!name || name === '(unnamed)') continue;
      const key = normalizeConstituencyKey(name);
      if (!key) continue;
      raw.push({ name, key, district: ac.district || '', ac_no: ac.ac_no ?? null });
    }
  }

  // Some states hold two DIFFERENT seats whose names collide once the
  // reservation marker is stripped — Andhra has "Prathipadu" (East Godavari)
  // and "Prathipadu (SC)" (Guntur), likewise Gannavaram. They must not share a
  // constituency_key or they would share one roll, so the district
  // disambiguates them; unique names keep the plain key.
  const keyCounts = new Map();
  for (const s of raw) keyCounts.set(s.key, (keyCounts.get(s.key) || 0) + 1);

  const seen = new Set();
  const all = [];
  for (const s of raw) {
    const key = keyCounts.get(s.key) > 1
      ? `${s.key}${normalizeConstituencyKey(s.district)}`
      : s.key;
    if (seen.has(key)) continue;
    seen.add(key);
    all.push({
      constituency: s.name,
      constituency_key: key,
      district: s.district,
      ac_no: s.ac_no,
    });
  }
  all.sort((a, b) => (a.ac_no || 0) - (b.ac_no || 0));

  const state = index.state || stateName;
  const level = loc.constituency_level || '';

  // A state-level tenant's area IS the state — no narrowing to do.
  if (!level || level === 'state') {
    return { state, state_slug: slug, level: level || 'state', scope: state, seats: all };
  }

  // Segments are written at onboarding; re-derive them for tenants configured
  // before that, rather than silently falling back to all 68 seats.
  let segments = Array.isArray(loc.assembly_segments) ? loc.assembly_segments : [];
  if (!segments.length && loc.selected_constituency) {
    segments =
      mapRef.resolveConstituency(slug, level, loc.selected_constituency)?.assembly_segments || [];
  }

  // ac_no first: it is exact, and it is what separates the two seats whose
  // names collide once "(SC)" is stripped. Name is only the fallback.
  const byNo = new Map(all.filter((s) => s.ac_no != null).map((s) => [Number(s.ac_no), s]));
  const byName = new Map();
  for (const s of all) {
    const k = normalizeConstituencyKey(s.constituency);
    if (!byName.has(k)) byName.set(k, s);
  }

  const picked = new Map();
  for (const seg of segments) {
    const no = Number(seg?.ac_no);
    const hit =
      (Number.isFinite(no) ? byNo.get(no) : null) ||
      byName.get(normalizeConstituencyKey(seg?.name));
    if (hit) picked.set(hit.constituency_key, hit);
  }

  const seats = [...picked.values()].sort((a, b) => (a.ac_no || 0) - (b.ac_no || 0));
  return {
    state,
    state_slug: slug,
    level,
    scope: loc.selected_constituency || state,
    seats,
  };
};

/* Resolve the seat against THIS tenant's candidates. Exact (case-insensitive)
 * match first, then a normalized-key fallback that tolerates punctuation and
 * spacing differences between what the UI sent and what was stored.
 * Optional — a roll is keyed by constituency and does not need a candidate. */
const findTenantCandidate = async (req, name) => {
  const exact = await Candidate.findOne(
    withTenant(req, {
      'constituency.selected_constituency': new RegExp(`^${escapeRegex(name)}$`, 'i'),
    })
  );
  if (exact) return exact;

  const key = normalizeConstituencyKey(name);
  if (!key) return null;
  const all = await Candidate.find(
    withTenant(req, { 'constituency.selected_constituency': { $nin: [null, ''] } })
  );
  return (
    all.find(
      (c) => normalizeConstituencyKey(c.constituency?.selected_constituency) === key
    ) || null
  );
};

const sessionProgress = (imp) => {
  const expected = imp.expected_parts || [];
  const received = new Set(imp.received_parts || []);
  const missing = expected.filter((p) => !received.has(p));
  // $addToSet appends in arrival order, so sort for display.
  const receivedSorted = [...received].sort((a, b) => a - b);
  return {
    import_id: imp.id,
    status: imp.status,
    constituency: imp.constituency_name,
    constituency_key: imp.constituency_key,
    expected_parts: expected,
    received_parts: receivedSorted,
    missing_parts: missing,
    total_expected: expected.length,
    total_received: receivedSorted.length,
    voters_staged: imp.voters_staged || 0,
    rejected: imp.rejected || [],
    progress_pct: expected.length
      ? Math.round(((imp.received_parts || []).length / expected.length) * 100)
      : 0,
    created_at: imp.created_at,
    committed_at: imp.committed_at,
  };
};

/* ── 1. Create session from the summary file ─────────────────────────────
 * POST /api/super-admin/tenants/:tenantId/booth-imports
 * Body: { constituency: 'Kuppam', summary: [ { part, locality, ... } ] }   */
const createImport = async (req, res) => {
  try {
    const { constituency, constituency_key: postedKey, summary, roll_year, roll_label } = req.body || {};
    const wanted = normalizeConstituencyKey(postedKey || constituency);
    if (!wanted) {
      return res.status(400).json({ message: 'constituency is required' });
    }
    if (!Array.isArray(summary) || summary.length === 0) {
      return res.status(400).json({ message: 'summary must be a non-empty array' });
    }
    // Required on new imports: the files carry no year, so if it isn't captured
    // here it is gone for good and 2024 becomes indistinguishable from 2025.
    const parsedYear = parseRollYear(roll_year);
    if (parsedYear.error) return res.status(400).json({ message: parsedYear.error });
    if (parsedYear.year === null) {
      return res.status(400).json({ message: 'roll_year is required — the uploaded files do not carry one.' });
    }

    // Authorize the seat against the tenant's own area, and take the canonical
    // name from the state map — never from the string the browser posted.
    const scope = await resolveTenantSeats(req.tenantId);
    // Exact key first; fall back to the seat name for older callers that only
    // send `constituency` (a disambiguated key never matches a bare name).
    const seat =
      scope.seats.find((s) => s.constituency_key === wanted) ||
      scope.seats.find((s) => normalizeConstituencyKey(s.constituency) === wanted);
    if (!seat) {
      return res.status(403).json({
        message: scope.seats.length
          ? `"${postedKey || constituency}" is not an assembly segment of ${scope.scope}.`
          : 'This tenant has no constituency area configured — set its location first.',
      });
    }

    const constituencyName = seat.constituency;
    const constituencyKey = seat.constituency_key;

    // Optional: a seat may hold a roll long before it has a candidate record.
    const cand = await findTenantCandidate(req, constituencyName);

    // Part numbers are NOT contiguous in the real rolls (Kuppam skips 43,
    // Mangalagiri skips 285) — take exactly what the summary lists.
    const rows = [];
    const seen = new Set();
    const badRows = [];
    for (const r of summary) {
      const part = toNumber(r?.part);
      if (part === null || part <= 0) { badRows.push(r?.part); continue; }
      if (seen.has(part)) { badRows.push(part); continue; }
      seen.add(part);
      rows.push({
        part,
        locality: String(r.locality || ''),
        polling_station: String(r.polling_station || ''),
        electors_male: toNumber(r.electors_male) || 0,
        electors_female: toNumber(r.electors_female) || 0,
        electors_total: toNumber(r.electors_total) || 0,
        electors_third_gender: toNumber(r.electors_third_gender) || 0,
        electors_unclassified: toNumber(r.electors_unclassified) || 0,
      });
    }
    if (!rows.length) {
      return res.status(400).json({ message: 'Summary contained no valid part numbers' });
    }

    const imp = await BoothRollImport.create({
      tenant_id: req.tenantId,
      candidate_id: cand ? cand.id : null,
      constituency_key: constituencyKey,
      constituency_name: constituencyName,
      roll_year: parsedYear.year,
      roll_label: String(roll_label || '').slice(0, 60),
      status: 'staging',
      expected_parts: rows.map((r) => r.part).sort((a, b) => a - b),
      received_parts: [],
      summary: rows,
      metrics_by_part: {},
      created_by: req.user?.email || 'super-admin',
    });

    return res.status(201).json({
      ok: true,
      ...sessionProgress(imp),
      duplicate_or_invalid_summary_rows: badRows,
    });
  } catch (err) {
    console.error('[boothImport] create error:', err.message);
    return res.status(500).json({ message: 'Failed to start booth roll import' });
  }
};

/* ── 2. Stage a batch of part files ──────────────────────────────────────
 * POST /api/super-admin/tenants/:tenantId/booth-imports/:importId/parts
 * Body: { parts: [ { part: 1, voters: [ {...} ] } ] }                      */
const uploadParts = async (req, res) => {
  try {
    const imp = await BoothRollImport.findOne(
      withTenant(req, { id: req.params.importId })
    );
    if (!imp) return res.status(404).json({ message: 'Import session not found' });
    if (imp.status !== 'staging') {
      return res.status(409).json({ message: `Import is already ${imp.status}` });
    }

    const parts = Array.isArray(req.body?.parts) ? req.body.parts : [];
    if (!parts.length) return res.status(400).json({ message: 'parts[] is required' });
    if (parts.length > MAX_PARTS_PER_BATCH) {
      return res.status(413).json({ message: `Send at most ${MAX_PARTS_PER_BATCH} parts per request` });
    }

    const expected = new Set(imp.expected_parts || []);
    const rejected = [];
    // Collected locally, then written with atomic operators below. The client
    // uploads batches in parallel, so a read-modify-save of this session
    // document would let concurrent requests clobber each other's parts.
    const metricsByPart = {};
    const acceptedParts = [];
    let stagedThisBatch = 0;

    for (const entry of parts) {
      const part = toNumber(entry?.part);
      if (part === null) {
        rejected.push({ part: entry?.part, reason: 'Unreadable part number' });
        continue;
      }
      // Guards against mixing one seat's summary with another's voter files.
      if (!expected.has(part)) {
        rejected.push({ part, reason: 'Part is not listed in the summary file' });
        continue;
      }
      const voters = Array.isArray(entry?.voters) ? entry.voters : null;
      if (!voters) {
        rejected.push({ part, reason: 'voters[] missing or not an array' });
        continue;
      }
      if (voters.length > MAX_VOTERS_PER_PART) {
        rejected.push({ part, reason: `Exceeds ${MAX_VOTERS_PER_PART} rows` });
        continue;
      }

      const docs = voters.map((v) => {
        const name = String(v?.name || '').trim();
        const relation = String(v?.relation || '').trim();
        const house = String(v?.house_no || '').trim();
        return {
          tenant_id: req.tenantId,
          constituency_key: imp.constituency_key,
          import_id: imp.id,
          part,
          sl: toNumber(v?.sl),
          voter_id: String(v?.voter_id || '').trim(),
          name,
          name_lc: name.toLowerCase(),
          relation,
          relation_lc: relation.toLowerCase(),
          house_no: house,
          house_no_lc: house.toLowerCase(),
          age: toNumber(v?.age),
          gender: normalizeGender(v?.gender),
        };
      });

      // Each part is written independently. A failure on one booth used to throw
      // out of this loop, so the request 500'd and the REMAINING booths in the
      // batch were never attempted — the client then retried the whole batch and
      // hit the same booth again, losing all ten every time. Now one bad booth
      // costs one booth.
      try {
        // Re-sending a batch must not duplicate the booth: clear this part's
        // staged rows first, then insert.
        await Voter.deleteMany({
          tenant_id: req.tenantId,
          constituency_key: imp.constituency_key,
          import_id: imp.id,
          part,
        });

        for (let i = 0; i < docs.length; i += INSERT_CHUNK) {
          await Voter.insertMany(docs.slice(i, i + INSERT_CHUNK), { ordered: false });
        }
      } catch (partErr) {
        // Roll the part back so a later resume re-sends it cleanly rather than
        // stacking a second copy on top of a half-written one.
        await Voter.deleteMany({
          tenant_id: req.tenantId,
          constituency_key: imp.constituency_key,
          import_id: imp.id,
          part,
        }).catch(() => {});
        console.error(`[boothImport] part ${part} failed:`, partErr.message);
        rejected.push({ part, reason: `Write failed: ${partErr.message}`.slice(0, 300) });
        continue;
      }

      // Metrics are computed once, here — not on every drill-down request.
      metricsByPart[String(part)] = computeBoothMetrics(docs);
      acceptedParts.push(part);
      stagedThisBatch += docs.length;
    }

    // One atomic update. $addToSet and dot-notation $set merge cleanly when
    // several batches land at the same time; a save() of the whole document
    // would drop whichever parts the other in-flight requests had added.
    const update = {};
    if (acceptedParts.length) {
      update.$addToSet = { received_parts: { $each: acceptedParts } };
      update.$inc = { voters_staged: stagedThisBatch };
      update.$set = {};
      for (const [part, m] of Object.entries(metricsByPart)) {
        update.$set[`metrics_by_part.${part}`] = m;
      }
    }
    if (rejected.length) {
      update.$push = { rejected: { $each: rejected, $slice: 200 } };
    }

    const updated = Object.keys(update).length
      ? await BoothRollImport.findOneAndUpdate(
          withTenant(req, { id: imp.id }), update, { new: true }
        ).lean()
      : imp.toObject();

    return res.json({
      ok: true,
      accepted: acceptedParts.length,
      rejected,
      staged_this_batch: stagedThisBatch,
      ...sessionProgress(updated),
    });
  } catch (err) {
    console.error('[boothImport] parts error:', err.message);
    return res.status(500).json({ message: 'Failed to stage booth voter files' });
  }
};

/* ── 3. Progress ─────────────────────────────────────────────────────────
 * GET /api/super-admin/tenants/:tenantId/booth-imports/:importId           */
const getImport = async (req, res) => {
  try {
    const imp = await BoothRollImport.findOne(
      withTenant(req, { id: req.params.importId })
    ).lean();
    if (!imp) return res.status(404).json({ message: 'Import session not found' });
    return res.json({ ok: true, ...sessionProgress(imp) });
  } catch (err) {
    console.error('[boothImport] status error:', err.message);
    return res.status(500).json({ message: 'Failed to read import status' });
  }
};

/* ── 4. Commit ───────────────────────────────────────────────────────────
 * POST .../booth-imports/:importId/commit?allow_partial=true
 * Writes the Booth documents, then flips active_import_id in ONE small
 * atomic write. Old rows keep serving until that instant.                  */
const commitImport = async (req, res) => {
  try {
    const imp = await BoothRollImport.findOne(
      withTenant(req, { id: req.params.importId })
    );
    if (!imp) return res.status(404).json({ message: 'Import session not found' });
    if (imp.status !== 'staging') {
      return res.status(409).json({ message: `Import is already ${imp.status}` });
    }

    const progress = sessionProgress(imp);
    const allowPartial =
      String(req.query.allow_partial || req.body?.allow_partial || '') === 'true';
    if (progress.missing_parts.length && !allowPartial) {
      return res.status(400).json({
        message: `${progress.missing_parts.length} part file(s) still missing. Upload them or commit with allow_partial=true.`,
        missing_parts: progress.missing_parts,
      });
    }

    // The roll we supersede is keyed on (constituency, ROLL YEAR) — not on a
    // candidate (a seat can hold a roll with no candidate record) and not on the
    // constituency alone. Re-importing 2025 replaces only 2025; the 2024 roll is
    // a separate historical record and must survive so the two can be compared.
    // `roll_year: null` matches both null and missing, so pre-year imports pair
    // with each other rather than with a dated one.
    const previous = await BoothRollImport.findOne(
      withTenant(req, {
        constituency_key: imp.constituency_key,
        roll_year: imp.roll_year ?? null,
        status: 'committed',
        id: { $ne: imp.id },
      })
    ).lean();
    const previousImportId = previous?.id || null;

    // Merge summary rows with the metrics computed during upload.
    const boothDocs = imp.summary.map((row) => {
      const m = imp.metrics_by_part?.[String(row.part)] || null;
      return {
        tenant_id: req.tenantId,
        constituency_key: imp.constituency_key,
        constituency_name: imp.constituency_name,
        import_id: imp.id,
        roll_year: imp.roll_year ?? null,
        part: row.part,
        locality: row.locality,
        polling_station: row.polling_station,
        electors_male: row.electors_male,
        electors_female: row.electors_female,
        electors_total: row.electors_total,
        electors_third_gender: row.electors_third_gender,
        electors_unclassified: row.electors_unclassified,
        metrics: m,
        voter_count: m?.total || 0,
      };
    });

    await Booth.deleteMany({
      tenant_id: req.tenantId,
      constituency_key: imp.constituency_key,
      import_id: imp.id,
    });
    for (let i = 0; i < boothDocs.length; i += 500) {
      await Booth.insertMany(boothDocs.slice(i, i + 500), { ordered: false });
    }

    // The flip. Everything above was invisible until this line: marking the
    // session committed is what makes this the live roll for the seat.
    imp.status = 'committed';
    imp.committed_at = new Date();
    await imp.save();

    // Mirror onto the Candidate when one exists, so the tenant app's existing
    // /voter-profiles/:constituency/booths endpoint keeps working unchanged.
    // Seats without a candidate are still fully stored in booths/booth_voters.
    const cand = imp.candidate_id
      ? await Candidate.findOne(withTenant(req, { id: imp.candidate_id }))
      : await findTenantCandidate(req, imp.constituency_name);

    // The mirror holds exactly one roll, so only the NEWEST year may own it —
    // otherwise back-filling 2024 after 2025 would quietly replace the live
    // figures with older ones. Every year remains fully readable via booths/
    // booth_voters regardless.
    const newerExists = await BoothRollImport.exists(
      withTenant(req, {
        constituency_key: imp.constituency_key,
        status: 'committed',
        id: { $ne: imp.id },
        roll_year: { $gt: imp.roll_year ?? 0 },
      })
    );
    if (cand && !newerExists) {
      cand.booth_data = {
        booths: boothDocs.map(({ tenant_id, import_id, constituency_key, constituency_name, ...b }) => b),
        total_booths: imp.expected_parts.length,
        active_import_id: imp.id,
        imported_at: new Date(),
      };
      cand.markModified('booth_data');
      await cand.save();
    }

    // Previous roll is now unreferenced — safe to sweep.
    let purged = 0;
    if (previousImportId && previousImportId !== imp.id) {
      const [v, b] = await Promise.all([
        Voter.deleteMany({ tenant_id: req.tenantId, constituency_key: imp.constituency_key, import_id: previousImportId }),
        Booth.deleteMany({ tenant_id: req.tenantId, constituency_key: imp.constituency_key, import_id: previousImportId }),
      ]);
      purged = (v.deletedCount || 0) + (b.deletedCount || 0);
      await BoothRollImport.updateMany(
        { tenant_id: req.tenantId, id: previousImportId },
        { $set: { status: 'aborted' } }
      );
    }

    const voters = await Voter.countDocuments({
      tenant_id: req.tenantId,
      constituency_key: imp.constituency_key,
      import_id: imp.id,
    });

    return res.json({
      ok: true,
      summary: {
        constituency: imp.constituency_name,
        boothsUpdated: boothDocs.length,
        boothsWithRoll: boothDocs.filter((b) => b.voter_count > 0).length,
        totalVoters: voters,
        missingParts: progress.missing_parts,
        purgedPreviousRows: purged,
      },
      ...sessionProgress(await BoothRollImport.findOne(withTenant(req, { id: imp.id })).lean()),
    });
  } catch (err) {
    console.error('[boothImport] commit error:', err.message);
    return res.status(500).json({ message: 'Failed to commit booth roll import' });
  }
};

/* ── 5. Abort ────────────────────────────────────────────────────────────
 * DELETE .../booth-imports/:importId — drops staged rows.                  */
const abortImport = async (req, res) => {
  try {
    const imp = await BoothRollImport.findOne(
      withTenant(req, { id: req.params.importId })
    );
    if (!imp) return res.status(404).json({ message: 'Import session not found' });
    if (imp.status === 'committed') {
      return res.status(409).json({ message: 'A committed import cannot be aborted' });
    }

    const [v, b] = await Promise.all([
      Voter.deleteMany({ tenant_id: req.tenantId, import_id: imp.id }),
      Booth.deleteMany({ tenant_id: req.tenantId, import_id: imp.id }),
    ]);
    imp.status = 'aborted';
    await imp.save();

    return res.json({
      ok: true,
      aborted: imp.id,
      removed: (v.deletedCount || 0) + (b.deletedCount || 0),
    });
  } catch (err) {
    console.error('[boothImport] abort error:', err.message);
    return res.status(500).json({ message: 'Failed to abort import' });
  }
};

/* ── Set / correct the year on an existing roll ──────────────────────────
 * PUT /api/super-admin/tenants/:tenantId/booth-imports/:importId/year
 * Body: { roll_year: 2024, roll_label?: 'Final Roll' }
 *
 * Rolls imported before roll_year existed carry null, and the source files can
 * never supply it — this is the only way to label them without re-uploading.
 * Rejects a year that would collide with another retained roll for the seat,
 * since (seat, year) is what identifies a roll.                             */
const setImportYear = async (req, res) => {
  try {
    const imp = await BoothRollImport.findOne(
      withTenant(req, { id: req.params.importId })
    );
    if (!imp) return res.status(404).json({ message: 'Import not found' });

    const parsed = parseRollYear(req.body?.roll_year);
    if (parsed.error) return res.status(400).json({ message: parsed.error });
    if (parsed.year === null) {
      return res.status(400).json({ message: 'roll_year is required' });
    }

    const clash = await BoothRollImport.findOne(
      withTenant(req, {
        constituency_key: imp.constituency_key,
        roll_year: parsed.year,
        status: 'committed',
        id: { $ne: imp.id },
      })
    ).lean();
    if (clash) {
      return res.status(409).json({
        message: `${imp.constituency_name} already has a ${parsed.year} roll. Pick a different year, or discard that one first.`,
      });
    }

    imp.roll_year = parsed.year;
    if (req.body?.roll_label !== undefined) {
      imp.roll_label = String(req.body.roll_label || '').slice(0, 60);
    }
    await imp.save();

    // Keep the denormalized copy on the booth rows in step.
    await Booth.updateMany(
      { tenant_id: req.tenantId, import_id: imp.id },
      { $set: { roll_year: parsed.year } }
    );

    return res.json({
      ok: true,
      import_id: imp.id,
      constituency: imp.constituency_name,
      roll_year: imp.roll_year,
      roll_label: imp.roll_label,
    });
  } catch (err) {
    console.error('[boothImport] set year error:', err.message);
    return res.status(500).json({ message: 'Failed to set the roll year' });
  }
};

/* ── Overview for the Super Admin panel ──────────────────────────────────
 * GET /api/super-admin/tenants/:tenantId/booth-imports
 * Returns this tenant's seats (the dynamic dropdown source) with whatever
 * roll is currently live, plus any sessions still staging.                 */
const listImports = async (req, res) => {
  try {
    // Dropdown source: the ACs inside this tenant's own configured area.
    const scope = await resolveTenantSeats(req.tenantId);

    // Live rolls, keyed by seat — one query rather than one per constituency.
    // Every YEAR is retained, so a seat can have several; newest first.
    const committed = await BoothRollImport.find(withTenant(req, { status: 'committed' }))
      .select('id constituency_key roll_year roll_label expected_parts received_parts committed_at')
      .sort({ roll_year: -1, committed_at: -1 })
      .lean();
    const rollsByKey = new Map();
    for (const c of committed) {
      if (!rollsByKey.has(c.constituency_key)) rollsByKey.set(c.constituency_key, []);
      rollsByKey.get(c.constituency_key).push(c);
    }

    // Voter totals for every live roll in a single aggregation.
    const countsByImport = new Map();
    if (committed.length) {
      const agg = await Voter.aggregate([
        { $match: { tenant_id: req.tenantId, import_id: { $in: committed.map((c) => c.id) } } },
        { $group: { _id: '$import_id', n: { $sum: 1 } } },
      ]);
      for (const row of agg) countsByImport.set(row._id, row.n);
    }

    // Candidate names are decoration; a seat needs no candidate to hold a roll.
    const cands = await Candidate.find(
      withTenant(req, { 'constituency.selected_constituency': { $nin: [null, ''] } })
    ).select('id name party_name constituency').lean();
    const candByKey = new Map();
    for (const c of cands) {
      const k = normalizeConstituencyKey(c.constituency?.selected_constituency);
      if (k && !candByKey.has(k)) candByKey.set(k, c);
    }

    const constituencies = scope.seats.map((seat) => {
      const rolls = rollsByKey.get(seat.constituency_key) || [];
      const roll = rolls[0] || null; // newest year — the headline figures
      const cand = candByKey.get(seat.constituency_key) || null;
      return {
        constituency: seat.constituency,
        constituency_key: seat.constituency_key,
        district: seat.district,
        ac_no: seat.ac_no,
        candidate_id: cand?.id || null,
        candidate_name: cand?.name || null,
        party: cand?.party_name || null,
        has_roll: Boolean(roll),
        booths: roll ? (roll.received_parts || []).length : 0,
        total_booths: roll ? (roll.expected_parts || []).length : 0,
        voters: roll ? countsByImport.get(roll.id) || 0 : 0,
        imported_at: roll?.committed_at || null,
        roll_year: roll?.roll_year ?? null,
        // One entry per retained year, so the panel can list them and offer the
        // year to be set on the ones imported before roll_year existed.
        rolls: rolls.map((r) => ({
          import_id: r.id,
          roll_year: r.roll_year ?? null,
          roll_label: r.roll_label || '',
          booths: (r.received_parts || []).length,
          total_booths: (r.expected_parts || []).length,
          voters: countsByImport.get(r.id) || 0,
          imported_at: r.committed_at,
        })),
      };
    });

    const staging = await BoothRollImport.find(
      withTenant(req, { status: 'staging' })
    )
      .sort({ created_at: -1 })
      .limit(10)
      .lean();

    return res.json({
      ok: true,
      state: scope.state,
      // What the seat list is scoped to — the PC/AC name, or the state itself
      // for a state-level tenant. Drives the label above the dropdown.
      scope: scope.scope,
      scope_level: scope.level,
      constituencies,
      staging: staging.map(sessionProgress),
    });
  } catch (err) {
    console.error('[boothImport] list error:', err.message);
    return res.status(500).json({ message: 'Failed to load booth roll status' });
  }
};

module.exports = {
  createImport,
  uploadParts,
  getImport,
  commitImport,
  abortImport,
  listImports,
  setImportYear,
  // exported for reuse by the tenant-facing read endpoints
  resolveTenantSeats,
  normalizeConstituencyKey,
  computeBoothMetrics,
  normalizeGender,
};
