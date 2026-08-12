import React, { useState, useEffect, useCallback } from 'react';
import axios from 'axios';
import {
  Loader2, AlertTriangle, CheckCircle2, UploadCloud, HardDrive, Save, Plug,
  Eye, EyeOff, Info, Lock, X,
} from 'lucide-react';
import { useRegisterRefresh } from '../components/PageRefresh';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';
const DEEP_BLUE = '#033A66';

const auth = () => ({ headers: { Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` } });

// The regions people actually deploy this to, with the AWS names spelled out —
// "ap-south-1" alone is not something most people pick correctly from memory.
const REGIONS = [
  ['ap-south-1', 'Asia Pacific (Mumbai)'],
  ['ap-southeast-1', 'Asia Pacific (Singapore)'],
  ['ap-southeast-2', 'Asia Pacific (Sydney)'],
  ['us-east-1', 'US East (N. Virginia)'],
  ['us-west-2', 'US West (Oregon)'],
  ['eu-west-1', 'Europe (Ireland)'],
  ['eu-central-1', 'Europe (Frankfurt)'],
  ['eu-north-1', 'Europe (Stockholm)'],
  ['me-central-1', 'Middle East (UAE)'],
];

/**
 * Platform file storage: one S3 connection, switched on per module.
 *
 * A single screen rather than a setting inside each feature — the credentials
 * are the same everywhere, and having them in one place is what stops a bucket
 * being configured twice with two keys to rotate.
 *
 * The secret access key is write-only: the server returns a masked hint and
 * never the value, so the field starts empty with the hint as its placeholder.
 * Typing replaces the key; not typing leaves it alone.
 */
const Storage = () => {
  const [form, setForm] = useState(null);
  const [stored, setStored] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState(null);
  const [showSecret, setShowSecret] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await axios.get(`${API_URL}/api/storage`, auth());
      const s = res.data.settings;
      setStored(s);
      setForm({
        provider: s.provider,
        bucket: s.bucket,
        region: s.region || 'ap-south-1',
        access_key_id: s.access_key_id,
        secret_access_key: '',
        modules: s.modules,
      });
      if (s.last_test_at) setResult({ ok: s.last_test_ok, message: s.last_test_message });
    } catch (err) {
      setResult({ ok: false, message: err.response?.data?.message || 'Could not load storage settings' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  useRegisterRefresh(() => load(), [load]);

  const set = (patch) => { setForm((f) => ({ ...f, ...patch })); setResult(null); };
  const setModule = (key, patch) => {
    setForm((f) => ({ ...f, modules: f.modules.map((m) => (m.key === key ? { ...m, ...patch } : m)) }));
    setResult(null);
  };

  // The secret is sent only when something was typed, so an untouched field
  // cannot overwrite the stored key.
  const payload = () => {
    const body = { ...form };
    if (!body.secret_access_key.trim()) delete body.secret_access_key;
    body.modules = Object.fromEntries(form.modules.map((m) => [m.key, {
      enabled: m.enabled, prefix: m.prefix,
      delete_local_after_upload: m.delete_local_after_upload,
    }]));
    return body;
  };

  const test = async () => {
    setTesting(true); setResult(null);
    try {
      const res = await axios.post(`${API_URL}/api/storage/test`, payload(), auth());
      setResult({ ok: res.data.ok, message: res.data.message });
    } catch (err) {
      setResult({ ok: false, message: err.response?.data?.message || 'Test failed' });
    } finally { setTesting(false); }
  };

  const save = async (e) => {
    e.preventDefault();
    setSaving(true); setResult(null);
    try {
      const res = await axios.put(`${API_URL}/api/storage`, payload(), auth());
      setStored(res.data.settings);
      setForm((f) => ({ ...f, secret_access_key: '', modules: res.data.settings.modules }));
      setResult({ ok: true, message: 'Storage settings saved.' });
    } catch (err) {
      setResult({ ok: false, message: err.response?.data?.message || 'Could not save' });
    } finally { setSaving(false); }
  };

  const fieldCls = 'w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893] bg-white disabled:bg-gray-50 disabled:text-gray-400';
  const labelCls = 'text-xs font-bold text-gray-600 uppercase tracking-wider';

  if (loading || !form) {
    return (
      <div className="p-6 lg:p-8">
        <div className="bg-white rounded-xl border border-gray-100 p-10 flex items-center justify-center gap-2 text-gray-400 text-xs font-semibold">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading storage settings…
        </div>
      </div>
    );
  }

  const usingS3 = form.provider === 's3';
  const enabledCount = form.modules.filter((m) => m.enabled).length;

  return (
    <div className="p-6 lg:p-8">
      <form onSubmit={save} className="space-y-5 max-w-3xl">

        <div className="flex items-center gap-2">
          <div className="h-8 w-8 flex items-center justify-center rounded-xl bg-white">
            <UploadCloud className="h-4 w-4" style={{ color: DEEP_BLUE }} />
          </div>
          <div>
            <h1 className="text-sm font-bold text-gray-800">File storage</h1>
            <p className="text-[10px] text-gray-800 font-bold uppercase tracking-widest">
              {usingS3 ? `${enabledCount} of ${form.modules.length} modules using S3` : 'Everything on this server'}
            </p>
          </div>
        </div>

        {/* Destination */}
        <div className="bg-white rounded-xl border border-gray-100 p-5 space-y-4">
          <div>
            <h3 className="text-sm font-bold text-gray-800">Where files are kept</h3>
            <p className="text-xs text-gray-500 mt-0.5">
              One connection for the whole platform. Each module below is switched on separately.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {[
              { id: 'local', icon: HardDrive, title: 'This server', sub: 'Files stay on the application disk.' },
              { id: 's3', icon: UploadCloud, title: 'Amazon S3', sub: 'Uploaded to a bucket you control.' },
            ].map(({ id, icon: Icon, title, sub }) => (
              <label key={id}
                className={`flex items-start gap-3 p-3.5 rounded-xl border cursor-pointer transition ${
                  form.provider === id ? 'border-[#E05F27] bg-orange-50/40' : 'border-gray-200 hover:bg-gray-50'
                }`}>
                <input type="radio" name="provider" checked={form.provider === id}
                  onChange={() => set({ provider: id })} className="accent-[#E05F27] mt-0.5" />
                <span>
                  <span className="flex items-center gap-1.5 text-sm font-bold text-gray-800">
                    <Icon className="h-3.5 w-3.5" /> {title}
                  </span>
                  <span className="block text-[11px] text-gray-500 mt-0.5">{sub}</span>
                </span>
              </label>
            ))}
          </div>
        </div>

        {usingS3 && (
          <>
            {/* Connection */}
            <div className="bg-white rounded-xl border border-gray-100 p-5 space-y-4">
              <h3 className="text-sm font-bold text-gray-800">Connection</h3>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className={labelCls}>Bucket name</label>
                  <input value={form.bucket} onChange={(e) => set({ bucket: e.target.value })}
                    placeholder="my-saga-storage" className={fieldCls} />
                </div>
                <div className="space-y-1.5">
                  <label className={labelCls}>Region</label>
                  <select value={form.region} onChange={(e) => set({ region: e.target.value })} className={fieldCls}>
                    {[...new Set([form.region, ...REGIONS.map(([r]) => r)])].map((r) => {
                      const named = REGIONS.find(([code]) => code === r);
                      return <option key={r} value={r}>{named ? `${named[0]} — ${named[1]}` : r}</option>;
                    })}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className={labelCls}>Access key ID</label>
                  <input value={form.access_key_id} onChange={(e) => set({ access_key_id: e.target.value })}
                    placeholder="AKIA…" autoComplete="off" className={fieldCls} />
                </div>
                <div className="space-y-1.5">
                  <label className={labelCls}>Secret access key</label>
                  <div className="relative">
                    <input type={showSecret ? 'text' : 'password'} value={form.secret_access_key}
                      onChange={(e) => set({ secret_access_key: e.target.value })}
                      placeholder={stored?.secret_access_key_set ? `${stored.secret_access_key_hint} (unchanged)` : 'Enter secret key'}
                      autoComplete="new-password" className={`${fieldCls} pr-10`} />
                    <button type="button" onClick={() => setShowSecret((s) => !s)} title={showSecret ? 'Hide' : 'Show'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600">
                      {showSecret ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
              </div>

              <p className="flex items-start gap-2 text-[11px] text-gray-500 bg-gray-50 border border-gray-100 rounded-lg px-3 py-2">
                <Lock className="h-3.5 w-3.5 flex-shrink-0 mt-0.5" />
                {stored?.secret_access_key_set
                  ? 'A key is stored, encrypted. Leave the field blank to keep it; type to replace it.'
                  : 'Leave both blank when running on EC2 with an IAM role attached — no long-lived key is stored anywhere then. Otherwise the key is encrypted before it is saved and never sent back to this screen.'}
              </p>

            </div>

            {/* Modules */}
            <div className="bg-white rounded-xl border border-gray-100 p-5 space-y-3">
              <div>
                <h3 className="text-sm font-bold text-gray-800">What to store in the bucket</h3>
                <p className="text-xs text-gray-500 mt-0.5">
                  Switch modules over one at a time. Anything left off keeps writing to this server.
                </p>
              </div>

              <div className="divide-y divide-gray-50 border border-gray-100 rounded-xl overflow-hidden">
                {form.modules.map((m) => (
                  <div key={m.key} className={`p-3.5 transition ${m.enabled ? 'bg-orange-50/30' : 'bg-white'}`}>
                    <label className="flex items-start gap-3 cursor-pointer">
                      <input type="checkbox" checked={m.enabled}
                        onChange={(e) => setModule(m.key, { enabled: e.target.checked })}
                        className="accent-[#E05F27] h-3.5 w-3.5 mt-1" />
                      <span className="flex-1 min-w-0">
                        <span className="flex items-center gap-2 text-sm font-bold text-gray-800">
                          {m.label}
                          {m.private && (
                            <span className="inline-flex items-center gap-1 text-[9px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded bg-gray-100 text-gray-500 border border-gray-200">
                              <Lock className="h-2.5 w-2.5" /> Private
                            </span>
                          )}
                        </span>
                        <span className="block text-[11px] text-gray-500 mt-0.5">{m.description}</span>
                      </span>
                    </label>

                    {m.enabled && (
                      <div className="mt-3 ml-7 space-y-2.5">
                        <div className="space-y-1 max-w-xs">
                          <label className="text-[10px] font-bold text-gray-500 uppercase tracking-wider">
                            Folder <span className="normal-case font-medium text-gray-400">in {form.bucket || 'the bucket'}</span>
                          </label>
                          <input value={m.prefix} onChange={(e) => setModule(m.key, { prefix: e.target.value })}
                            className={`${fieldCls} py-1.5 text-xs`} />
                        </div>
                        {m.supports_delete_local && (
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input type="checkbox" checked={m.delete_local_after_upload}
                              onChange={(e) => setModule(m.key, { delete_local_after_upload: e.target.checked })}
                              className="accent-[#E05F27] h-3.5 w-3.5" />
                            <span className="text-[11px] text-gray-600">
                              Delete the copy on this server once it is safely uploaded
                            </span>
                          </label>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              <p className="flex items-start gap-2 text-[11px] text-gray-500 bg-gray-50 border border-gray-100 rounded-lg px-3 py-2">
                <Info className="h-3.5 w-3.5 flex-shrink-0 mt-0.5" />
                A local copy is only removed once its upload has succeeded. If an upload fails the file stays
                on this server and the failure is shown against the record.
              </p>
            </div>
          </>
        )}

        {result && (
          <div className={`flex items-start justify-between gap-2 px-3 py-2.5 rounded-lg border text-xs font-semibold ${
            result.ok ? 'bg-emerald-50 border-emerald-100 text-emerald-700' : 'bg-red-50 border-red-100 text-red-600'
          }`}>
            <span className="flex items-start gap-2">
              {result.ok ? <CheckCircle2 className="w-4 h-4 flex-shrink-0 mt-0.5" /> : <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />}
              {result.message}
            </span>
            <button type="button" onClick={() => setResult(null)} className="opacity-60 hover:opacity-100">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <div className="flex items-center gap-2 flex-wrap">
          <button type="submit" disabled={saving}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition disabled:opacity-60">
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            {saving ? 'Saving…' : 'Save settings'}
          </button>
          {usingS3 && (
            <button type="button" onClick={test} disabled={testing || !form.bucket}
              className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-bold border border-gray-200 text-gray-600 hover:bg-gray-50 transition disabled:opacity-50">
              {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plug className="w-4 h-4" />}
              {testing ? 'Testing…' : 'Test connection'}
            </button>
          )}
          {stored?.last_test_at && (
            <span className="text-[11px] text-gray-400">
              Last checked {new Date(stored.last_test_at).toLocaleString()}
            </span>
          )}
        </div>

        {usingS3 && (
          <p className="text-[11px] text-gray-400">
            Saving verifies the bucket first — settings that cannot reach S3 are refused rather than stored,
            so an unattended job never discovers the problem on your behalf.
          </p>
        )}
      </form>
    </div>
  );
};

export default Storage;
