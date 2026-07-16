import React, { useState, useEffect, useMemo, useCallback } from 'react';
import axios from 'axios';
import { Plus, RefreshCw, X, AlertTriangle, CheckCircle2, Loader2, ScanLine } from 'lucide-react';
import AddKeywordModal from './AddKeywordModal';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

const CATEGORY_TABS = [
  { value: 'violence', label: 'Violence' },
  { value: 'threat', label: 'Threat' },
  { value: 'hate', label: 'Hate' },
  { value: 'other', label: 'Others' }
];

const LANG_LABEL = { en: 'EN', hi: 'HI', te: 'TE', all: 'ALL' };

const KeywordsManager = ({ tenantId, type, tenant }) => {
  const apiBase = `${API_URL}/api/tenants/${tenantId}/${type}`;
  const authHeaders = useMemo(
    () => ({ Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` }),
    []
  );

  const tenantState = type === 'police' ? (tenant?.police_config?.state || '') : '';
  const tenantDistricts = type === 'police' ? (tenant?.police_config?.districts || []) : [];

  const [keywords, setKeywords] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [category, setCategory] = useState('violence');
  const [modalOpen, setModalOpen] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [scanning, setScanning] = useState(false);
  const [toast, setToast] = useState(null);

  const showToast = (msg, kind = 'success') => {
    setToast({ msg, kind });
    setTimeout(() => setToast(null), 3000);
  };

  const fetchKeywords = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true); else setLoading(true);
    setError('');
    try {
      const res = await axios.get(`${apiBase}/keywords`, { headers: authHeaders });
      const list = res.data?.keywords ?? res.data ?? [];
      setKeywords(Array.isArray(list) ? list : []);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load keywords');
      setKeywords([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [apiBase, authHeaders]);

  useEffect(() => { fetchKeywords(); }, [fetchKeywords]);

  const handleDelete = async (kw) => {
    setBusyId(kw.id);
    setKeywords((prev) => prev.filter((k) => k.id !== kw.id));
    try {
      await axios.delete(`${apiBase}/keywords/${kw.id}`, { headers: authHeaders });
      showToast('Keyword removed');
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to delete keyword', 'error');
      fetchKeywords(true);
    } finally {
      setBusyId(null);
    }
  };

  const handleScan = async () => {
    setScanning(true);
    try {
      const res = await axios.post(`${apiBase}/keywords/scan`, {}, { headers: authHeaders });
      const scanned = res.data?.result?.scanned;
      showToast(scanned != null ? `Scan complete — ${scanned} items re-checked` : 'Scan started');
    } catch (err) {
      showToast(err.response?.data?.message || 'Scan failed', 'error');
    } finally {
      setScanning(false);
    }
  };

  const onAdded = () => { showToast('Keyword added'); fetchKeywords(true); };

  const counts = useMemo(() => {
    const c = {};
    CATEGORY_TABS.forEach((t) => { c[t.value] = keywords.filter((k) => k.category === t.value).length; });
    return c;
  }, [keywords]);

  const visible = useMemo(
    () => keywords.filter((k) => k.category === category),
    [keywords, category]
  );

  return (
    <div className="space-y-5">
      {toast && (
        <div className={`fixed top-6 right-6 z-[60] flex items-center gap-3 px-5 py-3 rounded-xl shadow-xl text-sm font-medium
          ${toast.kind === 'error' ? 'bg-red-600 text-white' : 'bg-gray-900 text-white'}`}>
          {toast.kind === 'error' ? <AlertTriangle className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />}
          {toast.msg}
        </div>
      )}

      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h3 className="text-lg font-bold text-gray-800">Keywords</h3>
          <p className="text-xs text-gray-500">Monitoring keywords used for grievance fetching & matched-keyword detection in alerts.</p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => fetchKeywords(true)} className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold text-gray-700 border border-gray-200 hover:bg-gray-100 transition">
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
          </button>
          <button onClick={handleScan} disabled={scanning}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold text-gray-700 border border-gray-200 hover:bg-gray-100 transition disabled:opacity-50">
            {scanning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ScanLine className="h-3.5 w-3.5" />} Scan
          </button>
          <button onClick={() => setModalOpen(true)} className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition">
            <Plus className="h-3.5 w-3.5" /> Add
          </button>
        </div>
      </div>

      {/* Category tabs */}
      <div className="inline-flex items-center gap-1 bg-gray-100 rounded-xl p-1">
        {CATEGORY_TABS.map((t) => {
          const active = category === t.value;
          return (
            <button key={t.value} onClick={() => setCategory(t.value)}
              className={`flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-bold transition
                ${active ? 'bg-white text-gray-800 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
              {t.label}
              <span className={`px-1.5 py-0.5 rounded-full text-[10px] ${active ? 'bg-gray-100 text-gray-600' : 'bg-gray-200/60 text-gray-500'}`}>{counts[t.value] || 0}</span>
            </button>
          );
        })}
      </div>

      {/* Keyword chips */}
      {loading ? (
        <div className="flex items-center justify-center py-16 gap-3 text-gray-500">
          <Loader2 className="h-5 w-5 animate-spin" /> <span className="text-sm font-medium">Loading keywords…</span>
        </div>
      ) : error ? (
        <div className="p-5 bg-red-50 border border-red-100 rounded-xl flex items-center gap-3">
          <AlertTriangle className="h-5 w-5 text-red-500" /> <p className="text-sm text-red-600 font-bold">{error}</p>
        </div>
      ) : visible.length === 0 ? (
        <div className="py-14 text-center border border-dashed border-gray-200 rounded-xl">
          <p className="text-sm text-gray-500 font-medium">No {CATEGORY_TABS.find((t) => t.value === category)?.label.toLowerCase()} keywords yet.</p>
          <button onClick={() => setModalOpen(true)} className="mt-3 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white bg-[#033A66] hover:bg-[#022a4b]">
            <Plus className="h-3.5 w-3.5" /> Add a keyword
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2.5">
          {visible.map((kw) => (
            <span key={kw.id}
              className="group inline-flex items-center gap-2 pl-2 pr-1.5 py-1.5 rounded-lg bg-amber-100/80 border border-amber-200 text-sm text-amber-900">
              <span className="px-1.5 py-0.5 rounded bg-white/70 text-[10px] font-bold text-amber-700">{LANG_LABEL[kw.language] || (kw.language || '').toUpperCase()}</span>
              <span className="font-medium">{kw.keyword}</span>
              <button onClick={() => handleDelete(kw)} disabled={busyId === kw.id}
                title="Remove keyword"
                className="ml-0.5 h-5 w-5 flex items-center justify-center rounded text-amber-500 hover:text-red-600 hover:bg-white/60 transition disabled:opacity-40">
                {busyId === kw.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <X className="h-3.5 w-3.5" />}
              </button>
            </span>
          ))}
        </div>
      )}

      <AddKeywordModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onSuccess={onAdded}
        apiBase={apiBase}
        authHeaders={authHeaders}
        tenantState={tenantState}
        tenantDistricts={tenantDistricts}
        isPolice={type === 'police'}
      />
    </div>
  );
};

export default KeywordsManager;
