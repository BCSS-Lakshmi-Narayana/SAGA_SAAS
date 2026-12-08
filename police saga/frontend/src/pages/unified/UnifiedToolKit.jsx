import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Loader2, Play, ChevronDown, Copy, Check, AlertTriangle, Lock, Database } from 'lucide-react';
import api from '../../lib/api';
import { toast } from 'sonner';
import { cn } from '../../lib/utils';

// Shared presentation for the four Unified Saga API tool pages (Web Crawler,
// OSINT Investigations, Reddit Intelligence, Telegram Intelligence).
//
// This file holds layout and form rendering ONLY. It deliberately knows nothing
// about any endpoint: every operation — its method, its backend path, its
// parameters and where each parameter belongs (path / query / body) — is
// declared explicitly by the page that owns it, so the individual APIs stay
// visible rather than being hidden behind a generic client.

// ── Page chrome ───────────────────────────────────────────────────────────────

// Tailwind only ships classes it can see as complete strings, so accents are
// looked up here rather than built with template literals (`bg-${accent}-100`
// would be purged from the production CSS and silently render unstyled).
const ACCENTS = {
  blue:    { box: 'bg-blue-100',    icon: 'text-blue-600',    tab: 'border-blue-600 text-blue-700',       pill: 'bg-blue-50 text-blue-600' },
  emerald: { box: 'bg-emerald-100', icon: 'text-emerald-600', tab: 'border-emerald-600 text-emerald-700', pill: 'bg-emerald-50 text-emerald-600' },
  orange:  { box: 'bg-orange-100',  icon: 'text-orange-600',  tab: 'border-orange-600 text-orange-700',   pill: 'bg-orange-50 text-orange-600' },
  sky:     { box: 'bg-sky-100',     icon: 'text-sky-600',     tab: 'border-sky-600 text-sky-700',         pill: 'bg-sky-50 text-sky-600' },
};

const accentOf = (name) => ACCENTS[name] || ACCENTS.blue;

export function ToolHeader({ icon: Icon, title, subtitle, accent = 'blue', status }) {
  const tone = accentOf(accent);
  return (
    <div className="flex items-start justify-between gap-3 flex-wrap">
      <div className="flex items-center gap-3">
        <div className={cn('p-2 rounded-xl', tone.box)}>
          <Icon className={cn('h-5 w-5', tone.icon)} />
        </div>
        <div>
          <h1 className="text-lg font-black text-slate-900">{title}</h1>
          <p className="text-xs text-slate-500">{subtitle}</p>
        </div>
      </div>
      {status && <ServiceStatus {...status} />}
    </div>
  );
}

/** Small pill showing whether the upstream service is reachable. */
export function ServiceStatus({ loading, ok, label, detail }) {
  return (
    <div className={cn(
      'flex items-center gap-2 px-3 py-1.5 rounded-full text-[11px] font-bold',
      loading ? 'bg-slate-100 text-slate-500'
        : ok ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700',
    )}>
      <span className={cn(
        'h-2 w-2 rounded-full',
        loading ? 'bg-slate-400 animate-pulse' : ok ? 'bg-emerald-500' : 'bg-red-500',
      )} />
      {loading ? 'Checking service…' : label}
      {!loading && detail && <span className="font-medium opacity-75">· {detail}</span>}
    </div>
  );
}

/**
 * Stored totals for a tool, and whether this user may run write operations.
 *
 * Both come from the service's /stored/stats route, which reads only this
 * backend's own database. That matters for more than tidiness: `can_manage` is
 * a fact about the signed-in user's role, so it must not be sourced from a
 * route that calls the external API — when that API is down, an administrator
 * would otherwise be shown every write operation as permission-denied, and
 * stay that way until the page was reloaded after recovery.
 */
export function useStoredStats(statsPath) {
  const [state, setState] = useState({ stats: null, failed: false, canWrite: false });

  const load = useCallback(() => {
    let cancelled = false;
    api.get(statsPath)
      .then(({ data }) => {
        if (!cancelled) setState({ stats: data, failed: false, canWrite: !!data.can_manage });
      })
      .catch(() => {
        if (!cancelled) setState({ stats: null, failed: true, canWrite: false });
      });
    return () => { cancelled = true; };
  }, [statsPath]);

  useEffect(() => load(), [load]);

  return { ...state, reload: load };
}

