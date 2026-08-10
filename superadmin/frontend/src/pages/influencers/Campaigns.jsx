import React, { useEffect, useRef, useState, useMemo } from 'react';
import {
  Plus, Upload, Send, Trash2, Gavel, X, Award, FileText, ChevronDown, Search,
  Eye, ExternalLink, Mail, Phone, MapPin, Calendar, CheckCircle2, Clock,
  Heart, MessageCircle, TrendingUp, Users, Ban, LayoutGrid, Table, RotateCcw, History,
} from 'lucide-react';
import { axios, auth, ADMIN_BASE, API_URL } from './adminApi';
// The same progress rules the influencer sees in their own workspace.
import {
  assignmentProgress, statusLabel, contractAmount, formatDate,
} from '../../components/assignmentProgress';
import Pagination, { paginate } from '../../components/Pagination';
import { useRegisterRefresh } from '../../components/PageRefresh';
import { startOf, endOf, filterCampaigns } from './campaignFilters';
import CampaignHistoryModal from './CampaignHistoryModal';
import ConfirmDialog from '../../components/ConfirmDialog';
import { readProposal, proposalDetails } from '../../components/bidProposal';

const ORANGE = '#E05F27';
const NAVY = '#033A66';
const STATUS_CLS = {
  Draft: 'bg-gray-100 text-gray-500',
  Published: 'bg-blue-50 text-blue-700',
  Awarded: 'bg-green-50 text-green-700',
  Completed: 'bg-purple-50 text-purple-700',
  Cancelled: 'bg-red-50 text-red-600',
};
const TENANT_TYPES = ['political', 'state', 'police'];

// Today as YYYY-MM-DD in the operator's OWN timezone — not toISOString().slice(0,10),
// which is UTC and reads as yesterday for the first 5½ hours of every IST day.
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const PAGE_SIZE = 6;

