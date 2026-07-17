import React, { useEffect, useRef, useState, useMemo } from 'react';
import { Plus, Upload, Send, Trash2, Gavel, X, Award, FileText, ChevronDown, Search } from 'lucide-react';
import { axios, auth, ADMIN_BASE, API_URL } from './adminApi';

const ORANGE = '#E05F27';
const STATUS_CLS = {
  Draft: 'bg-gray-100 text-gray-500',
  Published: 'bg-blue-50 text-blue-700',
  Awarded: 'bg-green-50 text-green-700',
  Completed: 'bg-purple-50 text-purple-700',
  Cancelled: 'bg-red-50 text-red-600',
};
const TENANT_TYPES = ['political', 'state', 'police'];

const Campaigns = () => {
  const [campaigns, setCampaigns] = useState([]);
  const [tenants, setTenants] = useState([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [bidsFor, setBidsFor] = useState(null);

  const loadCampaigns = async () => {
    const res = await axios.get(`${ADMIN_BASE}/campaigns`, auth());
    setCampaigns(res.data.campaigns || []);
  };
  const loadTenants = async () => {
    const res = await axios.get(`${API_URL}/api/tenants`, auth());
    const t = res.data.tenants || {};
    const flat = TENANT_TYPES.flatMap((type) => (t[type] || []).map((x) => ({ ...x, type })));
    setTenants(flat);
  };

  useEffect(() => {
    (async () => {
      setLoading(true);
      try { await Promise.all([loadCampaigns(), loadTenants()]); } finally { setLoading(false); }
    })();
  }, []);

  const publish = async (id) => { await axios.put(`${ADMIN_BASE}/campaigns/${id}/publish`, {}, auth()); loadCampaigns(); };
  const remove = async (id) => {
    if (!window.confirm('Delete this campaign and all its bids/assignments/posts?')) return;
    await axios.delete(`${ADMIN_BASE}/campaigns/${id}`, auth()); loadCampaigns();
  };

  return (
    <div className="p-6 space-y-5">
      <div className="flex justify-end">
        <button onClick={() => setCreating(true)}
          className="h-10 px-5 rounded-xl font-bold text-xs text-white flex items-center gap-2" style={{ background: ORANGE }}>
          <Plus className="h-4 w-4" /> New auction
        </button>
      </div>

      {loading ? <div className="text-gray-400 text-sm">Loading…</div>
        : !campaigns.length ? <div className="text-gray-400 text-sm">No campaigns yet. Create an auction for a client.</div>
        : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {campaigns.map((c) => (
              <CampaignCard key={c._id} c={c} onPublish={publish} onDelete={remove}
                onUploaded={loadCampaigns} onViewBids={() => setBidsFor(c)} />
            ))}
          </div>
        )}

      {creating && (
        <CreateModal tenants={tenants} onClose={() => setCreating(false)}
          onDone={() => { setCreating(false); loadCampaigns(); }} />
      )}
      {bidsFor && (
        <BidsModal campaign={bidsFor} onClose={() => setBidsFor(null)}
          onAwarded={() => { loadCampaigns(); }} />
      )}
    </div>
  );
};

const CampaignCard = ({ c, onPublish, onDelete, onUploaded, onViewBids }) => {
  const fileRef = useRef();
  const [uploading, setUploading] = useState(false);

  const upload = async (e) => {
    const files = e.target.files;
    if (!files?.length) return;
    setUploading(true);
    try {
      const fd = new FormData();
      Array.from(files).forEach((f) => fd.append('files', f));
      await axios.post(`${ADMIN_BASE}/campaigns/${c._id}/assets`, fd, {
        headers: { ...auth().headers, 'Content-Type': 'multipart/form-data' },
      });
      onUploaded();
    } finally { setUploading(false); }
  };

  const removeAsset = async (url) => {
    if (!window.confirm('Remove this content from the campaign?')) return;
    // axios DELETE with a body needs the `data` option.
    await axios.delete(`${ADMIN_BASE}/campaigns/${c._id}/assets`, { ...auth(), data: { url } });
    onUploaded();
  };

  return (
    <div className="bg-white rounded-xl border border-gray-100 p-5">
      <div className="flex items-start justify-between">
        <div>
          <h3 className="font-bold text-gray-800">{c.title}</h3>
          <p className="text-xs text-gray-400 mt-0.5">
            {c.tenantName || c.tenantId} · <span className="capitalize">{c.tenantType}</span> · {c.mediaType}
            {' · '}{c.offerType === 'fixed' ? `Fixed ₹${Number(c.fixedAmount || 0).toLocaleString()}` : 'Auction'}
            {c.targetReach > 0 && ` · ${Number(c.targetReach).toLocaleString()} reach`}
          </p>
        </div>
        <span className={`text-[10px] font-bold uppercase px-2 py-1 rounded-full ${STATUS_CLS[c.status]}`}>{c.status}</span>
      </div>
      {c.description && <p className="text-sm text-gray-600 mt-2">{c.description}</p>}

      <div className="flex flex-wrap gap-2 mt-2">
        {(c.platforms || []).map((p) => (
          <span key={p} className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">{p}</span>
        ))}
      </div>

      {(c.assets || []).length > 0 && (
        <div className="flex flex-wrap gap-2 mt-3">
          {c.assets.map((a, i) => (
            <span key={i} className="text-xs font-medium pl-2 pr-1 py-1 rounded bg-blue-50 text-blue-700 flex items-center gap-1">
              <a href={`${API_URL}${a.url}`} target="_blank" rel="noreferrer" className="flex items-center gap-1 hover:underline">
                <FileText className="h-3 w-3" /> {a.originalName || a.type}
              </a>
              <button onClick={() => removeAsset(a.url)} title="Remove content"
                className="ml-0.5 text-blue-400 hover:text-red-500"><X className="h-3.5 w-3.5" /></button>
            </span>
          ))}
        </div>
      )}

      <p className="text-xs text-gray-400 mt-3">{c.bidCount} bids · {c.assignmentCount} awarded</p>

      <div className="flex flex-wrap gap-2 mt-4 pt-4 border-t border-gray-50">
        <input ref={fileRef} type="file" accept="image/*,video/*" multiple className="hidden" onChange={upload} />
        <button onClick={() => fileRef.current?.click()} disabled={uploading}
          className="flex items-center gap-1 h-9 px-3 rounded-lg text-xs font-bold text-gray-600 border border-gray-200 hover:bg-gray-50 disabled:opacity-50">
          <Upload className="h-4 w-4" /> {uploading ? 'Uploading…' : 'Content'}
        </button>
        {c.status === 'Draft' && (
          <button onClick={() => onPublish(c._id)}
            className="flex items-center gap-1 h-9 px-3 rounded-lg text-xs font-bold text-white" style={{ background: ORANGE }}>
            <Send className="h-4 w-4" /> Publish
          </button>
        )}
        <button onClick={onViewBids}
          className="flex items-center gap-1 h-9 px-3 rounded-lg text-xs font-bold text-blue-700 border border-blue-200 hover:bg-blue-50">
          <Gavel className="h-4 w-4" /> Bids ({c.bidCount})
        </button>
        <button onClick={() => onDelete(c._id)}
          className="flex items-center gap-1 h-9 px-3 rounded-lg text-xs font-bold text-red-600 border border-red-200 hover:bg-red-50">
          <Trash2 className="h-4 w-4" /> Delete
        </button>
      </div>
    </div>
  );
};

const CreateModal = ({ tenants, onClose, onDone }) => {
  const [step, setStep] = useState(1);
  const [form, setForm] = useState({
    tenantKey: '', title: '', description: '', mediaType: 'image',
    platforms: '', budgetMax: '', deadline: '',
    offerType: 'auction', fixedAmount: '', targetReach: '',
    objective: 'Awareness'
  });
  
  const [tenantSearch, setTenantSearch] = useState('');
  const [tenantDropdownOpen, setTenantDropdownOpen] = useState(false);
  const [durationMode, setDurationMode] = useState('7'); // '7', '15', '30', 'custom'
  const [selectedPlatforms, setSelectedPlatforms] = useState(['Instagram']);
  const [selectedMediaTypes, setSelectedMediaTypes] = useState(['Any']);
  
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  const selectedTenant = useMemo(() => {
    return tenants.find((t) => `${t.type}:${t.id}` === form.tenantKey);
  }, [tenants, form.tenantKey]);

  useEffect(() => {
    setForm(prev => ({ ...prev, platforms: selectedPlatforms.join(', ') }));
  }, [selectedPlatforms]);

  const computeDeadline = (days) => {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return d.toISOString().split('T')[0];
  };

  useEffect(() => {
    if (durationMode !== 'custom') {
      const days = parseInt(durationMode, 10);
      setForm(prev => ({ ...prev, deadline: computeDeadline(days) }));
    }
  }, [durationMode]);

  const toggleMediaType = (type) => {
    if (type === 'Any') {
      setSelectedMediaTypes(['Any']);
    } else {
      let next = selectedMediaTypes.filter(t => t !== 'Any');
      if (next.includes(type)) {
        next = next.filter(t => t !== type);
      } else {
        next.push(type);
      }
      if (next.length === 0) {
        setSelectedMediaTypes(['Any']);
      } else {
        setSelectedMediaTypes(next);
      }
    }
  };

  const mapToBackendMediaType = (selectedTypes) => {
    if (selectedTypes.includes('Any') || selectedTypes.length === 0) {
      return 'topic';
    }
    const hasImage = selectedTypes.includes('Image');
    const hasVideo = selectedTypes.includes('Video') || selectedTypes.includes('Reel');
    if (hasImage && hasVideo) {
      return 'topic'; // mixed type fallback to topic
    }
    if (hasImage) return 'image';
    if (hasVideo) return 'video';
    return 'topic';
  };

  const submit = async (e) => {
    if (e) e.preventDefault();
    if (!selectedTenant) { setErr('Please select a client tenant.'); return; }
    setSaving(true); setErr('');
    try {
      await axios.post(`${ADMIN_BASE}/campaigns`, {
        tenantId: selectedTenant.id, tenantType: selectedTenant.type, tenantName: selectedTenant.name || selectedTenant.slug,
        title: form.title, description: form.description, mediaType: mapToBackendMediaType(selectedMediaTypes),
        platforms: selectedPlatforms,
        budgetMax: form.budgetMax || 0, deadline: form.deadline || undefined,
        offerType: form.offerType, fixedAmount: form.fixedAmount || 0, targetReach: form.targetReach || 0,
      }, auth());
      setStep(4);
    } catch (e2) {
      setErr(e2.response?.data?.message || 'Failed to create campaign.');
      setSaving(false);
    }
  };

  const nextStep = () => {
    if (step === 1) {
      if (!form.tenantKey) { setErr('Please select a client tenant.'); return; }
      if (!form.title) { setErr('Please enter a campaign title.'); return; }
      setErr('');
    }
    setStep(s => s + 1);
  };

  const prevStep = () => {
    setErr('');
    setStep(s => s - 1);
  };

  const filteredTenants = useMemo(() => {
    if (!tenantSearch) return tenants;
    const q = tenantSearch.toLowerCase();
    return tenants.filter(t => 
      (t.name || '').toLowerCase().includes(q) || 
      (t.slug || '').toLowerCase().includes(q) ||
      (t.type || '').toLowerCase().includes(q)
    );
  }, [tenants, tenantSearch]);

  const PLATFORMS_LIST = ['Instagram', 'YouTube', 'Facebook', 'LinkedIn', 'X (Twitter)'];
  const MEDIA_TYPES = [
    { value: 'Any', label: 'Any' },
    { value: 'Image', label: 'Image' },
    { value: 'Video', label: 'Video' },
    { value: 'Reel', label: 'Reel' }
  ];
  const OFFER_TYPES = [
    { value: 'auction', label: 'Auction' },
    { value: 'fixed', label: 'Fixed Price' },
    { value: 'hybrid', label: 'Hybrid' }
  ];

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} className="bg-white rounded-2xl shadow-2xl w-full max-w-lg p-5 space-y-4 max-h-[95vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-gray-100">
          <div>
            <h3 className="font-bold text-gray-800 text-sm">New Campaign Setup</h3>
            <p className="text-[10px] text-gray-400 font-bold uppercase tracking-widest mt-0.5">
              {step < 4 ? `Step ${step} of 3 — ${['Basic Details', 'Budget & Reach', 'Review'][step - 1]}` : 'Complete'}
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-gray-300 hover:text-gray-600"><X className="h-5 w-5" /></button>
        </div>

        {/* Wizard Main Area */}
        <div className="flex-1 overflow-y-auto min-h-0 py-2">
          {step < 4 ? (
            <div className="space-y-5 w-full">
                {step === 1 && (
                  <>
                    {/* Searchable Tenant Select */}
                    <div className="space-y-1.5 relative">
                      <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">Client Tenant</label>
                      <button 
                        type="button"
                        onClick={() => setTenantDropdownOpen(!tenantDropdownOpen)}
                        className="w-full h-10 px-3 text-left text-sm border border-[#D8E3E5] rounded-xl bg-[#F8F9FB] focus:outline-none flex items-center justify-between"
                      >
                        <span className={selectedTenant ? 'text-gray-800 font-medium' : 'text-gray-400'}>
                          {selectedTenant ? `${selectedTenant.name || selectedTenant.slug} (${selectedTenant.type})` : 'Select a client...'}
                        </span>
                        <ChevronDown className="h-4 w-4 text-gray-400" />
                      </button>
                      
                      {tenantDropdownOpen && (
                        <div className="absolute left-0 right-0 top-[68px] bg-white border border-[#D8E3E5] rounded-xl shadow-xl z-50 p-2 space-y-2 max-h-48 overflow-y-auto">
                          <div className="relative">
                            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-400" />
                            <input 
                              type="text" 
                              placeholder="Search client..." 
                              value={tenantSearch}
                              onChange={(e) => setTenantSearch(e.target.value)}
                              className="w-full h-8 pl-8 pr-3 text-xs border border-gray-150 rounded-lg focus:outline-none"
                            />
                          </div>
                          <div className="divide-y divide-gray-50">
                            {filteredTenants.length === 0 ? (
                              <p className="text-xs text-gray-400 p-2">No clients found</p>
                            ) : (
                              filteredTenants.map((t) => (
                                <button
                                  key={`${t.type}:${t.id}`}
                                  type="button"
                                  onClick={() => {
                                    setForm({ ...form, tenantKey: `${t.type}:${t.id}` });
                                    setTenantDropdownOpen(false);
                                  }}
                                  className="w-full text-left px-2 py-1.5 hover:bg-gray-50 text-xs font-semibold text-gray-700 rounded-md transition"
                                >
                                  {t.name || t.slug} <span className="text-[10px] text-gray-400 uppercase font-bold float-right">{t.type}</span>
                                </button>
                              ))
                            )}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Campaign Title */}
                    <div className="space-y-1.5">
                      <div className="flex justify-between">
                        <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">Campaign Title</label>
                      </div>
                      <input 
                        maxLength={60}
                        className="w-full h-10 px-3 text-sm border border-[#D8E3E5] rounded-xl bg-[#F8F9FB] focus:outline-none focus:ring-2 focus:ring-[#0B7F88]/10"
                        value={form.title} 
                        onChange={(e) => setForm({ ...form, title: e.target.value })} 
                        required 
                        placeholder="e.g. Summer Grievance Campaign"
                      />
                    </div>

                    {/* Description */}
                    <div className="space-y-1.5">
                      <div className="flex justify-between">
                        <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">Description</label>
                      </div>
                      <textarea 
                        maxLength={250}
                        rows={2} 
                        className="w-full p-3 text-sm border border-[#D8E3E5] rounded-xl bg-[#F8F9FB] focus:outline-none focus:ring-2 focus:ring-[#0B7F88]/10 h-auto py-2" 
                        value={form.description} 
                        onChange={(e) => setForm({ ...form, description: e.target.value })} 
                        placeholder="Brief summary of deliverables..."
                      />
                    </div>

                    {/* Media Type select cards */}
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">Media Type</label>
                      <div className="grid grid-cols-4 gap-2">
                        {MEDIA_TYPES.map((m) => {
                          const active = selectedMediaTypes.includes(m.value);
                          return (
                            <button
                              key={m.value}
                              type="button"
                              onClick={() => toggleMediaType(m.value)}
                              className={`h-9 rounded-lg text-xs font-bold transition-all border flex items-center justify-center
                                ${active 
                                  ? 'text-white border-[#D95E22] shadow-sm' 
                                  : 'text-gray-500 bg-[#FCFCFD] border-[#C9D2DC] hover:bg-[#F4F7FA]'}`}
                              style={active ? { background: ORANGE } : {}}
                            >
                              {m.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Platforms chips */}
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">Platforms</label>
                      <div className="flex flex-wrap gap-1.5">
                        {PLATFORMS_LIST.map((p) => {
                          const active = selectedPlatforms.includes(p);
                          return (
                            <button
                              key={p}
                              type="button"
                              onClick={() => {
                                setSelectedPlatforms(active 
                                  ? selectedPlatforms.filter(x => x !== p) 
                                  : [...selectedPlatforms, p]
                                );
                              }}
                              className={`px-3 py-1.5 rounded-full text-[10px] font-bold transition-all border
                                ${active 
                                  ? 'text-white border-[#D95E22] shadow-[0_2px_5px_rgba(224,95,39,0.15)]' 
                                  : 'text-gray-500 bg-[#FCFCFD] border-[#C9D2DC] hover:border-[#AEB8C4] hover:bg-[#F4F7FA]'}`}
                              style={active ? { background: ORANGE } : {}}
                            >
                              {p}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </>
                )}

                {step === 2 && (
                  <>
                    <div className="grid grid-cols-2 gap-3">
                      {/* Budget */}
                      <div className="space-y-1.5">
                        <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">Budget Max</label>
                        <div className="relative">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm font-semibold">₹</span>
                          <input 
                            type="number" 
                            min={0} 
                            placeholder="0"
                            className="w-full h-10 pl-7 pr-3 text-sm border border-[#D8E3E5] rounded-xl bg-[#F8F9FB] focus:outline-none"
                            value={form.budgetMax} 
                            onChange={(e) => setForm({ ...form, budgetMax: e.target.value })} 
                          />
                        </div>
                      </div>

                      {/* Target Reach */}
                      <div className="space-y-1.5">
                        <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">Target Reach</label>
                        <input 
                          type="number" 
                          min={0} 
                          placeholder="e.g. 50000"
                          className="w-full h-10 px-3 text-sm border border-[#D8E3E5] rounded-xl bg-[#F8F9FB] focus:outline-none" 
                          value={form.targetReach} 
                          onChange={(e) => setForm({ ...form, targetReach: e.target.value })} 
                        />
                      </div>
                    </div>

                    {/* Duration chips */}
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">Duration</label>
                      <div className="grid grid-cols-4 gap-2">
                        {['7', '15', '30', 'custom'].map((d) => {
                          const active = durationMode === d;
                          return (
                            <button
                              key={d}
                              type="button"
                              onClick={() => setDurationMode(d)}
                              className={`h-9 rounded-lg text-xs font-bold transition-all border flex items-center justify-center
                                ${active 
                                  ? 'text-white border-[#D95E22] shadow-sm' 
                                  : 'text-gray-500 bg-[#FCFCFD] border-[#C9D2DC] hover:bg-[#F4F7FA]'}`}
                              style={active ? { background: ORANGE } : {}}
                            >
                              {d === 'custom' ? 'Custom' : `${d} Days`}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Deadline Datepicker if Custom */}
                    {durationMode === 'custom' && (
                      <div className="space-y-1.5">
                        <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">Deadline Date</label>
                        <input 
                          type="date" 
                          className="w-full h-10 px-3 text-sm border border-[#D8E3E5] rounded-xl bg-[#F8F9FB] focus:outline-none" 
                          value={form.deadline} 
                          onChange={(e) => setForm({ ...form, deadline: e.target.value })} 
                        />
                      </div>
                    )}

                    {/* Offer Type selectable cards */}
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">Offer Type</label>
                      <div className="grid grid-cols-3 gap-2">
                        {OFFER_TYPES.map((o) => {
                          const active = form.offerType === o.value;
                          return (
                            <button
                              key={o.value}
                              type="button"
                              onClick={() => setForm({ ...form, offerType: o.value })}
                              className={`h-9 rounded-lg text-xs font-bold transition-all border flex items-center justify-center
                                ${active 
                                  ? 'text-white border-[#D95E22] shadow-sm' 
                                  : 'text-gray-500 bg-[#FCFCFD] border-[#C9D2DC] hover:bg-[#F4F7FA]'}`}
                              style={active ? { background: ORANGE } : {}}
                            >
                              {o.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Dynamic payout field for fixed price campaigns */}
                    {form.offerType === 'fixed' && (
                      <div className="space-y-1.5">
                        <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">Fixed Payout (₹)</label>
                        <input 
                          type="number" 
                          min={0} 
                          className="w-full h-10 px-3 text-sm border border-[#D8E3E5] rounded-xl bg-[#F8F9FB] focus:outline-none" 
                          value={form.fixedAmount} 
                          onChange={(e) => setForm({ ...form, fixedAmount: e.target.value })} 
                        />
                      </div>
                    )}

                    {/* Campaign Objective */}
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">Campaign Objective</label>
                      <select 
                        value={form.objective}
                        onChange={(e) => setForm({ ...form, objective: e.target.value })}
                        className="w-full h-10 px-3 text-sm border border-[#D8E3E5] rounded-xl bg-[#F8F9FB] focus:outline-none"
                      >
                        <option value="Awareness">Awareness</option>
                        <option value="Engagement">Engagement</option>
                        <option value="Conversion">Conversion</option>
                      </select>
                    </div>
                  </>
                )}

                {step === 3 && (
                  <div className="space-y-4 text-xs">
                    <div className="p-3 border border-[#D6E2E5] rounded-xl bg-gray-50/40 space-y-2">
                      <div className="flex justify-between items-center pb-1.5 border-b border-gray-100">
                        <span className="font-bold text-gray-700">Basic Details</span>
                        <button type="button" onClick={() => setStep(1)} className="text-[#E05F27] font-bold hover:underline">Edit</button>
                      </div>
                      <p><span className="text-gray-400 font-bold uppercase tracking-wider text-[9px]">Client:</span> {selectedTenant ? selectedTenant.name : '—'}</p>
                      <p><span className="text-gray-400 font-bold uppercase tracking-wider text-[9px]">Title:</span> {form.title || '—'}</p>
                      <p className="line-clamp-2"><span className="text-gray-400 font-bold uppercase tracking-wider text-[9px]">Description:</span> {form.description || '—'}</p>
                      <p><span className="text-gray-400 font-bold uppercase tracking-wider text-[9px]">Media Type:</span> <span className="capitalize">{selectedMediaTypes.join(' + ')}</span></p>
                      <p><span className="text-gray-400 font-bold uppercase tracking-wider text-[9px]">Platforms:</span> {selectedPlatforms.join(', ') || '—'}</p>
                    </div>

                    <div className="p-3 border border-[#D6E2E5] rounded-xl bg-gray-50/40 space-y-2">
                      <div className="flex justify-between items-center pb-1.5 border-b border-gray-100">
                        <span className="font-bold text-gray-700">Budget & Delivery</span>
                        <button type="button" onClick={() => setStep(2)} className="text-[#E05F27] font-bold hover:underline">Edit</button>
                      </div>
                      <p><span className="text-gray-400 font-bold uppercase tracking-wider text-[9px]">Budget Limit:</span> {form.budgetMax ? `₹${Number(form.budgetMax).toLocaleString()}` : '—'}</p>
                      <p><span className="text-gray-400 font-bold uppercase tracking-wider text-[9px]">Target Reach:</span> {form.targetReach ? Number(form.targetReach).toLocaleString() : '—'}</p>
                      <p><span className="text-gray-400 font-bold uppercase tracking-wider text-[9px]">Offer Type:</span> <span className="capitalize">{form.offerType}</span></p>
                      {form.offerType === 'fixed' && <p><span className="text-gray-400 font-bold uppercase tracking-wider text-[9px]">Payout:</span> ₹{Number(form.fixedAmount).toLocaleString()}</p>}
                      <p><span className="text-gray-400 font-bold uppercase tracking-wider text-[9px]">Deadline Date:</span> {form.deadline || '—'}</p>
                      <p><span className="text-gray-400 font-bold uppercase tracking-wider text-[9px]">Objective:</span> {form.objective}</p>
                    </div>
                  </div>
                )}
            </div>
          ) : (
            /* Complete Stage Confirmation */
            <div className="py-8 flex flex-col items-center justify-center text-center space-y-3">
              <div className="h-12 w-12 rounded-full bg-green-50 border border-green-150 flex items-center justify-center text-green-600">
                <span className="text-xl font-bold">✓</span>
              </div>
              <div>
                <h4 className="font-bold text-gray-800 text-sm">Campaign Ready</h4>
                <p className="text-xs text-gray-400 mt-1">Your draft has been formatted and is ready to deploy.</p>
              </div>
            </div>
          )}
        </div>

        {/* Footer Navigation Buttons */}
        {err && <p className="text-xs text-red-500 font-bold text-center">{err}</p>}
        
        <div className="flex gap-2 pt-3 border-t border-gray-100">
          {step < 4 ? (
            <>
              {step > 1 && (
                <button 
                  type="button" 
                  onClick={prevStep} 
                  className="flex-1 h-10 border border-[#D8E3E5] hover:bg-gray-50 rounded-xl font-bold text-xs text-gray-500 transition"
                >
                  Back
                </button>
              )}
              {step < 3 ? (
                <button 
                  type="button" 
                  onClick={nextStep} 
                  className="flex-1 h-10 rounded-xl font-bold text-xs text-white transition hover:brightness-110"
                  style={{ background: ORANGE }}
                >
                  Continue
                </button>
              ) : (
                <button 
                  type="button" 
                  onClick={submit} 
                  disabled={saving}
                  className="flex-1 h-10 rounded-xl font-bold text-xs text-white transition hover:brightness-110 disabled:opacity-60"
                  style={{ background: ORANGE }}
                >
                  {saving ? 'Creating...' : 'Create Draft Campaign'}
                </button>
              )}
            </>
          ) : (
            <>
              <button 
                type="button" 
                onClick={onDone}
                className="flex-1 h-10 border border-[#D8E3E5] hover:bg-gray-50 rounded-xl font-bold text-xs text-gray-500 transition"
              >
                Save Draft
              </button>
              <button 
                type="button" 
                onClick={onDone}
                className="flex-1 h-10 rounded-xl font-bold text-xs text-white transition hover:brightness-110"
                style={{ background: ORANGE }}
              >
                Publish Campaign
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

const BidsModal = ({ campaign, onClose, onAwarded }) => {
  const [bids, setBids] = useState([]);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    const res = await axios.get(`${ADMIN_BASE}/campaigns/${campaign._id}/bids`, auth());
    setBids(res.data.bids || []);
    setLoading(false);
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, []);

  const award = async (bidId) => {
    if (!window.confirm('Award this bid? This creates an assignment for the influencer.')) return;
    await axios.post(`${ADMIN_BASE}/bids/${bidId}/award`, {}, auth());
    await load();
    onAwarded();
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl p-6 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="font-bold text-gray-800">Bids — {campaign.title}</h3>
            <p className="text-xs text-gray-400">Amounts & declared reach are admin-only</p>
          </div>
          <button onClick={onClose} className="text-gray-300 hover:text-gray-600"><X className="h-5 w-5" /></button>
        </div>

        {loading ? <p className="text-gray-400 text-sm">Loading…</p>
          : !bids.length ? <p className="text-gray-400 text-sm">No bids yet.</p>
          : (
            <div className="space-y-2">
              {bids.map((b) => {
                const inf = b.influencerId || {};
                return (
                  <div key={b._id} className="flex items-center justify-between gap-4 p-3 rounded-xl border border-gray-100">
                    <div className="min-w-0">
                      <p className="font-semibold text-gray-800 text-sm truncate">{inf.name || inf.email}</p>
                      <p className="text-xs text-gray-400">{[inf.niche, inf.location].filter(Boolean).join(' · ')}</p>
                      <p className="text-[11px] text-gray-500 mt-1">
                        Declared: {Number(b.declaredFollowers).toLocaleString()} followers · {b.declaredLikes} likes · {b.declaredComments} comments
                      </p>
                      {b.note && <p className="text-xs text-gray-500 mt-0.5 italic">“{b.note}”</p>}
                    </div>
                    <div className="text-right flex-shrink-0">
                      <p className="font-bold text-gray-800">₹{Number(b.amount).toLocaleString()}</p>
                      {b.status === 'Awarded'
                        ? <span className="text-[10px] font-bold uppercase text-green-700">Awarded</span>
                        : b.status === 'Active'
                          ? <button onClick={() => award(b._id)} className="mt-1 flex items-center gap-1 h-8 px-3 rounded-lg text-xs font-bold text-white" style={{ background: ORANGE }}>
                              <Award className="h-3.5 w-3.5" /> Award
                            </button>
                          : <span className="text-[10px] font-bold uppercase text-gray-400">{b.status}</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
      </div>
    </div>
  );
};

const inputCls = 'w-full h-10 px-3 text-sm border border-gray-100 rounded-xl bg-gray-50/50 focus:outline-none focus:ring-2 focus:ring-[#033A66]/10';
const Field = ({ label, children }) => (
  <div className="space-y-1.5">
    <label className="text-xs font-bold text-gray-500 uppercase tracking-widest">{label}</label>
    {children}
  </div>
);

export default Campaigns;
