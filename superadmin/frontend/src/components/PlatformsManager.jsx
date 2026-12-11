import React, { useState, useEffect, useMemo, useCallback } from 'react';
import axios from 'axios';
import {
  RefreshCw, Save, Loader2, CheckCircle2, AlertTriangle, XCircle,
  Youtube, Facebook, Instagram, KeyRound, Trash2, Zap, Eye, EyeOff
} from 'lucide-react';

/**
 * A tenant's BluGate credentials.
 *
 * BluGate issues ONE API key and client code per tenant, and the same pair
 * authenticates every platform — so there is a single credential form here, not
 * one per platform. What is per-platform is whether the tenant monitors it at
 * all, which the toggles below control.
 *
 * Credentials are write-only: the API reports whether one is set, never what it
 * is, so the inputs always start blank and a blank field on save means "leave the
 * stored value alone" rather than "erase it".
 */

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';
const PRIMARY = '#033A66';

// lucide has no brand mark for X.
const XLogo = ({ className }) => (
  <svg viewBox="0 0 24 24" className={className} fill="currentColor" xmlns="http://www.w3.org/2000/svg">
    <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
  </svg>
);

const ICONS = { x: XLogo, instagram: Instagram, facebook: Facebook, youtube: Youtube };

const StatusPill = ({ cfg }) => {
  if (cfg.blugate_api_key_invalid || cfg.client_code_invalid) {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200">
        <AlertTriangle className="h-3 w-3" /> Unreadable — re-enter
      </span>
    );
  }
  if (cfg.configured) {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
        <CheckCircle2 className="h-3 w-3" /> Configured
      </span>
    );
  }
  if (cfg.blugate_api_key_set && cfg.client_code_set && !cfg.is_active) {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 border border-gray-200">
        Disabled
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-red-50 text-red-600 border border-red-200">
      <XCircle className="h-3 w-3" /> Not configured
    </span>
  );
};