const Campaigns = () => {
  const [campaigns, setCampaigns] = useState([]);
  const [tenants, setTenants] = useState([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [bidsFor, setBidsFor] = useState(null);
  const [detailFor, setDetailFor] = useState(null);
  const [search, setSearch] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [viewMode, setViewMode] = useState('grid'); // 'grid' | 'table'
  const [page, setPage] = useState(1);
  // Campaign-delete confirmation (see confirmRemove).
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteErr, setDeleteErr] = useState('');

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

  // Tenants come along too — the create-auction modal picks its client list from them.
  useRegisterRefresh(() => Promise.all([loadCampaigns(), loadTenants()]), []);

  const publish = async (id) => { await axios.put(`${ADMIN_BASE}/campaigns/${id}/publish`, {}, auth()); loadCampaigns(); };
  // Deleting a campaign cascades to its bids, assignments and posts. It names the
  // campaign in the dialog and surfaces a failed delete rather than throwing an
  // unhandled rejection into the console.
  const confirmRemove = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    setDeleteErr('');
    try {
      await axios.delete(`${ADMIN_BASE}/campaigns/${deleteTarget._id}`, auth());
      setDeleteTarget(null);
      loadCampaigns();
    } catch (err) {
      setDeleteErr(err.response?.data?.message || 'Could not delete this campaign.');
    } finally {
      setDeleteBusy(false);
    }
  };

  // Any change to what's being filtered invalidates the current page number.
  useEffect(() => { setPage(1); }, [search, dateFrom, dateTo]);

  const filtered = filterCampaigns(campaigns, { search, dateFrom, dateTo });

  const { pageCount, currentPage, from, to, slice: pageList } = paginate(filtered, page, PAGE_SIZE);
  const filtersOn = !!(search || dateFrom || dateTo);
  const clearFilters = () => { setSearch(''); setDateFrom(''); setDateTo(''); };

  return (
    <div className="p-6 space-y-5">
      {/* Search · date range · view */}
      <div className="bg-white border border-gray-100 rounded-xl p-4 flex flex-col xl:flex-row gap-3 xl:items-center justify-between">
        <div className="relative w-full xl:max-w-xs">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
          <input
            type="text"
            placeholder="Search by campaign or client…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full h-11 pl-10 pr-4 text-sm border border-gray-200 rounded-xl bg-gray-50/30 focus:outline-none focus:border-gray-300 transition-all placeholder:text-gray-400"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2">
            <Calendar className="h-4 w-4 text-gray-400 flex-shrink-0" />
            <input type="date" value={dateFrom} max={dateTo || undefined} onChange={(e) => setDateFrom(e.target.value)}
              title="Running on or after"
              className="h-11 px-3 text-sm border border-gray-200 rounded-xl bg-gray-50/30 focus:outline-none text-gray-700" />
            <span className="text-xs text-gray-400 font-bold">to</span>
            <input type="date" value={dateTo} min={dateFrom || undefined} onChange={(e) => setDateTo(e.target.value)}
              title="Running on or before"
              className="h-11 px-3 text-sm border border-gray-200 rounded-xl bg-gray-50/30 focus:outline-none text-gray-700" />
          </div>

          {filtersOn && (
            <button onClick={clearFilters} title="Clear search and dates"
              className="h-11 px-3 rounded-xl border border-gray-200 text-gray-500 hover:bg-gray-50 text-xs font-bold flex items-center gap-1.5">
              <RotateCcw className="h-3.5 w-3.5" /> Clear
            </button>
          )}

          {/* Grid / table */}
          <div className="flex items-center border border-gray-200 rounded-xl overflow-hidden h-11">
            {[['grid', LayoutGrid, 'Grid'], ['table', Table, 'Table']].map(([mode, Icon, label]) => (
              <button key={mode} onClick={() => setViewMode(mode)} title={`${label} view`}
                className={`h-full px-3 text-xs font-bold flex items-center gap-1.5 transition ${
                  viewMode === mode ? 'text-white' : 'text-gray-500 hover:bg-gray-50'}`}
                style={viewMode === mode ? { background: NAVY } : {}}>
                <Icon className="h-4 w-4" /> {label}
              </button>
            ))}
          </div>

          <button onClick={() => setCreating(true)}
            className="h-11 px-5 rounded-xl font-bold text-xs text-white flex items-center gap-2" style={{ background: ORANGE }}>
            <Plus className="h-4 w-4" /> New auction
          </button>
        </div>
      </div>

      {loading ? <div className="text-gray-400 text-sm">Loading…</div>
        : !campaigns.length ? <div className="text-gray-400 text-sm">No campaigns yet. Create an auction for a client.</div>
        : !filtered.length ? (
          <div className="flex flex-col items-center justify-center py-16 text-gray-400 bg-white border border-gray-100 rounded-xl">
            <Search className="h-10 w-10 mb-2 text-gray-300" />
            <h3 className="font-bold text-gray-700 text-base">No campaigns match</h3>
            <p className="text-xs text-gray-500 mt-1 mb-4">Try a different name or widen the date range.</p>
            <button onClick={clearFilters} className="h-9 px-4 rounded-lg font-bold text-xs text-white" style={{ background: ORANGE }}>
              Clear filters
            </button>
          </div>
        ) : viewMode === 'table' ? (
          <CampaignTable rows={pageList} onPublish={publish} onDelete={(target) => { setDeleteErr(''); setDeleteTarget(target); }}
            onUploaded={loadCampaigns} onViewBids={setBidsFor} onViewDetail={setDetailFor} />
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {pageList.map((c) => (
              <CampaignCard key={c._id} c={c} onPublish={publish} onDelete={(target) => { setDeleteErr(''); setDeleteTarget(target); }}
                onUploaded={loadCampaigns} onViewBids={() => setBidsFor(c)}
                onViewDetail={() => setDetailFor(c)} />
            ))}
          </div>
        )}

      {!loading && filtered.length > 0 && (
        <Pagination page={currentPage} pageCount={pageCount} total={filtered.length}
          from={from} to={to} onChange={setPage} unit="campaign" />
      )}

      {creating && (
        <CreateModal tenants={tenants} onClose={() => setCreating(false)}
          onDone={() => { setCreating(false); loadCampaigns(); }} />
      )}
      {bidsFor && (
        <BidsModal campaign={bidsFor} onClose={() => setBidsFor(null)}
          onAwarded={() => { loadCampaigns(); }} />
      )}
      {detailFor && (
        <DetailModal campaignId={detailFor._id} fallbackTitle={detailFor.title}
          onClose={() => setDetailFor(null)}
          onViewBids={() => { setBidsFor(detailFor); setDetailFor(null); }} />
      )}

      <ConfirmDialog
        open={!!deleteTarget}
        tone="danger"
        icon={Trash2}
        title="Delete this campaign?"
        description={deleteTarget && (
          <span className="block space-y-2">
            <span className="block">
              <b className="text-gray-700">“{deleteTarget.title}”</b> and all of its bids, assignments and posts will
              be permanently removed. This cannot be undone.
            </span>
            {deleteErr && <span className="block font-semibold text-red-600">{deleteErr}</span>}
          </span>
        )}
        confirmLabel="Delete campaign"
        busy={deleteBusy}
        onCancel={() => { setDeleteTarget(null); setDeleteErr(''); }}
        onConfirm={confirmRemove}
      />
    </div>
  );
};

// Campaign content upload. Shared by the card and the table row so both views can
// do the same things to a campaign.
const ContentUpload = ({ campaignId, onUploaded, compact }) => {
  const fileRef = useRef();
  const [uploading, setUploading] = useState(false);

  const upload = async (e) => {
    const files = e.target.files;
    if (!files?.length) return;
    setUploading(true);
    try {
      const fd = new FormData();
      Array.from(files).forEach((f) => fd.append('files', f));
      await axios.post(`${ADMIN_BASE}/campaigns/${campaignId}/assets`, fd, {
        headers: { ...auth().headers, 'Content-Type': 'multipart/form-data' },
      });
      onUploaded();
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = ''; // let the same file be picked again
    }
  };

  return (
    <>
      <input ref={fileRef} type="file" accept="image/*,video/*" multiple className="hidden" onChange={upload} />
      <button onClick={() => fileRef.current?.click()} disabled={uploading} title="Upload campaign content"
        className={`flex items-center gap-1 rounded-lg font-bold text-gray-600 border border-gray-200 hover:bg-gray-50 disabled:opacity-50 ${
          compact ? 'h-8 px-2 text-[11px]' : 'h-9 px-3 text-xs'}`}>
        <Upload className={compact ? 'h-3.5 w-3.5' : 'h-4 w-4'} /> {uploading ? 'Uploading…' : 'Content'}
      </button>
    </>
  );
};

