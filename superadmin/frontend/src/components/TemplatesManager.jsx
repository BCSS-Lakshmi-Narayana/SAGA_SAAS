import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import axios from 'axios';
import {
  Plus, RefreshCw, Trash2, AlertTriangle, CheckCircle2, Loader2,
  FileText, Star, UploadCloud, X, Pencil, Copy, Check, BrainCircuit, ArrowRight, Eye, Printer
} from 'lucide-react';
import RichTextEditor from './RichTextEditor';
import { DistrictMultiSelect } from './StatePickers';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

const PLATFORMS = [
  { value: 'all', label: 'All Platforms' },
  { value: 'x', label: 'X' },
  { value: 'youtube', label: 'YouTube' },
  { value: 'facebook', label: 'Facebook' },
  { value: 'instagram', label: 'Instagram' },
];

const platformLabel = (p) => PLATFORMS.find((x) => x.value === p)?.label || (p || 'all');

// {{PLACEHOLDER}} tokens interpolated at report-generation time on the Saga backend
// (see templatesController.generateTemplate). Keep in sync with that list.
const PLACEHOLDERS_GUIDE = [
  { key: 'SERIAL_NUMBER', desc: 'Case ID / Serial (e.g. X-2026-001)' },
  { key: 'DATE', desc: 'Current date (dd.mm.yyyy)' },
  { key: 'DATE_LONG', desc: 'Full date (e.g. 1st January 2026)' },
  { key: 'PLATFORM', desc: 'Platform name (X, YouTube, etc.)' },
  { key: 'PLATFORM_OPERATOR', desc: 'Company name (X Corp., Meta)' },
  { key: 'PLATFORM_DOMAIN', desc: 'URL (www.x.com, www.youtube.com)' },
  { key: 'AUTHOR_NAME', desc: 'Target user display name' },
  { key: 'AUTHOR_HANDLE', desc: 'Target user handle (with @)' },
  { key: 'PROFILE_URL', desc: 'Link to target profile' },
  { key: 'CONTENT_URL', desc: 'Link to the flagged post' },
  { key: 'CONTENT_TEXT', desc: 'Text content of the violation' },
  { key: 'POST_DATE', desc: 'Original post date' },
  { key: 'LEGAL_SECTIONS', desc: 'Full Law/BNS sections' },
  { key: 'LEGAL_SECTIONS_NUMBERS', desc: 'Just section numbers (e.g. 152)' },
  { key: 'LEGAL_SECTIONS_LIST', desc: 'Sections joined for the subject line' },
  { key: 'CATEGORY', desc: 'Violation category (e.g. Hate Speech)' },
  { key: 'RISK_LEVEL', desc: 'Threat level (HIGH, MEDIUM, LOW)' },
  { key: 'IS_REPOST', desc: 'Repost flag (Yes/No)' },
  { key: 'ALERT_DESCRIPTION', desc: 'Full alert description' },
  { key: 'DEPARTMENT_NAME', desc: 'Police Department name' },
  { key: 'GOVERNMENT_NAME', desc: 'Government name' },
];

// Read a File as a base64 data URL (the Saga backend accepts a data: URL or raw base64).
const fileToBase64 = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });

/* ───────── Data Tags side panel ───────── */
const PlaceholderSidebar = () => {
  const [copiedKey, setCopiedKey] = useState(null);
  const handleCopy = (key) => {
    navigator.clipboard.writeText('{{' + key + '}}');
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };
  return (
    <div className="w-60 shrink-0 bg-gray-50 border-l border-gray-200 flex flex-col min-h-0">
      <div className="p-3 border-b border-gray-200 bg-gray-100/60">
        <h4 className="text-[10px] font-bold uppercase tracking-wider text-gray-500 flex items-center gap-1.5">
          <BrainCircuit className="h-3 w-3" /> Data Tags
        </h4>
      </div>
      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {PLACEHOLDERS_GUIDE.map((p) => (
          <button
            type="button"
            key={p.key}
            onClick={() => handleCopy(p.key)}
            className="w-full text-left p-1.5 rounded-md bg-white border border-gray-200 hover:border-[#033A66]/40 hover:bg-[#033A66]/5 transition group active:scale-[0.98]"
          >
            <div className="flex items-center justify-between gap-1 mb-0.5">
              <code className="text-[9px] font-mono font-bold text-gray-700 tracking-tight bg-gray-100 px-1 rounded">
                {'{{' + p.key + '}}'}
              </code>
              {copiedKey === p.key
                ? <Check className="h-3 w-3 text-green-500" />
                : <Copy className="h-2.5 w-2.5 text-gray-400 opacity-0 group-hover:opacity-100 transition-opacity" />}
            </div>
            <p className="text-[8.5px] text-gray-500 leading-tight">{p.desc}</p>
          </button>
        ))}
      </div>
      <div className="p-2 border-t border-gray-200 bg-gray-50">
        <p className="text-[8.5px] leading-relaxed text-gray-500 italic"><strong>Click to copy</strong>, then paste into the document.</p>
      </div>
    </div>
  );
};