/**
 * The standing line at the top of every tool: how much this tenant holds and
 * when it last pulled.
 *
 * Worth its own component because the distinction it draws is the whole point
 * of the architecture — what the page shows is this tenant's own stored
 * content, not a live window onto a database shared with every other tenant.
 * Presentational only: the page owns the data, so the same fetch also answers
 * whether write operations are available.
 */
export function StoredNotice({ service, stats, failed, countKey, noun }) {
  const run = stats?.last_ingestion;
  const count = stats?.[countKey];

  return (
    <div className="flex items-start gap-2 text-[11px] text-slate-600 bg-white border border-slate-200 rounded-lg p-2.5 max-w-4xl">
      <Database className="h-3.5 w-3.5 shrink-0 mt-0.5 text-slate-400" />
      <span>
        Everything below is read from <b>this tenant&rsquo;s own database</b>, not from {service}.
        {' '}Use <b>Fetch</b> to pull new content in.
        {failed && <span className="text-red-600"> Stored totals unavailable.</span>}
        {stats && (
          <>
            {' '}Currently holding <b>{(count ?? 0).toLocaleString()}</b> {noun}
            {run
              ? <> · last fetch {timeAgo(run.started_at)}{run.status === 'failed' ? ' (failed)' : ` (+${run.inserted ?? 0} new)`}</>
              : <> · nothing fetched yet</>}
            .
          </>
        )}
      </span>
    </div>
  );
}

