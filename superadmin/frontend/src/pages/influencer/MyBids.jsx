import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Trash2, Search, X, Eye, Edit3, Gavel, Calendar, Clock,
  CheckCircle, XCircle, AlertCircle, Sparkles, Send, Plus
} from 'lucide-react';
import inf from './api';
import { useTheme } from './ThemeContext';
import { useRegisterRefresh } from '../../components/PageRefresh';
import ConfirmDialog from '../../components/ConfirmDialog';
import { readProposal, proposalDetails } from '../../components/bidProposal';

const STATUS_CLS = {
  Active: 'bg-blue-50 text-blue-800 border-blue-200 dark:bg-blue-950/20 dark:text-blue-400 dark:border-blue-800/30',
  Awarded: 'bg-green-50 text-green-800 border-green-200 dark:bg-green-950/20 dark:text-green-400 dark:border-green-800/30',
  Lost: 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/20 dark:text-red-400 dark:border-red-800/30',
  Withdrawn: 'bg-slate-50 text-slate-500 border-slate-200 dark:bg-slate-900 dark:text-slate-400 dark:border-slate-800',
};

// Display labels for the bid enum (Active | Awarded | Lost | Withdrawn). A bid goes
// `Lost` when the admin awarded another creator — no rejection is ever recorded against
// it, so it must not be labelled as one.
const getStatusLabel = (status) => {
  if (status === 'Active') return 'Pending';
  if (status === 'Awarded') return 'Accepted';
  if (status === 'Lost') return 'Not Selected';
  return status; // Withdrawn
};

// The campaign brief rides along with every bid (`bid.campaign`); it is only ever
// missing when the campaign itself was deleted, which is worth saying explicitly.
const campaignName = (campaign) => campaign?.title || 'Campaign no longer available';

const formatDate = (isoString) => {
  if (!isoString) return '—';
  try {
    const d = new Date(isoString);
    const day = d.getDate();
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const month = months[d.getMonth()];
    const year = d.getFullYear();
    const hours = d.getHours().toString().padStart(2, '0');
    const minutes = d.getMinutes().toString().padStart(2, '0');
    return `${day} ${month} ${year} · ${hours}:${minutes}`;
  } catch {
    return '—';
  }
};

