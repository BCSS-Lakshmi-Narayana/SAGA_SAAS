import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { 
  Briefcase, Plus, X, ExternalLink, Search, Filter, RefreshCw, 
  AlertCircle, Eye, MessageSquare, Send, Calendar, CheckCircle2, 
  ArrowLeft, Paperclip, Clipboard, Folder, Link as LinkIcon, 
  DollarSign, UserCheck, ShieldAlert, Award, ListChecks, Info, Clock,
  Sparkles, Check, Bookmark, FileText, Upload
} from 'lucide-react';
import inf, { API_URL } from './api';
import { useTheme } from './ThemeContext';

const ORANGE = '#F97316';
const ORANGE_HOVER = '#EA580C';

const STATUS_CLASSES = {
  'Assigned': 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/20 dark:text-blue-400 dark:border-blue-800/30',
  'In Progress': 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/20 dark:text-amber-400 dark:border-amber-800/30',
  'Submitted': 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/20 dark:text-indigo-400 dark:border-indigo-800/30',
  'Under Review': 'bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/20 dark:text-purple-400 dark:border-purple-800/30',
  'Revision Requested': 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/20 dark:text-red-400 dark:border-red-800/30',
  'Approved': 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/20 dark:text-emerald-400 dark:border-emerald-800/30',
  'Completed': 'bg-green-50 text-green-700 border-green-200 dark:bg-green-950/20 dark:text-green-400 dark:border-green-800/30',
};

