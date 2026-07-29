import React, { useState, useEffect, useMemo, useRef } from 'react';
import axios from 'axios';
import {
  Upload, FileJson, FolderOpen, CheckCircle2, AlertTriangle, Loader2,
  MapPin, Users, Trash2, RotateCcw, X,
} from 'lucide-react';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

// Parts per request. ~10 booths x ~900 voters is ~1.2MB of JSON, comfortably
// under the Super Admin service's 10mb body cap, and each request is a retry
// unit — a dropped connection re-sends one batch, not the whole 40MB roll.
const PARTS_PER_BATCH = 10;
const CONCURRENCY = 3;

const readJson = (file) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      try { resolve(JSON.parse(r.result)); }
      catch { reject(new Error(`${file.name} is not valid JSON`)); }
    };
    r.onerror = () => reject(new Error(`Could not read ${file.name}`));
    r.readAsText(file);
  });

const partOf = (fileName) => {
  const m = /^(\d+)\.json$/i.exec(fileName);
  return m ? Number(m[1]) : null;
};

const chunk = (arr, size) => {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};

// Bounded parallelism over a list of async tasks.
const runPool = async (items, limit, worker) => {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor++;
      await worker(items[i], i);
    }
  });
  await Promise.all(runners);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* Batch failures here are overwhelmingly transient — a socket dropped mid-flight
 * or the database briefly saturated by three parallel inserts. Retrying
 * immediately just hits the same wall, so back off between attempts. */
const RETRY_BACKOFF_MS = [0, 1500, 5000];

const fmt = (n) => Number(n || 0).toLocaleString();

/* Inline year entry for a roll imported before roll_year existed. Its source
 * files cannot supply the year, so it is either stated here or stays unknown. */
const YearSetter = ({ busy, onSave }) => {
  const [value, setValue] = useState('');
  return (
    <span className="flex items-center gap-1 shrink-0">
      <span className="text-[10px] font-bold bg-amber-100 text-amber-800 rounded px-1.5 py-0.5">
        year not recorded
      </span>
      <input
        type="number"
        min="1990"
        max={new Date().getFullYear() + 1}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="e.g. 2024"
        disabled={busy}
        className="w-20 rounded border border-gray-200 px-1.5 py-0.5 text-[10px] font-bold text-gray-700 disabled:opacity-50"
      />
      <button
        type="button"
        disabled={busy || !value}
        onClick={() => onSave(Number(value))}
        className="text-[10px] font-bold text-[#033A66] hover:underline disabled:opacity-40"
      >
        Set
      </button>
    </span>
  );
};

/**
 * Super Admin booth-roll uploader.
 *
 * The constituency list is NOT hardcoded — it is the assembly segments of this
 * tenant's own configured area: the 17 ACs of an MP-seat tenant, the single AC
 * of an MLA one, or every AC in the state for a state-level tenant. The backend
 * re-resolves the seat against that same area and derives the storage key from
 * the state map, so the posted key is never trusted.
 *
 * Upload is staged: summary creates a session, the N.json files go up in
 * batches, and commit flips the roll live in one atomic write.
 */
