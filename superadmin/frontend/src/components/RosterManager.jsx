import React, { useState, useEffect, useMemo, useCallback } from 'react';
import axios from 'axios';
import {
  Upload, Plus, RefreshCw, X, Trash2, Pencil, AlertTriangle, CheckCircle2,
  Loader2, Info, ShieldAlert, Download, ChevronDown, ChevronRight, Users, Save,
} from 'lucide-react';
import Swal from 'sweetalert2';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

const ENTITY_TYPES = ['person', 'party', 'institution', 'scheme'];
const SCOPES = ['state', 'national', 'district'];
const PLATFORMS = ['x', 'instagram', 'facebook', 'youtube', 'telegram', 'other'];
const HANDLE_STATUS = ['verified', 'unverified', 'disputed', 'inactive'];

const CAMP_STYLE = {
  ally: 'bg-green-50 text-green-700 border-green-200',
  opposition: 'bg-red-50 text-red-700 border-red-200',
  neutral: 'bg-gray-100 text-gray-600 border-gray-200',
};

/** The exact shapes the importer accepts — offered as downloads, not just described. */
const CSV_TEMPLATE = [
  'key,name,type,party,role,constituency,district,aliases,derived',
  'revanth-reddy,"A. Revanth Reddy",person,INC,Chief Minister,Kodangal,Vikarabad,"Revanth Reddy|రేవంత్ రెడ్డి",',
  'rival-leader,"Rival Leader",person,RIVALPARTY,MLA,Seat Two,District B,"R. Leader",yes',
  '',
].join('\n');

const JSON_TEMPLATE = JSON.stringify({
  political_config: {
    ally_party_codes: ['INC'],
    opposition_party_codes: ['BJP', 'BRS'],
    client_in_power: true,
  },
  entities: [
    {
      key: 'revanth-reddy',
      canonical: 'A. Revanth Reddy',
      type: 'person',
      party: 'INC',
      role: 'Chief Minister',
      constituency: 'Kodangal',
      aliases: ['Revanth Reddy', 'రేవంత్ రెడ్డి'],
      handles: [{ platform: 'x', handle: '@revanth_anumula', status: 'verified' }],
      is_primary_target: true,
    },
  ],
}, null, 2);

const blankEntity = () => ({
  key: '',
  canonical: '',
  type: 'person',
  party: '',
  alliance: '',
  alignment: '',
  priority: '',
  scope: 'state',
  role: '',
  constituency: '',
  district: '',
  aliases: '',
  handles: [],
  is_primary_target: false,
  is_secondary_target: false,
  derived: false,
});

/** A stored/parsed row -> the form's shape (aliases become editable text). */
const toForm = (e) => ({
  ...blankEntity(),
  ...e,
  party: e.party ? String(e.party).toUpperCase() : '',
  alliance: e.alliance || '',
  alignment: e.alignment || '',
  priority: e.priority === undefined || e.priority === null ? '' : String(e.priority),
  role: e.role || '',
  constituency: e.constituency || '',
  district: e.district || '',
  aliases: Array.isArray(e.aliases) ? e.aliases.join(' | ') : (e.aliases || ''),
  handles: Array.isArray(e.handles)
    ? e.handles.map((h) => ({
      platform: h.platform || 'x', handle: h.handle || '',
      status: h.status || 'unverified', evidence: h.evidence || '',
    }))
    : [],
});

/**
 * The form's shape -> what the API accepts.
 * Blank alignment / priority are OMITTED, never sent as '' — the server derives them, and
 * an empty string would read as an explicit value and fail validation.
 */
const toPayload = (f) => {
  const out = {
    canonical: (f.canonical || '').trim(),
    type: f.type,
    scope: f.scope,
    party: (f.party || '').trim() || null,
    alliance: (f.alliance || '').trim() || null,
    role: (f.role || '').trim() || null,
    constituency: (f.constituency || '').trim() || null,
    district: (f.district || '').trim() || null,
    aliases: String(f.aliases || '').split(/[|\n]/).map((s) => s.trim()).filter(Boolean),
    handles: (f.handles || []).filter((h) => (h.handle || '').trim()),
    is_primary_target: !!f.is_primary_target,
    is_secondary_target: !!f.is_secondary_target,
    derived: !!f.derived,
  };
  if ((f.key || '').trim()) out.key = f.key.trim();
  if (f.alignment) out.alignment = f.alignment;
  if (String(f.priority).trim() !== '') out.priority = Number(f.priority);
  return out;
};

const download = (name, text, mime) => {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
};

/* ── small presentational bits ──────────────────────────────────────────────────────── */

/** The roster -> Candidates sync result, as a short suffix for the save toast. */
const syncNote = (c) => {
  if (!c) return '';
  if (c.error) return ` · candidates NOT synced: ${c.error}`;
  if (c.skipped) return '';
  return ` · candidates: ${c.created} new, ${c.updated} updated, ${c.deactivated} deactivated`;
};

const Field = ({ label, hint, children, className = '' }) => (
  <label className={`block ${className}`}>
    <span className="block text-[11px] font-bold uppercase tracking-wider text-gray-500 mb-1">{label}</span>
    {children}
    {hint && <span className="block mt-1 text-[11px] text-gray-400 leading-snug">{hint}</span>}
  </label>
);

const inputCls = 'w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:border-[#033A66] focus:outline-none';

/**
 * A dropdown with an escape hatch.
 *
 * The closed lists here (roles, party codes) are the ones the server actually recognises, so
 * picking from them cannot produce a value that silently resolves to a default. But neither
 * list is exhaustive — a CSV carries whatever the client's spreadsheet says — so "Other…"
 * drops back to free text rather than making unlisted values unenterable.
 */
const SelectOrOther = ({ label, hint, value, options, onChange, placeholder, noneLabel = '— none —' }) => {
  const known = options.some((o) => o.value === value);
  const [manual, setManual] = useState(!!value && !known);
  const showText = manual || (!!value && !known);

  return (
    <Field label={label} hint={hint}>
      {showText ? (
        <div className="flex gap-2">
          <input className={inputCls} value={value} placeholder={placeholder}
            onChange={(e) => onChange(e.target.value)} />
          <button type="button" onClick={() => { setManual(false); onChange(''); }}
            title="Back to the list"
            className="shrink-0 rounded-lg border border-gray-200 px-3 text-xs font-bold text-gray-500 hover:bg-gray-100">
            List
          </button>
        </div>
      ) : (
        <select className={inputCls} value={value}
          onChange={(e) => {
            if (e.target.value === '__other__') { setManual(true); onChange(''); } else onChange(e.target.value);
          }}>
          <option value="">{noneLabel}</option>
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          <option value="__other__">Other…</option>
        </select>
      )}
    </Field>
  );
};

const Camp = ({ value }) => (
  <span className={`inline-block rounded-md border px-2 py-0.5 text-[11px] font-bold uppercase ${CAMP_STYLE[value] || CAMP_STYLE.neutral}`}>
    {value || '—'}
  </span>
);