const CampaignCard = ({ c, onPublish, onDelete, onUploaded, onViewBids, onViewDetail }) => {
  const [assetTarget, setAssetTarget] = useState(null);
  const [assetBusy, setAssetBusy] = useState(false);
  const [assetErr, setAssetErr] = useState('');

  const removeAsset = async () => {
    if (!assetTarget) return;
    setAssetBusy(true);
    setAssetErr('');
    try {
      // axios DELETE with a body needs the `data` option.
      await axios.delete(`${ADMIN_BASE}/campaigns/${c._id}/assets`, { ...auth(), data: { url: assetTarget } });
      setAssetTarget(null);
      onUploaded();
    } catch (err) {
      setAssetErr(err.response?.data?.message || 'Could not remove this content.');
    } finally {
      setAssetBusy(false);
    }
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
              <button onClick={() => { setAssetErr(''); setAssetTarget(a.url); }} title="Remove content"
                className="ml-0.5 text-blue-400 hover:text-red-500"><X className="h-3.5 w-3.5" /></button>
            </span>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-3 text-xs text-gray-400">
        <span className="flex items-center gap-1">
          <Calendar className="h-3 w-3" /> {formatDate(startOf(c))} → {formatDate(endOf(c))}
        </span>
        <span>{c.bidCount} bids · {c.assignmentCount} awarded</span>
      </div>

      <div className="flex flex-wrap gap-2 mt-4 pt-4 border-t border-gray-50">
        {/* Filled navy rather than orange so a Draft's Publish button stays the one
            obvious primary action on the card. */}
        <button onClick={onViewDetail}
          className="flex items-center gap-1 h-9 px-3 rounded-lg text-xs font-bold text-white" style={{ background: NAVY }}>
          <Eye className="h-4 w-4" /> View details
        </button>
        <ContentUpload campaignId={c._id} onUploaded={onUploaded} />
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
        <button onClick={() => onDelete(c)}
          className="flex items-center gap-1 h-9 px-3 rounded-lg text-xs font-bold text-red-600 border border-red-200 hover:bg-red-50">
          <Trash2 className="h-4 w-4" /> Delete
        </button>
      </div>

      <ConfirmDialog
        open={!!assetTarget}
        tone="danger"
        icon={Trash2}
        title="Remove this content?"
        description={(
          <span className="block space-y-2">
            <span className="block">
              It will no longer be part of <b className="text-gray-700">“{c.title}”</b>. Creators who have already
              opened the brief will stop seeing it.
            </span>
            {assetErr && <span className="block font-semibold text-red-600">{assetErr}</span>}
          </span>
        )}
        confirmLabel="Remove content"
        busy={assetBusy}
        onCancel={() => { setAssetTarget(null); setAssetErr(''); }}
        onConfirm={removeAsset}
      />
    </div>
  );
};