const TemplatesManager = ({ tenantId, type, tenant }) => {
  const apiBase = `${API_URL}/api/tenants/${tenantId}/${type}`;
  const authHeaders = useMemo(
    () => ({ Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` }),
    []
  );

  const isPolice = type === 'police';
  const tenantState = isPolice ? (tenant?.police_config?.state || '') : '';
  const tenantDistricts = isPolice ? (tenant?.police_config?.districts || []) : [];

  const [templates, setTemplates] = useState([]);
  const [districtFilter, setDistrictFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [toast, setToast] = useState(null);

  // Upload form state
  const [showUpload, setShowUpload] = useState(false);
  const [name, setName] = useState('');
  const [platform, setPlatform] = useState('all');
  const [districts, setDistricts] = useState([]);
  const [isDefault, setIsDefault] = useState(false);
  const [file, setFile] = useState(null);
  const [parsing, setParsing] = useState(false);
  const fileRef = useRef(null);

  // Editor view state. mode: null (list) | 'create' (parsed new upload) | 'edit' (existing)
  const [editorMode, setEditorMode] = useState(null);
  const [editorHtml, setEditorHtml] = useState('');
  const [editingTemplate, setEditingTemplate] = useState(null);
  const [saving, setSaving] = useState(false);

  // Read-only view state
  const [viewing, setViewing] = useState(null); // { name, platform, html_content }

  const showToast = (msg, kind = 'success') => {
    setToast({ msg, kind });
    setTimeout(() => setToast(null), 3000);
  };

  const fetchTemplates = useCallback(async (isRefresh = false, district = districtFilter) => {
    if (isRefresh) setRefreshing(true); else setLoading(true);
    setError('');
    try {
      const params = district && district !== 'all' ? { district } : {};
      const res = await axios.get(`${apiBase}/templates`, { headers: authHeaders, params });
      const list = res.data?.templates ?? res.data ?? [];
      setTemplates(Array.isArray(list) ? list : []);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load templates');
      setTemplates([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [apiBase, authHeaders, districtFilter]);

  useEffect(() => { fetchTemplates(); }, [fetchTemplates]);

  const resetForm = () => {
    setName(''); setPlatform('all'); setDistricts([]); setIsDefault(false); setFile(null);
    if (fileRef.current) fileRef.current.value = '';
  };

  const exitEditor = () => {
    setEditorMode(null);
    setEditorHtml('');
    setEditingTemplate(null);
  };

  // Step 1 of upload: parse the DOCX to HTML, then open the editor ("Parse & Edit").
  const handleParseAndEdit = async (e) => {
    e.preventDefault();
    if (!name.trim()) return showToast('Template name is required', 'error');
    if (!file) return showToast('Select a .docx file', 'error');
    if (isPolice && districts.length === 0) return showToast('Select at least one district', 'error');
    setParsing(true);
    try {
      const file_base64 = await fileToBase64(file);
      const res = await axios.post(`${apiBase}/templates/parse`, { file_base64 }, { headers: authHeaders });
      setEditorHtml(res.data?.html || '');
      setEditorMode('create');
      setShowUpload(false);
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to parse document', 'error');
    } finally {
      setParsing(false);
    }
  };

  // Open an existing template in the editor (fetch full html_content first).
  const handleEdit = async (tpl) => {
    setBusyId(tpl.id);
    try {
      const res = await axios.get(`${apiBase}/templates/${tpl.id}`, { headers: authHeaders });
      const doc = res.data?.template ?? res.data ?? {};
      setEditingTemplate({ ...tpl, ...doc });
      setEditorHtml(doc.html_content || '');
      setEditorMode('edit');
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to load template', 'error');
    } finally {
      setBusyId(null);
    }
  };

  // Open an existing template read-only (fetch full html_content first).
  const handleView = async (tpl) => {
    setBusyId(tpl.id);
    try {
      const res = await axios.get(`${apiBase}/templates/${tpl.id}`, { headers: authHeaders });
      const doc = res.data?.template ?? res.data ?? {};
      setViewing({ ...tpl, ...doc });
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to load template', 'error');
    } finally {
      setBusyId(null);
    }
  };

  // Save from the editor: create-then-set-content for new, or update-content for existing.
  const handleSaveEditor = async () => {
    setSaving(true);
    try {
      if (editorMode === 'create') {
        const file_base64 = await fileToBase64(file);
        const created = await axios.post(
          `${apiBase}/templates`,
          {
            name: name.trim(), platform, is_default: isDefault, file_base64,
            ...(isPolice ? { state: tenantState, districts } : {})
          },
          { headers: authHeaders }
        );
        const newId = created.data?.id || created.data?.template?.id;
        if (newId) {
          await axios.put(`${apiBase}/templates/${newId}/content`, { html_content: editorHtml }, { headers: authHeaders });
        }
        showToast('Template created');
        resetForm();
      } else if (editorMode === 'edit' && editingTemplate) {
        await axios.put(`${apiBase}/templates/${editingTemplate.id}/content`, { html_content: editorHtml }, { headers: authHeaders });
        showToast('Template updated');
      }
      exitEditor();
      fetchTemplates(true);
    } catch (err) {
      showToast(err.response?.data?.message || 'Save failed', 'error');
    } finally {
      setSaving(false);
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

  /* ═══════════════ READ-ONLY VIEW ═══════════════ */
  if (viewing) {
    // Render in a sandboxed iframe (no scripts) so template HTML can't touch the
    // super-admin app, and an A4 document frame matching the editor/print output.
    const docCss = `
      html,body{margin:0;padding:0;background:#f1f5f9;}
      .sheet{width:210mm;min-height:297mm;margin:24px auto;background:#fff;
        box-shadow:0 0 15px rgba(0,0,0,.1);border:1px solid #e2e8f0;
        padding:25mm 20mm;box-sizing:border-box;
        font-family:'Times New Roman',Georgia,serif;font-size:15.5px;line-height:1.7;color:#000;}
      .sheet table{border-collapse:collapse;width:100%;margin:.5em 0;}
      .sheet td,.sheet th{border:1px solid #ccc;padding:6px 10px;}
      .sheet img{max-width:100%;height:auto;}
      .sheet a{color:inherit;text-decoration:underline;}
      .sheet hr{border:none;border-top:2px solid #333;margin:16px 0;}
      @media print{html,body{background:#fff;}.sheet{box-shadow:none;border:0;margin:0;width:100%;}}
    `;
    const srcDoc = `<!doctype html><html><head><meta charset="utf-8"><style>${docCss}</style></head>
      <body><div class="sheet">${viewing.html_content || '<p style="color:#94a3b8">This template has no content.</p>'}</div></body></html>`;
    const printView = () => {
      const w = window.open('', '_blank');
      w.document.write(srcDoc);
      w.document.close();
      setTimeout(() => w.print(), 300);
    };
    return (
      <div className="flex flex-col h-[calc(100vh-96px)] min-h-[680px] bg-white border border-gray-200 rounded-2xl overflow-hidden shadow-xl">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200 bg-gray-50/60">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-10 w-10 rounded-xl bg-blue-600/10 flex items-center justify-center shrink-0">
              <Eye className="h-5 w-5 text-blue-600" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-gray-900 leading-none truncate">View Template — {viewing.name}</h2>
              <p className="text-xs text-gray-500 mt-1">{platformLabel(viewing.platform)} · read-only preview. Placeholders fill in at report generation.</p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button onClick={printView} className="flex items-center gap-1.5 h-9 px-4 rounded-xl text-xs font-bold text-gray-700 border border-gray-200 hover:bg-gray-100">
              <Printer className="h-3.5 w-3.5" /> Print
            </button>
            <button onClick={() => { const v = viewing; setViewing(null); handleEdit(v); }}
              className="flex items-center gap-1.5 h-9 px-4 rounded-xl text-xs font-bold text-[#033A66] border border-[#033A66]/20 hover:bg-[#033A66]/5">
              <Pencil className="h-3.5 w-3.5" /> Edit
            </button>
            <button onClick={() => setViewing(null)} className="h-9 px-4 rounded-xl text-xs font-bold text-gray-600 border border-gray-200 hover:bg-gray-100">Close</button>
          </div>
        </div>
        {/* Document */}
        <iframe title={`view-${viewing.id}`} srcDoc={srcDoc} sandbox="allow-same-origin"
          className="flex-1 w-full min-h-0 border-0 bg-slate-100" />
      </div>
    );
  }

  /* ═══════════════ EDITOR VIEW ═══════════════ */
  if (editorMode) {
    const isEditing = editorMode === 'edit';
    const title = isEditing ? `Edit Template — ${editingTemplate?.name || ''}` : `New Template — ${name}`;
    return (
      <div className="flex flex-col h-[calc(100vh-96px)] min-h-[680px] bg-white border border-gray-200 rounded-2xl overflow-hidden shadow-xl">
        {toast && (
          <div className={`fixed top-6 right-6 z-[60] flex items-center gap-3 px-5 py-3 rounded-xl shadow-xl text-sm font-medium
            ${toast.kind === 'error' ? 'bg-red-600 text-white' : 'bg-gray-900 text-white'}`}>
            {toast.kind === 'error' ? <AlertTriangle className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />}
            {toast.msg}
          </div>
        )}
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200 bg-gray-50/60">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-10 w-10 rounded-xl bg-blue-600/10 flex items-center justify-center shrink-0">
              <FileText className="h-5 w-5 text-blue-600" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-bold text-gray-900 leading-none truncate">{title}</h2>
              <p className="text-xs text-gray-500 mt-1">Refine your legal document structure and placeholders. Tenant-isolated.</p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button onClick={exitEditor} className="h-9 px-4 rounded-xl text-xs font-bold text-gray-600 border border-gray-200 hover:bg-gray-100">Cancel</button>
            <button onClick={handleSaveEditor} disabled={saving}
              className="flex items-center gap-1.5 h-9 px-6 rounded-xl text-xs font-bold text-white bg-[#033A66] hover:bg-[#022a4b] disabled:opacity-50">
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />} Save Template
            </button>
          </div>
        </div>
        {/* Body */}
        <div className="flex flex-1 min-h-0 overflow-hidden">
          <div className="flex-1 min-h-0 overflow-hidden">
            <RichTextEditor
              initialContent={editorHtml}
              onChange={setEditorHtml}
              placeholder="Start drafting your template content..."
              showPrint
            />
          </div>
          <PlaceholderSidebar />
        </div>
      </div>
    );
  }

  /* ═══════════════ LIST VIEW ═══════════════ */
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
          {isPolice && (
            <select
              value={districtFilter}
              onChange={(e) => { setDistrictFilter(e.target.value); fetchTemplates(true, e.target.value); }}
              className="h-9 px-3 text-xs font-bold border border-gray-200 rounded-xl bg-white text-gray-700 focus:outline-none focus:ring-2 focus:ring-[#033A66]/20"
            >
              <option value="all">All Districts</option>
              {tenantDistricts.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          )}
          <button onClick={() => fetchTemplates(true)} className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold text-gray-700 border border-gray-200 hover:bg-gray-100 transition">
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
          </button>
          <button onClick={() => { setShowUpload((v) => !v); resetForm(); }} className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition">
            <Plus className="h-3.5 w-3.5" /> Upload Template
          </button>
        </div>
      </div>

      {/* Upload form (parse → edit) */}
      {showUpload && (
        <form onSubmit={handleParseAndEdit} className="p-5 bg-gray-50 border border-gray-200 rounded-xl space-y-4">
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
          {isPolice && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-[11px] font-bold text-gray-600 mb-1">State</label>
                <input disabled value={tenantState || 'No state assigned'}
                  className="w-full h-9 px-3 text-sm border border-gray-200 rounded-lg bg-gray-100 text-gray-500" />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-gray-600 mb-1">Districts *</label>
                <DistrictMultiSelect options={tenantDistricts} value={districts} onChange={setDistricts} />
              </div>
            </div>
          )}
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
            <button type="submit" disabled={parsing} className="flex items-center gap-1.5 px-5 py-2 rounded-xl text-xs font-bold text-white bg-[#033A66] hover:bg-[#022a4b] disabled:opacity-50">
              {parsing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowRight className="h-3.5 w-3.5" />} Next — Parse &amp; Edit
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
                  <p className="text-[11px] text-gray-500">
                    {platformLabel(tpl.platform)} · updated {tpl.updated_at ? new Date(tpl.updated_at).toLocaleDateString() : '—'}
                    {(tpl.districts?.length || 0) > 0 && ` · ${tpl.districts.join(', ')}`}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button onClick={() => handleView(tpl)} disabled={busyId === tpl.id}
                  title="View document"
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-gray-600 border border-gray-200 hover:bg-gray-100 disabled:opacity-40">
                  {busyId === tpl.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Eye className="h-3 w-3" />} View
                </button>
                <button onClick={() => handleEdit(tpl)} disabled={busyId === tpl.id}
                  title="Edit document"
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-[#033A66] border border-[#033A66]/20 hover:bg-[#033A66]/5 disabled:opacity-40">
                  {busyId === tpl.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Pencil className="h-3 w-3" />} Edit
                </button>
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