function timeAgo(value) {
  if (!value) return 'never';
  const minutes = Math.floor((Date.now() - new Date(value).getTime()) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function TabBar({ tabs, active, onChange, accent = 'blue' }) {
  const tone = accentOf(accent);
  return (
    <div className="flex items-center gap-1 border-b border-slate-200 overflow-x-auto">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          onClick={() => onChange(tab.id)}
          className={cn(
            'flex items-center gap-1.5 px-3 py-2 text-xs font-bold border-b-2 -mb-px transition-colors whitespace-nowrap',
            active === tab.id
              ? tone.tab
              : 'border-transparent text-slate-500 hover:text-slate-700',
          )}
        >
          {tab.icon && <tab.icon className="h-3.5 w-3.5" />}
          {tab.label}
          {typeof tab.count === 'number' && (
            <span className={cn('text-[10px] font-bold px-1.5 py-0.5 rounded-full', tone.pill)}>
              {tab.count}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

// ── Field rendering ───────────────────────────────────────────────────────────

const inputClass =
  'w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white ' +
  'focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-400 ' +
  'placeholder:text-slate-300';

function Field({ field, value, onChange }) {
  const label = (
    <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-600 mb-1">
      {field.label || field.name}
      {field.required && <span className="text-red-500">*</span>}
      <span className="font-mono font-normal text-[10px] text-slate-400">
        {field.in}
      </span>
    </label>
  );

  if (field.type === 'boolean') {
    return (
      <div>
        {label}
        <button
          type="button"
          onClick={() => onChange(!value)}
          className={cn(
            'px-3 py-1.5 text-xs font-bold rounded-lg border transition-colors',
            value
              ? 'bg-blue-600 border-blue-600 text-white'
              : 'bg-white border-slate-200 text-slate-500',
          )}
        >
          {value ? 'true' : 'false'}
        </button>
      </div>
    );
  }

  if (field.type === 'select') {
    return (
      <div>
        {label}
        <select
          className={inputClass}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value || undefined)}
        >
          <option value="">— not set —</option>
          {field.options.map((opt) => (
            <option key={opt} value={opt}>{opt}</option>
          ))}
        </select>
      </div>
    );
  }

  if (field.type === 'textarea') {
    return (
      <div className="sm:col-span-2">
        {label}
        <textarea
          rows={field.rows || 3}
          className={cn(inputClass, 'font-mono resize-y')}
          placeholder={field.placeholder}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value || undefined)}
        />
      </div>
    );
  }

  // `list` sends one repeated query key per entry, which is what FastAPI reads.
  if (field.type === 'list') {
    return (
      <div>
        {label}
        <input
          className={inputClass}
          placeholder={field.placeholder || 'comma separated'}
          value={Array.isArray(value) ? value.join(', ') : (value ?? '')}
          onChange={(e) => {
            const parts = e.target.value.split(',').map((s) => s.trim()).filter(Boolean);
            onChange(parts.length ? parts : undefined);
          }}
        />
      </div>
    );
  }

  return (
    <div>
      {label}
      <input
        type={field.type === 'number' ? 'number' : 'text'}
        className={inputClass}
        placeholder={field.placeholder}
        value={value ?? ''}
        onChange={(e) => {
          const raw = e.target.value;
          if (raw === '') return onChange(undefined);
          onChange(field.type === 'number' ? Number(raw) : raw);
        }}
      />
    </div>
  );
}

// ── Result rendering ──────────────────────────────────────────────────────────

function JsonBlock({ data }) {
  const [copied, setCopied] = useState(false);
  const text = useMemo(() => JSON.stringify(data, null, 2), [data]);

  const copy = () => {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }).catch(() => toast.error('Could not copy to clipboard'));
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={copy}
        className="absolute top-2 right-2 p-1.5 rounded-lg bg-slate-800 text-slate-300 hover:text-white"
        title="Copy JSON"
      >
        {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
      </button>
      <pre className="text-[11px] leading-relaxed bg-slate-900 text-slate-100 rounded-xl p-3 overflow-auto max-h-96">
        {text}
      </pre>
    </div>
  );
}

// ── One operation ─────────────────────────────────────────────────────────────

/**
 * Renders a single, explicitly declared API operation: its real method, the
 * backend path it calls, and one input per real parameter. `op.fields` carries
 * `in: 'path' | 'query' | 'body'`, which is what decides where each value goes
 * on the wire — nothing is inferred.
 */
export function Operation({ op, canWrite, defaultOpen = false }) {
  const [open, setOpen] = useState(defaultOpen);
  const [values, setValues] = useState(() => {
    const seed = {};
    (op.fields || []).forEach((f) => {
      if (f.default !== undefined) seed[f.name] = f.default;
    });
    return seed;
  });
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [running, setRunning] = useState(false);

  const blocked = op.writes && !canWrite;

  const setValue = useCallback((name, value) => {
    setValues((prev) => ({ ...prev, [name]: value }));
  }, []);

  const run = async () => {
    const fields = op.fields || [];
    const missing = fields
      .filter((f) => f.required && (values[f.name] === undefined || values[f.name] === ''))
      .map((f) => f.label || f.name);
    if (missing.length) {
      toast.error(`Required: ${missing.join(', ')}`);
      return;
    }

    // Path params are substituted into the URL; the rest split by `in`.
    let path = op.path;
    const query = {};
    const body = {};
    fields.forEach((f) => {
      const value = values[f.name];
      if (value === undefined || value === '') return;
      if (f.in === 'path') path = path.replace(`:${f.name}`, encodeURIComponent(value));
      else if (f.in === 'query') query[f.name] = value;
      else body[f.name] = value;
    });

    const stillTemplated = path.match(/:[A-Za-z]+/);
    if (stillTemplated) {
      toast.error(`Missing path value: ${stillTemplated[0].slice(1)}`);
      return;
    }

    setRunning(true);
    setError(null);
    setResult(null);
    try {
      const method = op.method.toLowerCase();
      const config = { params: query };
      const res = ['get', 'delete'].includes(method)
        ? await api[method](path, config)
        : await api[method](path, body, config);

      setResult(res.status === 204 ? { status: 204, message: 'Deleted' } : res.data);
      toast.success(`${op.method} ${path} → ${res.status}`);
    } catch (err) {
      const status = err.response?.status;
      const message = err.response?.data?.message || err.message || 'Request failed';
      setError({ status, message });
      toast.error(message);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center gap-2.5 px-3 py-2.5 text-left hover:bg-slate-50 transition-colors"
      >
        <MethodBadge method={op.method} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold text-slate-800 truncate">{op.label}</span>
            {blocked && (
              <span className="flex items-center gap-1 text-[10px] font-bold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded">
                <Lock className="h-2.5 w-2.5" /> admin
              </span>
            )}
          </div>
          <code className="text-[10px] text-slate-400 font-mono">{op.upstream}</code>
        </div>
        <ChevronDown className={cn('h-4 w-4 text-slate-400 transition-transform shrink-0', open && 'rotate-180')} />
      </button>

      {open && (
        <div className="px-3 pb-3 space-y-3 border-t border-slate-100 pt-3">
          {op.description && (
            <p className="text-[11px] text-slate-500 leading-relaxed">{op.description}</p>
          )}

          {!!(op.fields || []).length && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {op.fields.map((f) => (
                <Field
                  key={f.name}
                  field={f}
                  value={values[f.name]}
                  onChange={(v) => setValue(f.name, v)}
                />
              ))}
            </div>
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={run}
              disabled={running || blocked}
              className={cn(
                'flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-lg transition-colors',
                blocked
                  ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                  : 'bg-slate-900 text-white hover:bg-slate-700 disabled:opacity-60',
              )}
            >
              {running ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
              {running ? 'Running…' : 'Run'}
            </button>
            {blocked && (
              <span className="text-[11px] text-amber-700">
                Requires an administrator role.
              </span>
            )}
          </div>

          {error && (
            <div className="flex items-start gap-2 text-[11px] text-red-700 bg-red-50 rounded-lg p-2.5">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
              <span><b>{error.status || 'Error'}</b> — {error.message}</span>
            </div>
          )}

          {result !== null && <JsonBlock data={result} />}
        </div>
      )}
    </div>
  );
}

function MethodBadge({ method }) {
  const tone = {
    GET: 'bg-sky-100 text-sky-700',
    POST: 'bg-emerald-100 text-emerald-700',
    PUT: 'bg-amber-100 text-amber-700',
    PATCH: 'bg-amber-100 text-amber-700',
    DELETE: 'bg-red-100 text-red-700',
  }[method] || 'bg-slate-100 text-slate-600';

  return (
    <span className={cn('text-[10px] font-black px-1.5 py-1 rounded font-mono w-14 text-center shrink-0', tone)}>
      {method}
    </span>
  );
}

/** Renders one named group of operations. */
export function OperationGroup({ title, description, operations, canWrite }) {
  return (
    <div className="space-y-2">
      <div>
        <h2 className="text-xs font-black text-slate-700 uppercase tracking-wide">{title}</h2>
        {description && <p className="text-[11px] text-slate-500 mt-0.5">{description}</p>}
      </div>
      <div className="space-y-1.5">
        {operations.map((op) => (
          <Operation key={op.id} op={op} canWrite={canWrite} />
        ))}
      </div>
    </div>
  );
}

/**
 * Upstream reachability for the status pill.
 *
 * Reports ONLY whether the external service is answering. It deliberately does
 * not carry permissions: this call fails whenever the external API is down, and
 * a user's role does not. Permissions come from useStoredStats above, which
 * never leaves this backend.
 */
export function useServiceHealth(healthPath) {
  const [state, setState] = useState({ loading: true, ok: false, label: '', detail: '' });

  const check = useCallback(async () => {
    setState((s) => ({ ...s, loading: true }));
    try {
      const { data } = await api.get(healthPath);
      setState({
        loading: false,
        ok: true,
        label: 'Service online',
        detail: data.status && data.status !== 'ok' ? String(data.status) : '',
      });
    } catch (err) {
      setState({
        loading: false,
        ok: false,
        // Named so it reads as "you cannot fetch new content", not "this page is
        // broken" — everything already stored is still on screen below.
        label: 'Fetch unavailable',
        detail: err.response?.data?.message || 'external service unreachable',
      });
    }
  }, [healthPath]);

  return [state, check];
}
