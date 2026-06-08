import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import axios from 'axios';
import {
  Plus, RefreshCw, Trash2, AlertTriangle, CheckCircle2, Loader2,
  FileText, Star, UploadCloud, X
} from 'lucide-react';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

const PLATFORMS = [
  { value: 'all', label: 'All Platforms' },
  { value: 'x', label: 'X' },
  { value: 'youtube', label: 'YouTube' },
  { value: 'facebook', label: 'Facebook' },
  { value: 'instagram', label: 'Instagram' },
];

const platformLabel = (p) => PLATFORMS.find((x) => x.value === p)?.label || (p || 'all');

// Read a File as a base64 data URL (the Saga backend accepts a data: URL or raw base64).
const fileToBase64 = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });

const TemplatesManager = ({ tenantId, type }) => {
  const apiBase = `${API_URL}/api/tenants/${tenantId}/${type}`;
  const authHeaders = useMemo(
    () => ({ Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` }),
    []
  );

  const [templates, setTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [toast, setToast] = useState(null);

  // Upload form state
  const [showUpload, setShowUpload] = useState(false);
  const [name, setName] = useState('');
  const [platform, setPlatform] = useState('all');
  const [isDefault, setIsDefault] = useState(false);
  const [file, setFile] = useState(null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef(null);

  const showToast = (msg, kind = 'success') => {
    setToast({ msg, kind });
    setTimeout(() => setToast(null), 3000);
  };

  const fetchTemplates = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true); else setLoading(true);
    setError('');
    try {
      const res = await axios.get(`${apiBase}/templates`, { headers: authHeaders });
      const list = res.data?.templates ?? res.data ?? [];
      setTemplates(Array.isArray(list) ? list : []);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load templates');
      setTemplates([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [apiBase, authHeaders]);

  useEffect(() => { fetchTemplates(); }, [fetchTemplates]);

  const resetForm = () => {
    setName(''); setPlatform('all'); setIsDefault(false); setFile(null);
    if (fileRef.current) fileRef.current.value = '';
  };

  const handleUpload = async (e) => {
    e.preventDefault();
    if (!name.trim()) return showToast('Template name is required', 'error');
    if (!file) return showToast('Select a .docx file', 'error');
    setUploading(true);
    try {
      const file_base64 = await fileToBase64(file);
      await axios.post(
        `${apiBase}/templates`,
        { name: name.trim(), platform, is_default: isDefault, file_base64 },
        { headers: authHeaders }
      );
      showToast('Template uploaded');
      resetForm();
      setShowUpload(false);
      fetchTemplates(true);
    } catch (err) {
      showToast(err.response?.data?.message || 'Upload failed', 'error');
    } finally {
      setUploading(false);
    }
  };

  const handleSetDefault = async (tpl) => {
    setBusyId(tpl.id);
    try {
      await axios.put(`${apiBase}/templates/${tpl.id}/default`, {}, { headers: authHeaders });
      showToast(`"${tpl.name}" set as default`);
      fetchTemplates(true);
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to set default', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (tpl) => {
    if (!window.confirm(`Delete template "${tpl.name}"? This cannot be undone.`)) return;
    setBusyId(tpl.id);
    setTemplates((prev) => prev.filter((t) => t.id !== tpl.id));
    try {
      await axios.delete(`${apiBase}/templates/${tpl.id}`, { headers: authHeaders });
      showToast('Template deleted');
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to delete template', 'error');
      fetchTemplates(true);
    } finally {
      setBusyId(null);
    }
  };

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
          <h3 className="text-lg font-bold text-gray-800">Report Templates</h3>
          <p className="text-xs text-gray-500">Legal-notice DOCX templates selected when escalating alerts into official notices. Tenant-isolated.</p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => fetchTemplates(true)} className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold text-gray-700 border border-gray-200 hover:bg-gray-100 transition">
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
          </button>
          <button onClick={() => { setShowUpload((v) => !v); resetForm(); }} className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition">
            <Plus className="h-3.5 w-3.5" /> Upload Template
          </button>
        </div>
      </div>

      {/* Upload form */}
      {showUpload && (
        <form onSubmit={handleUpload} className="p-5 bg-gray-50 border border-gray-200 rounded-xl space-y-4">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-bold text-gray-800 flex items-center gap-2"><UploadCloud className="h-4 w-4" /> Upload DOCX Template</h4>
            <button type="button" onClick={() => { setShowUpload(false); resetForm(); }} className="h-7 w-7 flex items-center justify-center rounded-lg text-gray-400 hover:bg-gray-200">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-[11px] font-bold text-gray-600 mb-1">Template Name</label>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. X Takedown Notice"
                className="w-full h-9 px-3 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#033A66]/30" />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-gray-600 mb-1">Platform</label>
              <select value={platform} onChange={(e) => setPlatform(e.target.value)}
                className="w-full h-9 px-3 text-sm border border-gray-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#033A66]/30">
                {PLATFORMS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
              </select>
            </div>
          </div>
          <div>
            <label className="block text-[11px] font-bold text-gray-600 mb-1">DOCX File</label>
            <input ref={fileRef} type="file"
              accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              onChange={(e) => setFile(e.target.files?.[0] || null)}
              className="w-full text-sm text-gray-600 file:mr-3 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-xs file:font-bold file:bg-[#033A66] file:text-white hover:file:bg-[#022a4b]" />
          </div>
          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input type="checkbox" checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} className="h-4 w-4 rounded" />
            Set as default for this platform
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => { setShowUpload(false); resetForm(); }} className="px-4 py-2 rounded-xl text-xs font-bold text-gray-600 border border-gray-200 hover:bg-gray-100">Cancel</button>
            <button type="submit" disabled={uploading} className="flex items-center gap-1.5 px-5 py-2 rounded-xl text-xs font-bold text-white bg-[#033A66] hover:bg-[#022a4b] disabled:opacity-50">
              {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UploadCloud className="h-3.5 w-3.5" />} Upload
            </button>
          </div>
        </form>
      )}

      {/* Template list */}
      {loading ? (
        <div className="flex items-center justify-center py-16 gap-3 text-gray-500">
          <Loader2 className="h-5 w-5 animate-spin" /> <span className="text-sm font-medium">Loading templates…</span>
        </div>
      ) : error ? (
        <div className="p-5 bg-red-50 border border-red-100 rounded-xl flex items-center gap-3">
          <AlertTriangle className="h-5 w-5 text-red-500" /> <p className="text-sm text-red-600 font-bold">{error}</p>
        </div>
      ) : templates.length === 0 ? (
        <div className="py-14 text-center border border-dashed border-gray-200 rounded-xl">
          <FileText className="h-7 w-7 text-gray-300 mx-auto mb-2" />
          <p className="text-sm text-gray-500 font-medium">No report templates for this tenant yet.</p>
          <button onClick={() => { setShowUpload(true); resetForm(); }} className="mt-3 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white bg-[#033A66] hover:bg-[#022a4b]">
            <Plus className="h-3.5 w-3.5" /> Upload a template
          </button>
        </div>
      ) : (
        <div className="space-y-2.5">
          {templates.map((tpl) => (
            <div key={tpl.id} className="flex items-center justify-between gap-3 p-4 bg-white border border-gray-200 rounded-xl hover:border-gray-300 transition">
              <div className="flex items-center gap-3 min-w-0">
                <div className="h-10 w-10 rounded-lg bg-blue-600/10 flex items-center justify-center shrink-0">
                  <FileText className="h-5 w-5 text-blue-600" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="text-sm font-bold text-gray-800 truncate">{tpl.name}</p>
                    {tpl.is_default && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-700">
                        <Star className="h-3 w-3 fill-amber-500 text-amber-500" /> Default
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-gray-500">{platformLabel(tpl.platform)} · updated {tpl.updated_at ? new Date(tpl.updated_at).toLocaleDateString() : '—'}</p>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {!tpl.is_default && (
                  <button onClick={() => handleSetDefault(tpl)} disabled={busyId === tpl.id}
                    title="Set as default for this platform"
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-amber-700 border border-amber-200 hover:bg-amber-50 disabled:opacity-40">
                    {busyId === tpl.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Star className="h-3 w-3" />} Set Default
                  </button>
                )}
                <button onClick={() => handleDelete(tpl)} disabled={busyId === tpl.id}
                  title="Delete template"
                  className="h-8 w-8 flex items-center justify-center rounded-lg text-red-500 hover:bg-red-50 disabled:opacity-40">
                  {busyId === tpl.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default TemplatesManager;