/** The validation gate's verdict. Errors block a write; warnings never do. */
const GatePanel = ({ gate, compact = false }) => {
  if (!gate) return null;
  const { ok, errors = [], warnings = [], stats } = gate;
  return (
    <div className={`rounded-xl border ${ok ? 'border-green-200 bg-green-50/60' : 'border-red-200 bg-red-50/60'} p-4`}>
      <div className="flex items-center gap-2">
        {ok
          ? <CheckCircle2 className="h-4 w-4 text-green-600" />
          : <ShieldAlert className="h-4 w-4 text-red-600" />}
        <span className={`text-sm font-bold ${ok ? 'text-green-800' : 'text-red-800'}`}>
          {ok ? 'Roster passes validation' : `Roster blocked — ${errors.length} problem${errors.length === 1 ? '' : 's'} to fix`}
        </span>
      </div>

      {stats && !compact && (
        <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[11px] text-gray-600">
          <span><b>{stats.entities ?? 0}</b> entities</span>
          <span><b>{stats.allies ?? 0}</b> ally</span>
          <span><b>{stats.opposition ?? 0}</b> opposition</span>
          <span><b>{stats.neutral ?? 0}</b> neutral</span>
          <span><b>{stats.aliases ?? 0}</b> aliases</span>
          {stats.handles !== undefined && <span><b>{stats.handles}</b> handles</span>}
        </div>
      )}

      {errors.length > 0 && (
        <ul className="mt-3 space-y-1.5">
          {errors.map((e, i) => (
            <li key={`${e.code}-${i}`} className="text-xs text-red-800 leading-snug">
              <span className="font-mono font-bold">{e.code}</span> — {e.message}
            </li>
          ))}
        </ul>
      )}

      {warnings.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-xs font-bold text-amber-700">
            {warnings.length} warning{warnings.length === 1 ? '' : 's'} (these do not block saving)
          </summary>
          <ul className="mt-2 space-y-1.5">
            {warnings.map((w, i) => (
              <li key={`${w.code}-${i}`} className="text-xs text-amber-800 leading-snug">
                <span className="font-mono font-bold">{w.code}</span> — {w.message}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
};

/** What the formats are and what the columns mean. Collapsed by default. */
const Instructions = () => {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-xl border border-blue-200 bg-blue-50/50">
      <button onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 px-4 py-3 text-left">
        {open ? <ChevronDown className="h-4 w-4 text-blue-700" /> : <ChevronRight className="h-4 w-4 text-blue-700" />}
        <Info className="h-4 w-4 text-blue-700" />
        <span className="text-sm font-bold text-blue-900">How to prepare the roster file</span>
      </button>

      {open && (
        <div className="space-y-4 border-t border-blue-200 px-4 py-4 text-xs leading-relaxed text-gray-700">
          <p>
            The roster is the list of people, parties, institutions and schemes that sentiment
            analysis recognises in a post. A post that mentions nobody on this list is still
            stored, but it gets no stance verdict — so the roster is what makes analysis work.
          </p>

          <div>
            <p className="font-bold text-gray-900">Every entity needs a camp, and a camp is never guessed</p>
            <p className="mt-1">
              Whether an entity is <b>ally</b> or <b>opposition</b> is read from this tenant&apos;s own
              party lists, not from the party&apos;s name — the same party is the ally in one state and
              the opposition in the next. So each row&apos;s <code className="rounded bg-white px-1">party</code> code
              must appear in this tenant&apos;s ally or opposition list — set those in the <b>Camp
              lists</b> panel above — or the row needs an explicit <code className="rounded bg-white px-1">alignment</code>.
              Rows whose camp cannot be settled are listed as rejected and are not saved.
            </p>
          </div>

          <div>
            <p className="font-bold text-gray-900">CSV — for bulk lists such as all MLAs</p>
            <p className="mt-1">
              First row is the header. Columns:
              <code className="mx-1 rounded bg-white px-1">key, name, type, party, role, constituency, district, aliases, derived</code>
            </p>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              <li><b>name</b> is the only required column.</li>
              <li><b>key</b> is the permanent id. Leave it blank and it is generated from the name
                (&quot;D. K. Shivakumar&quot; becomes <code className="rounded bg-white px-1">d-k-shivakumar</code>).
                Set it yourself when you want a shorter one — and keep it stable, because stored
                verdicts point at it.</li>
              <li><b>type</b> is person, party, institution or scheme. Institutions (police,
                Election Commission, courts) are neutral for every tenant.</li>
              <li><b>aliases</b> are separated by <code className="rounded bg-white px-1">|</code>.
                Include nicknames, initials and the native script spelling — only what is listed
                here will match in a post.</li>
              <li><b>derived</b> — put <code className="rounded bg-white px-1">yes</code> for rows
                generated from election data rather than entered by hand.</li>
            </ul>
          </div>

          <div>
            <p className="font-bold text-gray-900">JSON — for the full field set</p>
            <p className="mt-1">
              An object with <code className="rounded bg-white px-1">entities</code>, and optionally a
              <code className="mx-1 rounded bg-white px-1">political_config</code> patch carrying the camp
              lists. JSON additionally supports social handles, alliance, scope and a priority override.
            </p>
          </div>

          <div>
            <p className="font-bold text-gray-900">One entity must be the primary target</p>
            <p className="mt-1">
              The primary target is the client — the person the &quot;good for us / bad for us&quot;
              verdict is about. Validation refuses a roster with none, or with more than one.
            </p>
          </div>

          <p className="rounded-lg bg-white/70 p-3">
            Nothing is written until you press <b>Commit</b>. Upload, read the parsed rows, fix
            anything wrong in the table, then commit.
          </p>

          <div className="flex flex-wrap gap-2">
            <button onClick={() => download('roster-template.csv', CSV_TEMPLATE, 'text/csv')}
              className="flex items-center gap-1.5 rounded-lg border border-blue-300 bg-white px-3 py-1.5 text-xs font-bold text-blue-800 hover:bg-blue-50">
              <Download className="h-3.5 w-3.5" /> CSV template
            </button>
            <button onClick={() => download('roster-template.json', JSON_TEMPLATE, 'application/json')}
              className="flex items-center gap-1.5 rounded-lg border border-blue-300 bg-white px-3 py-1.5 text-xs font-bold text-blue-800 hover:bg-blue-50">
              <Download className="h-3.5 w-3.5" /> JSON template
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

/* ── the add/edit form ──────────────────────────────────────────────────────────────── */

/**
 * What the server will actually store, shown live.
 *
 * Derived BY THE SERVER, on the same code path the save uses — never recomputed here. A
 * browser-side copy of the key/camp/priority rules would drift and then quietly show a camp
 * the save does not store, which is worse than showing nothing.
 */
const DerivedStrip = ({ derived, errors, busy }) => {
  if (errors && errors.length) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3">
        <p className="text-[11px] font-bold uppercase tracking-wider text-red-700">Cannot be saved yet</p>
        <ul className="mt-1.5 space-y-1">
          {errors.map((m, i) => <li key={i} className="text-xs leading-snug text-red-800">{m}</li>)}
        </ul>
      </div>
    );
  }
  if (!derived) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-xs text-gray-400">
        {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
        {busy ? 'Working out how this will be stored…' : 'Type a name to see how this will be stored.'}
      </div>
    );
  }
  return (
    <div className="rounded-xl border border-gray-200 bg-gray-50 px-4 py-3">
      <p className="text-[11px] font-bold uppercase tracking-wider text-gray-500">
        Will be stored as {busy && <Loader2 className="ml-1 inline h-3 w-3 animate-spin" />}
      </p>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-6 gap-y-1.5 text-xs">
        <span className="font-mono text-gray-700">{derived.key}</span>
        <span className="flex items-center gap-1.5 text-gray-500">camp <Camp value={derived.alignment} /></span>
        <span className="text-gray-500">priority <b className="text-gray-800">{derived.priority}</b></span>
        <span className="text-gray-500">
          <b className="text-gray-800">{(derived.aliases || []).length}</b> alias{(derived.aliases || []).length === 1 ? '' : 'es'}
        </span>
      </div>
    </div>
  );
};

const Section = ({ title, children }) => (
  <div className="space-y-4">
    <p className="text-[11px] font-black uppercase tracking-widest text-gray-400">{title}</p>
    {children}
  </div>
);

const EntityForm = ({ initial, config, roleOptions, constituencies, onCancel, onSave, saving, derive }) => {
  const [f, setF] = useState(() => toForm(initial || {}));
  const [advanced, setAdvanced] = useState(false);
  const [derived, setDerived] = useState(null);
  const [derivedErrors, setDerivedErrors] = useState([]);
  const [deriving, setDeriving] = useState(false);

  const set = (k, v) => setF((p) => ({ ...p, [k]: v }));
  const isEdit = !!(initial && initial.key);

  const setHandle = (i, k, v) => setF((p) => ({
    ...p, handles: p.handles.map((h, j) => (j === i ? { ...h, [k]: v } : h)),
  }));

  // Ask the server how this row resolves, debounced. One round trip per pause in typing.
  useEffect(() => {
    if (!f.canonical.trim()) { setDerived(null); setDerivedErrors([]); return undefined; }
    setDeriving(true);
    const t = setTimeout(async () => {
      const out = await derive(toPayload(f));
      setDerived(out.row);
      setDerivedErrors(out.errors);
      setDeriving(false);
    }, 450);
    return () => clearTimeout(t);
  }, [f, derive]);

  const isPerson = f.type === 'person';
  const isInstitution = f.type === 'institution';

  // Only codes in this tenant's camp lists can resolve to a camp, so offering exactly those
  // makes the commonest rejection ("party X is in neither list") unreachable by mistake.
  const partyOptions = [
    ...(config.ally_party_codes || []).map((c) => ({ value: c, label: `${c} — ally` })),
    ...(config.opposition_party_codes || []).map((c) => ({ value: c, label: `${c} — opposition` })),
  ];
  const roleChoices = (roleOptions || []).map((o) => ({
    value: o.label, label: `${o.label}  ·  priority ${o.priority}`,
  }));

  // An MP holds a PARLIAMENTARY seat (several ACs); an MLA holds one assembly seat. Offering
  // the AC list to an MP would record a factually wrong constituency, so the list follows the
  // role. Names come from the same source the booth-roll importer uses.
  const wantsPc = /member of parliament|mp/i.test(f.role || '');
  const acList = (constituencies && constituencies.acs) || [];
  const pcList = (constituencies && constituencies.pcs) || [];
  const seatChoices = (wantsPc ? pcList : acList).map((c) => ({
    value: c.name, label: c.district ? `${c.name} — ${c.district}` : c.name,
  }));
  const overridden = !!f.key || !!f.alignment || String(f.priority).trim() !== ''
    || !!f.alliance || f.scope !== 'state' || !!f.district || f.derived || f.handles.length > 0;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 sm:p-8">
      <div className="w-full max-w-3xl rounded-2xl bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-gray-100 px-6 py-4">
          <h3 className="text-sm font-bold uppercase tracking-widest text-gray-800">
            {isEdit ? `Edit ${initial.canonical}` : 'Add entity'}
          </h3>
          <button onClick={onCancel} className="rounded-lg p-1 text-gray-400 hover:bg-gray-100">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-6 px-6 py-5">
          <Section title="Who this is">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <Field label="Name *" className="sm:col-span-2"
                hint="The canonical spelling, as it should appear in reports.">
                <input className={inputCls} value={f.canonical} autoFocus
                  placeholder="A. Revanth Reddy"
                  onChange={(e) => set('canonical', e.target.value)} />
              </Field>
              <Field label="Type">
                <select className={inputCls} value={f.type} onChange={(e) => set('type', e.target.value)}>
                  <option value="person">Person</option>
                  <option value="party">Party</option>
                  <option value="institution">Institution</option>
                  <option value="scheme">Scheme</option>
                </select>
              </Field>
            </div>

            {isInstitution ? (
              <div className="rounded-xl border border-gray-200 bg-gray-50 px-4 py-3 text-xs text-gray-600">
                Institutions — police, the Election Commission, courts, a Governor — are
                <b> neutral for every tenant</b>. Attacking one is neither good nor bad for
                your client, so they take no party and no camp.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <SelectOrOther label="Party" value={f.party} options={partyOptions}
                  noneLabel={partyOptions.length ? '— pick a party —' : '— no camp lists set —'}
                  placeholder="INC" onChange={(v) => set('party', v.toUpperCase())}
                  hint={partyOptions.length
                    ? "From this tenant's camp lists. The camp follows from this."
                    : 'Set the camp lists above first — until then no party can be placed in a camp.'} />
                {isPerson && (
                  <SelectOrOther label="Role" value={f.role} options={roleChoices}
                    noneLabel="— none —" placeholder="e.g. District President"
                    onChange={(v) => set('role', v)}
                    hint="Sets the priority — which entity a post naming several people is scored on." />
                )}
              </div>
            )}

            {isPerson && (
              <SelectOrOther
                label={wantsPc ? 'Parliamentary constituency' : 'Assembly constituency'}
                value={f.constituency} options={seatChoices}
                noneLabel={seatChoices.length ? '— none —' : '— no map data for this state —'}
                placeholder={wantsPc ? 'parliamentary seat' : 'assembly seat'}
                onChange={(v) => set('constituency', v)}
                hint={seatChoices.length
                  ? (wantsPc
                    ? 'Parliamentary seats for this state. An MP covers several assembly segments.'
                    : 'Assembly seats for this state — the same list booth rolls are imported against.')
                  : 'Optional. Used for location tagging.'} />
            )}
          </Section>

          <Section title="How posts will match this entity">
            <Field label="Aliases"
              hint="Separate with | or one per line. Only what is listed here will match — add nicknames, initials and the native-script spelling, or posts using them stay invisible.">
              <textarea className={`${inputCls} h-24 resize-y`} value={f.aliases}
                onChange={(e) => set('aliases', e.target.value)}
                placeholder={'Revanth Reddy | రేవంత్ రెడ్డి | Revanth'} />
            </Field>
          </Section>

          <Section title="What this entity is to your client">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className={`flex items-start gap-2.5 rounded-xl border p-3.5 text-xs cursor-pointer transition
                ${f.is_primary_target ? 'border-[#E05F27] bg-orange-50/60' : 'border-gray-200 hover:border-gray-300'}`}>
                <input type="checkbox" className="mt-0.5" checked={f.is_primary_target}
                  onChange={(e) => set('is_primary_target', e.target.checked)} />
                <span>
                  <b>This is the client</b>
                  <span className="block text-[11px] leading-snug text-gray-500">
                    The person every &quot;good for us / bad for us&quot; verdict is measured about.
                    Exactly one entity may hold this.
                  </span>
                </span>
              </label>
              <label className={`flex items-start gap-2.5 rounded-xl border p-3.5 text-xs cursor-pointer transition
                ${f.is_secondary_target ? 'border-gray-400 bg-gray-50' : 'border-gray-200 hover:border-gray-300'}`}>
                <input type="checkbox" className="mt-0.5" checked={f.is_secondary_target}
                  onChange={(e) => set('is_secondary_target', e.target.checked)} />
                <span>
                  <b>Also tracked closely</b>
                  <span className="block text-[11px] leading-snug text-gray-500">
                    Usually the client&apos;s own party. Any number may hold this.
                  </span>
                </span>
              </label>
            </div>
          </Section>

          <DerivedStrip derived={derived} errors={derivedErrors} busy={deriving} />

          {/* Everything below is rarely needed — it overrides what the server just worked out. */}
          <div className="border-t border-gray-100 pt-4">
            <button type="button" onClick={() => setAdvanced((a) => !a)}
              className="flex items-center gap-1.5 text-xs font-bold text-gray-500 hover:text-gray-800">
              {advanced ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              Advanced — overrides, handles, scope
              {!advanced && overridden && (
                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">in use</span>
              )}
            </button>

            {advanced && (
              <div className="mt-4 space-y-5">
                <p className="rounded-lg bg-gray-50 px-3 py-2 text-[11px] leading-snug text-gray-500">
                  Leave these alone unless you have a reason. Each one overrides something the
                  server works out correctly on its own.
                </p>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <Field label="Key"
                    hint={isEdit
                      ? 'The permanent id. Changing it makes a DIFFERENT entity and orphans stored verdicts.'
                      : 'Blank = generated from the name.'}>
                    <input className={`${inputCls} font-mono`} value={f.key}
                      onChange={(e) => set('key', e.target.value)} />
                  </Field>
                  <Field label="Camp override"
                    hint="Only for someone with no party. Otherwise the party code and this tenant's lists decide.">
                    <select className={inputCls} value={f.alignment} onChange={(e) => set('alignment', e.target.value)}>
                      <option value="">Derive from party</option>
                      <option value="ally">ally</option>
                      <option value="opposition">opposition</option>
                      <option value="neutral">neutral</option>
                    </select>
                  </Field>
                  <Field label="Priority override" hint="Blank = from the role. Higher wins when a post names several people.">
                    <input className={inputCls} type="number" value={f.priority}
                      onChange={(e) => set('priority', e.target.value)} />
                  </Field>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <Field label="Alliance" hint="For an independent, the front they sit with.">
                    <input className={inputCls} value={f.alliance}
                      onChange={(e) => set('alliance', e.target.value)} />
                  </Field>
                  <Field label="Scope">
                    <select className={inputCls} value={f.scope} onChange={(e) => set('scope', e.target.value)}>
                      {SCOPES.map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </Field>
                  <Field label="District">
                    <input className={inputCls} value={f.district}
                      onChange={(e) => set('district', e.target.value)} />
                  </Field>
                </div>

                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-gray-500">Social handles</span>
                    <button type="button"
                      onClick={() => setF((p) => ({ ...p, handles: [...p.handles, { platform: 'x', handle: '', status: 'unverified', evidence: '' }] }))}
                      className="flex items-center gap-1 text-xs font-bold text-[#033A66] hover:underline">
                      <Plus className="h-3 w-3" /> Add handle
                    </button>
                  </div>
                  {f.handles.length === 0 && (
                    <p className="text-[11px] text-gray-400">
                      None. Handles let the engine recognise who WROTE a post, not just who it mentions.
                    </p>
                  )}
                  <div className="space-y-2">
                    {f.handles.map((h, i) => (
                      <div key={i} className="flex flex-wrap items-center gap-2 rounded-lg border border-gray-200 p-2">
                        <select className="rounded-md border border-gray-200 px-2 py-1.5 text-xs"
                          value={h.platform} onChange={(e) => setHandle(i, 'platform', e.target.value)}>
                          {PLATFORMS.map((p) => <option key={p} value={p}>{p}</option>)}
                        </select>
                        <input className="min-w-[150px] flex-1 rounded-md border border-gray-200 px-2 py-1.5 font-mono text-xs"
                          placeholder="@handle" value={h.handle}
                          onChange={(e) => setHandle(i, 'handle', e.target.value)} />
                        <select className="rounded-md border border-gray-200 px-2 py-1.5 text-xs"
                          value={h.status} onChange={(e) => setHandle(i, 'status', e.target.value)}>
                          {HANDLE_STATUS.map((s) => <option key={s} value={s}>{s}</option>)}
                        </select>
                        <input className="min-w-[120px] flex-1 rounded-md border border-gray-200 px-2 py-1.5 text-xs"
                          placeholder="evidence (optional)" value={h.evidence}
                          onChange={(e) => setHandle(i, 'evidence', e.target.value)} />
                        <button type="button" onClick={() => setF((p) => ({ ...p, handles: p.handles.filter((_, j) => j !== i) }))}
                          className="rounded-md p-1 text-gray-400 hover:bg-red-50 hover:text-red-600">
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                <label className="flex items-start gap-2 text-xs">
                  <input type="checkbox" className="mt-0.5" checked={f.derived}
                    onChange={(e) => set('derived', e.target.checked)} />
                  <span>
                    <b>Derived row</b>
                    <span className="block text-[11px] text-gray-500">
                      Generated from election data rather than entered by hand. Suppresses the
                      &quot;no aliases&quot; warning for bulk MLA imports.
                    </span>
                  </span>
                </label>
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-gray-100 px-6 py-4">
          <button onClick={onCancel} className="rounded-lg px-4 py-2 text-xs font-bold text-gray-500 hover:bg-gray-100">
            Cancel
          </button>
          <button onClick={() => onSave(toPayload(f), isEdit ? initial.key : null)}
            disabled={saving || !f.canonical.trim() || derivedErrors.length > 0}
            className="flex items-center gap-2 rounded-lg bg-[#033A66] px-5 py-2 text-xs font-bold text-white disabled:opacity-40">
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {isEdit ? 'Save changes' : 'Add entity'}
          </button>
        </div>
      </div>
    </div>
  );
};

/* ── main ───────────────────────────────────────────────────────────────────────────── */

const RosterManager = ({ tenantId, type, tenant }) => {
  const apiBase = `${API_URL}/api/tenants/${tenantId}/${type}/roster`;
  const authHeaders = useMemo(
    () => ({ Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` }),
    [],
  );

  const [entities, setEntities] = useState([]);
  const [config, setConfig] = useState({});
  const [gate, setGate] = useState(null);
  const [rosterSet, setRosterSet] = useState(false);
  const [roleOptions, setRoleOptions] = useState([]);   // the role ladder, served by the API
  const [constituencies, setConstituencies] = useState({ acs: [], pcs: [] });
  const [validatedAt, setValidatedAt] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState(null);

  // upload / preview
  const [showUpload, setShowUpload] = useState(false);
  const [text, setText] = useState('');
  const [format, setFormat] = useState('csv');
  const [fileName, setFileName] = useState('');
  const [mode, setMode] = useState('merge');
  const [preview, setPreview] = useState(null);   // { rows, rejected, gate, ... }
  const [dirty, setDirty] = useState(false);      // rows edited since the last re-check
  const [busy, setBusy] = useState('');           // '' | 'preview' | 'commit' | 'entity'

  // single-entity form
  const [formFor, setFormFor] = useState(null);   // null | {} | an entity

  // camp lists — nothing else in the Super Admin UI can set these, and no entity can be
  // placed in a camp without them, so the roster screen owns them.
  const [campsOpen, setCampsOpen] = useState(false);
  const [camps, setCamps] = useState({ ally: '', opposition: '', client_in_power: true });

  const showToast = (msg, kind = 'success') => {
    setToast({ msg, kind });
    setTimeout(() => setToast(null), 4000);
  };

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true); else setLoading(true);
    setError('');
    try {
      const res = await axios.get(apiBase, { headers: authHeaders });
      setEntities(res.data?.entities || []);
      setConfig(res.data?.config || {});
      setGate(res.data?.gate || null);
      setRoleOptions(res.data?.role_options || []);
      setConstituencies(res.data?.constituencies || { acs: [], pcs: [] });
      setRosterSet(!!res.data?.roster_set);
      setValidatedAt(res.data?.roster_validated_at || null);
      const cfg = res.data?.config || {};
      setCamps({
        ally: (cfg.ally_party_codes || []).join(', '),
        opposition: (cfg.opposition_party_codes || []).join(', '),
        client_in_power: cfg.client_in_power !== false,
      });
      // Open the editor unprompted when the lists are missing — without them every
      // upload is rejected, so there is nothing else useful to do on this screen.
      if (!(cfg.ally_party_codes || []).length) setCampsOpen(true);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load the roster');
      setEntities([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [apiBase, authHeaders]);

  useEffect(() => { load(); }, [load]);

  /* ── upload ─────────────────────────────────────────────────────────────────── */

  const onFile = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const body = await file.text();
    setText(body);
    setFileName(file.name);
    setFormat(/\.json$/i.test(file.name) ? 'json' : 'csv');
    setPreview(null);
    setDirty(false);
    e.target.value = '';
  };

  const runPreview = async () => {
    setBusy('preview');
    try {
      const res = await axios.post(`${apiBase}/preview`, { text, format, mode }, { headers: authHeaders });
      setPreview(res.data);
      setDirty(false);
      if (!res.data.rows?.length) showToast('Nothing could be parsed from that file', 'error');
    } catch (err) {
      showToast(err.response?.data?.message || 'Could not parse the file', 'error');
    } finally {
      setBusy('');
    }
  };

  // Re-run the SAME gate over the rows as edited, so what is shown is what a commit will decide.
  const recheck = async () => {
    setBusy('preview');
    try {
      const res = await axios.post(`${apiBase}/preview`, { rows: preview.rows, mode }, { headers: authHeaders });
      setPreview({ ...res.data, configPatch: preview.configPatch });
      setDirty(false);
    } catch (err) {
      showToast(err.response?.data?.message || 'Re-check failed', 'error');
    } finally {
      setBusy('');
    }
  };

  const editRow = (i, patch) => {
    setPreview((p) => ({ ...p, rows: p.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) }));
    setDirty(true);
  };

  const dropRow = (i) => {
    setPreview((p) => ({ ...p, rows: p.rows.filter((_, j) => j !== i) }));
    setDirty(true);
  };

  const commit = async () => {
    const blocked = !preview.gate?.ok || dirty;
    if (mode === 'replace') {
      const ok = await Swal.fire({
        title: 'Replace the whole roster?',
        html: `Every entity not in these ${preview.rows.length} rows will be deactivated. `
          + 'Their rows are kept, so stored verdicts still resolve, but they stop matching new posts.',
        icon: 'warning',
        showCancelButton: true,
        confirmButtonText: 'Replace',
        confirmButtonColor: '#E05F27',
      });
      if (!ok.isConfirmed) return;
    }

    let force = false;
    if (blocked) {
      const ok = await Swal.fire({
        title: dirty && preview.gate?.ok ? 'Rows changed since the last check' : 'Validation is not passing',
        html: dirty && preview.gate?.ok
          ? 'The rows were edited after the last check, so the gate will be re-run on the server. '
            + 'If it refuses, nothing is written.'
          : 'Saving anyway keeps the data but leaves roster-based analysis <b>off</b> for this tenant '
            + 'until validation passes.',
        icon: 'warning',
        showCancelButton: true,
        confirmButtonText: 'Save anyway',
        confirmButtonColor: '#E05F27',
      });
      if (!ok.isConfirmed) return;
      force = !preview.gate?.ok;
    }

    setBusy('commit');
    try {
      const res = await axios.post(`${apiBase}/commit`, {
        rows: preview.rows, configPatch: preview.configPatch || null, mode, force,
      }, { headers: authHeaders });

      showToast((res.data.message || 'Roster saved') + syncNote(res.data.candidates));
      if (res.data.campChanges?.length) {
        Swal.fire({
          title: 'Camp changes recorded',
          html: res.data.campChanges
            .map((c) => `<div><b>${c.canonical}</b>: ${c.from} → ${c.to}</div>`).join(''),
          icon: 'info',
        });
      }
      setPreview(null);
      setText('');
      setFileName('');
      setShowUpload(false);
      load(true);
    } catch (err) {
      const d = err.response?.data;
      if (d?.gate) {
        setPreview((p) => ({ ...p, gate: d.gate }));
        showToast('Refused — see the problems listed above', 'error');
      } else if (d?.errors) {
        showToast(d.errors[0] || d.message || 'Commit failed', 'error');
      } else {
        showToast(d?.message || 'Commit failed', 'error');
      }
    } finally {
      setBusy('');
    }
  };

  const saveCamps = async () => {
    setBusy('camps');
    try {
      const res = await axios.put(`${apiBase}/camps`, {
        ally_party_codes: camps.ally,
        opposition_party_codes: camps.opposition,
        client_in_power: camps.client_in_power,
      }, { headers: authHeaders });

      showToast(res.data.message || 'Camp lists saved');
      if (res.data.contradictions?.length) {
        Swal.fire({
          title: 'Some entities are now on the wrong side',
          html: `${res.data.contradictions.map((c) => c.message).join('<br/><br/>')}`
            + '<br/><br/>Their stored camp was <b>not</b> changed automatically — that would rewrite '
            + 'the meaning of every verdict already recorded about them. Re-commit the roster '
            + '(or edit those entities) to settle it.',
          icon: 'warning',
        });
      }
      setCampsOpen(false);
      load(true);
    } catch (err) {
      showToast(err.response?.data?.message || 'Could not save the camp lists', 'error');
    } finally {
      setBusy('');
    }
  };

  /**
   * Ask the server how one in-progress row resolves. Same endpoint, same normalisation and
   * same camp rules the save will apply — so what the form shows is what gets stored.
   */
  const derive = useCallback(async (payload) => {
    try {
      const res = await axios.post(`${apiBase}/preview`, { rows: [payload] }, { headers: authHeaders });
      if (res.data.rows?.length) return { row: res.data.rows[0], errors: [] };
      return { row: null, errors: res.data.rejected?.[0]?.errors || res.data.parseErrors || [] };
    } catch (err) {
      // A failed probe must not block typing — the save re-validates server-side anyway.
      return { row: null, errors: [] };
    }
  }, [apiBase, authHeaders]);

  /* ── single entity ──────────────────────────────────────────────────────────── */

  const saveEntity = async (entity, key) => {
    setBusy('entity');
    try {
      const url = key ? `${apiBase}/entity/${encodeURIComponent(key)}` : `${apiBase}/entity`;
      const res = key
        ? await axios.put(url, { entity }, { headers: authHeaders })
        : await axios.post(url, { entity }, { headers: authHeaders });
      showToast((res.data.message || 'Saved') + syncNote(res.data.candidates));
      setFormFor(null);
      load(true);
    } catch (err) {
      const d = err.response?.data;
      const why = d?.gate?.errors?.map((e) => e.message).join(' ') || d?.errors?.join(' ') || d?.message;
      Swal.fire({ title: 'Not saved', text: why || 'Save failed', icon: 'error' });
    } finally {
      setBusy('');
    }
  };

  const removeEntity = async (e) => {
    const ok = await Swal.fire({
      title: `Remove ${e.canonical}?`,
      text: 'The row is kept and deactivated, so stored verdicts still resolve — it just stops matching new posts.',
      icon: 'warning',
      showCancelButton: true,
      confirmButtonText: 'Remove',
      confirmButtonColor: '#E05F27',
    });
    if (!ok.isConfirmed) return;

    try {
      const res = await axios.delete(`${apiBase}/entity/${encodeURIComponent(e.key)}`, { headers: authHeaders });
      showToast((res.data.message || 'Removed') + syncNote(res.data.candidates));
      load(true);
    } catch (err) {
      const d = err.response?.data;
      if (d?.gate) {
        const forced = await Swal.fire({
          title: 'That would break the roster',
          html: `${d.gate.errors.map((x) => x.message).join('<br/>')}`
            + '<br/><br/>Removing anyway leaves roster-based analysis <b>off</b> until it is fixed.',
          icon: 'warning',
          showCancelButton: true,
          confirmButtonText: 'Remove anyway',
          confirmButtonColor: '#E05F27',
        });
        if (!forced.isConfirmed) return;
        try {
          const res2 = await axios.delete(
            `${apiBase}/entity/${encodeURIComponent(e.key)}?force=true`, { headers: authHeaders },
          );
          showToast(res2.data.message || 'Removed');
          load(true);
        } catch (err2) {
          showToast(err2.response?.data?.message || 'Remove failed', 'error');
        }
      } else {
        showToast(d?.message || 'Remove failed', 'error');
      }
    }
  };

  /* ── render ─────────────────────────────────────────────────────────────────── */

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-2xl border border-gray-100 bg-white py-16 text-sm text-gray-400">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading roster…
      </div>
    );
  }

  const campsConfigured = (config.ally_party_codes || []).length > 0
    || (config.opposition_party_codes || []).length > 0;

  return (
    <div className="space-y-5">
      {toast && (
        <div className={`rounded-xl border px-4 py-3 text-sm font-semibold
          ${toast.kind === 'error' ? 'border-red-200 bg-red-50 text-red-800' : 'border-green-200 bg-green-50 text-green-800'}`}>
          {toast.msg}
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
        </div>
      )}

      {/* header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-gray-400" />
            <h3 className="text-sm font-bold uppercase tracking-widest text-gray-800">Stance Roster</h3>
            <span className={`rounded-md border px-2 py-0.5 text-[11px] font-bold uppercase
              ${rosterSet ? 'border-green-200 bg-green-50 text-green-700' : 'border-amber-200 bg-amber-50 text-amber-700'}`}>
              {rosterSet ? 'Analysis on' : 'Analysis off'}
            </span>
          </div>
          <p className="mt-1 text-xs text-gray-500">
            {entities.length} active {entities.length === 1 ? 'entity' : 'entities'}
            {validatedAt && ` · last validated ${new Date(validatedAt).toLocaleString('en-IN')}`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button onClick={() => load(true)} disabled={refreshing}
            className="flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs font-bold text-gray-600 hover:border-gray-300">
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
          </button>
          <button onClick={() => setShowUpload((s) => !s)}
            className="flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs font-bold text-gray-600 hover:border-gray-300">
            <Upload className="h-3.5 w-3.5" /> {showUpload ? 'Hide upload' : 'Upload file'}
          </button>
          <button onClick={() => setFormFor({})}
            className="flex items-center gap-1.5 rounded-lg bg-[#033A66] px-4 py-2 text-xs font-bold text-white">
            <Plus className="h-3.5 w-3.5" /> Add entity
          </button>
        </div>
      </div>

      {!rosterSet && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Roster-based analysis is <b>off</b> for this tenant. Posts are still collected and
            stored, but they get no stance verdict until the roster passes validation.
          </span>
        </div>
      )}

      {/* Camp lists. Every entity's alignment is derived from these, so this is the first
          thing to set on a new tenant and the reason an empty roster cannot be filled. */}
      <div className={`rounded-xl border ${campsConfigured ? 'border-gray-200 bg-white' : 'border-red-200 bg-red-50/60'}`}>
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <div className="flex items-start gap-2">
            <ShieldAlert className={`mt-0.5 h-4 w-4 shrink-0 ${campsConfigured ? 'text-gray-400' : 'text-red-600'}`} />
            <div className="text-xs">
              <p className={`font-bold ${campsConfigured ? 'text-gray-800' : 'text-red-900'}`}>Camp lists</p>
              {campsConfigured ? (
                <p className="mt-0.5 text-gray-600">
                  Ally: <b>{(config.ally_party_codes || []).join(', ') || 'none'}</b>
                  {' · '}Opposition: <b>{(config.opposition_party_codes || []).join(', ') || 'none'}</b>
                  {' · '}Client is <b>{config.client_in_power === false ? 'in opposition' : 'in power'}</b>
                </p>
              ) : (
                <p className="mt-0.5 text-red-900">
                  Not set. Until they are, no entity can be placed in a camp and every upload
                  will be rejected.
                </p>
              )}
            </div>
          </div>
          <button onClick={() => setCampsOpen((o) => !o)}
            className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-bold text-gray-600 hover:border-gray-300">
            {campsOpen ? 'Close' : campsConfigured ? 'Edit' : 'Set them now'}
          </button>
        </div>

        {campsOpen && (
          <div className="space-y-4 border-t border-gray-200/70 px-4 py-4">
            <p className="text-[11px] leading-relaxed text-gray-600">
              Party codes, comma separated — short codes as they appear in your roster file
              (INC, BJP, BRS, TDP…). These are specific to this client: the same party is the
              ally in one state and the opposition in the next, so never copy them from
              another tenant.
            </p>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Ally party codes *" hint="The client's own party, plus any alliance partners.">
                <input className={inputCls} value={camps.ally} placeholder="INC"
                  onChange={(e) => setCamps((c) => ({ ...c, ally: e.target.value.toUpperCase() }))} />
              </Field>
              <Field label="Opposition party codes" hint="Everyone the client runs against.">
                <input className={inputCls} value={camps.opposition} placeholder="BJP, BRS"
                  onChange={(e) => setCamps((c) => ({ ...c, opposition: e.target.value.toUpperCase() }))} />
              </Field>
            </div>

            <label className="flex items-start gap-2 rounded-xl bg-gray-50 p-3 text-xs">
              <input type="checkbox" className="mt-0.5" checked={camps.client_in_power}
                onChange={(e) => setCamps((c) => ({ ...c, client_in_power: e.target.checked }))} />
              <span>
                <b>The client is in power</b>
                <span className="block text-[11px] text-gray-500">
                  Tick when the client&apos;s side forms the government. It decides whether an attack
                  on &quot;the government&quot; is an attack on the client or on their opponents —
                  getting it wrong inverts those verdicts.
                </span>
              </span>
            </label>

            <div className="flex items-center gap-2">
              <button onClick={saveCamps} disabled={busy === 'camps' || !camps.ally.trim()}
                className="flex items-center gap-2 rounded-lg bg-[#033A66] px-5 py-2 text-xs font-bold text-white disabled:opacity-40">
                {busy === 'camps' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                Save camp lists
              </button>
              {campsConfigured && (
                <span className="text-[11px] text-amber-700">
                  Changing these does not move entities already in the roster — you will be told
                  which ones no longer fit.
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      <GatePanel gate={gate} />

      {/* ── upload panel ── */}
      {showUpload && (
        <div className="space-y-4 rounded-2xl border border-gray-200 bg-white p-5">
          <Instructions />

          <div className="flex flex-wrap items-end gap-3">
            <Field label="File" className="min-w-[220px] flex-1">
              <input type="file" accept=".csv,.json,text/csv,application/json" onChange={onFile}
                className="w-full rounded-lg border border-gray-200 px-3 py-1.5 text-xs file:mr-3 file:rounded-md file:border-0 file:bg-gray-100 file:px-3 file:py-1.5 file:text-xs file:font-bold" />
            </Field>
            <Field label="Format">
              <select className={inputCls} value={format} onChange={(e) => { setFormat(e.target.value); setPreview(null); }}>
                <option value="csv">CSV</option>
                <option value="json">JSON</option>
              </select>
            </Field>
            <Field label="Mode"
              hint={mode === 'merge'
                ? 'Adds and updates; nothing else is touched.'
                : 'Anything not in the file is deactivated.'}>
              <select className={inputCls} value={mode} onChange={(e) => { setMode(e.target.value); setDirty(true); }}>
                <option value="merge">Merge into the roster</option>
                <option value="replace">Replace the whole roster</option>
              </select>
            </Field>
          </div>

          <Field label={fileName ? `Contents of ${fileName} — editable` : 'Or paste the file contents'}>
            <textarea className={`${inputCls} h-40 resize-y font-mono text-xs`} value={text}
              onChange={(e) => { setText(e.target.value); setPreview(null); }}
              placeholder={format === 'csv' ? CSV_TEMPLATE : '{ "entities": [ … ] }'} />
          </Field>

          <div className="flex items-center gap-2">
            <button onClick={runPreview} disabled={!text.trim() || busy === 'preview'}
              className="flex items-center gap-2 rounded-lg bg-[#033A66] px-5 py-2 text-xs font-bold text-white disabled:opacity-40">
              {busy === 'preview' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
              Parse &amp; check
            </button>
            {preview && (
              <button onClick={() => { setPreview(null); setDirty(false); }}
                className="rounded-lg px-3 py-2 text-xs font-bold text-gray-500 hover:bg-gray-100">
                Discard
              </button>
            )}
            <span className="text-[11px] text-gray-400">Nothing is written until you commit.</span>
          </div>

          {/* ── parsed rows ── */}
          {preview && (
            <div className="space-y-4 border-t border-gray-100 pt-4">
              {preview.configPatch && (
                <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs text-blue-900">
                  <b>This file also carries a config patch</b>, applied on commit:
                  <code className="ml-2 font-mono">{JSON.stringify(preview.configPatch)}</code>
                </div>
              )}

              {preview.parseErrors?.length > 0 && (
                <div className="rounded-xl border border-red-200 bg-red-50 p-4">
                  <p className="text-xs font-bold text-red-800">
                    {preview.parseErrors.length} row{preview.parseErrors.length === 1 ? '' : 's'} could not be read and will not be saved
                  </p>
                  <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto">
                    {preview.parseErrors.map((m, i) => (
                      <li key={i} className="text-[11px] leading-snug text-red-800">{m}</li>
                    ))}
                  </ul>
                </div>
              )}

              {preview.parseWarnings?.length > 0 && (
                <details className="rounded-xl border border-amber-200 bg-amber-50 p-4">
                  <summary className="cursor-pointer text-xs font-bold text-amber-800">
                    {preview.parseWarnings.length} parse warning{preview.parseWarnings.length === 1 ? '' : 's'}
                  </summary>
                  <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto">
                    {preview.parseWarnings.map((m, i) => (
                      <li key={i} className="text-[11px] leading-snug text-amber-900">{m}</li>
                    ))}
                  </ul>
                </details>
              )}

              <GatePanel gate={preview.gate} />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-gray-600">
                  <b>{preview.rows.length}</b> row{preview.rows.length === 1 ? '' : 's'} ready
                  {preview.existingCount > 0 && ` · ${preview.existingCount} already in the roster`}
                  {mode === 'replace' && ' · everything else will be deactivated'}
                </p>
                <div className="flex items-center gap-2">
                  {dirty && (
                    <span className="text-[11px] font-bold text-amber-700">
                      Edited — re-check to see the camps and the verdict
                    </span>
                  )}
                  <button onClick={recheck} disabled={busy === 'preview' || !preview.rows.length}
                    className={`flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-bold disabled:opacity-40
                      ${dirty ? 'border-amber-300 bg-amber-50 text-amber-800' : 'border-gray-200 bg-white text-gray-600'}`}>
                    {busy === 'preview' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                    Re-check
                  </button>
                  <button onClick={commit} disabled={busy === 'commit' || !preview.rows.length}
                    className="flex items-center gap-2 rounded-lg bg-[#E05F27] px-5 py-2 text-xs font-bold text-white disabled:opacity-40">
                    {busy === 'commit' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    Commit {preview.rows.length} row{preview.rows.length === 1 ? '' : 's'}
                  </button>
                </div>
              </div>

              {/* editable parsed rows */}
              <div className="overflow-x-auto rounded-xl border border-gray-200">
                <table className="w-full text-xs">
                  <thead className="bg-gray-50 text-left text-[10px] uppercase tracking-wider text-gray-500">
                    <tr>
                      <th className="px-3 py-2">Name</th>
                      <th className="px-3 py-2">Key</th>
                      <th className="px-3 py-2">Type</th>
                      <th className="px-3 py-2">Party</th>
                      <th className="px-3 py-2">Camp</th>
                      <th className="px-3 py-2">Role</th>
                      <th className="px-3 py-2">Constituency</th>
                      <th className="px-3 py-2">Aliases</th>
                      <th className="px-3 py-2 text-center">Pri</th>
                      <th className="px-3 py-2" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {preview.rows.map((r, i) => (
                      <tr key={`${r.key}-${i}`} className="hover:bg-gray-50/60">
                        <td className="px-2 py-1">
                          <input className="w-40 rounded border border-transparent px-1.5 py-1 hover:border-gray-200 focus:border-[#033A66] focus:outline-none"
                            value={r.canonical} onChange={(e) => editRow(i, { canonical: e.target.value })} />
                        </td>
                        <td className="px-3 py-1 font-mono text-[11px] text-gray-400">{r.key}</td>
                        <td className="px-2 py-1">
                          <select className="rounded border border-transparent px-1 py-1 hover:border-gray-200"
                            value={r.type} onChange={(e) => editRow(i, { type: e.target.value })}>
                            {ENTITY_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                          </select>
                        </td>
                        <td className="px-2 py-1">
                          <input className="w-16 rounded border border-transparent px-1.5 py-1 font-mono uppercase hover:border-gray-200 focus:border-[#033A66] focus:outline-none"
                            value={r.party || ''} onChange={(e) => editRow(i, { party: e.target.value.toUpperCase() })} />
                        </td>
                        <td className="px-3 py-1"><Camp value={r.alignment} /></td>
                        <td className="px-2 py-1">
                          <input className="w-28 rounded border border-transparent px-1.5 py-1 hover:border-gray-200 focus:border-[#033A66] focus:outline-none"
                            value={r.role || ''} onChange={(e) => editRow(i, { role: e.target.value })} />
                        </td>
                        <td className="px-2 py-1">
                          <input className="w-28 rounded border border-transparent px-1.5 py-1 hover:border-gray-200 focus:border-[#033A66] focus:outline-none"
                            value={r.constituency || ''} onChange={(e) => editRow(i, { constituency: e.target.value })} />
                        </td>
                        <td className="px-2 py-1">
                          <input className="w-48 rounded border border-transparent px-1.5 py-1 hover:border-gray-200 focus:border-[#033A66] focus:outline-none"
                            value={(r.aliases || []).join(' | ')}
                            onChange={(e) => editRow(i, {
                              aliases: e.target.value.split('|').map((s) => s.trim()).filter(Boolean),
                            })} />
                        </td>
                        <td className="px-3 py-1 text-center">
                          {r.is_primary_target
                            ? <span className="rounded bg-[#E05F27] px-1.5 py-0.5 text-[10px] font-bold text-white">1°</span>
                            : r.is_secondary_target
                              ? <span className="rounded bg-gray-200 px-1.5 py-0.5 text-[10px] font-bold text-gray-700">2°</span>
                              : <span className="text-gray-300">{r.priority}</span>}
                        </td>
                        <td className="px-2 py-1 text-right">
                          <button onClick={() => dropRow(i)} title="Drop this row from the upload"
                            className="rounded p-1 text-gray-400 hover:bg-red-50 hover:text-red-600">
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {preview.rejected?.length > 0 && (
                <details className="rounded-xl border border-gray-200 bg-gray-50 p-4">
                  <summary className="cursor-pointer text-xs font-bold text-gray-700">
                    {preview.rejected.length} rejected row{preview.rejected.length === 1 ? '' : 's'} — not in the table above, and will not be saved
                  </summary>
                  <ul className="mt-2 max-h-48 space-y-2 overflow-y-auto">
                    {preview.rejected.map((r, i) => (
                      <li key={i} className="text-[11px] leading-snug text-gray-700">
                        <b>{r.canonical || `row ${r.index + 1}`}</b>
                        <ul className="list-disc pl-5 text-red-700">
                          {r.errors.map((m, j) => <li key={j}>{m}</li>)}
                        </ul>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}
        </div>
      )}

      {/* ── current roster ── */}
      {entities.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-gray-200 bg-white py-14 text-center">
          <Users className="mx-auto h-8 w-8 text-gray-300" />
          <p className="mt-3 text-sm font-bold text-gray-600">No entities yet</p>
          <p className="mx-auto mt-1 max-w-md text-xs text-gray-400">
            Upload a CSV or JSON roster, or add entities one at a time. Until there is a roster,
            posts are collected but not given a stance verdict.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-gray-200 bg-white">
          <table className="w-full text-xs">
            <thead className="bg-gray-50 text-left text-[10px] uppercase tracking-wider text-gray-500">
              <tr>
                <th className="px-4 py-3">Name</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Party</th>
                <th className="px-4 py-3">Camp</th>
                <th className="px-4 py-3">Role</th>
                <th className="px-4 py-3">Constituency</th>
                <th className="px-4 py-3 text-center">Aliases</th>
                <th className="px-4 py-3 text-center">Handles</th>
                <th className="px-4 py-3 text-center">Priority</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {entities.map((e) => (
                <tr key={e.key} className="hover:bg-gray-50/60">
                  <td className="px-4 py-2.5">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-gray-800">{e.canonical}</span>
                      {e.is_primary_target && (
                        <span className="rounded bg-[#E05F27] px-1.5 py-0.5 text-[10px] font-bold text-white">PRIMARY</span>
                      )}
                      {e.is_secondary_target && (
                        <span className="rounded bg-gray-200 px-1.5 py-0.5 text-[10px] font-bold text-gray-700">2°</span>
                      )}
                      {e.derived && <span className="text-[10px] text-gray-400">derived</span>}
                    </div>
                    <div className="font-mono text-[10px] text-gray-400">{e.key}</div>
                  </td>
                  <td className="px-4 py-2.5 text-gray-600">{e.type}</td>
                  <td className="px-4 py-2.5 font-mono uppercase text-gray-600">{e.party || '—'}</td>
                  <td className="px-4 py-2.5">
                    <Camp value={e.alignment} />
                    {e.alignment_previous && (
                      <div className="mt-0.5 text-[10px] text-amber-700">
                        was {e.alignment_previous}
                        {e.alignment_changed_at && ` · ${new Date(e.alignment_changed_at).toLocaleDateString('en-IN')}`}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-gray-600">{e.role || '—'}</td>
                  <td className="px-4 py-2.5 text-gray-600">{e.constituency || '—'}</td>
                  <td className="px-4 py-2.5 text-center text-gray-600" title={(e.aliases || []).join(', ')}>
                    {(e.aliases || []).length}
                  </td>
                  <td className="px-4 py-2.5 text-center text-gray-600">{(e.handles || []).length}</td>
                  <td className="px-4 py-2.5 text-center text-gray-600">{e.priority}</td>
                  <td className="px-4 py-2.5">
                    <div className="flex items-center justify-end gap-1">
                      <button onClick={() => setFormFor(e)} title="Edit"
                        className="rounded p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700">
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button onClick={() => removeEntity(e)} title="Remove"
                        className="rounded p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-600">
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {formFor && (
        <EntityForm initial={formFor} config={config} roleOptions={roleOptions}
          constituencies={constituencies} saving={busy === 'entity'} derive={derive}
          onCancel={() => setFormFor(null)} onSave={saveEntity} />
      )}
    </div>
  );
};

export default RosterManager;