// Table view — the same campaigns as the grid, with the dates and counts lined up
// so a run of campaigns can be compared at a glance.
const CampaignTable = ({ rows, onPublish, onDelete, onUploaded, onViewBids, onViewDetail }) => (
  <div className="bg-white border border-gray-100 rounded-xl overflow-x-auto">
    <table className="w-full min-w-[1000px] text-left">
      <thead>
        <tr className="border-b border-gray-100 text-[10px] font-bold text-gray-400 uppercase tracking-widest">
          <th className="px-4 py-3">Campaign</th>
          <th className="px-4 py-3">Status</th>
          <th className="px-4 py-3">Start</th>
          <th className="px-4 py-3">End</th>
          <th className="px-4 py-3">Platforms</th>
          <th className="px-4 py-3 text-right">Budget</th>
          <th className="px-4 py-3 text-center">Bids</th>
          <th className="px-4 py-3 text-center">Awarded</th>
          <th className="px-4 py-3 text-right">Actions</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-gray-50">
        {rows.map((c) => (
          <tr key={c._id} className="hover:bg-gray-50/50 transition">
            <td className="px-4 py-3 max-w-[260px]">
              <p className="font-bold text-gray-800 text-sm truncate" title={c.title}>{c.title}</p>
              <p className="text-[11px] text-gray-400 truncate">
                {c.tenantName || c.tenantId} · <span className="capitalize">{c.tenantType}</span> · {c.mediaType}
              </p>
            </td>
            <td className="px-4 py-3">
              <span className={`text-[10px] font-bold uppercase px-2 py-1 rounded-full ${STATUS_CLS[c.status]}`}>{c.status}</span>
            </td>
            <td className="px-4 py-3 text-xs text-gray-600 whitespace-nowrap">{formatDate(startOf(c))}</td>
            <td className="px-4 py-3 text-xs text-gray-600 whitespace-nowrap">{formatDate(endOf(c))}</td>
            <td className="px-4 py-3">
              <div className="flex flex-wrap gap-1 max-w-[150px]">
                {(c.platforms || []).slice(0, 3).map((p) => (
                  <span key={p} className="text-[9px] font-semibold uppercase px-1.5 py-0.5 rounded bg-gray-100 text-gray-600">{p}</span>
                ))}
                {(c.platforms || []).length > 3 && (
                  <span className="text-[9px] font-bold text-gray-400">+{c.platforms.length - 3}</span>
                )}
              </div>
            </td>
            <td className="px-4 py-3 text-xs font-semibold text-gray-700 text-right whitespace-nowrap">
              {c.offerType === 'fixed'
                ? `₹${Number(c.fixedAmount || 0).toLocaleString('en-IN')}`
                : c.budgetMax ? `₹${Number(c.budgetMax).toLocaleString('en-IN')}` : '—'}
            </td>
            <td className="px-4 py-3 text-xs font-bold text-gray-700 text-center">{c.bidCount}</td>
            <td className="px-4 py-3 text-xs font-bold text-gray-700 text-center">{c.assignmentCount}</td>
            <td className="px-4 py-3">
              <div className="flex items-center justify-end gap-1.5 flex-wrap">
                <button onClick={() => onViewDetail(c)} title="View details"
                  className="flex items-center gap-1 h-8 px-2 rounded-lg text-[11px] font-bold text-white" style={{ background: NAVY }}>
                  <Eye className="h-3.5 w-3.5" /> Details
                </button>
                <ContentUpload campaignId={c._id} onUploaded={onUploaded} compact />
                {c.status === 'Draft' && (
                  <button onClick={() => onPublish(c._id)} title="Publish"
                    className="flex items-center gap-1 h-8 px-2 rounded-lg text-[11px] font-bold text-white" style={{ background: ORANGE }}>
                    <Send className="h-3.5 w-3.5" /> Publish
                  </button>
                )}
                <button onClick={() => onViewBids(c)} title="View bids"
                  className="flex items-center gap-1 h-8 px-2 rounded-lg text-[11px] font-bold text-blue-700 border border-blue-200 hover:bg-blue-50">
                  <Gavel className="h-3.5 w-3.5" /> {c.bidCount}
                </button>
                <button onClick={() => onDelete(c)} title="Delete campaign"
                  className="flex items-center h-8 px-2 rounded-lg text-[11px] font-bold text-red-600 border border-red-200 hover:bg-red-50">
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

const CreateModal = ({ tenants, onClose, onDone }) => {
  const [step, setStep] = useState(1);
  const [form, setForm] = useState({
    tenantKey: '', title: '', description: '', mediaType: 'image',
    platforms: '', budgetMax: '', deadline: '',
    offerType: 'auction', fixedAmount: '', targetReach: '', deliverablesCount: '',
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
    if (!selectedPlatforms.length) { setErr('Please select at least one platform.'); setStep(1); return; }
    setSaving(true); setErr('');
    try {
      await axios.post(`${ADMIN_BASE}/campaigns`, {
        tenantId: selectedTenant.id, tenantType: selectedTenant.type, tenantName: selectedTenant.name || selectedTenant.slug,
        title: form.title, description: form.description, mediaType: mapToBackendMediaType(selectedMediaTypes),
        platforms: selectedPlatforms,
        budgetMax: form.budgetMax || 0, deadline: form.deadline || undefined,
        deliverablesCount: form.deliverablesCount || 0,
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
      // Platforms live on this step, and everything downstream needs them: deliverables
      // default to one post per platform, and the creator has to be told where to post.
      if (!selectedPlatforms.length) { setErr('Please select at least one platform.'); return; }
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

  const PLATFORMS_LIST = ['Instagram', 'YouTube', 'Facebook', 'X (Twitter)'];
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

                      {/* Deliverables — how many posts the creator owes. Left blank,
                          it falls back to one post per selected platform. */}
                      <div className="space-y-1.5">
                        <label className="text-[10px] font-bold text-gray-500 uppercase tracking-widest">Deliverables</label>
                        <input
                          type="number"
                          min={0}
                          placeholder={`Auto — ${selectedPlatforms.length || 1} post${selectedPlatforms.length === 1 ? '' : 's'}`}
                          className="w-full h-10 px-3 text-sm border border-[#D8E3E5] rounded-xl bg-[#F8F9FB] focus:outline-none"
                          value={form.deliverablesCount}
                          onChange={(e) => setForm({ ...form, deliverablesCount: e.target.value })}
                        />
                        <p className="text-[9px] text-gray-400 font-medium">Posts required before the creator can mark it delivered.</p>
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
                        {/* A past deadline makes the auction expired the moment it is
                            published: isBiddingClosed() rejects every bid and the closure
                            sweep cancels it on the next tick. The 7/15/30-day presets can
                            only produce future dates, so only the custom picker needs the
                            floor. */}
                        <input
                          type="date"
                          min={todayStr()}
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
                      <p><span className="text-gray-400 font-bold uppercase tracking-wider text-[9px]">Deliverables:</span> {Number(form.deliverablesCount) > 0
                        ? `${Number(form.deliverablesCount)} post${Number(form.deliverablesCount) === 1 ? '' : 's'}`
                        : `${selectedPlatforms.length || 1} post${selectedPlatforms.length === 1 ? '' : 's'} (one per platform)`}</p>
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
  const [historyFor, setHistoryFor] = useState(null);
  // Award confirmation (see award).
  const [awardTarget, setAwardTarget] = useState(null);
  const [awardBusy, setAwardBusy] = useState(false);
  const [awardErr, setAwardErr] = useState('');

  const load = async () => {
    setLoading(true);
    const res = await axios.get(`${ADMIN_BASE}/campaigns/${campaign._id}/bids`, auth());
    setBids(res.data.bids || []);
    setLoading(false);
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, []);

  // Awarding closes the auction and creates the assignment — the single least
  // reversible action on this page — so the dialog restates who is being awarded and
  // for how much, and a rejected award is reported rather than swallowed.
  const award = async () => {
    if (!awardTarget) return;
    setAwardBusy(true);
    setAwardErr('');
    try {
      await axios.post(`${ADMIN_BASE}/bids/${awardTarget._id}/award`, {}, auth());
      setAwardTarget(null);
      await load();
      onAwarded();
    } catch (err) {
      setAwardErr(err.response?.data?.message || 'Could not award this bid.');
    } finally {
      setAwardBusy(false);
    }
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
                      {/* The proposal read out as its parts. It used to render as one
                          italic blob, which for a packed note meant every label and
                          value collapsed onto a single unreadable line. */}
                      {readProposal(b).pitch && (
                        <p className="text-xs text-gray-500 mt-1 italic whitespace-pre-line">“{readProposal(b).pitch}”</p>
                      )}
                      {proposalDetails(b).map(([label, value]) => (
                        <p key={label} className="text-[11px] text-gray-500 mt-0.5 break-words">
                          <span className="font-semibold text-gray-400">{label}:</span> {value}
                        </p>
                      ))}
                    </div>
                    <div className="text-right flex-shrink-0">
                      <p className="font-bold text-gray-800">₹{Number(b.amount).toLocaleString()}</p>
                      {b.status === 'Awarded'
                        ? (
                          <div className="flex flex-col items-end gap-1">
                            <span className="text-[10px] font-bold uppercase text-green-700">Awarded</span>
                            {/* Straight to how this creator's campaigns have gone,
                                including the one just awarded here. */}
                            {inf._id && (
                              <button onClick={() => setHistoryFor(inf)} title="Campaign history and progress"
                                className="flex items-center gap-1 h-8 px-3 rounded-lg text-xs font-bold text-white shadow-sm hover:brightness-110 transition"
                                style={{ background: NAVY }}>
                                <History className="h-3.5 w-3.5" /> History
                              </button>
                            )}
                          </div>
                        )
                        : b.status === 'Active'
                          ? <button onClick={() => { setAwardErr(''); setAwardTarget(b); }} className="mt-1 flex items-center gap-1 h-8 px-3 rounded-lg text-xs font-bold text-white" style={{ background: ORANGE }}>
                              <Award className="h-3.5 w-3.5" /> Award
                            </button>
                          : <span className="text-[10px] font-bold uppercase text-gray-400">{b.status}</span>}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

        {/* Nested inside the bids panel so dismissing the history leaves the bids
            open behind it. */}
        {historyFor && (
          <CampaignHistoryModal influencer={historyFor} onClose={() => setHistoryFor(null)} />
        )}

        {/* Also inside the panel: the panel stops click propagation, so dismissing this
            dialog by its backdrop cannot reach the bids modal's own onClose. */}
        <ConfirmDialog
          open={!!awardTarget}
          icon={Award}
          title="Award this bid?"
          description={awardTarget && (
            <span className="block space-y-2">
              <span className="block">
                <b className="text-gray-700">{awardTarget.influencerId?.name || awardTarget.influencerId?.email || 'This creator'}</b> wins{' '}
                <b className="text-gray-700">“{campaign.title}”</b> at{' '}
                <b className="text-gray-700">₹{Number(awardTarget.amount || 0).toLocaleString()}</b>. An assignment is
                created for them and the other bids are marked not selected.
              </span>
              {awardErr && <span className="block font-semibold text-red-600">{awardErr}</span>}
            </span>
          )}
          confirmLabel="Award bid"
          busy={awardBusy}
          onCancel={() => { setAwardTarget(null); setAwardErr(''); }}
          onConfirm={award}
        />
      </div>
    </div>
  );
};

/**
 * Full campaign read-out: the brief as published, what was delivered against it,
 * and — for every awarded creator — their contact details, the deal they won and
 * the same delivery progress bar the creator sees in their own workspace.
 */
const DetailModal = ({ campaignId, fallbackTitle, onClose, onViewBids }) => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');

  useEffect(() => {
    (async () => {
      setLoading(true); setErr('');
      try {
        const res = await axios.get(`${ADMIN_BASE}/campaigns/${campaignId}`, auth());
        setData(res.data);
      } catch (e) {
        setErr(e.response?.data?.message || 'Unable to load this campaign.');
      } finally { setLoading(false); }
    })();
  }, [campaignId]);

  const c = data?.campaign;
  const posts = data?.posts || [];
  const delivered = data?.delivered || { posts: 0, reach: 0, likes: 0, comments: 0 };
  const bids = data?.bids || [];
  // The shared progress helpers read the campaign off the assignment, which is how
  // the portal hands it to them — attach it so both sides compute the same value.
  const assignments = (data?.assignments || []).map((a) => ({ ...a, campaign: c }));
  const postsFor = (assignmentId) => posts.filter((p) => String(p.assignmentId) === String(assignmentId));

  const targetPct = c?.targetReach > 0
    ? Math.min(100, Math.round((delivered.reach / c.targetReach) * 100))
    : null;

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()}
        className="bg-white rounded-2xl shadow-2xl w-full max-w-4xl max-h-[92vh] flex flex-col">

        {/* Header */}
        <div className="flex items-start justify-between gap-4 p-6 pb-4 border-b border-gray-100">
          <div className="min-w-0">
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">
              Campaign · CMP-{String(campaignId).slice(-5).toUpperCase()}
            </p>
            <h3 className="font-bold text-gray-800 text-lg mt-1 truncate">{c?.title || fallbackTitle}</h3>
            {c && (
              <p className="text-xs text-gray-400 mt-0.5">
                {c.tenantName || c.tenantId} · <span className="capitalize">{c.tenantType}</span> · {c.mediaType}
                {' · '}{c.offerType === 'fixed' ? `Fixed ₹${Number(c.fixedAmount || 0).toLocaleString('en-IN')}` : 'Auction'}
              </p>
            )}
          </div>
          <div className="flex items-center gap-3 flex-shrink-0">
            {c && <span className={`text-[10px] font-bold uppercase px-2 py-1 rounded-full ${STATUS_CLS[c.status]}`}>{c.status}</span>}
            <button onClick={onClose} className="text-gray-300 hover:text-gray-600"><X className="h-5 w-5" /></button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {loading ? <p className="text-sm text-gray-400">Loading…</p>
            : err ? <p className="text-sm text-red-500 font-semibold">{err}</p>
            : (
              <>
                {/* Why it closed, when it was closed automatically */}
                {c.closureReason && (
                  <div className="flex items-start gap-2 p-3 rounded-xl bg-amber-50 border border-amber-100">
                    <Ban className="h-4 w-4 text-amber-600 flex-shrink-0 mt-0.5" />
                    <p className="text-xs text-amber-800">
                      <span className="font-bold">{c.autoClosed ? 'Closed automatically' : 'Closed'}</span>
                      {c.closedAt ? ` on ${formatDate(c.closedAt)}` : ''} — {c.closureReason}
                    </p>
                  </div>
                )}

                {/* Brief */}
                <Section title="Brief">
                  <p className="text-sm text-gray-600 leading-relaxed whitespace-pre-line">
                    {c.description || 'No brief was provided for this campaign.'}
                  </p>
                  {!!(c.platforms || []).length && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {c.platforms.map((p) => (
                        <span key={p} className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">{p}</span>
                      ))}
                    </div>
                  )}
                </Section>

                {/* Terms */}
                <Section title="Terms">
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    <Meta label="Budget max" value={c.budgetMax ? `₹${Number(c.budgetMax).toLocaleString('en-IN')}` : '—'} />
                    <Meta label="Offer type" value={c.offerType === 'fixed'
                      ? `Fixed ₹${Number(c.fixedAmount || 0).toLocaleString('en-IN')}` : 'Auction'} />
                    <Meta label="Target reach" value={c.targetReach ? Number(c.targetReach).toLocaleString('en-IN') : '—'} />
                    <Meta label="Deliverables" value={c.deliverablesCount > 0
                      ? `${c.deliverablesCount} post${c.deliverablesCount === 1 ? '' : 's'}`
                      : `${Math.max(1, (c.platforms || []).length)} (one per platform)`} />
                    <Meta label="Deadline" value={formatDate(c.deadline)} icon={Calendar} />
                    <Meta label="Bidding opens" value={formatDate(c.biddingStart)} />
                    <Meta label="Bidding closes" value={formatDate(c.biddingEnd)} />
                    <Meta label="Created" value={formatDate(c.createdAt)} />
                    <Meta label="Bids received" value={`${bids.length}`} icon={Gavel} />
                  </div>
                </Section>

                {/* Campaign content the creators were given */}
                {!!(c.assets || []).length && (
                  <Section title="Campaign content">
                    <div className="flex flex-wrap gap-2">
                      {c.assets.map((a, i) => (
                        <a key={i} href={`${API_URL}${a.url}`} target="_blank" rel="noreferrer"
                          className="text-xs font-medium px-2 py-1 rounded bg-blue-50 text-blue-700 flex items-center gap-1 hover:underline">
                          <FileText className="h-3 w-3" /> {a.originalName || a.type}
                        </a>
                      ))}
                    </div>
                  </Section>
                )}

                {/* What actually landed */}
                <Section title="Delivered so far">
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    <Stat label="Posts" value={delivered.posts.toLocaleString('en-IN')} icon={FileText} color="#64748B" />
                    <Stat label="Reach" value={delivered.reach.toLocaleString('en-IN')} icon={TrendingUp} color="#0EA5E9" />
                    <Stat label="Likes" value={delivered.likes.toLocaleString('en-IN')} icon={Heart} color="#EC4899" />
                    <Stat label="Comments" value={delivered.comments.toLocaleString('en-IN')} icon={MessageCircle} color="#8B5CF6" />
                  </div>
                  {targetPct !== null && (
                    <div className="space-y-1.5 pt-1">
                      <div className="flex items-center justify-between">
                        <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">Against target reach</p>
                        <span className="text-[11px] font-bold tabular-nums" style={{ color: targetPct >= 100 ? '#22C55E' : ORANGE }}>
                          {targetPct}%
                        </span>
                      </div>
                      <div className="h-2 w-full bg-gray-100 rounded-full overflow-hidden">
                        <div className="h-full rounded-full transition-all duration-500"
                          style={{ width: `${targetPct}%`, background: targetPct >= 100 ? '#22C55E' : ORANGE }} />
                      </div>
                      <p className="text-[10px] text-gray-400 font-medium">
                        {delivered.reach.toLocaleString('en-IN')} of {Number(c.targetReach).toLocaleString('en-IN')} reach
                      </p>
                    </div>
                  )}
                </Section>

                {/* Awarded creators */}
                <Section title={`Awarded creator${assignments.length === 1 ? '' : 's'} (${assignments.length})`}>
                  {!assignments.length ? (
                    <div className="text-sm text-gray-400">
                      Nobody has been awarded yet.{' '}
                      {bids.length > 0 && (
                        <button onClick={onViewBids} className="font-bold text-blue-700 hover:underline">
                          Review the {bids.length} bid{bids.length === 1 ? '' : 's'} →
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {assignments.map((a) => (
                        <AwardedCreator key={a._id} a={a} posts={postsFor(a._id)} />
                      ))}
                    </div>
                  )}
                </Section>

                {/* Every bid, for context on the award decision */}
                {!!bids.length && (
                  <Section title={`Bids (${bids.length})`}>
                    <div className="divide-y divide-gray-50 border border-gray-100 rounded-xl">
                      {bids.map((b) => {
                        const i = b.influencerId || {};
                        return (
                          <div key={b._id} className="flex items-center justify-between gap-4 px-3 py-2">
                            <div className="min-w-0">
                              <p className="text-sm font-semibold text-gray-800 truncate">{i.name || i.email || 'Unknown creator'}</p>
                              <p className="text-[11px] text-gray-400">
                                {[i.niche, i.location].filter(Boolean).join(' · ') || '—'}
                                {' · '}{Number(b.declaredFollowers || 0).toLocaleString('en-IN')} followers
                              </p>
                            </div>
                            <div className="text-right flex-shrink-0">
                              <p className="text-sm font-bold text-gray-800">₹{Number(b.amount || 0).toLocaleString('en-IN')}</p>
                              <span className={`text-[10px] font-bold uppercase ${
                                b.status === 'Awarded' ? 'text-green-700' : b.status === 'Lost' ? 'text-gray-400' : 'text-blue-700'}`}>
                                {b.status}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </Section>
                )}
              </>
            )}
        </div>
      </div>
    </div>
  );
};

// One awarded creator: who they are, what they were paid, and how far the work has got.
const AwardedCreator = ({ a, posts }) => {
  const inf = a.influencer || {};
  const label = statusLabel(a.status);
  const { expected, pct, stage, barColor } = assignmentProgress(a, posts.length);
  const totals = posts.reduce(
    (t, p) => ({ reach: t.reach + (p.reach || 0), likes: t.likes + (p.likes || 0), comments: t.comments + (p.comments || 0) }),
    { reach: 0, likes: 0, comments: 0 }
  );

  return (
    <div className="rounded-xl border border-gray-100 overflow-hidden">
      <div className="p-4 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="font-bold text-gray-800 truncate">{inf.name || inf.email || 'Unknown creator'}</p>
            <div className="flex flex-wrap gap-x-3 gap-y-0.5 mt-1 text-[11px] text-gray-500">
              {inf.email && <span className="flex items-center gap-1"><Mail className="h-3 w-3 text-gray-400" />{inf.email}</span>}
              {inf.phone && <span className="flex items-center gap-1"><Phone className="h-3 w-3 text-gray-400" />{inf.phone}</span>}
              {inf.location && <span className="flex items-center gap-1"><MapPin className="h-3 w-3 text-gray-400" />{inf.location}</span>}
              {inf.niche && <span className="flex items-center gap-1"><Users className="h-3 w-3 text-gray-400" />{inf.niche}</span>}
            </div>
          </div>
          <div className="text-right flex-shrink-0">
            <p className="font-bold text-gray-800">₹{contractAmount(a).toLocaleString('en-IN')}</p>
            <span className={`text-[10px] font-bold uppercase ${a.paymentStatus === 'paid' ? 'text-green-700' : 'text-amber-600'}`}>
              {a.paymentStatus === 'paid' ? 'Paid' : 'Payout pending'}
            </span>
          </div>
        </div>

        {/* The creator's own social handles, with the follower counts they declared */}
        {!!(inf.socialHandles || []).length && (
          <div className="flex flex-wrap gap-1.5">
            {inf.socialHandles.map((h, i) => (
              <a key={i} href={h.url || undefined} target="_blank" rel="noreferrer"
                className={`text-[10px] font-semibold px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 flex items-center gap-1 ${h.url ? 'hover:bg-gray-200' : 'pointer-events-none'}`}>
                <span className="uppercase">{h.platform || 'handle'}</span>
                {h.followerCount > 0 && <span className="text-gray-400">{Number(h.followerCount).toLocaleString('en-IN')}</span>}
              </a>
            ))}
          </div>
        )}

        {/* Delivery progress — identical rule set to the creator's workspace */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest flex items-center gap-1">
              <CheckCircle2 className="h-3 w-3" /> {stage}
            </p>
            <span className="text-[11px] font-bold tabular-nums" style={{ color: barColor }}>{pct}%</span>
          </div>
          <div className="h-2 w-full bg-gray-100 rounded-full overflow-hidden">
            <div className="h-full rounded-full transition-all duration-500" style={{ width: `${pct}%`, background: barColor }} />
          </div>
          <div className="flex items-center justify-between text-[10px] text-gray-400 font-medium">
            <span>{posts.length} of {expected} deliverable{expected !== 1 ? 's' : ''} submitted</span>
            <span className="flex items-center gap-1">
              <Clock className="h-3 w-3" />
              {label === 'Completed' && a.completedAt ? `Delivered ${formatDate(a.completedAt)}` : `Awarded ${formatDate(a.createdAt)}`}
            </span>
          </div>
        </div>

        {a.notes && <p className="text-xs text-gray-500 italic">“{a.notes}”</p>}
      </div>

      {/* Posts logged against this assignment */}
      {posts.length > 0 && (
        <div className="border-t border-gray-100 bg-gray-50/50">
          <div className="px-4 py-2 flex items-center justify-between">
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">Submitted links</p>
            <p className="text-[10px] font-semibold text-gray-500">
              {totals.reach.toLocaleString('en-IN')} reach · {totals.likes.toLocaleString('en-IN')} likes · {totals.comments.toLocaleString('en-IN')} comments
            </p>
          </div>
          <div className="divide-y divide-gray-100">
            {posts.map((p) => (
              <div key={p._id} className="px-4 py-2 flex items-center justify-between gap-3">
                <div className="min-w-0 flex items-center gap-2">
                  {/* Proof screenshot the OCR read from (click to open full size). */}
                  {p.screenshotUrl && (
                    <a href={`${API_URL}${p.screenshotUrl}`} target="_blank" rel="noreferrer" title="View proof screenshot" className="flex-shrink-0">
                      <img src={`${API_URL}${p.screenshotUrl}`} alt="proof" className="w-9 h-9 rounded-md border border-gray-200 object-cover" />
                    </a>
                  )}
                  <div className="min-w-0">
                    <p className="text-[11px] font-bold uppercase text-gray-500 flex items-center gap-1.5">
                      {p.platform || 'post'}
                      {p.metricsSource && p.metricsSource !== 'manual' && (
                        <span title={p.metricsSource === 'ocr' ? 'Numbers auto-read from screenshot (PaddleOCR)' : 'Screenshot-assisted, then edited'}
                          className="inline-flex items-center gap-0.5 text-[8px] font-bold px-1 py-0.5 rounded bg-emerald-50 text-emerald-600 border border-emerald-100">
                          <Eye className="h-2.5 w-2.5" /> {p.metricsSource === 'ocr' ? 'OCR' : 'OCR·edited'}
                        </span>
                      )}
                    </p>
                    {p.postUrl ? (
                      <a href={p.postUrl} target="_blank" rel="noreferrer"
                        className="text-xs text-blue-700 hover:underline flex items-center gap-1 truncate">
                        <ExternalLink className="h-3 w-3 flex-shrink-0" /> <span className="truncate">{p.postUrl}</span>
                      </a>
                    ) : <p className="text-xs text-gray-400">No link provided</p>}
                  </div>
                </div>
                <p className="text-[11px] text-gray-500 flex-shrink-0 text-right">
                  {Number(p.reach || 0).toLocaleString('en-IN')} reach · {Number(p.views || 0).toLocaleString('en-IN')} views<br />
                  <span className="text-gray-400">{formatDate(p.postedAt)}</span>
                </p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

const Section = ({ title, children }) => (
  <div className="space-y-2.5">
    <h4 className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">{title}</h4>
    {children}
  </div>
);

const Meta = ({ label, value, icon: Icon }) => (
  <div className="p-2.5 rounded-xl bg-gray-50/70 border border-gray-100">
    <p className="text-[9px] font-bold text-gray-400 uppercase tracking-wider flex items-center gap-1">
      {Icon && <Icon className="h-3 w-3" />} {label}
    </p>
    <p className="text-sm font-semibold text-gray-800 mt-0.5">{value}</p>
  </div>
);

const Stat = ({ label, value, icon: Icon, color }) => (
  <div className="p-3 rounded-xl border border-gray-100">
    <p className="text-[9px] font-bold text-gray-400 uppercase tracking-wider flex items-center gap-1">
      <Icon className="h-3 w-3" style={{ color }} /> {label}
    </p>
    <p className="text-lg font-bold text-gray-800 mt-0.5 tabular-nums">{value}</p>
  </div>
);

const inputCls = 'w-full h-10 px-3 text-sm border border-gray-100 rounded-xl bg-gray-50/50 focus:outline-none focus:ring-2 focus:ring-[#033A66]/10';
const Field = ({ label, children }) => (
  <div className="space-y-1.5">
    <label className="text-xs font-bold text-gray-500 uppercase tracking-widest">{label}</label>
    {children}
  </div>
);

export default Campaigns;
