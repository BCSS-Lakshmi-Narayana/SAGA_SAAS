import React, { useEffect, useState, useRef } from 'react';
import { CheckCircle, XCircle, Users, ExternalLink, Plus, Pencil, Trash2, X, MessageSquare, Send, Search, MapPin, Tag, Calendar, Check, Clock, LayoutGrid, LayoutList, ChevronDown, Table, Columns, Paperclip, Smile, Upload, Loader2, FileCheck, History } from 'lucide-react';
import { axios, auth, ADMIN_BASE, API_URL } from './adminApi';
import LocationAutocomplete from '../../components/LocationAutocomplete';
import PhoneInput, { isValidPhone } from '../../components/PhoneInput';
import DocumentsModal from './DocumentsModal';
import CampaignHistoryModal from './CampaignHistoryModal';
import Pagination, { paginate } from '../../components/Pagination';
import ConfirmDialog from '../../components/ConfirmDialog';
import { useRegisterRefresh } from '../../components/PageRefresh';
import { canonicalPlatform, platformOptionsFor } from '../../components/socialPlatforms';

// Rows per page in the roster.
const PAGE_SIZE = 6;

// Verification documents live on the influencer record, so the roster payload
// already carries them — no extra request to show the count on a card.
const docStats = (inf) => {
  const docs = inf.verificationDocuments || [];
  return {
    total: docs.length,
    pending: docs.filter((d) => d.status === 'Pending Review').length,
    verified: docs.filter((d) => d.status === 'Verified').length,
    rejected: docs.filter((d) => d.status === 'Rejected').length,
  };
};

// Count on the Campaigns button. The roster ships campaignCount with each record,
// so no extra request is needed to know whether a creator has any history.
const CampaignCountBadge = ({ inf }) => {
  const n = inf.campaignCount || 0;
  if (!n) return null;
  return (
    <span className="absolute -top-1 -right-1 h-4.5 min-w-[18px] px-1 bg-[#033A66] text-white text-[8px] font-extrabold rounded-full flex items-center justify-center">
      {n}
    </span>
  );
};

// Count on the Documents button — amber while anything still needs review, so a
// submission that is waiting on the admin stands out in the roster.
const DocCountBadge = ({ inf }) => {
  const { total, pending } = docStats(inf);
  if (!total) return null;
  return (
    <span
      title={pending ? `${pending} awaiting review` : `${total} document${total > 1 ? 's' : ''}`}
      className={`absolute -top-1 -right-1 h-4.5 min-w-[18px] px-1 text-white text-[8px] font-extrabold rounded-full flex items-center justify-center ${
        pending ? 'bg-amber-500' : 'bg-slate-400'
      }`}
    >
      {pending || total}
    </span>
  );
};

const fetchAdminLocations = () =>
  axios.get(`${ADMIN_BASE}/locations`, auth()).then((r) => r.data?.locations || []);

const ORANGE = '#E05F27';
const STATUS_CLS = {
  approved: 'bg-green-50 text-green-700 border-green-200/50',
  pending: 'bg-amber-50 text-amber-700 border-amber-200/50',
  rejected: 'bg-red-50 text-red-650 border-red-200/50',
  incomplete: 'bg-slate-50 text-slate-500 border-slate-200/55',
};
const FILTERS = ['all', 'pending', 'approved', 'rejected', 'incomplete'];

const PLATFORM_EMOJIS = {
  instagram: '📸',
  youtube: '▶',
  tiktok: '🎵',
  twitter: '🐦',
  x: '🐦',
  twitch: '🎮',
  facebook: '📘'
};

const getPlatformEmoji = (platform) => {
  return PLATFORM_EMOJIS[(platform || '').toLowerCase()] || '🔗';
};

const getUsernameFromUrl = (url, platform) => {
  if (!url) return '';
  try {
    let targetUrl = url.trim();
    if (!/^https?:\/\//i.test(targetUrl)) {
      targetUrl = 'https://' + targetUrl;
    }
    const parsed = new URL(targetUrl);
    const pathname = parsed.pathname;
    const parts = pathname.split('/').filter(Boolean);
    if (parts.length === 0) return '';

    if ((platform || '').toLowerCase() === 'youtube') {
      if (parts[0] === 'c' || parts[0] === 'user' || parts[0] === 'channel') {
        return parts[1] ? `@${parts[1]}` : '';
      }
      return parts[0].startsWith('@') ? parts[0] : `@${parts[0]}`;
    }

    const username = parts[parts.length - 1];
    return username.startsWith('@') ? username : `@${username}`;
  } catch (e) {
    const clean = url.trim().replace(/^@/, '');
    return clean ? `@${clean}` : '';
  }
};

