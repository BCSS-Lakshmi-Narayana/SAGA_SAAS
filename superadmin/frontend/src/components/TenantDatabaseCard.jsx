import React, { useState, useEffect, useCallback, useMemo } from 'react';
import axios from 'axios';
import { Database, Loader2, RefreshCw, KeyRound, Eye, EyeOff, Copy, CheckCircle2, AlertTriangle, Plus } from 'lucide-react';

/**
 * A tenant's own database: its name, its login, its size, and what a super admin can do
 * with it. The password is never loaded with the card. "Show connection string" fetches
 * it on request, and each request is listed in the history below.
 */
const when = (d) => (d ? new Date(d).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const number = (n) => (typeof n === 'number' ? n.toLocaleString('en-IN') : '—');
const btn = 'flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold border transition disabled:opacity-50';

const Row = ({ label, children }) => (
  <div className="flex items-center justify-between gap-4 py-2 border-b border-gray-100 last:border-0">
    <span className="text-xs font-bold text-gray-600">{label}</span>
    <span className="text-sm text-gray-800 text-right break-all">{children}</span>
  </div>
);

const TenantDatabaseCard = ({ apiBase, showToast }) => {
  const headers = useMemo(() => ({ Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` }), []);
  const [info, setInfo] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('load');
  const [secret, setSecret] = useState('');
  const [confirming, setConfirming] = useState(false);

  const load = useCallback(async () => {
    setBusy('load');
    setError('');
    try {
      const res = await axios.get(`${apiBase}/database`, { headers });
      setInfo(res.data.database);
    } catch (err) {
      setError(err.response?.data?.message || 'Could not load the database details');
    } finally {
      setBusy('');
    }
  }, [apiBase, headers]);

  useEffect(() => { setSecret(''); load(); }, [load]);

  const run = async (action, done) => {
    setBusy(action);
    try {
      const res = await axios.post(`${apiBase}/database/${action}`, {}, { headers });
      if (res.data.database) setInfo(res.data.database);
      done(res.data);
    } catch (err) {
      showToast && showToast(err.response?.data?.message || 'That did not work', 'error');
    } finally {
      setBusy('');
    }
  };

  const reveal = () => (secret ? setSecret('') : run('connection-string', (d) => { setSecret(d.connection_string); load(); }));
  const rotate = () => { setConfirming(false); run('rotate-password', () => { setSecret(''); showToast && showToast('New database password is in use'); }); };
  const copy = async () => {
    try { await navigator.clipboard.writeText(secret); showToast && showToast('Connection string copied'); } catch { showToast && showToast('Copy failed, select the text instead', 'error'); }
  };

  if (busy === 'load' && !info) return <div className="p-10 text-center"><Loader2 className="h-5 w-5 animate-spin inline text-gray-400" /></div>;

  return (
    <div className="bg-[#FFFAFA] rounded-2xl border border-gray-100 p-6">
      <div className="flex items-center gap-2 mb-4 pb-3 border-b border-gray-100">
        <Database className="h-4 w-4 text-[#033A66]" />
        <h2 className="font-bold text-gray-800 text-sm">Database</h2>
        {info && (info.reachable
          ? <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200"><CheckCircle2 className="h-3 w-3" /> Connected</span>
          : <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200"><AlertTriangle className="h-3 w-3" /> Not connected</span>)}
        <button onClick={load} disabled={!!busy} className="ml-auto p-1.5 rounded-lg hover:bg-gray-100" aria-label="Refresh">
          <RefreshCw className={`h-4 w-4 text-gray-500 ${busy === 'load' ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {error && <p className="text-xs font-bold text-red-600 mb-3">{error}</p>}
      {info?.message && <p className="text-xs font-bold text-amber-700 mb-3">{info.message}</p>}

      {info && (
        <>
          <Row label="Database">{info.db_name || 'Shared database'}</Row>
          <Row label="Login">{info.own_login ? (info.username || 'None') : 'Shared login'}</Row>
          {info.own_login && <Row label="Rights">Read and write, this database only</Row>}
          <Row label="Password last changed">{when(info.password_set_at)}</Row>
          <Row label="Collections">{number(info.collections)}</Row>
          <Row label="Documents">{number(info.documents)}</Row>
          <Row label="Size">{typeof info.size_mb === 'number' ? `${info.size_mb} MB` : '—'}</Row>

          {info.own_login && (
            <div className="flex flex-wrap gap-3 mt-5">
              {!info.username && (
                <button onClick={() => run('login', () => showToast && showToast('Database login created'))} disabled={!!busy} className={`${btn} bg-[#033A66] text-white border-[#033A66]`}>
                  <Plus className="h-3.5 w-3.5" /> Create login
                </button>
              )}
              {info.username && (
                <>
                  <button onClick={reveal} disabled={!!busy} className={`${btn} bg-white text-gray-700 border-gray-200 hover:border-gray-300`}>
                    {busy === 'connection-string' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : secret ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    {secret ? 'Hide connection string' : 'Show connection string for Compass'}
                  </button>
                  {!confirming ? (
                    <button onClick={() => setConfirming(true)} disabled={!!busy} className={`${btn} bg-white text-gray-700 border-gray-200 hover:border-gray-300`}>
                      {busy === 'rotate-password' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />} Change password
                    </button>
                  ) : (
                    <span className="flex items-center gap-2 text-xs font-bold text-gray-700">
                      The old password stops working in Compass. The app switches by itself.
                      <button onClick={rotate} className={`${btn} bg-[#033A66] text-white border-[#033A66]`}>Change it</button>
                      <button onClick={() => setConfirming(false)} className={`${btn} bg-white text-gray-700 border-gray-200`}>Cancel</button>
                    </span>
                  )}
                </>
              )}
            </div>
          )}

          {secret && (
            <div className="mt-4 p-3 rounded-xl bg-white border border-gray-200">
              <div className="flex items-start gap-3">
                <code className="text-[11px] break-all flex-1 select-all">{secret}</code>
                <button onClick={copy} className="p-1.5 rounded-lg hover:bg-gray-100" aria-label="Copy"><Copy className="h-4 w-4 text-gray-600" /></button>
              </div>
              <p className="text-[11px] text-gray-600 mt-2">Opens only this tenant&apos;s database. Treat it like a password.</p>
            </div>
          )}

          {info.history?.length > 0 && (
            <div className="mt-6">
              <h3 className="text-[11px] font-bold text-gray-600 uppercase tracking-wider mb-2">History</h3>
              {info.history.map((h) => (
                <div key={`${h.at}${h.action}`} className="flex justify-between gap-4 text-xs text-gray-700 py-1">
                  <span>{h.action} by {h.by}</span><span className="text-gray-500">{when(h.at)}</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default TenantDatabaseCard;