const MyBids = () => {
  const { theme } = useTheme();
  const navigate = useNavigate();
  const [bids, setBids] = useState([]);
  const [loading, setLoading] = useState(true);
  
  // Toolbar states
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('All');
  const [sortBy, setSortBy] = useState('Latest');

  // Modal states
  const [selectedBid, setSelectedBid] = useState(null);
  const [showDetailsModal, setShowDetailsModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);

  // Edit bid modal form states
  const [editAmount, setEditAmount] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editTimeline, setEditTimeline] = useState('');
  const [editPortfolio, setEditPortfolio] = useState('');
  const [editSimilar, setEditSimilar] = useState('');
  const [editFollowers, setEditFollowers] = useState('');
  const [editLikes, setEditLikes] = useState('');
  const [editComments, setEditComments] = useState('');
  const [savingBid, setSavingBid] = useState(false);
  const [editError, setEditError] = useState('');

  // Withdraw confirmation (see confirmWithdraw).
  const [withdrawTarget, setWithdrawTarget] = useState(null);
  const [withdrawBusy, setWithdrawBusy] = useState(false);
  const [withdrawErr, setWithdrawErr] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const res = await inf.get('/bids');
      setBids(res.data.bids || []);
    } catch (err) {
      console.error('Failed to load bids', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  // load() fetches every bid and reads no state; search, status and sort are all
  // applied client-side in getFilteredBids(), so the closure has nothing to stale on.
  useRegisterRefresh(() => load(), []);

  // Withdrawing takes the creator out of the running for good, so it confirms in the
  // centered dialog and — unlike before — surfaces a failed delete instead of logging
  // it to a console the creator will never open.
  const confirmWithdraw = async () => {
    if (!withdrawTarget) return;
    setWithdrawBusy(true);
    setWithdrawErr('');
    try {
      await inf.delete(`/bids/${withdrawTarget._id}`);
      setWithdrawTarget(null);
      load();
    } catch (err) {
      setWithdrawErr(err.response?.data?.message || 'Could not withdraw this bid.');
    } finally {
      setWithdrawBusy(false);
    }
  };

  const handleViewDetails = (bid) => {
    setSelectedBid(bid);
    setShowDetailsModal(true);
  };

  const handleEditBid = (bid) => {
    setSelectedBid(bid);
    // Each part of the proposal gets its own box. Bids saved in the old packed format
    // are unpacked by readProposal, so editing one no longer means editing the raw
    // "Proposal Pitch: …\nExpected Timeline: …" string by hand.
    const saved = readProposal(bid);
    setEditAmount(bid.amount || '');
    setEditNote(saved.pitch);
    setEditTimeline(saved.timeline);
    setEditPortfolio(saved.portfolio);
    setEditSimilar(saved.similarCampaigns);
    setEditFollowers(bid.declaredFollowers || '');
    setEditLikes(bid.declaredLikes || '');
    setEditComments(bid.declaredComments || '');
    setEditError('');
    setShowEditModal(true);
  };

  const submitEdit = async (e) => {
    e.preventDefault();
    // A fixed-price offer is accepted at the published payout — only the pitch and
    // declared stats can be revised, so the amount is left out of the payload.
    const isFixedOffer = selectedBid?.campaign?.offerType === 'fixed';
    if (!isFixedOffer && (!editAmount || Number(editAmount) <= 0)) {
      setEditError('Please enter a valid bid amount.');
      return;
    }
    setSavingBid(true);
    setEditError('');
    try {
      await inf.put(`/bids/${selectedBid._id}`, {
        ...(isFixedOffer ? {} : { amount: Number(editAmount) }),
        note: editNote,
        timeline: editTimeline,
        portfolio: editPortfolio,
        similarCampaigns: editSimilar,
        declaredFollowers: Number(editFollowers) || 0,
        declaredLikes: Number(editLikes) || 0,
        declaredComments: Number(editComments) || 0,
      });
      setShowEditModal(false);
      load();
    } catch (err) {
      setEditError(err.response?.data?.message || 'Failed to update bid details.');
    } finally {
      setSavingBid(false);
    }
  };

  const getFilteredBids = () => {
    let list = [...bids];
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      list = list.filter(b =>
        (b.campaign?.title || '').toLowerCase().includes(q) ||
        (b.campaign?.description || '').toLowerCase().includes(q) ||
        (b.note || '').toLowerCase().includes(q)
      );
    }
    if (statusFilter !== 'All') {
      list = list.filter(b => {
        const lbl = getStatusLabel(b.status).toLowerCase();
        return lbl === statusFilter.toLowerCase();
      });
    }
    list.sort((x, y) => {
      if (sortBy === 'Latest') return new Date(y.createdAt).getTime() - new Date(x.createdAt).getTime();
      if (sortBy === 'Oldest') return new Date(x.createdAt).getTime() - new Date(y.createdAt).getTime();
      if (sortBy === 'Highest Bid') return (y.amount || 0) - (x.amount || 0);
      if (sortBy === 'Lowest Bid') return (x.amount || 0) - (y.amount || 0);
      return 0;
    });
    return list;
  };

  const filteredBids = getFilteredBids();

  // Statistics calculation from live data
  const statSubmitted = bids.length;
  const statPending = bids.filter(b => b.status === 'Active').length;
  const statAccepted = bids.filter(b => b.status === 'Awarded').length;
  const statNotSelected = bids.filter(b => b.status === 'Lost').length;

  return (
    <div className="space-y-6 max-w-6xl mx-auto animate-fade-in text-slate-800 dark:text-slate-100 pb-16 text-left relative">
      
      {/* 1. Subtle White Hero Container Section */}
      <div 
        className="rounded-2xl p-6 md:p-8 shadow-xs relative overflow-hidden flex flex-col md:flex-row md:items-center justify-between gap-6 border border-[#E8ECF2] dark:border-slate-800"
        style={{
          boxShadow: '0 4px 16px rgba(15, 23, 42, 0.01)',
          background: theme === 'dark' 
            ? 'radial-gradient(circle at 10% 20%, #152033 0%, transparent 40%), radial-gradient(circle at 50% 50%, #0F172A 0%, #0B1220 100%)'
            : '#FFFFFF'
        }}
      >
        <div className="space-y-2 text-left z-10 max-w-3xl">
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[9px] font-bold uppercase bg-slate-500/10 text-slate-500 tracking-wider">
            <span>Proposals</span>
          </div>
          <h1 className="text-2xl font-extrabold text-[#0F172A] dark:text-slate-100 tracking-tight leading-tight">
            Campaign Proposals
          </h1>
          <p className="text-xs text-[#64748B] dark:text-[#94A3B8] font-medium leading-relaxed">
            Track every proposal you've submitted and monitor approvals, negotiations and results.
          </p>
        </div>
      </div>

      {/* 2. Redesigned Stats Cards - Height 90-100px, Left Icon Circle, Muted Colors */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard 
          label="Submitted" 
          value={statSubmitted} 
          subtitle="Bids submitted" 
          icon={Send} 
          iconBgClass="bg-blue-500/10" 
          iconTextClass="text-blue-500" 
        />
        <StatCard 
          label="Under Review" 
          value={statPending} 
          subtitle="Awaiting review" 
          icon={Clock} 
          iconBgClass="bg-amber-500/10" 
          iconTextClass="text-amber-500" 
        />
        <StatCard 
          label="Accepted" 
          value={statAccepted} 
          subtitle="Proposals approved" 
          icon={CheckCircle} 
          iconBgClass="bg-green-500/10" 
          iconTextClass="text-green-500" 
        />
        <StatCard
          label="Not Selected"
          value={statNotSelected}
          subtitle="Awarded to another creator"
          icon={XCircle}
          iconBgClass="bg-red-500/10" 
          iconTextClass="text-red-500" 
        />
      </div>

      {/* 5. Cohesive Filters Container */}
      <div className="bg-[#F8FAFC] dark:bg-[#162033] p-4 rounded-2xl border border-[#EAECEF] dark:border-slate-800 flex flex-col lg:flex-row gap-5 items-center shadow-xs">
        {/* Search */}
        <div className="relative flex-1 w-full lg:max-w-md">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-450 pointer-events-none" />
          <input 
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search proposals..."
            className="w-full h-10 pl-10 pr-4 text-xs bg-white dark:bg-slate-900 border border-slate-205 dark:border-slate-800 rounded-xl focus:outline-none text-gray-700 dark:text-slate-200 transition"
          />
        </div>

        {/* Dropdowns */}
        <div className="flex flex-wrap items-center gap-5 w-full lg:w-auto justify-start text-[10px] font-bold text-[#64748B] dark:text-[#94A3B8] tracking-wider uppercase">
          <div className="flex items-center gap-2">
            <span>Status:</span>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="portal-select h-10 text-xs border border-gray-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 focus:outline-none cursor-pointer font-semibold text-gray-700 dark:text-slate-200"
            >
              <option value="All">All Statuses</option>
              <option value="Pending">Pending</option>
              <option value="Accepted">Accepted</option>
              <option value="Not Selected">Not Selected</option>
              <option value="Withdrawn">Withdrawn</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <span>Sort:</span>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              className="portal-select h-10 text-xs border border-gray-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 focus:outline-none cursor-pointer font-semibold text-gray-700 dark:text-slate-200"
            >
              <option value="Latest">Latest</option>
              <option value="Oldest">Oldest</option>
              <option value="Highest Bid">Highest Bid</option>
              <option value="Lowest Bid">Lowest Bid</option>
            </select>
          </div>
        </div>
      </div>

      {/* Main Content Layout / Loading / Empty State */}
      {loading ? (
        <div className="flex items-center justify-center py-16">
          <div className="h-8 w-8 rounded-full border-4 border-gray-200 border-t-orange-500 animate-spin" />
        </div>
      ) : !filteredBids.length ? (
        /* Redesigned Empty State - Centered, badge removed, larger button */
        <div className="space-y-6">
          <div 
            className="rounded-2xl p-8 md:p-10 shadow-xs flex flex-col lg:flex-row items-center justify-between gap-8 border text-left"
            style={{
              border: '1px solid rgba(148, 163, 184, 0.12)',
              boxShadow: '0 4px 16px rgba(15, 23, 42, 0.01)',
              background: theme === 'dark'
                ? 'linear-gradient(135deg, #162033 0%, #0F172A 100%)'
                : 'linear-gradient(135deg, #FFFFFF 0%, #FFFDFB 50%, #FAFCFF 100%)'
            }}
          >
            {/* Left Column: Modern illustration icon container (reduced size) */}
            <div className="w-full lg:w-1/4 flex justify-center">
              <div className="h-20 w-20 bg-[#FFF7ED] dark:bg-orange-950/20 border border-orange-100 dark:border-orange-900/30 rounded-2xl flex items-center justify-center text-[#F97316] shadow-xs relative">
                <Gavel className="h-9 w-9" />
              </div>
            </div>

            {/* Right Column: Copywriting details & Actions */}
            <div className="flex-1 space-y-4">
              <div>
                <h3 className="font-semibold text-lg text-gray-900 dark:text-slate-100">No Campaign Proposals Yet</h3>
                <p className="text-xs text-gray-450 dark:text-slate-400 font-semibold leading-relaxed mt-2 max-w-xl">
                  You haven't submitted any proposals yet. Explore available opportunities and submit your first proposal.
                </p>
              </div>
              
              <div className="flex items-center gap-4.5 pt-1">
                <button 
                  onClick={() => navigate('/influencer/auctions')}
                  className="h-11 px-6 rounded-xl font-semibold text-xs text-white bg-[#F97316] hover:bg-[#EA580C] dark:bg-[#2563EB] dark:hover:bg-[#3b82f6] transition shadow-xs cursor-pointer flex items-center gap-1.5"
                >
                  <Plus className="h-4 w-4" />
                  <span>Find Campaigns</span>
                </button>
              </div>
            </div>
          </div>

          {/* Workflow Timeline Illustration */}
          <div className="bg-white dark:bg-[#162033] rounded-2xl border border-gray-150 dark:border-slate-800 p-8 shadow-xs space-y-6 text-left">
            <h4 className="font-semibold text-sm text-gray-800 dark:text-slate-200 uppercase tracking-wider">Proposal Pipeline Journey</h4>
            <div className="flex flex-col md:flex-row items-center justify-between gap-6 relative">
              <WorkflowStep num="1" title="Campaign Found" desc="Browse the open campaigns on Auctions" />
              <div className="hidden md:block h-0.5 flex-1 bg-slate-100 dark:bg-slate-800" />
              <WorkflowStep num="2" title="Bid Submitted" desc="Send your amount, pitch and declared stats" />
              <div className="hidden md:block h-0.5 flex-1 bg-slate-100 dark:bg-slate-800" />
              <WorkflowStep num="3" title="Pending" desc="Your bid stays editable until it is decided" />
              <div className="hidden md:block h-0.5 flex-1 bg-slate-100 dark:bg-slate-800" />
              <WorkflowStep num="4" title="Accepted" desc="The platform admin awards the campaign to you" />
              <div className="hidden md:block h-0.5 flex-1 bg-slate-100 dark:bg-slate-800" />
              <WorkflowStep num="5" title="Assignment" desc="The work order appears under Assignments" />
            </div>
          </div>

          {/* Helpful Tips Card */}
          <div className="bg-white dark:bg-[#162033] rounded-2xl border border-gray-150 dark:border-slate-800 p-8 shadow-xs space-y-4 text-left">
            <h4 className="font-semibold text-sm text-gray-800 dark:text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
              <Sparkles className="h-4.5 w-4.5 text-[#F97316]" />
              <span>Writing a Stronger Proposal</span>
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
              <div className="p-4 bg-slate-50/40 dark:bg-slate-900/20 border border-slate-100 dark:border-slate-800 rounded-xl">
                <span className="text-xs font-bold text-gray-800 dark:text-slate-250 block">1. Complete Profile</span>
                <p className="text-[10px] text-gray-450 dark:text-slate-400 mt-1 font-medium leading-normal">Fill in your niche, location and bio — the admin sees them when choosing a winner.</p>
              </div>
              <div className="p-4 bg-slate-50/40 dark:bg-slate-900/20 border border-slate-100 dark:border-slate-800 rounded-xl">
                <span className="text-xs font-bold text-gray-800 dark:text-slate-250 block">2. Use the Pitch Note</span>
                <p className="text-[10px] text-gray-450 dark:text-slate-400 mt-1 font-medium leading-normal">Link past work in your proposal note so the admin can see your track record.</p>
              </div>
              <div className="p-4 bg-slate-50/40 dark:bg-slate-900/20 border border-slate-100 dark:border-slate-800 rounded-xl">
                <span className="text-xs font-bold text-gray-800 dark:text-slate-250 block">3. Declare Real Stats</span>
                <p className="text-[10px] text-gray-450 dark:text-slate-400 mt-1 font-medium leading-normal">Followers, likes and comments are self-declared — keep them accurate and current.</p>
              </div>
              <div className="p-4 bg-slate-50/40 dark:bg-slate-900/20 border border-slate-100 dark:border-slate-800 rounded-xl">
                <span className="text-xs font-bold text-gray-800 dark:text-slate-250 block">4. Bid Before It Closes</span>
                <p className="text-[10px] text-gray-450 dark:text-slate-400 mt-1 font-medium leading-normal">Bidding shuts at the campaign's closing time — no new bid can be placed after that.</p>
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* ── Premium Proposals Table ── */
        <div className="bg-white dark:bg-[#162033] rounded-2xl border border-[#EAECEF] dark:border-slate-800 shadow-xs overflow-hidden">

          {/* Table header row — count + quick action */}
          <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 dark:border-slate-800">
            <p className="text-xs font-bold text-gray-500 dark:text-slate-400">
              {filteredBids.length} proposal{filteredBids.length !== 1 ? 's' : ''} found
            </p>
            <button
              onClick={() => navigate('/influencer/auctions')}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-xs font-semibold bg-[#F97316] hover:bg-[#EA580C] text-white transition cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" /> New Proposal
            </button>
          </div>

          {/* Scrollable table */}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left border-collapse">
              <thead>
                <tr className="bg-[#F8FAFC] dark:bg-slate-900/40">
                  <th className="px-6 py-3 text-[10px] font-bold text-gray-400 dark:text-slate-500 uppercase tracking-wider whitespace-nowrap">Campaign</th>
                  <th className="px-6 py-3 text-[10px] font-bold text-gray-400 dark:text-slate-500 uppercase tracking-wider whitespace-nowrap text-right">Bid Amount</th>
                  <th className="px-6 py-3 text-[10px] font-bold text-gray-400 dark:text-slate-500 uppercase tracking-wider whitespace-nowrap">Submitted</th>
                  <th className="px-6 py-3 text-[10px] font-bold text-gray-400 dark:text-slate-500 uppercase tracking-wider whitespace-nowrap">Status</th>
                  <th className="px-6 py-3 text-[10px] font-bold text-gray-400 dark:text-slate-500 uppercase tracking-wider whitespace-nowrap text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredBids.map((b, idx) => {
                  const campaignTitle = campaignName(b.campaign);
                  const statusLabel  = getStatusLabel(b.status);
                  const statusClass  = STATUS_CLS[b.status] || STATUS_CLS.Active;
                  const bidId        = `BID-${String(b._id).slice(-4).toUpperCase()}`;

                  /* Submitted date — short readable */
                  const submittedDate = (() => {
                    if (!b.createdAt) return '—';
                    const d = new Date(b.createdAt);
                    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
                  })();

                  return (
                    <tr
                      key={b._id}
                      className="group hover:bg-slate-50/60 dark:hover:bg-slate-900/30 transition-colors duration-150"
                    >
                      {/* Campaign column */}
                      <td className="px-6 py-4">
                        <p className="text-sm font-semibold text-gray-900 dark:text-slate-100 leading-tight max-w-[240px] truncate">
                          {campaignTitle}
                        </p>
                        <p className="text-[10px] font-bold text-gray-400 dark:text-slate-500 mt-0.5 tracking-wide">
                          {bidId}
                        </p>
                      </td>

                      {/* Bid Amount */}
                      <td className="px-6 py-4 text-right">
                        <span className="text-sm font-bold text-gray-900 dark:text-slate-100 tabular-nums">
                          ₹{Number(b.amount || 0).toLocaleString('en-IN')}
                        </span>
                      </td>

                      {/* Submitted date */}
                      <td className="px-6 py-4">
                        <span className="text-xs font-semibold text-gray-600 dark:text-slate-400 whitespace-nowrap">
                          {submittedDate}
                        </span>
                      </td>

                      {/* Status badge */}
                      <td className="px-6 py-4">
                        <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-[9px] font-bold uppercase tracking-wide border ${statusClass}`}>
                          {statusLabel}
                        </span>
                      </td>

                      {/* Actions */}
                      <td className="px-6 py-4">
                        <div className="flex items-center gap-1.5 justify-end">
                          <button
                            onClick={() => handleViewDetails(b)}
                            className="h-8 px-2.5 rounded-lg border border-gray-200 dark:border-slate-700 text-[11px] font-semibold text-gray-600 dark:text-slate-300 bg-white dark:bg-slate-800 hover:bg-gray-50 dark:hover:bg-slate-700 transition cursor-pointer flex items-center gap-1"
                          >
                            <Eye className="h-3.5 w-3.5 text-gray-400" /> Details
                          </button>
                          {b.status === 'Active' && (
                            <>
                              <button
                                onClick={() => handleEditBid(b)}
                                className="h-8 px-2.5 rounded-lg border border-gray-200 dark:border-slate-700 text-[11px] font-semibold text-gray-600 dark:text-slate-300 bg-white dark:bg-slate-800 hover:bg-gray-50 dark:hover:bg-slate-700 transition cursor-pointer flex items-center gap-1"
                              >
                                <Edit3 className="h-3.5 w-3.5 text-gray-400" /> Edit
                              </button>
                              <button
                                onClick={() => { setWithdrawErr(''); setWithdrawTarget(b); }}
                                className="h-8 px-2.5 rounded-lg border border-red-200 dark:border-red-800/40 text-[11px] font-semibold text-red-600 dark:text-red-400 bg-white dark:bg-slate-800 hover:bg-red-50 dark:hover:bg-red-950/20 transition cursor-pointer flex items-center gap-1"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Table footer */}
          <div className="px-6 py-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
            <p className="text-[10px] font-medium text-gray-400 dark:text-slate-500">
              Showing {filteredBids.length} of {bids.length} proposals
            </p>
            <p className="text-[10px] font-medium text-gray-400 dark:text-slate-500">
              Blura Saga · Creator Portal
            </p>
          </div>
        </div>
      )}

      {/* Details Dialog Modal */}
      {showDetailsModal && selectedBid && (
        <div className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4 overflow-y-auto backdrop-blur-xs">
          <div className="absolute inset-0 cursor-default" onClick={() => setShowDetailsModal(false)} />
          
          <div className="relative bg-white dark:bg-[#162033] rounded-[24px] shadow-2xl border border-gray-100 dark:border-slate-800 w-full max-w-lg overflow-hidden flex flex-col z-10 text-left animate-fade-in">
            <div className="px-6 py-5 border-b border-gray-100 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-extrabold text-gray-900 dark:text-slate-100">Proposal Details</h3>
                <p className="text-[10px] text-gray-450 mt-0.5">{campaignName(selectedBid.campaign)}</p>
              </div>
              <button onClick={() => setShowDetailsModal(false)} className="text-gray-400 hover:text-gray-600 p-2 rounded-xl hover:bg-gray-100 dark:hover:bg-slate-800 transition cursor-pointer">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-6 space-y-5">
              {/* Campaign this proposal was submitted against */}
              <div className="p-4 bg-slate-50/50 dark:bg-slate-900/40 rounded-xl border border-slate-100 dark:border-slate-800 space-y-2">
                <span className="text-[9px] font-bold text-gray-400 uppercase tracking-wider block">Campaign</span>
                <p className="text-sm font-bold text-gray-900 dark:text-slate-100 leading-snug">
                  {campaignName(selectedBid.campaign)}
                </p>
                {selectedBid.campaign?.description && (
                  <p className="text-[11px] text-gray-500 dark:text-slate-400 leading-relaxed line-clamp-3">
                    {selectedBid.campaign.description}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] font-semibold text-gray-400 pt-1">
                  {!!selectedBid.campaign?.platforms?.length && (
                    <span>{selectedBid.campaign.platforms.join(' · ')}</span>
                  )}
                  {selectedBid.campaign?.deadline && (
                    <span className="flex items-center gap-1">
                      <Calendar className="h-3 w-3" /> Due {formatDate(selectedBid.campaign.deadline).split(' ·')[0]}
                    </span>
                  )}
                  {selectedBid.campaign?.offerType === 'fixed' && !!selectedBid.campaign?.fixedAmount ? (
                    <span>Fixed payout ₹{Number(selectedBid.campaign.fixedAmount).toLocaleString('en-IN')}</span>
                  ) : !!selectedBid.campaign?.budgetMax && (
                    <span>Budget cap ₹{Number(selectedBid.campaign.budgetMax).toLocaleString('en-IN')}</span>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="p-3.5 bg-slate-50/50 dark:bg-slate-900/40 rounded-xl border border-slate-100 dark:border-slate-800">
                  <span className="text-[9px] font-bold text-gray-400 uppercase tracking-wider block">Your bid</span>
                  <span className="text-base font-bold text-gray-900 dark:text-slate-100 mt-1 block">₹{Number(selectedBid.amount || 0).toLocaleString()}</span>
                </div>
                <div className="p-3.5 bg-slate-50/50 dark:bg-slate-900/40 rounded-xl border border-slate-100 dark:border-slate-800">
                  <span className="text-[9px] font-bold text-gray-400 uppercase tracking-wider block">Status Review</span>
                  <span className="text-xs font-bold text-gray-800 dark:text-slate-200 mt-1.5 block">{getStatusLabel(selectedBid.status)}</span>
                </div>
              </div>

              <div className="space-y-2">
                <span className="text-[9px] font-bold text-gray-400 uppercase tracking-wider">Why you&rsquo;re a fit</span>
                <p className="text-xs text-gray-600 dark:text-slate-350 bg-slate-50/50 dark:bg-slate-900/40 p-4 rounded-xl border border-slate-100 dark:border-slate-800 whitespace-pre-line leading-relaxed font-normal">
                  {readProposal(selectedBid).pitch || 'No pitch written.'}
                </p>
              </div>

              {/* Only the parts that were actually filled in — an empty row here used to
                  read back as the literal "N/A" the old packed format stored. */}
              {proposalDetails(selectedBid).length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {proposalDetails(selectedBid).map(([label, value]) => (
                    <div key={label} className="p-3 bg-slate-50/50 dark:bg-slate-900/40 rounded-xl border border-slate-100 dark:border-slate-800 min-w-0">
                      <span className="text-[9px] font-bold text-gray-400 uppercase tracking-wider block">{label}</span>
                      <span className="text-xs text-gray-700 dark:text-slate-300 mt-1 block break-words">{value}</span>
                    </div>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-3 gap-2 border-t border-slate-100 dark:border-slate-800 pt-4">
                <div>
                  <span className="text-[9px] font-bold text-gray-400 uppercase tracking-wider block">Followers</span>
                  {/* Declared stats default to 0 server-side — nothing declared is "—", not zero reach. */}
                  <span className="text-xs font-bold text-gray-900 dark:text-slate-100 mt-1 block">{selectedBid.declaredFollowers ? selectedBid.declaredFollowers.toLocaleString('en-IN') : '—'}</span>
                </div>
                <div>
                  <span className="text-[9px] font-bold text-gray-400 uppercase tracking-wider block">Avg Likes</span>
                  <span className="text-xs font-bold text-gray-900 dark:text-slate-100 mt-1 block">{selectedBid.declaredLikes ? selectedBid.declaredLikes.toLocaleString('en-IN') : '—'}</span>
                </div>
                <div>
                  <span className="text-[9px] font-bold text-gray-400 uppercase tracking-wider block">Avg Comments</span>
                  <span className="text-xs font-bold text-gray-900 dark:text-slate-100 mt-1 block">{selectedBid.declaredComments ? selectedBid.declaredComments.toLocaleString('en-IN') : '—'}</span>
                </div>
              </div>
            </div>

            <div className="px-6 py-4 border-t border-gray-100 dark:border-slate-800 flex justify-end bg-slate-50 dark:bg-slate-900/10">
              <button onClick={() => setShowDetailsModal(false)} className="h-9 px-4 rounded-xl border border-gray-200 dark:border-slate-800 text-xs font-bold text-gray-500 bg-white hover:bg-gray-50 dark:hover:bg-slate-800 transition cursor-pointer">
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Proposal Modal */}
      {showEditModal && selectedBid && (
        <div className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4 overflow-y-auto backdrop-blur-xs">
          <div className="absolute inset-0 cursor-default" onClick={() => setShowEditModal(false)} />
          
          <form 
            onSubmit={submitEdit}
            className="relative bg-white dark:bg-[#162033] rounded-[24px] shadow-2xl border border-gray-100 dark:border-slate-800 w-full max-w-md overflow-hidden flex flex-col z-10 text-left animate-fade-in"
          >
            <div className="px-6 py-5 border-b border-gray-100 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-extrabold text-gray-900 dark:text-slate-100">Update your proposal</h3>
                <p className="text-[10px] text-gray-450 mt-0.5">{campaignName(selectedBid.campaign)}</p>
              </div>
              <button type="button" onClick={() => setShowEditModal(false)} className="text-gray-400 hover:text-gray-600 p-2 rounded-xl hover:bg-gray-100 dark:hover:bg-slate-800 transition cursor-pointer">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="space-y-2">
                <label className="text-xs font-bold text-gray-600 dark:text-slate-400 uppercase tracking-wide">Your bid (₹)</label>
                <input
                  type="number"
                  min={1}
                  required={selectedBid.campaign?.offerType !== 'fixed'}
                  disabled={selectedBid.campaign?.offerType === 'fixed'}
                  value={editAmount}
                  onChange={(e) => setEditAmount(e.target.value)}
                  className="w-full h-11 px-3.5 text-sm border border-gray-202 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 focus:outline-none focus:border-[#F97316] disabled:bg-slate-50 dark:disabled:bg-slate-900 disabled:text-gray-400"
                />
                {selectedBid.campaign?.offerType === 'fixed' && (
                  <p className="text-[10px] font-semibold text-gray-400">
                    Fixed-price offer — the payout is set on the campaign and cannot be changed.
                  </p>
                )}
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="space-y-2">
                  <label className="text-[10px] font-bold text-gray-500 uppercase">Followers</label>
                  <input type="number" min={0} value={editFollowers} onChange={(e) => setEditFollowers(e.target.value)}
                    className="w-full h-11 px-2.5 text-sm border border-gray-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 focus:outline-none" />
                </div>
                <div className="space-y-2">
                  <label className="text-[10px] font-bold text-gray-500 uppercase">Avg Likes</label>
                  <input type="number" min={0} value={editLikes} onChange={(e) => setEditLikes(e.target.value)}
                    className="w-full h-11 px-2.5 text-sm border border-gray-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 focus:outline-none" />
                </div>
                <div className="space-y-2">
                  <label className="text-[10px] font-bold text-gray-500 uppercase">Avg Comments</label>
                  <input type="number" min={0} value={editComments} onChange={(e) => setEditComments(e.target.value)}
                    className="w-full h-11 px-2.5 text-sm border border-gray-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 focus:outline-none" />
                </div>
              </div>

              <div className="space-y-2">
                <label className="text-xs font-bold text-gray-600 dark:text-slate-400 uppercase tracking-wide">Why you&rsquo;re a fit</label>
                <textarea
                  rows={4}
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                  maxLength={2000}
                  placeholder="Explain why your profile is a good match for this campaign..."
                  className="w-full text-xs border border-gray-202 dark:border-slate-700 rounded-xl p-3 bg-white dark:bg-slate-800 focus:outline-none focus:border-[#F97316]"
                />
              </div>

              {/* The same three boxes the proposal form has, so editing a bid can reach
                  every field of it rather than only the amount, stats and pitch. */}
              <div className="space-y-2">
                <label className="text-xs font-bold text-gray-600 dark:text-slate-400 uppercase tracking-wide">Expected timeline / delivery</label>
                <input type="text" value={editTimeline} onChange={(e) => setEditTimeline(e.target.value)} maxLength={300}
                  placeholder="e.g. 4 days after assets release"
                  className="w-full h-11 px-3.5 text-xs border border-gray-202 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 focus:outline-none focus:border-[#F97316]" />
              </div>

              <div className="space-y-2">
                <label className="text-xs font-bold text-gray-600 dark:text-slate-400 uppercase tracking-wide">Portfolio link references</label>
                <input type="url" value={editPortfolio} onChange={(e) => setEditPortfolio(e.target.value)} maxLength={500}
                  placeholder="https://..."
                  className="w-full h-11 px-3.5 text-xs border border-gray-202 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 focus:outline-none focus:border-[#F97316]" />
              </div>

              <div className="space-y-2">
                <label className="text-xs font-bold text-gray-600 dark:text-slate-400 uppercase tracking-wide">Similar collaborations</label>
                <input type="text" value={editSimilar} onChange={(e) => setEditSimilar(e.target.value)} maxLength={500}
                  placeholder="e.g. Brand Welfare 2025"
                  className="w-full h-11 px-3.5 text-xs border border-gray-202 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 focus:outline-none focus:border-[#F97316]" />
              </div>

              {editError && (
                <div className="text-xs font-semibold text-red-505 dark:text-red-400 bg-red-50 dark:bg-red-950/20 border border-red-100 dark:border-red-800/30 p-2.5 rounded-lg flex items-center gap-1.5">
                  <AlertCircle className="h-4 w-4" /> <span>{editError}</span>
                </div>
              )}
            </div>

            <div className="px-6 py-4 border-t border-gray-100 dark:border-slate-800 flex justify-end gap-3 bg-slate-50 dark:bg-slate-900/10">
              <button type="button" onClick={() => setShowEditModal(false)} className="h-10 px-4 rounded-xl border border-gray-200 dark:border-slate-800 text-xs font-bold text-gray-500 bg-white hover:bg-gray-50 dark:hover:bg-slate-800 transition cursor-pointer">
                Cancel
              </button>
              <button type="submit" disabled={savingBid} className="h-10 px-5 rounded-xl font-bold text-xs text-white bg-[#F97316] hover:bg-[#EA580C] dark:bg-[#2563EB] dark:hover:bg-[#3b82f6] transition shadow-xs cursor-pointer flex items-center gap-1.5">
                <Send className="h-4 w-4" /> <span>{savingBid ? 'Updating…' : 'Update proposal'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={!!withdrawTarget}
        tone="danger"
        icon={Trash2}
        title="Withdraw this bid?"
        description={withdrawTarget && (
          <span className="block space-y-2">
            <span className="block">
              Your ₹{Number(withdrawTarget.amount || 0).toLocaleString()} bid on{' '}
              <b className="text-gray-700 dark:text-slate-200">“{campaignName(withdrawTarget.campaign)}”</b> will be
              taken out of the running. You can bid again while the campaign is still open.
            </span>
            {withdrawErr && (
              <span className="block font-semibold text-red-600 dark:text-red-400">{withdrawErr}</span>
            )}
          </span>
        )}
        confirmLabel="Withdraw bid"
        busy={withdrawBusy}
        onCancel={() => { setWithdrawTarget(null); setWithdrawErr(''); }}
        onConfirm={confirmWithdraw}
      />
    </div>
  );
};

const StatCard = ({ label, value, subtitle, icon: Icon, iconBgClass, iconTextClass }) => (
  <div className="bg-white dark:bg-[#162033] pl-7 pr-4.5 py-4.5 rounded-2xl border border-[#EAECEF] dark:border-slate-800 shadow-xs flex items-center gap-[18px] text-left transition-all duration-300 hover:-translate-y-0.5 min-h-[96px]">
    <div className={`h-11 w-11 rounded-full ${iconBgClass} ${iconTextClass} flex items-center justify-center flex-shrink-0`}>
      <Icon className="h-5 w-5" />
    </div>
    <div className="space-y-0.5 min-w-0">
      <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 block truncate">{label}</span>
      <span className="text-xl font-bold text-gray-905 dark:text-slate-100 block leading-none">{value}</span>
      <span className="text-[10px] text-gray-400 dark:text-slate-500 block truncate font-medium mt-1">{subtitle}</span>
    </div>
  </div>
);

const WorkflowStep = ({ num, title, desc }) => (
  <div className="flex flex-col items-center text-center max-w-[150px] space-y-2 opacity-50 dark:opacity-40">
    <div className="h-9 w-9 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center text-xs font-bold text-gray-500 dark:text-slate-400">
      {num}
    </div>
    <div className="space-y-0.5">
      <p className="text-[11px] font-bold text-gray-800 dark:text-slate-200">{title}</p>
      <p className="text-[9px] text-gray-400 dark:text-slate-500 leading-tight">{desc}</p>
    </div>
  </div>
);

export default MyBids;