const formatFollowers = (count) => {
  if (count === undefined || count === null || isNaN(count)) return '--';
  if (count >= 1000000) {
    return (count / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
  }
  if (count >= 1000) {
    return (count / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
  }
  return count.toString();
};

const Influencers = () => {
  const [list, setList] = useState([]);
  const [filter, setFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null); // null = closed, {} = create, {...} = edit
  const [viewingDocs, setViewingDocs] = useState(null); // influencer whose documents are open
  const [viewingHistory, setViewingHistory] = useState(null); // influencer whose campaign history is open
  const [page, setPage] = useState(1);
  const [unreadCounts, setUnreadCounts] = useState({});
  const [activeChat, setActiveChat] = useState(null); // null = closed, {...} = active influencer
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState('cards'); // 'cards' or 'compact'
  const [viewDropdownOpen, setViewDropdownOpen] = useState(false);
  const [sortField, setSortField] = useState(null); // 'name', 'followers', 'joinedDate', 'status'
  const [sortDirection, setSortDirection] = useState('asc'); // 'asc' or 'desc'
  const [rejecting, setRejecting] = useState(null); // influencer awaiting the reject confirmation
  const [rejectBusy, setRejectBusy] = useState(false);
  // Delete confirmation (see confirmRemove).
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteErr, setDeleteErr] = useState('');

  const load = async () => {
    setLoading(true);
    const q = filter === 'all' ? '' : `?status=${filter}`;
    try {
      const [infRes, unreadRes] = await Promise.all([
        axios.get(`${ADMIN_BASE}/influencers${q}`, auth()),
        axios.get(`${ADMIN_BASE}/chat/unread`, auth()).catch(() => ({ data: { counts: {} } }))
      ]);
      setList(infRes.data.influencers || []);
      setUnreadCounts(unreadRes.data.counts || {});
    } catch (err) {
      console.error('Failed to load data', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); /* eslint-disable-next-line */ }, [filter]);

  // load() re-reads the roster for the CURRENT filter, so it has to re-register
  // whenever that changes or the header would keep calling the first filter's closure.
  useRegisterRefresh(load, [filter]);

  const approve = async (id) => { await axios.put(`${ADMIN_BASE}/influencers/${id}/approve`, {}, auth()); load(); };

  const confirmReject = async (reason) => {
    setRejectBusy(true);
    try {
      await axios.put(`${ADMIN_BASE}/influencers/${rejecting._id}/reject`, { reason }, auth());
      setRejecting(null);
      await load();
    } catch (err) {
      // Keep the dialog open on failure — closing it would look like the reject landed.
      console.error('Failed to reject influencer', err);
    } finally {
      setRejectBusy(false);
    }
  };
  // Deleting cascades to the creator's bids, assignments and posts, so it names the
  // account being destroyed and reports a failed delete instead of throwing an
  // unhandled rejection the admin never sees.
  const confirmRemove = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    setDeleteErr('');
    try {
      await axios.delete(`${ADMIN_BASE}/influencers/${deleteTarget._id}`, auth());
      setDeleteTarget(null);
      load();
    } catch (err) {
      setDeleteErr(err.response?.data?.message || 'Could not delete this influencer.');
    } finally {
      setDeleteBusy(false);
    }
  };

  const filteredList = list.filter((inf) => {
    if (!searchQuery.trim()) return true;
    const query = searchQuery.toLowerCase();
    const nameMatch = (inf.name || '').toLowerCase().includes(query);
    const emailMatch = (inf.email || '').toLowerCase().includes(query);
    const usernameMatch = (inf.username || '').toLowerCase().includes(query);
    return nameMatch || emailMatch || usernameMatch;
  });

  const handleSort = (field) => {
    if (sortField === field) {
      setSortDirection(prev => prev === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDirection('asc');
    }
  };

  const sortedList = [...filteredList].sort((a, b) => {
    if (!sortField) return 0;
    
    let aVal, bVal;
    if (sortField === 'name') {
      aVal = (a.name || '').toLowerCase();
      bVal = (b.name || '').toLowerCase();
    } else if (sortField === 'followers') {
      aVal = (a.socialHandles || []).reduce((sum, h) => sum + (h.followerCount || 0), 0);
      bVal = (b.socialHandles || []).reduce((sum, h) => sum + (h.followerCount || 0), 0);
    } else if (sortField === 'joinedDate') {
      aVal = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      bVal = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    } else if (sortField === 'status') {
      aVal = (a.status || '').toLowerCase();
      bVal = (b.status || '').toLowerCase();
    }

    if (aVal === bVal) return 0;
    if (aVal < bVal) return sortDirection === 'asc' ? -1 : 1;
    return sortDirection === 'asc' ? 1 : -1;
  });

  // Anything that changes which rows exist invalidates the current page number.
  useEffect(() => { setPage(1); }, [filter, searchQuery, sortField, sortDirection]);

  const { pageCount, currentPage, from, to, slice: pageList } = paginate(sortedList, page, PAGE_SIZE);

  return (
    <div className="p-6 space-y-5">
      {/* Search and Filter Toolbar */}
      <div className="bg-white border border-gray-100 rounded-xl p-4 flex flex-col md:flex-row gap-4 items-center justify-between relative">
        <div className="relative w-full max-w-md">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
          <input
            type="text"
            placeholder="Search by name or email..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full h-11 pl-10 pr-4 text-sm border border-gray-200 rounded-xl bg-gray-50/30 focus:outline-none focus:border-gray-300 focus:ring-1 focus:ring-gray-300/50 transition-all placeholder:text-gray-400"
          />
        </div>

        {/* View Switcher Dropdown */}
        <div className="relative flex-shrink-0">
          <button 
            type="button"
            onClick={() => setViewDropdownOpen(!viewDropdownOpen)}
            className="h-11 px-4 rounded-xl border border-gray-200 text-gray-700 hover:bg-gray-55 font-bold text-xs transition flex items-center gap-2 select-none bg-white"
          >
            {viewMode === 'cards' && <LayoutGrid className="h-4 w-4 text-gray-500" />}
            {viewMode === 'compact' && <LayoutList className="h-4 w-4 text-gray-500" />}
            {viewMode === 'table' && <Table className="h-4 w-4 text-gray-500" />}
            <span>View</span>
            <ChevronDown className="h-3.5 w-3.5 text-gray-400" />
          </button>

          {viewDropdownOpen && (
            <>
              <div className="fixed inset-0 z-10" onClick={() => setViewDropdownOpen(false)} />
              <div className="absolute right-0 mt-2 w-52 bg-white border border-gray-150 rounded-xl shadow-xl z-20 py-1.5">
                <button
                  type="button"
                  onClick={() => { setViewMode('cards'); setViewDropdownOpen(false); }}
                  className={`w-full px-4 py-2.5 text-left text-xs font-semibold flex items-center justify-between ${viewMode === 'cards' ? 'bg-[#F8FAFC] text-[#033A66]' : 'text-gray-700 hover:bg-slate-50'}`}
                >
                  <span className="flex items-center gap-2">
                    <LayoutGrid className="h-4 w-4" /> Cards
                  </span>
                  {viewMode === 'cards' && <Check className="h-3.5 w-3.5 text-[#033A66]" />}
                </button>

                <button
                  type="button"
                  onClick={() => { setViewMode('compact'); setViewDropdownOpen(false); }}
                  className={`w-full px-4 py-2.5 text-left text-xs font-semibold flex items-center justify-between ${viewMode === 'compact' ? 'bg-[#F8FAFC] text-[#033A66]' : 'text-gray-700 hover:bg-slate-50'}`}
                >
                  <span className="flex items-center gap-2">
                    <LayoutList className="h-4 w-4" /> List
                  </span>
                  {viewMode === 'compact' && <Check className="h-3.5 w-3.5 text-[#033A66]" />}
                </button>

                <button
                  type="button"
                  onClick={() => { setViewMode('table'); setViewDropdownOpen(false); }}
                  className={`w-full px-4 py-2.5 text-left text-xs font-semibold flex items-center justify-between ${viewMode === 'table' ? 'bg-[#F8FAFC] text-[#033A66]' : 'text-gray-700 hover:bg-slate-50'}`}
                >
                  <span className="flex items-center gap-2">
                    <Table className="h-4 w-4" /> Table
                  </span>
                  {viewMode === 'table' && <Check className="h-3.5 w-3.5 text-[#033A66]" />}
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          {FILTERS.map((f) => (
            <button key={f} onClick={() => setFilter(f)}
              className={`px-3 py-1.5 rounded-full text-xs font-bold capitalize transition-all border
                ${filter === f 
                  ? 'text-white border-[#D95E22] shadow-[0_3px_8px_rgba(0,0,0,0.08)]' 
                  : 'text-gray-500 bg-[#FCFCFD] border-[#C9D2DC] hover:border-[#AEB8C4] hover:bg-[#F4F7FA]'}`}
              style={filter === f ? { background: ORANGE } : {}}>{f}</button>
          ))}
        </div>
        <button onClick={() => setEditing({})}
          className="h-10 px-5 rounded-xl font-bold text-xs text-white flex items-center gap-2" style={{ background: ORANGE }}>
          <Plus className="h-4 w-4" /> New influencer
        </button>
      </div>

      {loading ? <div className="text-gray-400 text-sm">Loading…</div>
        : !list.length ? (
          <div className="flex flex-col items-center justify-center py-16 text-gray-300">
            <Users className="h-10 w-10 mb-2" /><p className="text-sm">No influencers in “{filter}”.</p>
          </div>
        ) : !filteredList.length ? (
          <div className="flex flex-col items-center justify-center py-16 text-gray-400 bg-white border border-gray-100 rounded-xl">
            <Search className="h-10 w-10 mb-2 text-gray-300" />
            <h3 className="font-bold text-gray-700 text-base">No influencers found</h3>
            <p className="text-xs text-gray-500 mt-1 mb-4">Try adjusting your search or filters.</p>
            <button
              onClick={() => setSearchQuery('')}
              className="h-9 px-4 rounded-lg font-bold text-xs text-white transition-colors"
              style={{ background: ORANGE }}
            >
              Clear search
            </button>
          </div>
        ) : viewMode === 'cards' ? (
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            {pageList.map((inf) => {
              const initials = inf.name ? inf.name.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase() : 'IP';
              const avatarUrl = inf.profilePic || inf.profileImage || inf.avatarUrl || null;
              const formattedDate = inf.createdAt ? new Date(inf.createdAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : null;

              const renderBadge = (status) => {
                const icons = {
                  approved: <Check className="h-3 w-3 mr-1 text-green-700" />,
                  pending: <Clock className="h-3 w-3 mr-1 text-amber-700" />,
                  rejected: <X className="h-3 w-3 mr-1 text-red-655" />,
                  incomplete: <span className="h-1.5 w-1.5 rounded-full bg-slate-400 mr-1.5 flex-shrink-0" />
                };
                return (
                  <span className={`inline-flex items-center text-[10px] font-bold uppercase tracking-wider px-2.5 py-1.5 rounded-full border ${STATUS_CLS[status]}`}>
                    {icons[status]}
                    {status}
                  </span>
                );
              };
              const metaItems = [];
              if (inf.location) metaItems.push(`📍 ${inf.location}`);
              if (inf.niche) metaItems.push(inf.niche);
              if (formattedDate) metaItems.push(`Joined ${formattedDate}`);

              return (
                <div key={inf._id} className="bg-[#F8FAFC] rounded-xl border border-gray-100 hover:border-gray-250/70 p-5 shadow-xs hover:shadow-sm hover:-translate-y-[1px] transition-all duration-200 flex flex-col justify-between">
                  <div className="space-y-3.5">
                    {/* Section 1: Header */}
                    <div className="flex items-start gap-4">
                      {avatarUrl ? (
                        <img src={avatarUrl} alt={inf.name} className="h-14 w-14 rounded-full object-cover border border-gray-100 flex-shrink-0" />
                      ) : (
                        <div className="h-14 w-14 rounded-full bg-[#EEF4FB] border border-slate-200/40 text-[#033A66] flex items-center justify-center font-bold text-base select-none flex-shrink-0">
                          {initials}
                        </div>
                      )}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h3 className="text-[22px] font-bold text-gray-900 truncate leading-tight">{inf.name || '(no name)'}</h3>
                            <p className="text-xs text-slate-500 truncate mt-0.5">{inf.email}</p>
                          </div>
                          {renderBadge(inf.status)}
                        </div>
                      </div>
                    </div>

                    {/* Section 2: Metadata combined into ONE line */}
                    {metaItems.length > 0 && (
                      <div className="text-xs font-semibold text-slate-500 flex flex-wrap items-center gap-x-2 pt-1 border-t border-gray-150/30">
                        {metaItems.join(' • ')}
                      </div>
                    )}

                    {/* Section 3: Social Summary */}
                    <div className="pt-0.5">
                      {inf.socialHandles && inf.socialHandles.length > 0 ? (
                        <div className="text-xs text-slate-500 flex flex-wrap items-center">
                          {inf.socialHandles.map((h, i) => {
                            const followerStr = h.followerCount ? ` • ${h.followerCount >= 1000 ? (h.followerCount / 1000).toFixed(0) + 'K' : h.followerCount}` : '';
                            return (
                              <span key={i} className="inline-flex items-center">
                                {i > 0 && <span className="mx-2 text-slate-300">•</span>}
                                <a href={h.url} target="_blank" rel="noreferrer" className="font-semibold text-slate-700 hover:text-blue-600 hover:underline inline-flex items-center gap-0.5">
                                  {h.platform}
                                  <ExternalLink className="h-2.5 w-2.5 text-slate-400" />
                                </a>
                                {followerStr && <span className="text-slate-400 font-normal ml-0.5">{followerStr}</span>}
                              </span>
                            );
                          })}
                        </div>
                      ) : (
                        <p className="text-xs text-slate-400 italic">No connected social accounts</p>
                      )}
                    </div>

                    {inf.status === 'rejected' && inf.rejectionReason && (
                      <p className="text-[11px] text-red-550 font-medium">
                        Rejection Reason: {inf.rejectionReason}
                      </p>
                    )}
                  </div>

                  {/* Section 4: Actions */}
                  <div className="flex flex-wrap items-center gap-2 mt-4 pt-3 border-t border-slate-100">
                    {(inf.status === 'pending' || inf.status === 'rejected') && (
                      <button onClick={() => approve(inf._id)}
                        className="flex items-center gap-1.5 h-9 px-4 rounded-lg text-xs font-bold text-white bg-green-600 hover:bg-green-700 transition">
                        <CheckCircle className="h-4 w-4" /> Approve
                      </button>
                    )}
                    {inf.status === 'pending' && (
                      <button onClick={() => setRejecting(inf)}
                        className="flex items-center gap-1.5 h-9 px-4 rounded-lg text-xs font-bold text-red-655 border border-red-200 hover:bg-red-50 transition">
                        <XCircle className="h-4 w-4" /> Reject
                      </button>
                    )}
                    <button onClick={() => setEditing(inf)}
                      className="flex items-center gap-1.5 h-9 px-3 rounded-lg text-xs font-bold text-gray-500 hover:text-gray-700 hover:bg-gray-100/50 transition">
                      <Pencil className="h-4 w-4" /> Edit
                    </button>
                    <button onClick={() => setViewingDocs(inf)}
                      className="relative flex items-center gap-1.5 h-9 px-3 rounded-lg text-xs font-bold text-gray-500 hover:text-gray-700 hover:bg-gray-100/50 transition"
                      title="View verification documents">
                      <FileCheck className="h-4 w-4" /> Documents
                      <DocCountBadge inf={inf} />
                    </button>
                    {inf.campaignCount > 0 && (
                      <button onClick={() => setViewingHistory(inf)}
                        className="relative flex items-center gap-1.5 h-9 px-3 rounded-lg text-xs font-bold text-gray-500 hover:text-gray-700 hover:bg-gray-100/50 transition"
                        title="Campaign history and progress">
                        <History className="h-4 w-4" /> Campaigns
                        <CampaignCountBadge inf={inf} />
                      </button>
                    )}
                    <button onClick={() => setActiveChat(inf)}
                      className="relative flex items-center gap-1.5 h-9 px-3 rounded-lg text-xs font-bold text-gray-500 hover:text-gray-700 hover:bg-gray-100/50 transition">
                      <MessageSquare className="h-4 w-4" /> Chat
                      {unreadCounts[inf._id] > 0 && (
                        <span className="absolute -top-1 -right-1 h-4.5 min-w-[18px] px-1 bg-red-500 text-white text-[8px] font-extrabold rounded-full flex items-center justify-center animate-pulse">
                          {unreadCounts[inf._id]}
                        </span>
                      )}
                    </button>
                    <button onClick={() => { setDeleteErr(''); setDeleteTarget(inf); }}
                      className="flex items-center gap-1.5 h-9 px-3 rounded-lg text-xs font-bold text-red-500 hover:text-red-750 hover:bg-red-50/40 transition ml-auto">
                      <Trash2 className="h-4 w-4" /> Delete
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : viewMode === 'compact' ? (
          <div className="bg-white border border-gray-100 rounded-xl p-2 shadow-xs space-y-1">
            {pageList.map((inf) => {
              const initials = inf.name ? inf.name.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase() : 'IP';
              const avatarUrl = inf.profilePic || inf.profileImage || inf.avatarUrl || null;
              const formattedDate = inf.createdAt ? new Date(inf.createdAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : null;

              const renderBadge = (status) => {
                const icons = {
                  approved: <Check className="h-3 w-3 mr-1 text-green-700" />,
                  pending: <Clock className="h-3 w-3 mr-1 text-amber-700" />,
                  rejected: <X className="h-3 w-3 mr-1 text-red-655" />,
                  incomplete: <span className="h-1.5 w-1.5 rounded-full bg-slate-400 mr-1.5 flex-shrink-0" />
                };
                return (
                  <span className={`inline-flex items-center text-[10px] font-bold uppercase tracking-wider px-2.5 py-1.5 rounded-full border ${STATUS_CLS[status]}`}>
                    {icons[status]}
                    {status}
                  </span>
                );
              };

              const metaItems = [];
              if (inf.location) metaItems.push(`📍 ${inf.location}`);
              if (inf.niche) metaItems.push(inf.niche);
              if (formattedDate) metaItems.push(`Joined ${formattedDate}`);

              return (
                <div key={inf._id} className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 p-4 hover:bg-[#F8FAFC] border border-transparent hover:border-gray-150 rounded-xl transition-all duration-200 min-h-[76px] shadow-xs hover:shadow-sm">
                  
                  {/* Left Column: Avatar & Name/Email */}
                  <div className="flex items-center gap-3.5 min-w-[240px]">
                    {avatarUrl ? (
                      <img src={avatarUrl} alt={inf.name} className="h-11 w-11 rounded-full object-cover border border-gray-100 flex-shrink-0" />
                    ) : (
                      <div className="h-11 w-11 rounded-full bg-[#EEF4FB] border border-slate-200/40 text-[#033A66] flex items-center justify-center font-bold text-xs select-none flex-shrink-0">
                        {initials}
                      </div>
                    )}
                    <div className="min-w-0">
                      <h4 className="font-bold text-gray-900 text-sm truncate leading-snug">{inf.name || '(no name)'}</h4>
                      <p className="text-[11px] text-gray-500 truncate mt-0.5">{inf.email}</p>
                    </div>
                  </div>

                  {/* Middle Column: Combined Metadata & Social Accounts */}
                  <div className="flex-1 min-w-0 lg:px-2 flex flex-col gap-1">
                    {metaItems.length > 0 ? (
                      <p className="text-xs font-semibold text-slate-500 truncate">
                        {metaItems.join(' • ')}
                      </p>
                    ) : (
                      <span className="text-xs text-gray-400 italic">No details available</span>
                    )}

                    {/* Connected Social Accounts */}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      {(() => {
                        const validHandles = (inf.socialHandles || []).filter(h => h.url || h.platform);
                        if (validHandles.length > 0) {
                          return validHandles.map((handle, hIdx) => {
                            const username = getUsernameFromUrl(handle.url, handle.platform) || handle.platform || 'Link';
                            return (
                              <div key={hIdx} className="flex items-center gap-1 text-[11px] font-semibold text-gray-600">
                                <span>{getPlatformEmoji(handle.platform)}</span>
                                <a 
                                  href={handle.url} 
                                  target="_blank" 
                                  rel="noopener noreferrer" 
                                  className="text-[#033A66] hover:underline"
                                >
                                  {username}
                                </a>
                                <span className="text-gray-400 font-normal">• {formatFollowers(handle.followerCount)}</span>
                              </div>
                            );
                          });
                        } else {
                          return (
                            <span className="text-[11px] text-gray-400 font-medium">No connected social accounts</span>
                          );
                        }
                      })()}
                    </div>
                  </div>

                  {/* Right Status Badge */}
                  <div className="flex-shrink-0 flex items-center">
                    {renderBadge(inf.status)}
                  </div>

                  {/* Action Buttons */}
                  <div className="flex items-center gap-2 flex-shrink-0 flex-wrap">
                    {(inf.status === 'pending' || inf.status === 'rejected') && (
                      <button onClick={() => approve(inf._id)}
                        className="flex items-center gap-1.5 h-8 px-3 rounded-lg text-[11px] font-bold text-white bg-green-600 hover:bg-green-700 transition">
                        <CheckCircle className="h-3.5 w-3.5" /> Approve
                      </button>
                    )}
                    {inf.status === 'pending' && (
                      <button onClick={() => setRejecting(inf)}
                        className="flex items-center gap-1.5 h-8 px-3 rounded-lg text-[11px] font-bold text-red-655 border border-red-200 hover:bg-red-50 transition">
                        <XCircle className="h-3.5 w-3.5" /> Reject
                      </button>
                    )}
                    <button onClick={() => setEditing(inf)}
                      className="flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[11px] font-bold text-gray-500 hover:text-gray-700 hover:bg-gray-100/50 transition">
                      <Pencil className="h-3.5 w-3.5" /> Edit
                    </button>
                    <button onClick={() => setViewingDocs(inf)}
                      className="relative flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[11px] font-bold text-gray-500 hover:text-gray-700 hover:bg-gray-100/50 transition"
                      title="View verification documents">
                      <FileCheck className="h-3.5 w-3.5" /> Docs
                      <DocCountBadge inf={inf} />
                    </button>
                    {inf.campaignCount > 0 && (
                      <button onClick={() => setViewingHistory(inf)}
                        className="relative flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[11px] font-bold text-gray-500 hover:text-gray-700 hover:bg-gray-100/50 transition"
                        title="Campaign history and progress">
                        <History className="h-3.5 w-3.5" /> Campaigns
                        <CampaignCountBadge inf={inf} />
                      </button>
                    )}
                    <button onClick={() => setActiveChat(inf)}
                      className="relative flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[11px] font-bold text-gray-500 hover:text-gray-700 hover:bg-gray-100/50 transition">
                      <MessageSquare className="h-3.5 w-3.5" /> Chat
                      {unreadCounts[inf._id] > 0 && (
                        <span className="absolute -top-1 -right-1 h-4.5 min-w-[16px] px-1 bg-red-500 text-white text-[8px] font-extrabold rounded-full flex items-center justify-center animate-pulse">
                          {unreadCounts[inf._id]}
                        </span>
                      )}
                    </button>
                    <button onClick={() => { setDeleteErr(''); setDeleteTarget(inf); }}
                      className="flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[11px] font-bold text-red-500 hover:text-red-750 hover:bg-red-50/40 transition">
                      <Trash2 className="h-3.5 w-3.5" /> Delete
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="bg-white border border-gray-100 rounded-xl shadow-xs overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[1000px]">
              <thead>
                <tr className="border-b border-gray-100 bg-[#F8FAFC]/60 text-gray-500 text-[11px] font-bold uppercase tracking-wider sticky top-0 z-10">
                  <th className="py-3.5 px-4 w-12">Avatar</th>
                  <th 
                    onClick={() => handleSort('name')}
                    className="py-3.5 px-4 cursor-pointer hover:bg-gray-100/50 transition-colors select-none"
                  >
                    <div className="flex items-center gap-1">
                      Creator
                      {sortField === 'name' && (sortDirection === 'asc' ? ' ↑' : ' ↓')}
                    </div>
                  </th>
                  <th className="py-3.5 px-4">Social Accounts</th>
                  <th 
                    onClick={() => handleSort('followers')}
                    className="py-3.5 px-4 cursor-pointer hover:bg-gray-100/50 transition-colors select-none"
                  >
                    <div className="flex items-center gap-1">
                      Total Followers
                      {sortField === 'followers' && (sortDirection === 'asc' ? ' ↑' : ' ↓')}
                    </div>
                  </th>
                  <th className="py-3.5 px-4">Niche</th>
                  <th className="py-3.5 px-4">Location</th>
                  <th 
                    onClick={() => handleSort('status')}
                    className="py-3.5 px-4 cursor-pointer hover:bg-gray-100/50 transition-colors select-none"
                  >
                    <div className="flex items-center gap-1">
                      Status
                      {sortField === 'status' && (sortDirection === 'asc' ? ' ↑' : ' ↓')}
                    </div>
                  </th>
                  <th 
                    onClick={() => handleSort('joinedDate')}
                    className="py-3.5 px-4 cursor-pointer hover:bg-gray-100/50 transition-colors select-none"
                  >
                    <div className="flex items-center gap-1">
                      Joined Date
                      {sortField === 'joinedDate' && (sortDirection === 'asc' ? ' ↑' : ' ↓')}
                    </div>
                  </th>
                  <th className="py-3.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 text-gray-700 text-xs">
                {pageList.map((inf) => {
                  const initials = inf.name ? inf.name.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase() : 'IP';
                  const avatarUrl = inf.profilePic || inf.profileImage || inf.avatarUrl || null;
                  const formattedDate = inf.createdAt ? new Date(inf.createdAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : null;
                  
                  const totalFollowersCount = (inf.socialHandles || []).reduce((sum, h) => sum + (h.followerCount || 0), 0);
                  const validHandles = (inf.socialHandles || []).filter(h => h.url || h.platform);

                  const renderBadge = (status) => {
                    const icons = {
                      approved: <Check className="h-3 w-3 mr-1 text-green-700" />,
                      pending: <Clock className="h-3 w-3 mr-1 text-amber-700" />,
                      rejected: <X className="h-3 w-3 mr-1 text-red-655" />,
                      incomplete: <span className="h-1.5 w-1.5 rounded-full bg-slate-400 mr-1.5 flex-shrink-0" />
                    };
                    return (
                      <span className={`inline-flex items-center text-[10px] font-bold uppercase tracking-wider px-2.5 py-1.5 rounded-full border ${STATUS_CLS[status]}`}>
                        {icons[status]}
                        {status}
                      </span>
                    );
                  };

                  return (
                    <tr key={inf._id} className="hover:bg-[#F8FAFC]/55 even:bg-[#F8FAFC]/5 transition-colors">
                      {/* Avatar */}
                      <td className="py-3 px-4">
                        {avatarUrl ? (
                          <img src={avatarUrl} alt={inf.name} className="h-9 w-9 rounded-full object-cover border border-gray-100 flex-shrink-0" />
                        ) : (
                          <div className="h-9 w-9 rounded-full bg-[#EEF4FB] border border-slate-200/40 text-[#033A66] flex items-center justify-center font-bold text-[11px] select-none flex-shrink-0">
                            {initials}
                          </div>
                        )}
                      </td>

                      {/* Creator Details */}
                      <td className="py-3 px-4 min-w-[200px]">
                        <h4 className="font-bold text-gray-900 leading-snug">{inf.name || '(no name)'}</h4>
                        <p className="text-[11px] text-gray-500 mt-0.5">{inf.email}</p>
                      </td>

                      {/* Social Accounts list */}
                      <td className="py-3 px-4 min-w-[220px]">
                        <div className="flex flex-col gap-1">
                          {validHandles.length > 0 ? (
                            validHandles.map((handle, hIdx) => {
                              const username = getUsernameFromUrl(handle.url, handle.platform) || handle.platform || 'Link';
                              return (
                                <div key={hIdx} className="flex items-center gap-1.5 text-[11px] font-semibold text-gray-600">
                                  <span className="text-sm">{getPlatformEmoji(handle.platform)}</span>
                                  <a 
                                    href={handle.url} 
                                    target="_blank" 
                                    rel="noopener noreferrer" 
                                    className="text-[#033A66] hover:underline font-bold"
                                  >
                                    {username}
                                  </a>
                                </div>
                              );
                            })
                          ) : (
                            <span className="text-gray-400 italic">No social accounts</span>
                          )}
                        </div>
                      </td>

                      {/* Followers count */}
                      <td className="py-3 px-4 font-semibold text-gray-700">
                        {totalFollowersCount > 0 ? formatFollowers(totalFollowersCount) : '--'}
                      </td>

                      {/* Niche */}
                      <td className="py-3 px-4 text-gray-600 font-medium capitalize">
                        {inf.niche || '--'}
                      </td>

                      {/* Location */}
                      <td className="py-3 px-4 text-gray-600 font-medium">
                        {inf.location || '--'}
                      </td>

                      {/* Status */}
                      <td className="py-3 px-4">
                        {renderBadge(inf.status)}
                      </td>

                      {/* Joined Date */}
                      <td className="py-3 px-4 text-gray-550 font-medium">
                        {formattedDate || '--'}
                      </td>

                      {/* Actions */}
                      <td className="py-3 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5 flex-wrap">
                          {(inf.status === 'pending' || inf.status === 'rejected') && (
                            <button onClick={() => approve(inf._id)}
                              className="flex items-center gap-1.5 h-7 px-2 rounded-lg text-[10px] font-bold text-white bg-green-600 hover:bg-green-700 transition">
                              <CheckCircle className="h-3 w-3" /> Approve
                            </button>
                          )}
                          {inf.status === 'pending' && (
                            <button onClick={() => setRejecting(inf)}
                              className="flex items-center gap-1.5 h-7 px-2 rounded-lg text-[10px] font-bold text-red-655 border border-red-200 hover:bg-red-50 transition">
                              <XCircle className="h-3 w-3" /> Reject
                            </button>
                          )}
                          <button onClick={() => setEditing(inf)}
                            className="flex items-center gap-1.5 h-7 px-2 rounded-lg text-[10px] font-bold text-gray-500 hover:text-gray-700 hover:bg-gray-100/50 transition">
                            <Pencil className="h-3 w-3" /> Edit
                          </button>
                          <button onClick={() => setViewingDocs(inf)}
                            className="relative flex items-center gap-1.5 h-7 px-2 rounded-lg text-[10px] font-bold text-gray-500 hover:text-gray-700 hover:bg-gray-100/50 transition"
                            title="View verification documents">
                            <FileCheck className="h-3 w-3" /> Docs
                            <DocCountBadge inf={inf} />
                          </button>
                          {inf.campaignCount > 0 && (
                            <button onClick={() => setViewingHistory(inf)}
                              className="relative flex items-center gap-1.5 h-7 px-2 rounded-lg text-[10px] font-bold text-gray-500 hover:text-gray-700 hover:bg-gray-100/50 transition"
                              title="Campaign history and progress">
                              <History className="h-3 w-3" /> Campaigns
                              <CampaignCountBadge inf={inf} />
                            </button>
                          )}
                          <button onClick={() => setActiveChat(inf)}
                            className="relative flex items-center gap-1.5 h-7 px-2 rounded-lg text-[10px] font-bold text-gray-500 hover:text-gray-700 hover:bg-gray-100/50 transition">
                            <MessageSquare className="h-3 w-3" /> Chat
                            {unreadCounts[inf._id] > 0 && (
                              <span className="absolute -top-1 -right-1 h-4 min-w-[14px] px-0.5 bg-red-500 text-white text-[7px] font-extrabold rounded-full flex items-center justify-center animate-pulse">
                                {unreadCounts[inf._id]}
                              </span>
                            )}
                          </button>
                          <button onClick={() => { setDeleteErr(''); setDeleteTarget(inf); }}
                            className="flex items-center gap-1.5 h-7 px-2 rounded-lg text-[10px] font-bold text-red-500 hover:text-red-755 hover:bg-red-50/40 transition">
                            <Trash2 className="h-3 w-3" /> Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

      {!loading && filteredList.length > 0 && (
        <Pagination page={currentPage} pageCount={pageCount} total={sortedList.length}
          from={from} to={to} onChange={setPage} unit="influencer" />
      )}

      {editing !== null && (
        <EditModal influencer={editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); load(); }} />
      )}
      {viewingHistory !== null && (
        <CampaignHistoryModal influencer={viewingHistory} onClose={() => setViewingHistory(null)} />
      )}
      {activeChat !== null && (
        <ChatModal influencer={activeChat} onClose={() => { setActiveChat(null); load(); }} />
      )}
      {viewingDocs !== null && (
        <DocumentsModal
          influencer={viewingDocs}
          onClose={() => setViewingDocs(null)}
          onReviewed={load}
        />
      )}
      {/* Mounted only while a rejection is pending so each one starts on an empty
          reason box, the way the old window.prompt did. */}
      {rejecting !== null && (
        <ConfirmDialog
          open
          tone="danger"
          icon={XCircle}
          title="Reject this influencer?"
          description={<>
            <span className="font-bold text-gray-700">{rejecting.name || rejecting.email}</span> will be marked
            rejected. The reason is stored on their record and shown in the roster — you can approve them later.
          </>}
          reasonLabel="Reason for rejection"
          reasonPlaceholder="What the creator needs to fix before re-applying…"
          reasonRequired={false}
          reasonPresets={['Follower proof unclear', 'Documents not verifiable', 'Profile incomplete', 'Duplicate account']}
          confirmLabel="Reject influencer"
          busy={rejectBusy}
          onCancel={() => setRejecting(null)}
          onConfirm={confirmReject}
        />
      )}

      <ConfirmDialog
        open={!!deleteTarget}
        tone="danger"
        icon={Trash2}
        title="Delete this influencer?"
        description={deleteTarget && (
          <span className="block space-y-2">
            <span className="block">
              <b className="text-gray-700">{deleteTarget.name || deleteTarget.email}</b> and all their bids,
              assignments and posts will be permanently removed. This cannot be undone.
            </span>
            {deleteErr && <span className="block font-semibold text-red-600">{deleteErr}</span>}
          </span>
        )}
        confirmLabel="Delete influencer"
        busy={deleteBusy}
        onCancel={() => { setDeleteTarget(null); setDeleteErr(''); }}
        onConfirm={confirmRemove}
      />
    </div>
  );
};

const emptyHandle = () => ({ platform: '', url: '', followerCount: 0, screenshotUrl: '' });

// Follower-count proof: the screenshot is uploaded here instead of being pasted as a
// link (creators upload the file in their own portal, so admin-entered proofs now
// live in the same place). The stored value stays a URL string either way, so a
// proof captured before this change still renders and can be replaced.
const ProofUpload = ({ value, onChange }) => {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const inputRef = useRef(null);

  const previewSrc = value ? (value.startsWith('/uploads') ? `${API_URL}${value}` : value) : '';

  const upload = async (file) => {
    if (!file) return;
    if (!/^image\//.test(file.type)) { setErr('Only image files (PNG/JPG) are allowed.'); return; }
    if (file.size > 10 * 1024 * 1024) { setErr('Screenshot must be 10 MB or smaller.'); return; }
    setBusy(true); setErr('');
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await axios.post(`${ADMIN_BASE}/influencers/proof-upload`, fd, auth());
      onChange(res.data.url);
    } catch (e) {
      setErr(e.response?.data?.message || 'Upload failed. Please try again.');
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  return (
    <div className="space-y-1.5">
      <input ref={inputRef} type="file" accept="image/*" className="hidden"
        onChange={(e) => upload(e.target.files?.[0])} />

      {value ? (
        <div className="flex items-center gap-2.5 h-[48px] px-2.5 border border-gray-200 rounded-xl bg-gray-50/20">
          <a href={previewSrc} target="_blank" rel="noreferrer" title="Open proof screenshot" className="flex-shrink-0">
            <img src={previewSrc} alt="Follower proof"
              className="h-8 w-8 rounded-lg object-cover border border-gray-150 bg-white" />
          </a>
          <span className="text-[11px] text-gray-500 truncate flex-1">Screenshot attached</span>
          <button type="button" onClick={() => inputRef.current?.click()} disabled={busy}
            className="text-[10px] font-bold text-gray-500 hover:text-gray-800 px-1.5 py-1 disabled:opacity-50">
            {busy ? '…' : 'Replace'}
          </button>
          <button type="button" onClick={() => { setErr(''); onChange(''); }}
            className="text-gray-300 hover:text-red-500 p-1" title="Remove proof">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : (
        <button type="button" onClick={() => inputRef.current?.click()} disabled={busy}
          className="w-full h-[48px] px-3.5 border border-dashed border-gray-250 rounded-xl bg-gray-50/20 text-xs font-semibold text-gray-500 hover:border-gray-350 hover:bg-gray-50 transition flex items-center justify-center gap-2 disabled:opacity-60">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4 text-gray-400" />}
          <span>{busy ? 'Uploading…' : 'Upload screenshot'}</span>
        </button>
      )}

      {err && <p className="text-[10px] font-semibold text-red-500">{err}</p>}
    </div>
  );
};

const EditModal = ({ influencer, onClose, onDone }) => {
  const isCreate = !influencer._id;
  const [form, setForm] = useState({
    email: influencer.email || '', password: '', name: influencer.name || '',
    phone: influencer.phone || '', niche: influencer.niche || '', location: influencer.location || '',
    bio: influencer.bio || '', status: influencer.status || 'approved',
    socialHandles: (influencer.socialHandles || []).length ? influencer.socialHandles : [emptyHandle()],
  });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  const updateHandle = (i, key, val) => setForm((f) => {
    const h = [...f.socialHandles];
    h[i] = { ...h[i], [key]: key === 'followerCount' ? Number(val) || 0 : val };
    return { ...f, socialHandles: h };
  });

  const submit = async (e) => {
    e.preventDefault();
    if (!isValidPhone(form.phone)) {
      setErr('Enter a valid phone number, or leave it blank.');
      return;
    }
    setSaving(true); setErr('');
    try {
      const handles = form.socialHandles.filter((h) => h.platform && h.url);
      const body = { ...form, socialHandles: handles };
      if (!isCreate && !body.password) delete body.password; // don't overwrite password unless set
      if (isCreate) await axios.post(`${ADMIN_BASE}/influencers`, body, auth());
      else await axios.put(`${ADMIN_BASE}/influencers/${influencer._id}`, body, auth());
      onDone();
    } catch (e2) {
      setErr(e2.response?.data?.message || 'Failed to save.');
      setSaving(false);
    }
  };

  const SectionHeader = ({ title, subtitle }) => (
    <div className="border-b border-gray-100 pb-2 mb-4">
      <h4 className="text-xs font-bold text-gray-800 tracking-wide">{title}</h4>
      {subtitle && <p className="text-[10px] text-gray-400 mt-0.5">{subtitle}</p>}
    </div>
  );

  const initials = form.name ? form.name.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase() : 'IP';
  const avatarUrl = influencer.profilePic || influencer.profileImage || influencer.avatarUrl || null;

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <form onClick={(e) => e.stopPropagation()} onSubmit={submit}
        className="bg-white rounded-2xl shadow-2xl w-full max-w-xl flex flex-col max-h-[85vh] overflow-hidden">
        
        {/* Header with profile summary */}
        <div className="p-6 border-b border-gray-100 flex-shrink-0 bg-[#F8FAFC]">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0">
              {avatarUrl ? (
                <img src={avatarUrl} alt={form.name} className="h-12 w-12 rounded-full object-cover border border-gray-150 flex-shrink-0" />
              ) : (
                <div className="h-12 w-12 rounded-full bg-[#EEF4FB] border border-slate-200/40 text-[#033A66] flex items-center justify-center font-bold text-xs select-none flex-shrink-0">
                  {initials}
                </div>
              )}
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="font-bold text-gray-900 text-sm truncate leading-snug">{form.name || '(no name)'}</h3>
                  <span className={`inline-flex items-center text-[9px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-full border ${STATUS_CLS[form.status]}`}>
                    {form.status}
                  </span>
                </div>
                <p className="text-[11px] text-gray-500 truncate mt-0.5">{form.email || 'No email'}</p>
              </div>
            </div>
            
            <button type="button" onClick={onClose} className="text-gray-400 hover:text-gray-650 hover:bg-slate-200/50 p-2 rounded-full transition flex-shrink-0">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Scrollable Form Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          
          {/* Basic Information */}
          <div className="space-y-4">
            <SectionHeader title="Basic Information" subtitle="Personal details and credentials of the creator" />
            <div className="grid grid-cols-1 sm:grid-cols-1 gap-4">
              <Field label="Full name"><input className={inputCls} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
              <Field label="Email"><input type="email" required className={inputCls} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
              <Field label={isCreate ? 'Password' : 'New password (optional)'}>
                <input type="text" required={isCreate} className={inputCls} value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })} placeholder={isCreate ? '' : 'leave blank to keep'} />
              </Field>
              <Field label="Phone">
                <PhoneInput
                  className={inputCls}
                  value={form.phone}
                  onChange={(v) => setForm((f) => ({ ...f, phone: v }))}
                  invalid={!!form.phone && !isValidPhone(form.phone)}
                />
              </Field>
            </div>
          </div>

          {/* Professional Details */}
          <div className="space-y-4">
            <SectionHeader title="Professional Details" subtitle="Niche, location, and onboarding approval state" />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Niche"><input className={inputCls} value={form.niche} onChange={(e) => setForm({ ...form, niche: e.target.value })} /></Field>
              <Field label="Location">
                <LocationAutocomplete
                  className={inputCls}
                  value={form.location}
                  onChange={(v) => setForm((f) => ({ ...f, location: v }))}
                  fetchLocations={fetchAdminLocations}
                  cacheKey="admin"
                />
              </Field>
              <Field label="Status">
                <select className={inputCls} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                  {['approved', 'pending', 'rejected', 'incomplete'].map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </Field>
            </div>
          </div>

          {/* Bio */}
          <div className="space-y-4">
            <SectionHeader title="Profile Bio" subtitle="Short biography or description about the creator" />
            <Field label="Bio">
              <textarea rows={3} className="w-full py-3 px-3.5 text-sm border border-gray-200 rounded-xl bg-gray-50/20 focus:outline-none focus:ring-2 focus:ring-[#033A66]/10 focus:border-[#033A66]/30 transition-all placeholder:text-gray-400" value={form.bio} onChange={(e) => setForm({ ...form, bio: e.target.value })} />
            </Field>
          </div>

          {/* Social Handles */}
          <div className="space-y-4">
            <div className="flex items-center justify-between border-b border-gray-100 pb-2 mb-4">
              <div>
                <h4 className="text-xs font-bold text-gray-800 tracking-wide">Social Handles</h4>
                <p className="text-[10px] text-gray-400 mt-0.5">Connected platforms and follower verifications</p>
              </div>
              <button type="button" onClick={() => setForm((f) => ({ ...f, socialHandles: [...f.socialHandles, emptyHandle()] }))}
                className="flex items-center gap-1 text-xs font-bold px-3 py-1.5 rounded-lg border border-orange-200 hover:bg-orange-50/30 transition-colors" style={{ color: ORANGE }}><Plus className="h-3.5 w-3.5" /> Add Handle</button>
            </div>
            
            <div className="space-y-3">
              {form.socialHandles.map((h, i) => (
                <div key={i} className="p-4 border border-gray-100 bg-gray-50/10 rounded-xl space-y-4 relative">
                  <button type="button" onClick={() => setForm((f) => ({ ...f, socialHandles: f.socialHandles.filter((_, j) => j !== i) }))}
                    className="absolute right-3 top-3 text-gray-300 hover:text-red-500 transition p-1"><Trash2 className="h-4 w-4" /></button>
                  
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pr-8">
                    <Field label="Platform">
                      <select
                        className={inputCls}
                        value={canonicalPlatform(h.platform)}
                        onChange={(e) => updateHandle(i, 'platform', e.target.value)}
                      >
                        <option value="">Select platform…</option>
                        {platformOptionsFor(h.platform).map((p) => (
                          <option key={p.value} value={p.value}>{p.label}</option>
                        ))}
                      </select>
                    </Field>
                    <Field label="URL"><input className={inputCls} placeholder="Handle URL" value={h.url} onChange={(e) => updateHandle(i, 'url', e.target.value)} /></Field>
                    <Field label="Followers"><input type="number" className={inputCls} placeholder="Follower count" value={h.followerCount} onChange={(e) => updateHandle(i, 'followerCount', e.target.value)} /></Field>
                    <Field label="Follower proof">
                      <ProofUpload value={h.screenshotUrl} onChange={(url) => updateHandle(i, 'screenshotUrl', url)} />
                    </Field>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Sticky Footer */}
        <div className="p-6 border-t border-gray-100 flex-shrink-0 bg-white flex items-center justify-end gap-3">
          {err && <p className="text-sm text-red-500 mr-auto font-semibold">{err}</p>}
          <button type="button" onClick={onClose} className="h-[48px] px-6 rounded-xl border border-gray-200 text-gray-700 hover:bg-gray-50 font-bold text-xs transition">
            Cancel
          </button>
          <button type="submit" disabled={saving} className="h-[48px] px-6 rounded-xl font-bold text-xs text-white disabled:opacity-60 transition-all shadow-sm hover:shadow" style={{ background: ORANGE }}>
            {saving ? 'Saving…' : (isCreate ? 'Create Influencer' : 'Save Changes')}
          </button>
        </div>
      </form>
    </div>
  );
};

const inputCls = 'w-full h-[48px] px-3.5 text-sm border border-gray-200 rounded-xl bg-gray-50/20 focus:outline-none focus:ring-2 focus:ring-[#033A66]/10 focus:border-[#033A66]/30 transition-all placeholder:text-gray-400';
const Field = ({ label, children }) => (
  <div className="space-y-1.5">
    <label className="text-[10px] font-bold text-slate-400/90 uppercase tracking-widest">{label}</label>
    {children}
  </div>
);

const DateSeparator = ({ label }) => (
  <div className="flex justify-center my-6 select-none">
    <div className="bg-[#EEF4FB] text-[#4A5E73] text-[10px] font-bold px-3 py-1 rounded-full border border-[#DCE8F6]/45 shadow-2xs uppercase tracking-wider">
      {label}
    </div>
  </div>
);

const getMessageDateLabel = (dateStr) => {
  if (!dateStr) return 'Today';
  const d = new Date(dateStr);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);

  if (d.toDateString() === today.toDateString()) {
    return 'Today';
  } else if (d.toDateString() === yesterday.toDateString()) {
    return 'Yesterday';
  } else {
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  }
};

const ChatModal = ({ influencer, onClose }) => {
  const [messages, setMessages] = useState([]);
  const [inputValue, setInputValue] = useState('');
  const [loading, setLoading] = useState(true);
  const messagesEndRef = useRef();
  const scrollContainerRef = useRef();
  const [showJumpBtn, setShowJumpBtn] = useState(false);
  const isInitialLoadRef = useRef(true);

  // Multiple File Attachment and Emoji States
  const [attachments, setAttachments] = useState([]);
  const [attachmentError, setAttachmentError] = useState('');
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [previewImage, setPreviewImage] = useState(null);
  const fileInputRef = useRef();

  const emojis = ['😊', '😂', '🤣', '❤️', '👍', '🔥', '🎉', '✨', '🚀', '😍', '🤔', '😢', '🙌', '👏', '💡', '💯', '🌟', '👀', '✔️', '❌', '👋', '😎', '🤩', '🎈', '⚡', '☕', '🍕', '💻', '📈', '📌', '📎', '🔒', '🔔', '💬', '📢', '💼', '🤝', '👑', '🌈', '💪'];

  const initials = influencer.name ? influencer.name.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase() : 'IP';
  const avatarUrl = influencer.profilePic || influencer.profileImage || influencer.avatarUrl || null;

  const load = async () => {
    try {
      const res = await axios.get(`${ADMIN_BASE}/chat/${influencer._id}?markRead=true`, auth());
      setMessages(res.data.messages || []);
    } catch (err) {
      console.error('Failed to load chat messages', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    isInitialLoadRef.current = true;
    load();
    const t = setInterval(load, 3000);
    return () => {
      clearInterval(t);
      attachments.forEach(a => {
        if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
      });
    };
  }, [influencer._id]);

  useEffect(() => {
    if (loading) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    
    const scrollToBottom = () => {
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = scrollContainerRef.current.scrollHeight;
      }
    };

    if (isInitialLoadRef.current) {
      scrollToBottom();
      const t1 = setTimeout(scrollToBottom, 50);
      const t2 = setTimeout(scrollToBottom, 150);
      const t3 = setTimeout(scrollToBottom, 350);
      isInitialLoadRef.current = false;
      return () => {
        clearTimeout(t1);
        clearTimeout(t2);
        clearTimeout(t3);
      };
    } else {
      const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
      if (distanceFromBottom <= 150) {
        scrollToBottom();
      }
    }
  }, [messages, loading]);

  const handleScroll = () => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    setShowJumpBtn(distanceFromBottom > 250);
  };

  const scrollToLatest = () => {
    const container = scrollContainerRef.current;
    if (!container) return;
    container.scrollTo({
      top: container.scrollHeight,
      behavior: 'smooth'
    });
    setShowJumpBtn(false);
  };

  const handleSend = async (e) => {
    if (e) e.preventDefault();
    if (!inputValue.trim() && attachments.length === 0) return;
    setUploading(true);
    setUploadError('');

    try {
      let uploadedAttachments = [];
      if (attachments.length > 0) {
        const uploadPromises = attachments.map(async (att) => {
          const formData = new FormData();
          formData.append('file', att.file);
          const res = await fetch(`${ADMIN_BASE}/chat/upload`, {
            method: 'POST',
            body: formData,
            headers: {
              'Authorization': `Bearer ${localStorage.getItem('super_admin_token')}`
            }
          });
          if (!res.ok) {
            const errText = await res.text();
            throw new Error(`Upload failed: ${errText}`);
          }
          const data = await res.json();
          return data.attachment;
        });
        uploadedAttachments = await Promise.all(uploadPromises);
      }

      const res = await axios.post(`${ADMIN_BASE}/chat/${influencer._id}`, {
        text: inputValue.trim(),
        attachments: uploadedAttachments
      }, auth());

      if (res.data.ok) {
        setMessages(prev => [...prev, res.data.message]);
        setInputValue('');
        attachments.forEach(a => {
          if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
        });
        setAttachments([]);
      }
    } catch (err) {
      console.error('Failed to send admin message', err);
      setUploadError('Upload failed. Try again.');
    } finally {
      setUploading(false);
    }
  };

  const handleFileChange = (e) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    setAttachmentError('');

    const newAttachments = [];
    for (const file of files) {
      if (file.size > 20 * 1024 * 1024) {
        setAttachmentError('Maximum attachment size is 20 MB.');
        continue;
      }
      const previewUrl = file.type.startsWith('image/') ? URL.createObjectURL(file) : null;
      newAttachments.push({
        id: Math.random().toString(36).substring(2),
        file,
        name: file.name,
        size: file.size,
        type: file.type,
        previewUrl
      });
    }

    setAttachments(prev => [...prev, ...newAttachments]);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const removeAttachment = (id) => {
    setAttachments(prev => {
      const target = prev.find(a => a.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter(a => a.id !== id);
    });
  };

  const formatTime = (isoString) => {
    if (!isoString) return 'Just now';
    try {
      const d = new Date(isoString);
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return 'Just now';
    }
  };

  let lastDateLabel = '';

  return (
    <div className="fixed inset-0 z-50 overflow-hidden">
      {/* Backdrop */}
      <div 
        className="absolute inset-0 bg-slate-900/35 backdrop-blur-xs transition-opacity duration-300"
        onClick={onClose}
      />
      
      {/* Sliding Drawer Panel */}
      <div className="absolute inset-y-0 right-0 max-w-md w-full bg-white shadow-2xl flex flex-col h-full border-l border-gray-150/75 z-10">
        
        {/* Support Header: soft light blue bg, vertical padding, bottom border */}
        <div className="p-5 border-b border-gray-250/80 flex-shrink-0 bg-[#EEF4FB] flex items-center justify-between gap-3 relative overflow-hidden">
          <div className="flex items-center gap-3.5 min-w-0 relative z-10">
            {avatarUrl ? (
              <img src={avatarUrl} alt={influencer.name} className="h-11 w-11 rounded-full object-cover border border-gray-200 flex-shrink-0" />
            ) : (
              <div className="h-11 w-11 rounded-full bg-white border border-slate-200/50 text-[#033A66] flex items-center justify-center font-bold text-xs select-none flex-shrink-0">
                {initials}
              </div>
            )}
            <div className="min-w-0 text-left">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-extrabold text-gray-900 text-sm leading-snug">{influencer.name || '(no name)'}</h3>
                <span className={`inline-flex items-center text-[9px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-full border ${STATUS_CLS[influencer.status]}`}>
                  {influencer.status}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 font-medium truncate mt-0.5">{influencer.email}</p>
            </div>
          </div>
          <button onClick={onClose} className="relative z-10 text-gray-400 hover:text-gray-650 hover:bg-white/50 p-2 rounded-full transition flex-shrink-0 focus:outline-none">
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        {/* Message Area */}
        <div ref={scrollContainerRef} onScroll={handleScroll} className="flex-1 overflow-y-auto p-5 space-y-3 bg-gray-50/40 relative">
          {loading ? (
            <div className="text-center py-8 text-gray-400 text-xs">Loading chat history...</div>
          ) : messages.length === 0 ? (
            <div className="text-center py-12 text-gray-400 text-xs">No messages yet. Send a message to start chatting!</div>
          ) : (
            messages.map((m, idx) => {
              const dateLabel = getMessageDateLabel(m.createdAt);
              const showDivider = dateLabel !== lastDateLabel;
              lastDateLabel = dateLabel;

              return (
                <React.Fragment key={m._id || idx}>
                  {showDivider && <DateSeparator label={dateLabel} />}
                  <div 
                    className={`flex gap-2 max-w-[85%] ${m.sender === 'admin' ? 'ml-auto flex-row-reverse' : 'mr-auto'}`}
                  >
                    {m.sender !== 'admin' && (
                      <div className="h-7 w-7 rounded-full bg-[#033A66]/10 text-[#033A66] border border-[#033A66]/20 flex items-center justify-center text-[9px] font-extrabold flex-shrink-0 mt-0.5">
                        {initials}
                      </div>
                    )}
                    <div>
                      <div 
                        className={`rounded-2xl px-3 py-2 text-xs leading-relaxed shadow-sm ${
                          m.sender === 'admin' 
                            ? 'bg-[#033A66] text-white rounded-tr-none' 
                            : 'bg-white text-gray-800 rounded-tl-none border border-gray-200/40'
                        }`}
                      >
                        {m.text && <p className="break-words whitespace-pre-wrap">{m.text}</p>}
                        {m.attachments && m.attachments.map((att, attIdx) => {
                          const isImg = /\.(jpg|jpeg|png|gif|webp)$/i.test(att.name) || (att.fileType && att.fileType.startsWith('image/'));
                          if (isImg) {
                            return (
                              <div 
                                key={attIdx} 
                                className="mt-2 max-w-[200px] cursor-pointer group relative overflow-hidden rounded-xl border border-gray-150/40"
                                onClick={() => setPreviewImage(`${API_URL}${att.url}`)}
                              >
                                <img src={`${API_URL}${att.url}`} alt={att.name} className="max-h-36 object-cover rounded-xl transition-transform duration-200 group-hover:scale-102" />
                                <div className="absolute inset-0 bg-black/0 group-hover:bg-black/5 transition-colors duration-200" />
                              </div>
                            );
                          } else {
                            return (
                              <div 
                                key={attIdx} 
                                className={`mt-2 border rounded-xl p-2 flex items-center justify-between gap-3 max-w-[240px] shadow-2xs ${
                                  m.sender === 'admin' 
                                    ? 'bg-[#022A4C]/60 border-slate-700/30 text-white' 
                                    : 'bg-slate-50 border-gray-200/60 text-gray-800'
                                }`}
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="text-lg flex-shrink-0">📄</span>
                                  <div className="min-w-0 text-left">
                                    <p className="text-[11px] font-bold truncate leading-snug">{att.name}</p>
                                    <p className={`text-[9px] mt-0.5 font-medium ${m.sender === 'admin' ? 'text-blue-200/70' : 'text-gray-400'}`}>
                                      {(att.size / (1024 * 1024)).toFixed(2)} MB
                                    </p>
                                  </div>
                                </div>
                                <a
                                  href={`${API_URL}${att.url}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  download={att.name}
                                  className={`text-[10px] font-bold transition-colors flex-shrink-0 focus:outline-none ${
                                    m.sender === 'admin' ? 'text-orange-400 hover:text-orange-300' : 'text-[#F97316] hover:text-[#EA580C]'
                                  }`}
                                >
                                  Download
                                </a>
                              </div>
                            );
                          }
                        })}
                      </div>
                      <p className={`text-[9px] text-gray-400 mt-1 ${m.sender === 'admin' ? 'text-right' : 'text-left'}`}>
                        {formatTime(m.createdAt)}
                      </p>
                    </div>
                  </div>
                </React.Fragment>
              );
            })
          )}
          <div ref={messagesEndRef} />
        </div>

        {/* Floating Jump to Latest button */}
        {showJumpBtn && (
          <div className="absolute bottom-24 right-6 z-20 animate-fade-in">
            <button
              type="button"
              onClick={scrollToLatest}
              className="bg-[#033A66] hover:bg-[#022A4C] text-white p-2.5 rounded-full shadow-lg transition-all duration-200 flex items-center justify-center active:scale-95 focus:outline-none"
            >
              <ChevronDown className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Removable Attachment Chip Block */}
        {attachments.length > 0 && (
          <div className="px-5 py-2.5 border-t border-gray-100 bg-[#F8FAFC]/90 flex flex-col gap-2 flex-shrink-0 animate-slide-in max-h-36 overflow-y-auto">
            {attachments.map((att) => (
              <div key={att.id} className="flex items-center justify-between gap-2 text-[11px] text-gray-600 font-bold bg-white p-2 border border-gray-150/70 rounded-xl shadow-2xs">
                <div className="flex items-center gap-2 min-w-0">
                  {att.previewUrl ? (
                    <img src={att.previewUrl} alt={att.name} className="h-8 w-8 object-cover rounded-lg flex-shrink-0 border border-gray-100" />
                  ) : (
                    <span className="text-lg flex-shrink-0">📄</span>
                  )}
                  <div className="min-w-0 text-left">
                    <p className="truncate font-semibold text-gray-700">{att.name}</p>
                    <p className="text-[9px] text-gray-400 mt-0.5 font-medium">{(att.size / (1024 * 1024)).toFixed(2)} MB</p>
                  </div>
                </div>
                <button 
                  type="button" 
                  onClick={() => removeAttachment(att.id)}
                  className="text-gray-400 hover:text-gray-650 hover:bg-slate-200/50 p-1.5 rounded-full transition flex-shrink-0 focus:outline-none"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Attachment Error Message Block */}
        {attachmentError && (
          <div className="px-5 py-2.5 border-t border-red-100 bg-red-50/50 flex items-center justify-between gap-2 flex-shrink-0 text-[11px] text-red-500 font-bold animate-slide-in">
            <span className="truncate">{attachmentError}</span>
            <button 
              type="button" 
              onClick={() => setAttachmentError('')}
              className="text-red-400 hover:text-red-650 hover:bg-red-100/50 p-1 rounded-full transition flex-shrink-0 focus:outline-none"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Upload Error Message Block */}
        {uploadError && (
          <div className="px-5 py-2.5 border-t border-red-100 bg-red-50/50 flex items-center justify-between gap-2 flex-shrink-0 text-[11px] text-red-500 font-bold animate-slide-in">
            <span className="truncate">{uploadError}</span>
            <button 
              type="button" 
              onClick={() => setUploadError('')}
              className="text-red-400 hover:text-red-650 hover:bg-red-100/50 p-1 rounded-full transition flex-shrink-0 focus:outline-none"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Hidden File Input */}
        <input 
          type="file" 
          ref={fileInputRef} 
          onChange={handleFileChange} 
          className="hidden" 
          accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip,.txt"
          multiple
        />

        {/* Message Input Composer Area */}
        <div className="p-4 border-t border-gray-150/70 bg-white flex flex-col gap-3 flex-shrink-0 relative">
          <div className="flex items-center gap-2">
            
            {/* Attachment Button */}
            <button 
              type="button" 
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="p-2 text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-50 transition-colors focus:outline-none disabled:opacity-50"
              title="Add attachment"
            >
              <Paperclip className="h-4.5 w-4.5" />
            </button>
            
            {/* Emoji Button & Picker */}
            <div className="relative">
              <button 
                type="button" 
                onClick={() => setShowEmojiPicker(!showEmojiPicker)}
                disabled={uploading}
                className={`p-2 rounded-lg hover:bg-gray-50 transition-colors focus:outline-none disabled:opacity-50 ${showEmojiPicker ? 'text-[#F97316] bg-gray-50' : 'text-gray-400 hover:text-gray-600'}`}
                title="Add emoji"
              >
                <Smile className="h-4.5 w-4.5" />
              </button>
              {showEmojiPicker && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setShowEmojiPicker(false)} />
                  <div className="absolute bottom-12 left-0 bg-white border border-gray-200 rounded-2xl shadow-xl p-2.5 z-40 grid grid-cols-8 gap-1.5 w-72">
                    {emojis.map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        onClick={() => {
                          setInputValue(prev => prev + emoji);
                          setShowEmojiPicker(false);
                        }}
                        className="text-base p-1 hover:bg-slate-50 rounded-lg transition-colors flex items-center justify-center focus:outline-none"
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>

            {/* Input Box */}
            <input 
              type="text" 
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') handleSend(e); }}
              disabled={uploading}
              placeholder={uploading ? "Uploading attachments..." : "Type your message..."}
              className="flex-1 px-4 py-2.5 text-xs bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:border-[#F97316] focus:ring-1 focus:ring-[#F97316] text-gray-700 font-medium placeholder-gray-400 transition-all disabled:opacity-75"
            />
            
            {/* Orange Send Button */}
            <button 
              type="button"
              onClick={handleSend}
              disabled={uploading}
              className={`p-2.5 text-white rounded-xl transition-all shadow-xs flex-shrink-0 flex items-center justify-center active:scale-95 focus:outline-none ${
                uploading ? 'bg-gray-450 cursor-not-allowed' : 'bg-[#F97316] hover:bg-[#EA580C]'
              }`}
            >
              {uploading ? (
                <div className="flex items-center gap-1">
                  <span className="h-3 w-3 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  <span className="text-[10px] font-bold">Uploading...</span>
                </div>
              ) : (
                <Send className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Image Preview Modal Overlay */}
      {previewImage && (
        <div className="fixed inset-0 z-55 bg-black/85 flex items-center justify-center p-4" onClick={() => setPreviewImage(null)}>
          <img src={previewImage} alt="Preview" className="max-w-full max-h-[90vh] rounded-xl object-contain shadow-2xl animate-scale-up" />
          <button className="absolute top-4 right-4 text-white hover:text-gray-300 p-2 rounded-full hover:bg-white/10 transition-colors focus:outline-none">
            <X className="h-6 w-6" />
          </button>
        </div>
      )}
    </div>
  );
};

export default Influencers;