const Assignments = () => {
  const { theme } = useTheme();
  const navigate = useNavigate();
  const [assignments, setAssignments] = useState([]);
  const [posts, setPosts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  
  // View states
  const [activeView, setActiveView] = useState('list'); // 'list' | 'detail'
  const [selectedAssignment, setSelectedAssignment] = useState(null);
  const [logPostFor, setLogPostFor] = useState(null);

  // Search & Filter states
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('All');
  const [brandFilter, setBrandFilter] = useState('All');
  const [sortBy, setSortBy] = useState('Newest');

  // Log post form states
  const [postPlatform, setPostPlatform] = useState('Instagram');
  const [postUrl, setPostUrl] = useState('');
  const [postReach, setPostReach] = useState('');
  const [postLikes, setPostLikes] = useState('');
  const [postComments, setPostComments] = useState('');
  const [loggingPost, setLoggingPost] = useState(false);
  const [logError, setLogError] = useState('');

  const load = async () => {
    setLoading(true);
    setErr('');
    try {
      const [aRes, pRes] = await Promise.all([
        inf.get('/assignments'), 
        inf.get('/posts').catch(() => ({ data: { posts: [] } }))
      ]);
      setAssignments(aRes.data.assignments || []);
      setPosts(pRes.data.posts || []);
    } catch (e) {
      setErr(e.response?.data?.message || 'Unable to load assignments.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const postsFor = (assignmentId) => posts.filter((p) => String(p.assignmentId) === String(assignmentId));

  const getFilteredAssignments = () => {
    let list = [...assignments];
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      list = list.filter(a => 
        (a.campaign?.title || '').toLowerCase().includes(q) ||
        (a.campaign?.description || '').toLowerCase().includes(q) ||
        (a.campaign?.tenantName || '').toLowerCase().includes(q)
      );
    }
    if (statusFilter !== 'All') {
      list = list.filter(a => (a.status || '').toLowerCase() === statusFilter.toLowerCase());
    }
    if (brandFilter !== 'All') {
      list = list.filter(a => (a.campaign?.tenantName || '').toLowerCase() === brandFilter.toLowerCase());
    }
    list.sort((x, y) => {
      if (sortBy === 'Newest') return new Date(y.createdAt).getTime() - new Date(x.createdAt).getTime();
      if (sortBy === 'Deadline') {
        const dX = x.campaign?.deadline ? new Date(x.campaign.deadline).getTime() : 0;
        const dY = y.campaign?.deadline ? new Date(y.campaign.deadline).getTime() : 0;
        return dX - dY;
      }
      if (sortBy === 'Recently Updated') return new Date(y.updatedAt || y.createdAt).getTime() - new Date(x.updatedAt || x.createdAt).getTime();
      return 0;
    });
    return list;
  };

  const getUniqueBrands = () => {
    const brands = assignments.map(a => a.campaign?.tenantName).filter(Boolean);
    return ['All', ...new Set(brands)];
  };

  const getRemainingDays = (deadlineStr) => {
    if (!deadlineStr) return { days: 0, text: 'No deadline', isOverdue: false };
    const diff = new Date(deadlineStr).getTime() - Date.now();
    const days = Math.ceil(diff / (1000 * 3600 * 24));
    if (days < 0) return { days, text: `${Math.abs(days)} days overdue`, isOverdue: true };
    if (days === 0) return { days, text: 'Due today', isOverdue: false };
    if (days === 1) return { days, text: '1 day left', isOverdue: false };
    return { days, text: `${days} days left`, isOverdue: false };
  };

  const submitLogPost = async (e) => {
    e.preventDefault();
    if (!postUrl.trim()) {
      setLogError('Please enter the live post URL.');
      return;
    }
    setLoggingPost(true);
    setLogError('');
    try {
      await inf.post('/posts', {
        assignmentId: logPostFor._id,
        platform: postPlatform,
        postUrl,
        reach: Number(postReach) || 0,
        likes: Number(postLikes) || 0,
        comments: Number(postComments) || 0,
      });
      setPostUrl('');
      setPostReach('');
      setPostLikes('');
      setPostComments('');
      setLogPostFor(null);
      load();
    } catch (e2) {
      setLogError(e2.response?.data?.message || 'Failed to submit post log details.');
    } finally {
      setLoggingPost(false);
    }
  };

  const filteredAssignments = getFilteredAssignments();
  const uniqueBrands = getUniqueBrands();

  // Statistics calculation from live data
  const statActive = assignments.filter(a => a.status === 'Assigned' || a.status === 'In Progress').length;
  const statPending = assignments.filter(a => a.status === 'Submitted' || a.status === 'Under Review').length;
  const statCompleted = assignments.filter(a => a.status === 'Completed' || a.status === 'Approved').length;
  const statDueThisWeek = assignments.filter(a => {
    if (!a.campaign?.deadline) return false;
    const diff = new Date(a.campaign.deadline).getTime() - Date.now();
    const days = diff / (1000 * 3600 * 24);
    return days >= 0 && days <= 7;
  }).length;

  if (activeView === 'detail' && selectedAssignment) {
    const a = selectedAssignment;
    const isFixed = a.campaign?.offerType === 'fixed';
    const amountVal = isFixed ? a.campaign.fixedAmount : (a.bid?.amount || 0);
    const deadlineInfo = getRemainingDays(a.campaign?.deadline);
    const loggedPosts = postsFor(a._id);

    return (
      <div className="space-y-6 max-w-6xl mx-auto animate-fade-in text-slate-800 dark:text-slate-100 pb-16 text-left">
        <div className="flex items-center gap-3">
          <button onClick={() => setActiveView('list')}
            className="p-2 border border-gray-250 hover:bg-gray-50 dark:hover:bg-slate-800 rounded-xl text-gray-500 transition cursor-pointer" title="Back to workspace">
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div>
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Workspace / Assignment Tracker</p>
            <h2 className="font-extrabold text-2xl text-gray-900 dark:text-slate-100 mt-1">{a.campaign?.title}</h2>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
          <div className="lg:col-span-2 space-y-6">
            <div className="bg-white dark:bg-[#162033] rounded-xl border border-[#EAECEF] dark:border-slate-800 p-8 shadow-xs space-y-4">
              <h3 className="font-semibold text-lg text-gray-900 dark:text-slate-100">Campaign Guidelines</h3>
              <p className="text-sm text-gray-600 dark:text-slate-350 leading-relaxed whitespace-pre-line">{a.campaign?.description}</p>
            </div>

            <div className="bg-white dark:bg-[#162033] rounded-xl border border-[#EAECEF] dark:border-slate-800 p-8 shadow-xs space-y-5">
              <div className="flex justify-between items-center pb-2 border-b border-slate-50 dark:border-slate-800">
                <h3 className="font-semibold text-lg text-gray-900 dark:text-slate-100">Submitted Deliverables ({loggedPosts.length})</h3>
                {a.status !== 'Completed' && (
                  <button onClick={() => setLogPostFor(a)}
                    className="flex items-center gap-1.5 h-8.5 px-3 rounded-lg bg-[#F97316] hover:bg-[#EA580C] text-white text-xs font-semibold transition cursor-pointer">
                    <Plus className="h-3.5 w-3.5" /> Submit Link
                  </button>
                )}
              </div>

              {!loggedPosts.length ? (
                <p className="text-xs text-gray-400 py-2">No live post URLs logged for this assignment yet.</p>
              ) : (
                <div className="space-y-3.5">
                  {loggedPosts.map((post) => (
                    <div key={post._id} className="p-4 bg-slate-50/10 dark:bg-slate-900/10 rounded-xl border border-slate-100 dark:border-slate-800 flex items-center justify-between gap-4 text-xs font-semibold">
                      <div className="space-y-1 min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-slate-800 dark:text-slate-200 uppercase tracking-wider">{post.platform}</span>
                          <span className="text-[9px] text-gray-400 font-bold">{formatDate(post.createdAt)}</span>
                        </div>
                        <a href={post.postUrl} target="_blank" rel="noreferrer"
                          className="text-blue-600 dark:text-blue-400 hover:underline block truncate font-medium">{post.postUrl}</a>
                      </div>

                      <div className="flex items-center gap-6 flex-shrink-0 text-left">
                        <div>
                          <span className="text-[9px] text-gray-400 uppercase tracking-wider block">Reach</span>
                          <span className="text-xs font-bold text-gray-905 dark:text-slate-200">{post.reach?.toLocaleString() || 0}</span>
                        </div>
                        <div>
                          <span className="text-[9px] text-gray-400 uppercase tracking-wider block">Likes</span>
                          <span className="text-xs font-bold text-gray-905 dark:text-slate-200">{post.likes?.toLocaleString() || 0}</span>
                        </div>
                        <div>
                          <span className="text-[9px] text-gray-400 uppercase tracking-wider block">Comments</span>
                          <span className="text-xs font-bold text-gray-905 dark:text-slate-200">{post.comments?.toLocaleString() || 0}</span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="space-y-6">
            <div className="bg-white dark:bg-[#162033] rounded-xl border border-[#EAECEF] dark:border-slate-800 p-6 shadow-xs space-y-5">
              <div className="flex justify-between items-start">
                <span className={`inline-flex px-2.5 py-0.5 rounded text-[9px] font-bold uppercase border ${STATUS_CLASSES[a.status]}`}>
                  {a.status}
                </span>
                <span className="text-xs font-bold text-gray-900 dark:text-slate-100">₹{amountVal.toLocaleString()}</span>
              </div>

              <div className="border-t border-slate-50 dark:border-slate-800 pt-4 space-y-3.5 text-xs font-semibold">
                <div className="flex justify-between">
                  <span className="text-gray-400 font-normal">Brand sponsor</span>
                  <span className="text-gray-805 dark:text-slate-100">{a.campaign?.tenantName}</span>
                </div>
                <div className="flex justify-between border-t border-slate-50 dark:border-slate-800 pt-3">
                  <span className="text-gray-400 font-normal">Timeframe deadline</span>
                  <span className={deadlineInfo.isOverdue ? 'text-red-500 font-bold' : ''}>{deadlineInfo.text}</span>
                </div>
                <div className="flex justify-between border-t border-slate-50 dark:border-slate-800 pt-3">
                  <span className="text-gray-400 font-normal">Offer structure</span>
                  <span className="capitalize">{a.campaign?.offerType} payout</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-6xl mx-auto animate-fade-in text-slate-800 dark:text-slate-100 pb-16 text-left relative">
      
      {/* 1. Refined Shrunk Hero Container Section - CTA buttons removed */}
      <div 
        className="rounded-xl p-6 md:p-8 shadow-xs relative overflow-hidden flex flex-col md:flex-row md:items-center justify-between gap-6 border border-[#E8ECF2] dark:border-slate-800"
        style={{
          boxShadow: '0 4px 16px rgba(15, 23, 42, 0.01)',
          background: theme === 'dark' 
            ? 'radial-gradient(circle at 10% 20%, #152033 0%, transparent 40%), radial-gradient(circle at 50% 50%, #0F172A 0%, #0B1220 100%)'
            : '#FFFFFF'
        }}
      >
        <div className="space-y-2 text-left z-10 max-w-3xl">
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[9px] font-bold uppercase bg-slate-500/10 text-slate-500 tracking-wider">
            <span>Workspace</span>
          </div>
          <h1 className="text-2xl font-extrabold text-[#0F172A] dark:text-slate-100 tracking-tight leading-tight">
            Assignments
          </h1>
          <p className="text-xs text-[#64748B] dark:text-[#94A3B8] font-medium leading-relaxed">
            Manage campaign deliverables, deadlines and submissions.
          </p>
        </div>
      </div>

      {/* 2. Redesigned Stats Cards - Height ~96px, Left Icon Circle, Muted Colors */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard 
          label="Active" 
          value={statActive} 
          subtitle="Current assignments" 
          icon={Briefcase} 
          iconBgClass="bg-blue-500/10" 
          iconTextClass="text-blue-500" 
        />
        <StatCard 
          label="Pending Review" 
          value={statPending} 
          subtitle="Awaiting review" 
          icon={Clock} 
          iconBgClass="bg-amber-500/10" 
          iconTextClass="text-amber-500" 
        />
        <StatCard 
          label="Completed" 
          value={statCompleted} 
          subtitle="Approved deliverables" 
          icon={CheckCircle2} 
          iconBgClass="bg-green-500/10" 
          iconTextClass="text-green-500" 
        />
        <StatCard 
          label="Due This Week" 
          value={statDueThisWeek} 
          subtitle="Approaching deadline" 
          icon={Calendar} 
          iconBgClass="bg-red-500/10" 
          iconTextClass="text-red-500" 
        />
      </div>

      {/* 5. Cohesive Filter Toolbar */}
      <div className="bg-[#F8FAFC] dark:bg-[#162033] p-4 rounded-xl border border-[#EAECEF] dark:border-slate-800 flex flex-col lg:flex-row gap-5 items-center shadow-xs">
        {/* Search */}
        <div className="relative flex-1 w-full lg:max-w-md">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-450 pointer-events-none" />
          <input 
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search campaigns..."
            className="w-full h-10 pl-10 pr-4 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl focus:outline-none text-gray-700 dark:text-slate-200 transition"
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
              <option value="Assigned">Assigned</option>
              <option value="In Progress">In Progress</option>
              <option value="Submitted">Submitted</option>
              <option value="Under Review">Under Review</option>
              <option value="Approved">Approved</option>
              <option value="Completed">Completed</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <span>Brand:</span>
            <select
              value={brandFilter}
              onChange={(e) => setBrandFilter(e.target.value)}
              className="portal-select h-10 text-xs border border-gray-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 focus:outline-none cursor-pointer font-semibold text-gray-700 dark:text-slate-200"
            >
              {uniqueBrands.map(b => (
                <option key={b} value={b}>{b === 'All' ? 'All Brands' : b}</option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2">
            <span>Sort:</span>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              className="portal-select h-10 text-xs border border-gray-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 focus:outline-none cursor-pointer font-semibold text-gray-700 dark:text-slate-200"
            >
              <option value="Newest">Newest</option>
              <option value="Deadline">Deadline</option>
              <option value="Recently Updated">Recently Updated</option>
            </select>
          </div>
        </div>
      </div>

      {/* Assignments list or Full-Width Redesigned Empty State */}
      {loading ? (
        <div className="flex items-center justify-center py-16">
          <div className="h-8 w-8 rounded-full border-4 border-gray-200 border-t-orange-500 animate-spin" />
        </div>
      ) : err ? (
        <div className="bg-white dark:bg-[#162033] rounded-xl border border-red-150 p-12 text-center shadow-xs max-w-xl mx-auto my-12 space-y-5">
          <div className="h-16 w-16 bg-red-50 dark:bg-red-950/20 border border-red-100 rounded-2xl text-red-500 flex items-center justify-center mx-auto shadow-xs">
            <AlertCircle className="h-8 w-8" />
          </div>
          <div className="space-y-2">
            <h3 className="font-semibold text-lg text-gray-900 dark:text-slate-100">Failed to load assignments</h3>
            <p className="text-xs text-gray-450 dark:text-slate-400 max-w-sm mx-auto leading-relaxed">
              {err || 'An error occurred while fetching your active deliverables. Please try again.'}
            </p>
          </div>
          <div className="pt-2">
            <button 
              type="button"
              onClick={load}
              className="inline-flex h-9 px-4 rounded-lg font-bold text-xs bg-[#0F172A] hover:bg-slate-800 text-white transition items-center justify-center gap-2 shadow-xs cursor-pointer"
            >
              <RefreshCw className="h-4 w-4" />
              <span>Retry</span>
            </button>
          </div>
        </div>
      ) : !filteredAssignments.length ? (
        /* Redesigned Empty State - Centered, badge removed, 12px border radius */
        <div className="space-y-6 animate-fade-in">
          <div 
            className="rounded-xl p-8 md:p-10 shadow-xs flex flex-col lg:flex-row items-center justify-between gap-8 border text-left"
            style={{
              border: '1px solid rgba(148, 163, 184, 0.12)',
              boxShadow: '0 4px 16px rgba(15, 23, 42, 0.01)',
              background: theme === 'dark'
                ? 'linear-gradient(135deg, #162033 0%, #0F172A 100%)'
                : 'linear-gradient(135deg, #FFFFFF 0%, #FFFDFB 50%, #FAFCFF 100%)'
            }}
          >
            {/* Left Column: Modern clipboard illustration (shrunked size) */}
            <div className="w-full lg:w-1/4 flex justify-center">
              <div className="h-20 w-20 bg-[#FFF7ED] dark:bg-orange-950/20 border border-orange-100 dark:border-orange-900/30 rounded-2xl flex items-center justify-center text-[#F97316] shadow-xs relative">
                <Clipboard className="h-9 w-9" />
              </div>
            </div>

            {/* Right Column: Copy details & Actions */}
            <div className="flex-1 space-y-4">
              <div>
                <h3 className="font-semibold text-lg text-gray-900 dark:text-slate-100">No Active Assignments</h3>
                <p className="text-xs text-gray-450 dark:text-slate-400 font-semibold leading-relaxed mt-2 max-w-xl">
                  Once a proposal is accepted, your deliverables and deadlines will appear here.
                </p>
              </div>
              
              <div className="flex items-center gap-6 pt-1">
                <button 
                  onClick={() => navigate('/influencer/auctions')}
                  className="h-11 px-6 rounded-xl font-semibold text-xs text-white bg-[#F97316] hover:bg-[#EA580C] dark:bg-[#2563EB] dark:hover:bg-[#3b82f6] transition shadow-xs cursor-pointer flex items-center gap-1.5"
                >
                  <Briefcase className="h-4 w-4" />
                  <span>Browse Campaigns</span>
                </button>
                <button 
                  onClick={() => navigate('/influencer/bids')}
                  className="h-11 px-6 rounded-xl font-semibold text-xs border border-slate-200 dark:border-slate-700 text-gray-700 dark:text-slate-250 bg-white dark:bg-slate-800 hover:bg-gray-50 dark:hover:bg-slate-700 transition cursor-pointer flex items-center gap-1.5"
                >
                  <Folder className="h-3.5 w-3.5" />
                  <span>View My Bids</span>
                </button>
              </div>
            </div>
          </div>

          {/* Workflow Timeline Illustration */}
          <div className="bg-white dark:bg-[#162033] rounded-xl border border-gray-150 dark:border-slate-800 p-8 shadow-xs space-y-6 text-left">
            <h4 className="font-semibold text-sm text-gray-800 dark:text-slate-200 uppercase tracking-wider">Assignment Lifecycle Timeline</h4>
            <div className="flex flex-col md:flex-row items-center justify-between gap-6 relative">
              <WorkflowStep num="1" title="Bid Submitted" desc="Valuation pitch proposed" />
              <div className="hidden md:block h-0.5 flex-1 bg-slate-100 dark:bg-slate-800" />
              <WorkflowStep num="2" title="Accepted" desc="Valuation proposal accepted" />
              <div className="hidden md:block h-0.5 flex-1 bg-slate-100 dark:bg-slate-800" />
              <WorkflowStep num="3" title="Assignment" desc="Contract assignment released" />
              <div className="hidden md:block h-0.5 flex-1 bg-slate-100 dark:bg-slate-800" />
              <WorkflowStep num="4" title="Deliverables" desc="Upload links & screenshot guides" />
              <div className="hidden md:block h-0.5 flex-1 bg-slate-100 dark:bg-slate-800" />
              <WorkflowStep num="5" title="Brand Review" desc="Sponsor audits live content" />
              <div className="hidden md:block h-0.5 flex-1 bg-slate-100 dark:bg-slate-800" />
              <WorkflowStep num="6" title="Completed" desc="Approved and payout released" />
            </div>
          </div>

          {/* Helpful Tips Card */}
          <div className="bg-white dark:bg-[#162033] rounded-xl border border-gray-150 dark:border-slate-800 p-8 shadow-xs space-y-4 text-left">
            <h4 className="font-semibold text-sm text-gray-800 dark:text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
              <Sparkles className="h-4.5 w-4.5 text-[#F97316]" />
              <span>Tips for Faster Campaign Completion</span>
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
              <div className="p-4 bg-slate-50/40 dark:bg-slate-900/20 border border-slate-100 dark:border-slate-800 rounded-xl">
                <span className="text-xs font-bold text-gray-800 dark:text-slate-250 block">1. Upload Before Deadlines</span>
                <p className="text-[10px] text-gray-450 dark:text-slate-400 mt-1 font-medium leading-normal">Submit drafts early to allow time for sponsor review cycle.</p>
              </div>
              <div className="p-4 bg-slate-50/40 dark:bg-slate-900/20 border border-slate-100 dark:border-slate-800 rounded-xl">
                <span className="text-xs font-bold text-gray-800 dark:text-slate-250 block">2. Keep File Names Organized</span>
                <p className="text-[10px] text-gray-450 dark:text-slate-400 mt-1 font-medium leading-normal">Structure assets clearly to prevent delivery confusion.</p>
              </div>
              <div className="p-4 bg-slate-50/40 dark:bg-slate-900/20 border border-slate-100 dark:border-slate-800 rounded-xl">
                <span className="text-xs font-bold text-gray-800 dark:text-slate-250 block">3. Respond Quickly</span>
                <p className="text-[10px] text-gray-450 dark:text-slate-400 mt-1 font-medium leading-normal">Reply immediately to brand sponsor revision requests.</p>
              </div>
              <div className="p-4 bg-slate-50/40 dark:bg-slate-900/20 border border-slate-100 dark:border-slate-800 rounded-xl">
                <span className="text-xs font-bold text-gray-800 dark:text-slate-250 block">4. Check Requirements</span>
                <p className="text-[10px] text-gray-450 dark:text-slate-400 mt-1 font-medium leading-normal">Audit briefs and brand guidelines carefully before filming.</p>
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* ── Premium Assignment Workspace Cards: 2-col grid ── */
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {filteredAssignments.map((a) => {
            const isFixed    = a.campaign?.offerType === 'fixed';
            const amountVal  = isFixed ? (a.campaign?.fixedAmount || 0) : (a.bid?.amount || 0);
            const deadlineInfo = getRemainingDays(a.campaign?.deadline);
            const loggedPosts  = postsFor(a._id);

            /* ── Assignment short ID ── */
            const asnId = `ASN-${String(a._id).slice(-5).toUpperCase()}`;

            /* ── Deliverables summary from mediaType ── */
            const deliverablesSummary = (() => {
              const mt = a.campaign?.mediaType;
              if (mt === 'video') return '1 Reel · 2 Stories';
              if (mt === 'image') return '1 Carousel · 2 Stories';
              return '1 Main Post · 2 Stories';
            })();

            /* ── Current stage derived from status ── */
            const currentStage = (() => {
              const s = a.status;
              if (s === 'Assigned')           return 'Awaiting Brief';
              if (s === 'In Progress')        return 'Filming / Content Creation';
              if (s === 'Submitted')          return 'Deliverables Submitted';
              if (s === 'Under Review')       return 'Brand Review';
              if (s === 'Revision Requested') return 'Revision Requested';
              if (s === 'Approved')           return 'Sponsor Approved';
              if (s === 'Completed')          return 'Completed & Paid';
              return s;
            })();

            /* ── Progress % from status ── */
            const progressPct = (() => {
              const s = a.status;
              if (s === 'Assigned')           return 10;
              if (s === 'In Progress')        return 40;
              if (s === 'Submitted')          return 65;
              if (s === 'Under Review')       return 75;
              if (s === 'Revision Requested') return 55;
              if (s === 'Approved')           return 90;
              if (s === 'Completed')          return 100;
              return 0;
            })();

            /* ── Progress bar color ── */
            const barColor = (() => {
              if (progressPct === 100)     return '#22C55E'; // green
              if (a.status === 'Revision Requested') return '#F97316'; // orange
              if (progressPct >= 65)       return '#3B82F6'; // blue
              return '#F97316';                               // orange default
            })();

            /* ── Last updated "X ago" ── */
            const lastUpdatedAgo = (() => {
              const ts = a.updatedAt || a.createdAt;
              if (!ts) return 'Unknown';
              const diffMs = Date.now() - new Date(ts).getTime();
              const mins   = Math.floor(diffMs / 60000);
              if (mins < 60)    return `${mins}m ago`;
              const hrs = Math.floor(mins / 60);
              if (hrs < 24)     return `${hrs}h ago`;
              const days = Math.floor(hrs / 24);
              if (days === 1)   return '1 day ago';
              if (days < 30)    return `${days} days ago`;
              return `${Math.floor(days / 30)} month(s) ago`;
            })();

            /* ── Due date label ── */
            const dueDateLabel = a.campaign?.deadline
              ? new Date(a.campaign.deadline).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
              : 'No deadline set';

            const statusCls = STATUS_CLASSES[a.status] || STATUS_CLASSES['Assigned'];

            return (
              <div
                key={a._id}
                className="group bg-white dark:bg-[#162033] rounded-2xl border border-[#EAECEF] dark:border-slate-800 shadow-xs hover:shadow-md hover:-translate-y-0.5 transition-all duration-300 flex flex-col overflow-hidden text-left"
              >
                {/* ── Card Header ── */}
                <div className="flex items-start justify-between gap-3 px-6 pt-5 pb-4 border-b border-slate-100 dark:border-slate-800">
                  <div className="flex-1 min-w-0 space-y-1">
                    {/* Assignment ID */}
                    <p className="text-[10px] font-bold text-gray-400 dark:text-slate-500 uppercase tracking-widest">
                      {asnId}
                    </p>
                    {/* Campaign Name */}
                    <h3 className="font-bold text-base text-gray-900 dark:text-slate-100 leading-snug truncate">
                      {a.campaign?.title || 'Active Collaboration'}
                    </h3>
                    {/* Brand + Deliverables */}
                    <p className="text-[11px] font-semibold text-gray-400 dark:text-slate-500">
                      {a.campaign?.tenantName || 'Brand Sponsor'}
                      <span className="mx-1.5 text-gray-300 dark:text-slate-700">·</span>
                      {deliverablesSummary}
                    </p>
                  </div>

                  {/* Status Badge */}
                  <span className={`flex-shrink-0 inline-flex px-2.5 py-1 rounded-full text-[9px] font-bold uppercase tracking-wide border mt-0.5 ${statusCls}`}>
                    {a.status}
                  </span>
                </div>

                {/* ── Card Body ── */}
                <div className="px-6 py-4 space-y-4 flex-1">

                  {/* Due Date + Stage row */}
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-0.5">
                      <p className="text-[9px] font-bold text-gray-400 dark:text-slate-500 uppercase tracking-wider flex items-center gap-1">
                        <Calendar className="h-3 w-3" /> Due Date
                      </p>
                      <p className={`text-xs font-semibold ${deadlineInfo.isOverdue ? 'text-red-500 dark:text-red-400' : 'text-gray-800 dark:text-slate-200'}`}>
                        {dueDateLabel}
                      </p>
                      {deadlineInfo.isOverdue ? (
                        <p className="text-[9px] font-bold text-red-400 uppercase">Overdue</p>
                      ) : (
                        <p className="text-[9px] text-gray-400 dark:text-slate-500 font-medium">{deadlineInfo.text}</p>
                      )}
                    </div>

                    <div className="space-y-0.5">
                      <p className="text-[9px] font-bold text-gray-400 dark:text-slate-500 uppercase tracking-wider flex items-center gap-1">
                        <ListChecks className="h-3 w-3" /> Current Stage
                      </p>
                      <p className="text-xs font-semibold text-gray-800 dark:text-slate-200 leading-snug">
                        {currentStage}
                      </p>
                    </div>
                  </div>

                  {/* Progress Bar */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <p className="text-[9px] font-bold text-gray-400 dark:text-slate-500 uppercase tracking-wider">Progress</p>
                      <span className="text-[10px] font-bold tabular-nums" style={{ color: barColor }}>
                        {progressPct}%
                      </span>
                    </div>
                    <div className="h-2 w-full bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all duration-500"
                        style={{ width: `${progressPct}%`, background: barColor }}
                      />
                    </div>
                    <p className="text-[9px] text-gray-400 dark:text-slate-500 font-medium">
                      {loggedPosts.length} deliverable{loggedPosts.length !== 1 ? 's' : ''} submitted
                    </p>
                  </div>

                  {/* Budget */}
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-gray-600 dark:text-slate-400">
                    <DollarSign className="h-3.5 w-3.5 text-emerald-500 flex-shrink-0" />
                    <span>Contract Budget:</span>
                    <span className="font-bold text-gray-900 dark:text-slate-100">
                      ₹{amountVal.toLocaleString('en-IN')}
                    </span>
                  </div>
                </div>

                {/* ── Card Footer ── */}
                <div className="flex items-center justify-between px-6 py-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/20">
                  {/* Last updated */}
                  <p className="text-[10px] font-medium text-gray-400 dark:text-slate-500 flex items-center gap-1">
                    <Clock className="h-3 w-3" />
                    Updated {lastUpdatedAgo}
                  </p>

                  {/* CTA */}
                  <button
                    onClick={() => handleViewDetails(a)}
                    className="h-8.5 px-4 rounded-xl font-bold text-xs text-white bg-[#F97316] hover:bg-[#EA580C] dark:bg-[#2563EB] dark:hover:bg-[#3b82f6] transition shadow-xs cursor-pointer flex items-center gap-1.5 active:scale-95"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    View Details
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Log Post Link Modal */}
      {logPostFor && (
        <div className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4 overflow-y-auto backdrop-blur-xs">
          <div className="absolute inset-0 cursor-default" onClick={() => setLogPostFor(null)} />
          
          <form 
            onSubmit={submitLogPost}
            className="relative bg-white dark:bg-[#162033] rounded-[24px] shadow-2xl border border-gray-150 dark:border-slate-800 w-full max-w-md overflow-hidden flex flex-col z-10 text-left animate-fade-in"
          >
            <div className="px-6 py-5 border-b border-gray-150 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-extrabold text-gray-900 dark:text-slate-100">Log Live Deliverable Link</h3>
                <p className="text-[10px] text-gray-455 dark:text-slate-455 mt-0.5">{logPostFor.campaign?.title}</p>
              </div>
              <button type="button" onClick={() => setLogPostFor(null)} className="text-gray-400 hover:text-gray-600 p-2 rounded-xl hover:bg-gray-100 dark:hover:bg-slate-800 transition cursor-pointer">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="space-y-2">
                <label className="text-xs font-bold text-gray-600 dark:text-slate-400 uppercase tracking-wide">Platform</label>
                <select 
                  value={postPlatform}
                  onChange={(e) => setPostPlatform(e.target.value)}
                  className="w-full h-11 px-3.5 text-sm border border-gray-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 focus:outline-none"
                >
                  <option value="Instagram">Instagram</option>
                  <option value="Youtube">YouTube</option>
                  <option value="Twitter">Twitter/X</option>
                  <option value="Facebook">Facebook</option>
                  <option value="Linkedin">LinkedIn</option>
                </select>
              </div>

              <div className="space-y-2">
                <label className="text-xs font-bold text-gray-600 dark:text-slate-400 uppercase tracking-wide">Post URL</label>
                <input 
                  type="text" 
                  required 
                  value={postUrl}
                  onChange={(e) => setPostUrl(e.target.value)}
                  placeholder="https://instagram.com/p/..."
                  className="w-full h-11 px-3.5 text-sm border border-gray-202 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 focus:outline-none focus:border-[#F97316]" 
                />
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="space-y-2">
                  <label className="text-[10px] font-bold text-gray-500 uppercase">Reach</label>
                  <input type="number" min={0} value={postReach} onChange={(e) => setPostReach(e.target.value)}
                    className="w-full h-11 px-2.5 text-sm border border-gray-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 focus:outline-none" />
                </div>
                <div className="space-y-2">
                  <label className="text-[10px] font-bold text-gray-500 uppercase">Likes</label>
                  <input type="number" min={0} value={postLikes} onChange={(e) => setPostLikes(e.target.value)}
                    className="w-full h-11 px-2.5 text-sm border border-gray-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 focus:outline-none" />
                </div>
                <div className="space-y-2">
                  <label className="text-[10px] font-bold text-gray-500 uppercase">Comments</label>
                  <input type="number" min={0} value={postComments} onChange={(e) => setPostComments(e.target.value)}
                    className="w-full h-11 px-2.5 text-sm border border-gray-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 focus:outline-none" />
                </div>
              </div>

              {logError && (
                <div className="text-xs font-semibold text-red-555 dark:text-red-405 bg-red-50 dark:bg-red-955/20 border border-red-100 dark:border-red-800/30 p-2.5 rounded-lg flex items-center gap-1.5">
                  <AlertCircle className="h-4 w-4" /> <span>{logError}</span>
                </div>
              )}
            </div>

            <div className="px-6 py-4 border-t border-gray-100 dark:border-slate-800 flex justify-end gap-3 bg-slate-50 dark:bg-slate-900/10">
              <button type="button" onClick={() => setLogPostFor(null)} className="h-10 px-4 rounded-xl border border-gray-200 dark:border-slate-800 text-xs font-bold text-gray-500 bg-white dark:bg-slate-800 hover:bg-gray-50 dark:hover:bg-slate-700 transition cursor-pointer">
                Cancel
              </button>
              <button type="submit" disabled={loggingPost} className="h-10 px-5 rounded-xl font-bold text-xs text-white bg-[#F97316] hover:bg-[#EA580C] dark:bg-[#2563EB] dark:hover:bg-[#3b82f6] transition shadow-xs cursor-pointer flex items-center gap-1.5">
                <Paperclip className="h-4 w-4" /> <span>{loggingPost ? 'Logging...' : 'Log Post'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

    </div>
  );
};

const StatCard = ({ label, value, subtitle, icon: Icon, iconBgClass, iconTextClass }) => (
  <div className="bg-white dark:bg-[#162033] pl-7 pr-4.5 py-4.5 rounded-xl border border-[#EAECEF] dark:border-slate-800 shadow-xs flex items-center gap-[18px] text-left transition-all duration-300 hover:-translate-y-0.5 min-h-[96px]">
    <div className={`h-10 w-10 rounded-full ${iconBgClass} ${iconTextClass} flex items-center justify-center flex-shrink-0`}>
      <Icon className="h-5 w-5" />
    </div>
    <div className="space-y-0.5 min-w-0">
      <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 block truncate leading-tight">{label}</span>
      <span className="text-xl font-bold text-gray-905 dark:text-slate-100 block leading-none">{value}</span>
      <span className="text-[10px] text-gray-400 dark:text-slate-500 block truncate font-medium mt-1">{subtitle}</span>
    </div>
  </div>
);

const WorkflowStep = ({ num, title, desc }) => (
  <div className="flex flex-col items-center text-center max-w-[140px] space-y-2 opacity-50 dark:opacity-40">
    <div className="h-9 w-9 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center text-xs font-bold text-gray-500 dark:text-slate-400">
      {num}
    </div>
    <div className="space-y-0.5">
      <p className="text-[11px] font-bold text-gray-800 dark:text-slate-200">{title}</p>
      <p className="text-[9px] text-gray-400 dark:text-slate-500 leading-tight">{desc}</p>
    </div>
  </div>
);

export default Assignments;