const BoothDataManager = ({ tenantId, type }) => {
  const apiBase = `${API_URL}/api/tenants/${tenantId}/${type}`;
  const auth = useMemo(
    () => ({ headers: { Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` } }),
    []
  );

  const [constituencies, setConstituencies] = useState([]);
  const [state, setState] = useState('');
  const [scope, setScope] = useState('');
  const [scopeLevel, setScopeLevel] = useState('');
  const [staging, setStaging] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');

  const [constituency, setConstituency] = useState('');
  // The uploaded files carry NO year — if it isn't captured here it is lost, and
  // 2024 becomes indistinguishable from 2025. Required by the API.
  const [rollYear, setRollYear] = useState(String(new Date().getFullYear()));
  const [rollLabel, setRollLabel] = useState('');
  const [summaryFile, setSummaryFile] = useState(null);
  const [summaryRows, setSummaryRows] = useState(null);
  const [partFiles, setPartFiles] = useState([]);
  const [badNames, setBadNames] = useState([]);

  const [phase, setPhase] = useState('idle'); // idle|creating|uploading|committing|done
  const [progress, setProgress] = useState({ done: 0, total: 0, voters: 0 });
  const [note, setNote] = useState('');
  const [result, setResult] = useState(null);
  const [rejected, setRejected] = useState([]);

  const summaryRef = useRef(null);
  const filesRef = useRef(null);
  const dirRef = useRef(null);

  const load = async () => {
    setLoading(true);
    try {
      const r = await axios.get(`${apiBase}/booth-imports`, auth);
      const list = Array.isArray(r.data?.constituencies) ? r.data.constituencies : [];
      setConstituencies(list);
      setState(r.data?.state || '');
      setScope(r.data?.scope || '');
      setScopeLevel(r.data?.scope_level || '');
      setStaging(Array.isArray(r.data?.staging) ? r.data.staging : []);
      // Keyed by constituency_key, not name: two seats in a state can share a
      // name once "(SC)" is stripped, and only the key tells them apart.
      setConstituency((c) => (list.some((x) => x.constituency_key === c) ? c : list[0]?.constituency_key || ''));
      setErr('');
    } catch (e) {
      setErr(e.response?.data?.message || 'Failed to load booth roll status');
    } finally { setLoading(false); }
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [tenantId, type]);

  const busy = phase === 'creating' || phase === 'uploading' || phase === 'committing';
  const withRoll = useMemo(() => constituencies.filter((c) => c.has_roll), [constituencies]);

  const reset = () => {
    setSummaryFile(null); setSummaryRows(null); setPartFiles([]); setBadNames([]);
    setPhase('idle'); setProgress({ done: 0, total: 0, voters: 0 });
    setNote(''); setResult(null); setRejected([]);
    if (summaryRef.current) summaryRef.current.value = '';
    if (filesRef.current) filesRef.current.value = '';
    if (dirRef.current) dirRef.current.value = '';
  };

  const onSummary = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErr('');
    try {
      const rows = await readJson(file);
      if (!Array.isArray(rows) || !rows.length) throw new Error('Summary must be a non-empty array');
      if (rows[0]?.part === undefined) throw new Error('Summary rows have no "part" field');
      setSummaryFile(file);
      setSummaryRows(rows);
    } catch (ex) {
      setSummaryFile(null); setSummaryRows(null);
      setErr(ex.message);
    }
  };

  // Only filenames of the form <number>.json are booth files; anything else is
  // reported rather than silently dropped.
  const onParts = (e) => {
    const all = Array.from(e.target.files || []);
    if (!all.length) return;
    const good = [], bad = [];
    for (const f of all) (partOf(f.name) === null ? bad : good).push(f);
    good.sort((a, b) => partOf(a.name) - partOf(b.name));
    setPartFiles(good);
    setBadNames(bad.map((f) => f.name));
    setErr('');
  };

  /* Push `files` into an existing session, in batches. Shared by a fresh upload
   * and by resuming one that was left staging, so both retry identically. */
  const pushParts = async (importId, files) => {
    const batches = chunk(files, PARTS_PER_BATCH);
    setPhase('uploading');
    setProgress({ done: 0, total: batches.length, voters: 0 });

    const failures = [];
    const localRejected = [];
    let staged = 0;

    await runPool(batches, CONCURRENCY, async (batch) => {
      const parts = [];
      for (const f of batch) {
        try { parts.push({ part: partOf(f.name), voters: await readJson(f) }); }
        catch (ex) { localRejected.push({ part: partOf(f.name), reason: ex.message }); }
      }
      if (!parts.length) { setProgress((p) => ({ ...p, done: p.done + 1 })); return; }

      for (let attempt = 0; attempt < RETRY_BACKOFF_MS.length; attempt++) {
        if (RETRY_BACKOFF_MS[attempt]) await sleep(RETRY_BACKOFF_MS[attempt]);
        try {
          const r = await axios.post(
            `${apiBase}/booth-imports/${importId}/parts`, { parts }, auth);
          staged += r.data?.staged_this_batch || 0;
          if (r.data?.rejected?.length) localRejected.push(...r.data.rejected);
          break;
        } catch (e) {
          if (attempt === RETRY_BACKOFF_MS.length - 1) {
            // Keep the REASON, not just a count — without it a partial upload is
            // undiagnosable, which is the whole problem with a silent failure.
            failures.push({
              parts: `${parts[0].part}–${parts[parts.length - 1].part}`,
              reason: e.response?.data?.message
                || (e.response ? `HTTP ${e.response.status}` : e.message),
            });
          }
        }
      }
      setProgress((p) => ({ done: p.done + 1, total: p.total, voters: staged }));
    });

    return { failures, localRejected, staged };
  };

  /* Read back what actually landed, then commit — or leave the session staging
   * so it can be resumed rather than restarted. */
  const finishImport = async (importId, failures, seatLabel) => {
    let status;
    try {
      const r = await axios.get(`${apiBase}/booth-imports/${importId}`, auth);
      status = r.data;
    } catch {
      setPhase('idle');
      setErr('Uploaded, but could not read back the import status. Nothing has gone live.');
      return;
    }

    const missing = status.missing_parts || [];
    if (missing.length) {
      const why = failures.length
        ? `\n\n${failures.length} batch(es) failed:\n` +
          failures.slice(0, 5).map((f) => `  parts ${f.parts}: ${f.reason}`).join('\n') +
          (failures.length > 5 ? `\n  …and ${failures.length - 5} more` : '')
        : '';
      const ok = window.confirm(
        `${missing.length} of ${status.total_expected} booths have no voter file ` +
        `(parts ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? '…' : ''}).${why}\n\n` +
        `Commit anyway? Those booths will show summary counts but no voter list.\n` +
        `Cancel to keep the import staged so you can Resume it.`
      );
      if (!ok) {
        setPhase('idle');
        setErr(failures.length
          ? `${failures.length} batch(es) failed — ${failures[0].reason}. ` +
            `The import is still staged: press Resume below to retry only the ${missing.length} missing booth(s).`
          : '');
        setNote(`${seatLabel} left staging with ${missing.length} booth(s) missing — press Resume below.`);
        await load();
        return;
      }
    }

    try {
      setPhase('committing');
      setNote('Committing…');
      const r = await axios.post(
        `${apiBase}/booth-imports/${importId}/commit?allow_partial=true`, {}, auth);
      setResult(r.data?.summary || null);
      setPhase('done');
      setNote(failures.length ? `${failures.length} batch(es) failed to upload.` : '');
      await load();
    } catch (e) {
      setPhase('idle');
      setErr(e.response?.data?.message || 'Commit failed — nothing has gone live.');
    }
  };

  const startUpload = async () => {
    if (!constituency) { setErr('Pick a constituency.'); return; }
    const year = Number(rollYear);
    if (!Number.isInteger(year) || year < 1990 || year > new Date().getFullYear() + 1) {
      setErr('Enter the year of this electoral roll — the uploaded files do not carry one.');
      return;
    }
    if (!summaryRows) { setErr('Upload the summary file first.'); return; }
    if (!partFiles.length) { setErr('Select the booth voter files.'); return; }

    setErr(''); setResult(null); setRejected([]);
    let session;

    // 1. Session — the summary defines which parts are legitimate.
    try {
      setPhase('creating');
      setNote('Creating import session…');
      const r = await axios.post(`${apiBase}/booth-imports`,
        { constituency_key: constituency, summary: summaryRows, roll_year: year, roll_label: rollLabel }, auth);
      session = r.data;
    } catch (e) {
      setPhase('idle');
      setErr(e.response?.data?.message || 'Could not start the import');
      return;
    }

    // 2. Drop files whose part isn't in the summary before sending anything —
    //    this is what catches one seat's summary paired with another's files.
    const expected = new Set(session.expected_parts || []);
    const usable = partFiles.filter((f) => expected.has(partOf(f.name)));
    const skipped = partFiles.length - usable.length;
    if (!usable.length) {
      setPhase('idle');
      setErr('None of the selected files match a part number in this summary. Wrong constituency?');
      return;
    }
    setNote(skipped ? `${skipped} file(s) skipped — not listed in the summary.` : '');

    const { failures, localRejected } = await pushParts(session.import_id, usable);
    if (localRejected.length) setRejected(localRejected);
    await finishImport(session.import_id, failures, session.constituency || constituency);
  };

  /* Resume a session left staging: send ONLY the booths it is still missing.
   * Re-running startUpload would open a NEW session and orphan everything
   * already staged, so the two paths must stay distinct. */
  const resumeUpload = async (importId) => {
    if (!partFiles.length) {
      setErr('Select the booth voter files again (the browser cannot re-read them on its own), then press Resume.');
      return;
    }
    setErr(''); setResult(null); setRejected([]);

    let status;
    try {
      setPhase('creating');
      setNote('Checking what is still missing…');
      const r = await axios.get(`${apiBase}/booth-imports/${importId}`, auth);
      status = r.data;
    } catch (e) {
      setPhase('idle');
      setErr(e.response?.data?.message || 'Could not read the staged import');
      return;
    }

    const missing = new Set(status.missing_parts || []);
    if (!missing.size) {
      setNote('Nothing missing — committing.');
      await finishImport(importId, [], status.constituency || '');
      return;
    }

    const todo = partFiles.filter((f) => missing.has(partOf(f.name)));
    if (!todo.length) {
      setPhase('idle');
      setErr(`None of the selected files cover the ${missing.size} missing booth(s). Pick the folder for ${status.constituency || 'this seat'} again.`);
      return;
    }

    setNote(`Resuming — ${todo.length} of ${missing.size} missing booth(s) selected.`);
    const { failures, localRejected } = await pushParts(importId, todo);
    if (localRejected.length) setRejected(localRejected);
    await finishImport(importId, failures, status.constituency || '');
  };

  const [savingYear, setSavingYear] = useState('');
  const saveYear = async (importId, year) => {
    setSavingYear(importId); setErr('');
    try {
      await axios.put(`${apiBase}/booth-imports/${importId}/year`, { roll_year: year }, auth);
      await load();
    } catch (e) {
      setErr(e.response?.data?.message || 'Could not set the roll year');
    } finally { setSavingYear(''); }
  };

  const abort = async (importId) => {
    if (!window.confirm('Discard this staged import and its uploaded rows?')) return;
    try {
      await axios.delete(`${apiBase}/booth-imports/${importId}`, auth);
      await load();
    } catch (e) {
      setErr(e.response?.data?.message || 'Could not abort the import');
    }
  };

  const pct = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <div className="bg-[#FFFAFA] rounded-2xl border border-gray-100 p-6">
      <div className="flex items-start justify-between mb-1">
        <h2 className="font-bold text-gray-800">Booth-Level Voter Roll</h2>
        {busy && <Loader2 className="h-4 w-4 animate-spin text-gray-400" />}
      </div>
      <p className="text-xs text-gray-800 mb-5 font-medium">
        Upload one constituency summary and its per-booth voter files. Nothing goes live until every
        batch has landed and the import is committed.
      </p>

      {err && (
        <div className="mb-4 flex items-start gap-2 rounded-xl border border-red-100 bg-red-50 px-4 py-3">
          <AlertTriangle className="h-4 w-4 text-red-500 mt-0.5 shrink-0" />
          <p className="text-xs font-bold text-red-700">{err}</p>
        </div>
      )}

      {/* Current state per seat — also the source of the dropdown */}
      {loading ? (
        <p className="text-xs text-gray-400">Loading constituencies…</p>
      ) : constituencies.length === 0 ? (
        <div className="rounded-xl border border-amber-100 bg-amber-50 px-4 py-3 mb-5">
          <p className="text-xs font-bold text-amber-800">
            {state
              ? `No assembly segments resolved for this tenant's area${scope ? ` (${scope})` : ''}. Re-save its location in the Configuration tab.`
              : 'This tenant has no location configured yet. Set it in the Configuration tab — the constituency list is the assembly seats inside that area.'}
          </p>
        </div>
      ) : (
        <div className="mb-6">
          <p className="text-[11px] font-bold text-gray-400 mb-2">
            {fmt(withRoll.length)} of {fmt(constituencies.length)} seats have a roll
            {scope ? ` · ${scope}` : ''}
            {scopeLevel === 'pc' ? ' (MP seat)' : ''}
            {scope && state && scope !== state ? ` · ${state}` : ''}
          </p>
          {/* Only seats that already hold a roll are listed — a state-level list
              can run to 68 ACs, and the rest are selectable from the dropdown. */}
          {withRoll.length > 0 && (
            <div className="grid gap-2 sm:grid-cols-2">
              {withRoll.map((c) => (
                <div key={c.constituency_key} className="rounded-xl border border-gray-100 bg-white px-4 py-3">
                  <div className="flex items-center gap-1.5">
                    <MapPin className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                    <span className="text-xs font-bold text-gray-800 truncate">{c.constituency}</span>
                  </div>
                  {(c.candidate_name || c.district) && (
                    <p className="text-[11px] text-gray-400 mt-1 truncate">
                      {c.candidate_name ? `${c.candidate_name}${c.party ? ` · ${c.party}` : ''}` : c.district}
                    </p>
                  )}
                  {/* One line per retained year. Rolls imported before the year
                      was captured show "year not recorded" with an inline field —
                      the files can never supply it, so this is the only way to
                      label them short of re-uploading. */}
                  <div className="mt-1.5 space-y-1">
                    {(c.rolls || []).map((r) => (
                      <div key={r.import_id} className="flex items-center gap-2 flex-wrap">
                        {r.roll_year ? (
                          <span className="text-[10px] font-bold bg-gray-100 text-gray-700 rounded px-1.5 py-0.5 shrink-0">
                            {r.roll_year}{r.roll_label ? ` · ${r.roll_label}` : ''}
                          </span>
                        ) : (
                          <YearSetter
                            importId={r.import_id}
                            busy={busy || savingYear === r.import_id}
                            onSave={(y) => saveYear(r.import_id, y)}
                          />
                        )}
                        <span className="text-[11px] font-bold text-emerald-600 flex items-center gap-1">
                          <Users className="h-3 w-3" /> {fmt(r.booths)} booths · {fmt(r.voters)} voters
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Staged sessions left behind by an interrupted upload. Resume sends only
          the booths still missing — starting over would open a NEW session and
          throw away everything already staged. */}
      {staging.length > 0 && (
        <div className="mb-6 rounded-xl border border-amber-100 bg-amber-50 p-4">
          <p className="text-xs font-bold text-amber-800 mb-1">Unfinished imports</p>
          <p className="text-[11px] text-amber-700 mb-2">
            Select the same booth files below, then press Resume — only the missing booths are re-sent.
          </p>
          {staging.map((s) => (
            <div key={s.import_id} className="flex items-center justify-between gap-3 py-1">
              <p className="text-[11px] text-amber-800 truncate">
                {s.constituency} — {s.total_received}/{s.total_expected} booths staged
                {s.total_expected > s.total_received && (
                  <span className="font-bold"> · {s.total_expected - s.total_received} missing</span>
                )}
              </p>
              <button onClick={() => resumeUpload(s.import_id)} disabled={busy}
                className="flex items-center gap-1 text-[11px] font-bold text-emerald-700 hover:text-emerald-800 disabled:opacity-40 shrink-0">
                <RotateCcw className="h-3 w-3" /> Resume
              </button>
              <button onClick={() => abort(s.import_id)} disabled={busy}
                className="flex items-center gap-1 text-[11px] font-bold text-red-600 hover:text-red-700 disabled:opacity-40 shrink-0">
                <Trash2 className="h-3 w-3" /> Discard
              </button>
            </div>
          ))}
        </div>
      )}

      {constituencies.length > 0 && (
        <div className="space-y-4">
          {/* 1 — seat */}
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wide text-gray-400 mb-1.5">
              1 · Constituency
            </label>
            <select
              value={constituency}
              onChange={(e) => setConstituency(e.target.value)}
              disabled={busy}
              className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-xs font-bold text-gray-800 disabled:opacity-50"
            >
              {constituencies.map((c) => (
                <option key={c.constituency_key} value={c.constituency_key}>
                  {c.ac_no ? `${c.ac_no}. ` : ''}{c.constituency}
                  {c.district ? ` — ${c.district}` : ''}
                  {c.rolls?.length
                    ? `  ✓ ${c.rolls.map((r) => r.roll_year || 'year?').join(', ')}`
                    : ''}
                </option>
              ))}
            </select>
          </div>

          {/* 2 — roll year. Not in the files: the ECI export loses it once
              flattened, so it has to be stated here or it is gone for good. */}
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wide text-gray-400 mb-1.5">
              2 · Roll year
            </label>
            <div className="flex gap-2">
              <input
                type="number"
                min="1990"
                max={new Date().getFullYear() + 1}
                value={rollYear}
                onChange={(e) => setRollYear(e.target.value)}
                disabled={busy}
                placeholder="2025"
                className="w-32 rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-xs font-bold text-gray-800 disabled:opacity-50"
              />
              <input
                value={rollLabel}
                onChange={(e) => setRollLabel(e.target.value)}
                disabled={busy}
                placeholder="Revision (optional) — e.g. Final Roll, SSR"
                className="flex-1 rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-xs text-gray-800 disabled:opacity-50"
              />
            </div>
            <p className="text-[11px] text-gray-400 mt-1.5">
              Each year is kept separately — uploading {rollYear || 'a new year'} does not replace an
              earlier roll for this seat. Re-uploading the same year does replace it.
            </p>
          </div>

          {/* 3 — summary */}
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wide text-gray-400 mb-1.5">
              3 · Summary file
            </label>
            <div className={`rounded-xl border-2 border-dashed px-4 py-4 relative transition
              ${summaryRows ? 'border-emerald-200 bg-emerald-50/40' : 'border-gray-200 bg-white'}`}>
              <input ref={summaryRef} type="file" accept=".json" onChange={onSummary} disabled={busy}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-not-allowed" />
              <div className="flex items-center gap-2 pointer-events-none">
                <FileJson className={`h-4 w-4 ${summaryRows ? 'text-emerald-500' : 'text-gray-300'}`} />
                <span className="text-xs font-bold text-gray-800">
                  {summaryRows
                    ? `${summaryFile.name} — ${fmt(summaryRows.length)} booths`
                    : 'Choose <seat>.summary.json'}
                </span>
              </div>
            </div>
          </div>

          {/* 3 — part files */}
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wide text-gray-400 mb-1.5">
              4 · Booth voter files
            </label>
            <div className="grid gap-2 sm:grid-cols-2">
              <div className={`rounded-xl border-2 border-dashed px-4 py-4 relative transition
                ${partFiles.length ? 'border-emerald-200 bg-emerald-50/40' : 'border-gray-200 bg-white'}`}>
                <input ref={filesRef} type="file" accept=".json" multiple onChange={onParts} disabled={busy}
                  className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-not-allowed" />
                <div className="flex items-center gap-2 pointer-events-none">
                  <Upload className={`h-4 w-4 ${partFiles.length ? 'text-emerald-500' : 'text-gray-300'}`} />
                  <span className="text-xs font-bold text-gray-800">Select files</span>
                </div>
              </div>
              <div className="rounded-xl border-2 border-dashed border-gray-200 bg-white px-4 py-4 relative">
                <input ref={dirRef} type="file" webkitdirectory="" directory="" multiple
                  onChange={onParts} disabled={busy}
                  className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-not-allowed" />
                <div className="flex items-center gap-2 pointer-events-none">
                  <FolderOpen className="h-4 w-4 text-gray-300" />
                  <span className="text-xs font-bold text-gray-800">Pick whole folder</span>
                </div>
              </div>
            </div>
            {partFiles.length > 0 && (
              <p className="text-[11px] font-bold text-gray-500 mt-2">
                {fmt(partFiles.length)} booth file(s) ready
                {' · parts '}{partOf(partFiles[0].name)}–{partOf(partFiles[partFiles.length - 1].name)}
              </p>
            )}
            {badNames.length > 0 && (
              <p className="text-[11px] font-bold text-amber-600 mt-1">
                Ignored {badNames.length} file(s) not named like 1.json: {badNames.slice(0, 3).join(', ')}
                {badNames.length > 3 ? '…' : ''}
              </p>
            )}
          </div>

          {/* progress */}
          {busy && (
            <div className="rounded-xl border border-gray-100 bg-white p-4">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[11px] font-bold text-gray-800">
                  {phase === 'creating' ? 'Starting…'
                    : phase === 'committing' ? 'Committing…'
                      : `Uploading batch ${progress.done}/${progress.total}`}
                </span>
                <span className="text-[11px] font-bold text-gray-400">
                  {fmt(progress.voters)} voters staged
                </span>
              </div>
              <div className="h-2 rounded-full bg-gray-100 overflow-hidden">
                <div className="h-full bg-emerald-400 transition-all" style={{ width: `${pct}%` }} />
              </div>
            </div>
          )}

          {note && !err && <p className="text-[11px] font-bold text-amber-600">{note}</p>}

          {/* result */}
          {result && (
            <div className="rounded-xl border border-emerald-100 bg-emerald-50 p-4">
              <div className="flex items-center gap-2 mb-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                <p className="text-xs font-bold text-emerald-800">Roll is live for {result.constituency}</p>
              </div>
              <div className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-4">
                {[
                  ['Booths', fmt(result.boothsUpdated)],
                  ['With roll', fmt(result.boothsWithRoll)],
                  ['Voters', fmt(result.totalVoters)],
                  ['Missing files', fmt(result.missingParts?.length || 0)],
                ].map(([k, v]) => (
                  <div key={k}>
                    <p className="text-[10px] uppercase tracking-wide text-emerald-600">{k}</p>
                    <p className="text-sm font-bold text-emerald-900 tabular-nums">{v}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {rejected.length > 0 && (
            <details className="rounded-xl border border-amber-100 bg-amber-50 p-3">
              <summary className="text-[11px] font-bold text-amber-800 cursor-pointer">
                {rejected.length} file(s) rejected
              </summary>
              <ul className="mt-2 space-y-0.5">
                {rejected.slice(0, 25).map((r, i) => (
                  <li key={i} className="text-[11px] text-amber-800">Part {r.part}: {r.reason}</li>
                ))}
              </ul>
            </details>
          )}

          <div className="flex gap-3 pt-1">
            <button onClick={startUpload} disabled={busy || !summaryRows || !partFiles.length}
              className="flex items-center gap-2 rounded-xl bg-gray-900 px-5 py-2.5 text-xs font-bold text-white transition hover:bg-black disabled:opacity-40 disabled:cursor-not-allowed">
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
              {busy ? 'Working…' : 'Upload & Commit'}
            </button>
            <button onClick={reset} disabled={busy}
              className="flex items-center gap-2 rounded-xl border border-gray-200 bg-white px-5 py-2.5 text-xs font-bold text-gray-600 transition hover:bg-gray-50 disabled:opacity-40">
              <RotateCcw className="h-3.5 w-3.5" /> Reset
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default BoothDataManager;