const PlatformsManager = ({ tenantId, type }) => {
  const [cfg, setCfg] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState({});
  const [saving, setSaving] = useState(false);
  const [saveResult, setSaveResult] = useState(null);
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState({});
  const [testResults, setTestResults] = useState({});

  const apiBase = `${API_URL}/api/tenants/${tenantId}/${type}/blugate`;
  const authHeaders = useMemo(
    () => ({ Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` }),
    []
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await axios.get(apiBase, { headers: authHeaders });
      setCfg(res.data?.blugate || null);
    } catch (err) {
      setError(err.response?.data?.message || 'Could not load BluGate credentials');
    } finally {
      setLoading(false);
    }
  }, [apiBase, authHeaders]);

  useEffect(() => { load(); }, [load]);

  const platformEnabled = (slug) =>
    draft.platforms?.[slug] ?? (cfg?.platforms?.find((p) => p.slug === slug)?.enabled ?? true);

  const save = async () => {
    setSaving(true);
    setSaveResult(null);
    try {
      await axios.put(apiBase, {
        blugate_api_key: draft.blugate_api_key || '',
        client_code: draft.client_code || '',
        base_url: draft.base_url ?? undefined,
        is_active: draft.is_active ?? undefined,
        platforms: draft.platforms ?? undefined,
      }, { headers: authHeaders });

      // Clear the inputs: the values are stored now and never come back, so
      // leaving them on screen would imply they can be read again.
      setDraft({});
      setShowKey(false);
      setSaveResult({ ok: true, message: 'Saved' });
      await load();
    } catch (err) {
      setSaveResult({ ok: false, message: err.response?.data?.message || 'Save failed' });
    } finally {
      setSaving(false);
    }
  };

  /** Live probe against the gateway, so a wrong key surfaces here and now. */
  const test = async (slug) => {
    setTesting((t) => ({ ...t, [slug]: true }));
    setTestResults((r) => ({ ...r, [slug]: null }));
    try {
      const res = await axios.post(`${apiBase}/test/${slug}`, {}, { headers: authHeaders });
      setTestResults((r) => ({
        ...r,
        [slug]: {
          ok: Boolean(res.data?.ok),
          message: res.data?.ok ? `OK (${res.data.ms}ms)` : (res.data?.message || 'Failed'),
        },
      }));
    } catch (err) {
      setTestResults((r) => ({
        ...r,
        [slug]: { ok: false, message: err.response?.data?.message || 'Test failed' },
      }));
    } finally {
      setTesting((t) => ({ ...t, [slug]: false }));
    }
  };

  const remove = async () => {
    if (!window.confirm(
      'Remove this tenant\'s BluGate credentials?\n\nAll social-media monitoring will stop until new credentials are added — there is no fallback key.'
    )) return;
    try {
      await axios.delete(apiBase, { headers: authHeaders });
      setDraft({});
      await load();
    } catch (err) {
      setSaveResult({ ok: false, message: err.response?.data?.message || 'Delete failed' });
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-sm text-gray-500 py-10 justify-center">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading BluGate credentials…
      </div>
    );
  }

  const hasStored = cfg?.blugate_api_key_set && cfg?.client_code_set;

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h3 className="text-base font-black text-gray-800 flex items-center gap-2">
            <KeyRound className="h-4 w-4" style={{ color: PRIMARY }} />
            BluGate Credentials
            {cfg && <StatusPill cfg={cfg} />}
          </h3>
          <p className="text-xs text-gray-500 mt-1 max-w-2xl">
            One API key and client code per tenant — the same pair authenticates X,
            Instagram, Facebook and YouTube. Stored encrypted in this tenant&apos;s own
            database and never shown again after saving.
          </p>
        </div>
        <button
          onClick={load}
          className="inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-lg border border-gray-200 hover:bg-gray-50"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      {error && (
        <div className="text-xs font-bold text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
          {error}
        </div>
      )}

      {/* ── The single credential pair ── */}
      <div className="bg-white border border-gray-100 rounded-xl p-4 shadow-sm space-y-3">
        <div className="grid md:grid-cols-2 gap-3">
          <label className="block">
            <span className="text-[11px] font-bold text-gray-500 uppercase tracking-wide">
              BluGate API Key
            </span>
            {/* The toggle reveals only what is being typed now. A key already
                stored cannot be shown — the API never returns it. */}
            <div className="relative mt-1">
              <input
                type={showKey ? 'text' : 'password'}
                autoComplete="off"
                value={draft.blugate_api_key || ''}
                onChange={(e) => setDraft((d) => ({ ...d, blugate_api_key: e.target.value }))}
                placeholder={cfg?.blugate_api_key_set ? '•••••••• (leave blank to keep)' : 'Paste the key from BluGate'}
                className="w-full text-sm px-3 py-2 pr-10 rounded-lg border border-gray-200 focus:outline-none focus:ring-2 focus:ring-offset-1"
              />
              <button
                type="button"
                onClick={() => setShowKey((v) => !v)}
                disabled={!draft.blugate_api_key}
                title={draft.blugate_api_key
                  ? (showKey ? 'Hide' : 'Show what you typed')
                  : 'Nothing to show — a stored key is never sent back to the browser'}
                aria-label={showKey ? 'Hide API key' : 'Show API key'}
                className="absolute inset-y-0 right-0 px-3 flex items-center text-gray-400 hover:text-gray-600 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </label>
          <label className="block">
            <span className="text-[11px] font-bold text-gray-500 uppercase tracking-wide">
              Client Code
            </span>
            <input
              type="text"
              autoComplete="off"
              value={draft.client_code || ''}
              onChange={(e) => setDraft((d) => ({ ...d, client_code: e.target.value }))}
              placeholder={cfg?.client_code_set ? '•••••••• (leave blank to keep)' : 'Paste the client code from BluGate'}
              className="mt-1 w-full text-sm px-3 py-2 rounded-lg border border-gray-200 focus:outline-none focus:ring-2 focus:ring-offset-1"
            />
          </label>
        </div>

        <label className="block">
          <span className="text-[11px] font-bold text-gray-500 uppercase tracking-wide">
            Gateway URL <span className="font-medium normal-case text-gray-400">— optional, overrides the default for this tenant</span>
          </span>
          <input
            type="text"
            value={draft.base_url ?? (cfg?.base_url || '')}
            onChange={(e) => setDraft((d) => ({ ...d, base_url: e.target.value }))}
            placeholder="Leave blank to use the default gateway"
            className="mt-1 w-full text-sm px-3 py-2 rounded-lg border border-gray-200 focus:outline-none focus:ring-2 focus:ring-offset-1"
          />
        </label>

        <div className="flex items-center justify-between gap-3 flex-wrap pt-1">
          <label className="inline-flex items-center gap-2 text-xs font-bold text-gray-600">
            <input
              type="checkbox"
              checked={draft.is_active ?? (cfg?.is_active !== false)}
              onChange={(e) => setDraft((d) => ({ ...d, is_active: e.target.checked }))}
            />
            Enabled for this tenant
          </label>

          <div className="flex items-center gap-3">
            {saveResult && (
              <span className={`text-[11px] font-bold ${saveResult.ok ? 'text-emerald-600' : 'text-red-600'}`}>
                {saveResult.message}
              </span>
            )}
            {hasStored && (
              <button
                onClick={remove}
                className="inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-1.5 rounded-lg border border-red-100 text-red-600 hover:bg-red-50"
              >
                <Trash2 className="h-3 w-3" /> Remove
              </button>
            )}
            <button
              onClick={save}
              disabled={saving}
              className="inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-lg text-white disabled:opacity-50"
              style={{ background: PRIMARY }}
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              Save
            </button>
          </div>
        </div>
      </div>

      {/* ── Which platforms this tenant monitors ── */}
      <div className="bg-white border border-gray-100 rounded-xl p-4 shadow-sm">
        <h4 className="text-xs font-black text-gray-700 uppercase tracking-wide mb-1">Platforms</h4>
        <p className="text-[11px] text-gray-400 mb-3">
          The credential above is shared. Turn a platform off to stop its scans without removing the key.
        </p>
        <div className="grid sm:grid-cols-2 gap-2">
          {(cfg?.platforms || []).map(({ slug, label }) => {
            const Icon = ICONS[slug] || KeyRound;
            const result = testResults[slug];
            return (
              <div key={slug} className="flex items-center justify-between gap-2 border border-gray-100 rounded-lg px-3 py-2">
                <label className="inline-flex items-center gap-2 text-xs font-bold text-gray-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={platformEnabled(slug)}
                    onChange={(e) => setDraft((d) => ({
                      ...d,
                      platforms: { ...(d.platforms || {}), [slug]: e.target.checked },
                    }))}
                  />
                  <Icon className="h-3.5 w-3.5 text-gray-600" />
                  {label}
                </label>
                <div className="flex items-center gap-2">
                  {result && (
                    <span className={`text-[10px] font-bold ${result.ok ? 'text-emerald-600' : 'text-red-600'}`}
                      title={result.message}>
                      {result.ok ? result.message : 'Failed'}
                    </span>
                  )}
                  {hasStored && (
                    <button
                      onClick={() => test(slug)}
                      disabled={testing[slug]}
                      className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-1 rounded border border-gray-200 hover:bg-gray-50 disabled:opacity-50"
                    >
                      {testing[slug] ? <Loader2 className="h-3 w-3 animate-spin" /> : <Zap className="h-3 w-3" />}
                      Test
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        {testResults && Object.values(testResults).some((r) => r && !r.ok) && (
          <p className="text-[11px] text-red-600 mt-2">
            {Object.entries(testResults).filter(([, r]) => r && !r.ok).map(([s, r]) => `${s}: ${r.message}`).join(' · ')}
          </p>
        )}
      </div>
    </div>
  );
};

export default PlatformsManager;
