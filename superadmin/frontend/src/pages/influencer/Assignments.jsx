import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { 
  Briefcase, Plus, X, ExternalLink, Search, Filter, RefreshCw, 
  AlertCircle, Eye, MessageSquare, Send, Calendar, CheckCircle2, 
  ArrowLeft, Paperclip, Clipboard, Folder, Link as LinkIcon, 
  DollarSign, UserCheck, ShieldAlert, Award, ListChecks, Info, Clock,
  Sparkles, Check, Bookmark, FileText, Upload, Copy, ChevronDown, ChevronUp
} from 'lucide-react';
import inf, { API_URL } from './api';
import { useTheme } from './ThemeContext';
// The one platform list the whole app shares, so a dropdown can never offer a
// network the product does not support. canonicalPlatform() also settles the
// X/Twitter split, so an override saved as "X" still matches a campaign platform
// stored as "Twitter".
import { SOCIAL_PLATFORMS, canonicalPlatform } from '../../components/socialPlatforms';
import PlatformBriefBoard from '../../components/PlatformBriefBoard';
// Shared with the super admin's campaign detail view so both show the same numbers.
import {
  statusLabel, contractAmount, formatDate, expectedDeliverables, assignmentProgress,
} from '../../components/assignmentProgress';
import { useRegisterRefresh } from '../../components/PageRefresh';
import ConfirmDialog from '../../components/ConfirmDialog';

const ORANGE = '#F97316';
const ORANGE_HOVER = '#EA580C';

// Keyed by statusLabel() output — the API's only assignment states are
// Assigned | InProgress | Completed, so there is nothing else to style.
const STATUS_CLASSES = {
  'Assigned': 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/20 dark:text-blue-400 dark:border-blue-800/30',
  'In Progress': 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/20 dark:text-amber-400 dark:border-amber-800/30',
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
  const [platformFilter, setPlatformFilter] = useState('All');
  const [sortBy, setSortBy] = useState('Newest');

  // Log post form states
  const [postPlatform, setPostPlatform] = useState('Instagram');
  const [postUrl, setPostUrl] = useState('');
  const [postReach, setPostReach] = useState('');
  const [postLikes, setPostLikes] = useState('');
  const [postComments, setPostComments] = useState('');
  const [postViews, setPostViews] = useState('');
  const [loggingPost, setLoggingPost] = useState(false);
  const [logError, setLogError] = useState('');
  // Screenshot OCR (PaddleOCR) auto-fill state.
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrNote, setOcrNote] = useState('');
  const [screenshotUrl, setScreenshotUrl] = useState('');
  const [ocrText, setOcrText] = useState('');
  // 'manual' until a screenshot pre-fills, then 'ocr'; flips to 'ocr_edited' on any edit.
  const [metricsSource, setMetricsSource] = useState('manual');

  // Upload a post screenshot → backend runs PaddleOCR → pre-fill the metric fields.
  const runScreenshotOcr = async (file) => {
    if (!file || !logPostFor) return;
    setOcrLoading(true); setOcrNote(''); setLogError('');
    try {
      const fd = new FormData();
      fd.append('file', file);
      const { data } = await inf.post(`/assignments/${logPostFor._id}/posts/extract-metrics`, fd, {
        headers: { 'Content-Type': 'multipart/form-data' }, timeout: 60000,
      });
      setScreenshotUrl(data.screenshotUrl || '');
      if (!data.ok) {
        setOcrNote(data.message || 'Auto-read is offline — please enter the numbers manually.');
        return;
      }
      const m = data.metrics || {};
      if (data.platform) setPostPlatform(data.platform);
      if (m.reach != null) setPostReach(String(m.reach));
      if (m.views != null) setPostViews(String(m.views));
      if (m.likes != null) setPostLikes(String(m.likes));
      if (m.comments != null) setPostComments(String(m.comments));
      setOcrText(data.text || '');
      setMetricsSource('ocr');
      const found = ['likes', 'comments', 'views', 'reach'].filter((k) => m[k] != null).length;
      setOcrNote(found ? `Auto-filled ${found} value(s) from your screenshot — please verify before submitting.` : 'Screenshot saved, but no numbers were detected — enter them manually.');
    } catch (e) {
      setOcrNote(e.response?.data?.message || 'Could not read the screenshot — please enter the numbers manually.');
    } finally {
      setOcrLoading(false);
    }
  };
  // Any manual edit after an OCR pre-fill downgrades the audit label to 'ocr_edited'.
  const onMetricEdit = (setter) => (val) => {
    setter(val);
    setMetricsSource((s) => (s === 'ocr' ? 'ocr_edited' : s));
  };

  // Marking the work delivered (only offered once every deliverable is in).
  const [completingId, setCompletingId] = useState(null);
  const [completeError, setCompleteError] = useState('');
  // Mark-as-completed confirmation (see confirmCompleted).
  const [completeTarget, setCompleteTarget] = useState(null);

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

  // load() re-fetches both assignments and posts and reads no state, so deps are
  // empty; an open detail view is re-synced by the effect on `assignments` below.
  useRegisterRefresh(() => load(), []);

  const postsFor = (assignmentId) => posts.filter((p) => String(p.assignmentId) === String(assignmentId));

  const handleViewDetails = (assignment) => {
    setSelectedAssignment(assignment);
    setActiveView('detail');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const backToList = () => {
    setActiveView('list');
    setSelectedAssignment(null);
    setLogPostFor(null); // never carry an open dialog back to the list
    setLogError('');
  };

  // Keep the open detail view in sync after a reload (e.g. once a post is logged).
  useEffect(() => {
    if (!selectedAssignment) return;
    const fresh = assignments.find((a) => String(a._id) === String(selectedAssignment._id));
    if (fresh && fresh !== selectedAssignment) setSelectedAssignment(fresh);
  }, [assignments]); // eslint-disable-line react-hooks/exhaustive-deps

  const getFilteredAssignments = () => {
    let list = [...assignments];
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      list = list.filter(a =>
        (a.campaign?.title || '').toLowerCase().includes(q) ||
        (a.campaign?.description || '').toLowerCase().includes(q) ||
        (a.campaign?.platforms || []).join(' ').toLowerCase().includes(q)
      );
    }
    if (statusFilter !== 'All') {
      list = list.filter(a => statusLabel(a.status).toLowerCase() === statusFilter.toLowerCase());
    }
    if (platformFilter !== 'All') {
      list = list.filter(a => (a.campaign?.platforms || []).some(p => p.toLowerCase() === platformFilter.toLowerCase()));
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

  const getUniquePlatforms = () => {
    const platforms = assignments.flatMap(a => a.campaign?.platforms || []).filter(Boolean);
    return ['All', ...new Set(platforms)];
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
      await inf.post(`/assignments/${logPostFor._id}/posts`, {
        platform: postPlatform,
        postUrl,
        reach: Number(postReach) || 0,
        likes: Number(postLikes) || 0,
        comments: Number(postComments) || 0,
        views: Number(postViews) || 0,
        screenshotUrl,
        metricsSource,
        ocrText,
      });
      resetLogPostForm();
      setLogPostFor(null);
      load();
    } catch (e2) {
      setLogError(e2.response?.data?.message || 'Failed to submit post log details.');
    } finally {
      setLoggingPost(false);
    }
  };

  const resetLogPostForm = () => {
    setPostUrl('');
    setPostReach('');
    setPostLikes('');
    setPostComments('');
    setPostViews('');
    setScreenshotUrl('');
    setOcrText('');
    setOcrNote('');
    setMetricsSource('manual');
  };
  const closeLogPost = () => { resetLogPostForm(); setLogPostFor(null); };

  // Built once and rendered by BOTH the list and the detail view — "Submit Link"
  // lives on the detail screen, so a modal rendered only in the list markup would
  // stay invisible until the user navigated back.
  const logPostModal = logPostFor && (
    <div className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4 overflow-y-auto backdrop-blur-xs">
      <div className="absolute inset-0 cursor-default" onClick={closeLogPost} />

      <form
        onSubmit={submitLogPost}
        className="relative bg-white dark:bg-[#162033] rounded-[24px] shadow-2xl border border-gray-150 dark:border-slate-800 w-full max-w-md overflow-hidden flex flex-col z-10 text-left animate-fade-in"
      >
        <div className="px-6 py-5 border-b border-gray-150 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h3 className="text-base font-extrabold text-gray-900 dark:text-slate-100">Log Live Deliverable Link</h3>
            <p className="text-[10px] text-gray-455 dark:text-slate-455 mt-0.5">{logPostFor.campaign?.title}</p>
          </div>
          <button type="button" onClick={closeLogPost} className="text-gray-400 hover:text-gray-600 p-2 rounded-xl hover:bg-gray-100 dark:hover:bg-slate-800 transition cursor-pointer">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          {/* Screenshot → PaddleOCR auto-fill. Optional; manual entry still works. */}
          <div className="space-y-2">
            <label className="text-xs font-bold text-gray-600 dark:text-slate-400 uppercase tracking-wide">Post screenshot <span className="text-gray-400 normal-case font-medium">(optional — auto-fills the numbers)</span></label>
            <label className={`flex items-center justify-center gap-2 h-11 rounded-xl border border-dashed cursor-pointer text-xs font-bold transition ${ocrLoading ? 'opacity-60 pointer-events-none' : ''} border-gray-300 dark:border-slate-700 text-gray-500 dark:text-slate-400 hover:bg-gray-50 dark:hover:bg-slate-800`}>
              <Upload className="h-4 w-4" /> {ocrLoading ? 'Reading screenshot…' : 'Upload screenshot to auto-fill'}
              <input type="file" accept="image/*" className="hidden" disabled={ocrLoading}
                onChange={(e) => { const f = e.target.files?.[0]; runScreenshotOcr(f); e.target.value = ''; }} />
            </label>
            {ocrNote && (
              <p className={`text-[11px] flex items-center gap-1.5 ${metricsSource === 'ocr' ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                <Info className="h-3.5 w-3.5 shrink-0" /> <span>{ocrNote}</span>
              </p>
            )}
            {screenshotUrl && (
              <img src={screenshotUrl.startsWith('/uploads') ? `${API_URL}${screenshotUrl}` : screenshotUrl}
                alt="post screenshot" className="mt-1 max-h-32 rounded-lg border border-gray-200 dark:border-slate-700 object-contain" />
            )}
          </div>

          <div className="space-y-2">
            <label className="text-xs font-bold text-gray-600 dark:text-slate-400 uppercase tracking-wide">Platform</label>
            <select
              value={postPlatform}
              onChange={(e) => setPostPlatform(e.target.value)}
              className="w-full h-11 px-3.5 text-sm border border-gray-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 focus:outline-none"
            >
              {SOCIAL_PLATFORMS.map((p) => (
                <option key={p.value} value={p.value}>{p.label}</option>
              ))}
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

          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-2">
              <label className="text-[10px] font-bold text-gray-500 uppercase">Reach</label>
              <input type="number" min={0} value={postReach} onChange={(e) => onMetricEdit(setPostReach)(e.target.value)}
                className="w-full h-11 px-2.5 text-sm border border-gray-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 focus:outline-none" />
            </div>
            <div className="space-y-2">
              <label className="text-[10px] font-bold text-gray-500 uppercase">Views</label>
              <input type="number" min={0} value={postViews} onChange={(e) => onMetricEdit(setPostViews)(e.target.value)}
                className="w-full h-11 px-2.5 text-sm border border-gray-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 focus:outline-none" />
            </div>
            <div className="space-y-2">
              <label className="text-[10px] font-bold text-gray-500 uppercase">Likes</label>
              <input type="number" min={0} value={postLikes} onChange={(e) => onMetricEdit(setPostLikes)(e.target.value)}
                className="w-full h-11 px-2.5 text-sm border border-gray-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 focus:outline-none" />
            </div>
            <div className="space-y-2">
              <label className="text-[10px] font-bold text-gray-500 uppercase">Comments</label>
              <input type="number" min={0} value={postComments} onChange={(e) => onMetricEdit(setPostComments)(e.target.value)}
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
          <button type="button" onClick={closeLogPost} className="h-10 px-4 rounded-xl border border-gray-200 dark:border-slate-800 text-xs font-bold text-gray-500 bg-white dark:bg-slate-800 hover:bg-gray-50 dark:hover:bg-slate-700 transition cursor-pointer">
            Cancel
          </button>
          <button type="submit" disabled={loggingPost} className="h-10 px-5 rounded-xl font-bold text-xs text-white bg-[#F97316] hover:bg-[#EA580C] dark:bg-[#2563EB] dark:hover:bg-[#3b82f6] transition shadow-xs cursor-pointer flex items-center gap-1.5">
            <Paperclip className="h-4 w-4" /> <span>{loggingPost ? 'Logging...' : 'Log Post'}</span>
          </button>
        </div>
      </form>
    </div>
  );

  // Handing work in for review is one-way from the creator's side, so it confirms in
  // the centered dialog — which can also show the "3 of 4 submitted" shortfall as a
  // readable warning rather than the second paragraph of an OS alert.
  const confirmCompleted = async () => {
    const assignment = completeTarget;
    if (!assignment) return;
    setCompletingId(assignment._id);
    setCompleteError('');
    try {
      await inf.put(`/assignments/${assignment._id}/complete`);
      setCompleteTarget(null);
      await load();
    } catch (e) {
      // Kept open on failure so the reason is shown right where the click happened.
      // The inline banner below only exists on the detail view, so closing here would
      // make a failure from the list view look like nothing happened at all.
      setCompleteError(e.response?.data?.message || 'Could not mark this assignment as completed.');
    } finally {
      setCompletingId(null);
    }
  };

  const filteredAssignments = getFilteredAssignments();
  const uniquePlatforms = getUniquePlatforms();

  // Statistics calculation from live data
  const statActive = assignments.filter(a => ['Assigned', 'In Progress'].includes(statusLabel(a.status))).length;
  // Open assignments that already have at least one live link logged against them.
  const statInDelivery = assignments.filter(a => statusLabel(a.status) !== 'Completed' && postsFor(a._id).length > 0).length;
  const statCompleted = assignments.filter(a => statusLabel(a.status) === 'Completed').length;
  const statDueThisWeek = assignments.filter(a => {
    if (!a.campaign?.deadline) return false;
    const diff = new Date(a.campaign.deadline).getTime() - Date.now();
    const days = diff / (1000 * 3600 * 24);
    return days >= 0 && days <= 7;
  }).length;

  // The button exists in both the list and the detail view, and each returns its own
  // tree, so the dialog is built once here and attached to both.
  const completeDialog = (() => {
    const t = completeTarget;
    const { expected, submitted } = t
      ? assignmentProgress(t, postsFor(t._id).length)
      : { expected: 0, submitted: 0 };
    const short = t && submitted < expected;
    return (
      <ConfirmDialog
        open={!!t}
        icon={CheckCircle2}
        title="Mark this assignment as completed?"
        description={t && (
          <span className="block space-y-2">
            <span className="block">
              <b className="text-gray-700 dark:text-slate-200">“{t.campaign?.title || 'This assignment'}”</b> will be sent
              to the campaign team to review and release your payout.
            </span>
            <span className={`block font-semibold ${short ? 'text-amber-600 dark:text-amber-400' : 'text-gray-500 dark:text-slate-400'}`}>
              {submitted} of {expected} deliverable{expected === 1 ? '' : 's'} submitted
              {short ? ' — you can still add the rest first.' : '.'}
            </span>
            {completeError && (
              <span className="block font-semibold text-red-600 dark:text-red-400">{completeError}</span>
            )}
          </span>
        )}
        confirmLabel="Mark completed"
        busy={!!completingId}
        onCancel={() => { setCompleteTarget(null); setCompleteError(''); }}
        onConfirm={confirmCompleted}
      />
    );
  })();

  if (activeView === 'detail' && selectedAssignment) {
    const a = selectedAssignment;
    const c = a.campaign;
    const isFixed = c?.offerType === 'fixed';
    const amountVal = contractAmount(a);
    const deadlineInfo = getRemainingDays(c?.deadline);
    const loggedPosts = postsFor(a._id);
    const label = statusLabel(a.status);
    const progress = assignmentProgress(a, loggedPosts.length);
    const totals = loggedPosts.reduce(
      (t, p) => ({
        reach: t.reach + (p.reach || 0),
        views: t.views + (p.views || 0),
        likes: t.likes + (p.likes || 0),
        comments: t.comments + (p.comments || 0),
      }),
      { reach: 0, views: 0, likes: 0, comments: 0 }
    );

    return (
      <div className="space-y-6 max-w-6xl mx-auto animate-fade-in text-slate-800 dark:text-slate-100 pb-16 text-left">
        <div className="flex items-center gap-3">
          <button onClick={backToList}
            className="p-2 border border-gray-250 hover:bg-gray-50 dark:hover:bg-slate-800 rounded-xl text-gray-500 transition cursor-pointer" title="Back to workspace">
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div>
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">
              Workspace / Assignment Tracker · ASN-{String(a._id).slice(-5).toUpperCase()}
            </p>
            <h2 className="font-extrabold text-2xl text-gray-900 dark:text-slate-100 mt-1">
              {c?.title || 'Campaign no longer available'}
            </h2>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
          <div className="lg:col-span-2 space-y-6">
            <div className="bg-white dark:bg-[#162033] rounded-xl border border-[#EAECEF] dark:border-slate-800 p-8 shadow-xs space-y-5">
              <h3 className="font-semibold text-lg text-gray-900 dark:text-slate-100">Campaign Guidelines</h3>
              <p className="text-sm text-gray-600 dark:text-slate-350 leading-relaxed whitespace-pre-line">
                {c?.description || 'No brief was provided for this campaign.'}
              </p>

              {!!c?.platforms?.length && (
                <div className="pt-1">
                  <p className="text-[9px] font-bold text-gray-400 uppercase tracking-wider mb-2">Publish on</p>
                  <div className="flex flex-wrap gap-1.5">
                    {c.platforms.map((p) => (
                      <span key={p} className="text-[10px] font-bold px-2 py-0.5 rounded bg-orange-500/10 text-[#F97316] border border-[#F97316]/10">
                        {p}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {!!c?.targetReach && (
                <p className="text-xs font-semibold text-gray-500 dark:text-slate-400">
                  Target reach: <span className="text-gray-800 dark:text-slate-200">{Number(c.targetReach).toLocaleString('en-IN')}</span>
                </p>
              )}

              {a.notes && (
                <div className="p-4 rounded-xl bg-blue-50/50 dark:bg-blue-950/10 border border-blue-100 dark:border-blue-900/30">
                  <p className="text-[9px] font-bold text-blue-500 uppercase tracking-wider mb-1 flex items-center gap-1">
                    <Info className="h-3 w-3" /> Note from the campaign team
                  </p>
                  <p className="text-xs text-gray-700 dark:text-slate-300 leading-relaxed whitespace-pre-line">{a.notes}</p>
                </div>
              )}
            </div>

            {/* Campaign content to publish + reference links */}
            {(!!c?.assets?.length || !!c?.referenceUrls?.length) && (
              <div className="bg-white dark:bg-[#162033] rounded-xl border border-[#EAECEF] dark:border-slate-800 p-8 shadow-xs space-y-5">
                <h3 className="font-semibold text-lg text-gray-900 dark:text-slate-100">Campaign Content</h3>

                {!!c?.assets?.length && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    {c.assets.map((asset, i) => {
                      const src = asset.url?.startsWith('/uploads') ? `${API_URL}${asset.url}` : asset.url;
                      return (
                        <a key={i} href={src} target="_blank" rel="noreferrer"
                          className="block rounded-xl border border-slate-100 dark:border-slate-800 overflow-hidden hover:border-[#F97316]/40 transition group">
                          {asset.type === 'image' ? (
                            <img src={src} alt={asset.originalName || 'Campaign asset'} className="h-24 w-full object-cover" />
                          ) : (
                            <div className="h-24 w-full flex items-center justify-center bg-slate-50 dark:bg-slate-900/40 text-gray-400">
                              <FileText className="h-6 w-6" />
                            </div>
                          )}
                          <p className="text-[10px] font-semibold text-gray-500 truncate px-2 py-1.5 group-hover:text-[#F97316]">
                            {asset.originalName || asset.type || 'Asset'}
                          </p>
                        </a>
                      );
                    })}
                  </div>
                )}

                {!!c?.referenceUrls?.length && (
                  <div className="space-y-1.5">
                    <p className="text-[9px] font-bold text-gray-400 uppercase tracking-wider">Reference links</p>
                    {c.referenceUrls.map((url, i) => (
                      <a key={i} href={url} target="_blank" rel="noreferrer"
                        className="text-xs text-blue-600 dark:text-blue-400 hover:underline flex items-center gap-1.5 truncate">
                        <LinkIcon className="h-3 w-3 flex-shrink-0" /> <span className="truncate">{url}</span>
                      </a>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* The exact copy per platform. Keyed on the assignment so switching to
                another one re-opens the board instead of inheriting a collapsed state. */}
            <PlatformBriefBoard key={a._id} campaign={c} />

            <div className="bg-white dark:bg-[#162033] rounded-xl border border-[#EAECEF] dark:border-slate-800 p-8 shadow-xs space-y-5">
              <div className="flex justify-between items-center pb-2 border-b border-slate-50 dark:border-slate-800">
                <div>
                  <h3 className="font-semibold text-lg text-gray-900 dark:text-slate-100">
                    Submitted Deliverables ({loggedPosts.length} of {progress.expected})
                  </h3>
                  <p className="text-[11px] font-semibold mt-0.5" style={{ color: progress.barColor }}>
                    {progress.pct}% · {progress.stage}
                  </p>
                </div>
                {label !== 'Completed' && (
                  <div className="flex items-center gap-2">
                    <button onClick={() => setLogPostFor(a)}
                      className="flex items-center gap-1.5 h-8.5 px-3 rounded-lg bg-[#F97316] hover:bg-[#EA580C] text-white text-xs font-semibold transition cursor-pointer">
                      <Plus className="h-3.5 w-3.5" /> Submit Link
                    </button>
                    {/* Offered only once every deliverable is in — completeAssignment()
                        rejects the call on the same submitted < expected test. */}
                    {progress.submitted >= progress.expected && (
                      <button onClick={() => setCompleteTarget(a)} disabled={completingId === a._id}
                        className="flex items-center gap-1.5 h-8.5 px-3 rounded-lg bg-green-600 hover:bg-green-700 text-white text-xs font-semibold transition cursor-pointer disabled:opacity-60">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {completingId === a._id ? 'Submitting…' : 'Mark as Completed'}
                      </button>
                    )}
                  </div>
                )}
              </div>

              {completeError && (
                <div className="text-xs font-semibold text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/20 border border-red-100 dark:border-red-800/30 p-2.5 rounded-lg flex items-center gap-1.5">
                  <AlertCircle className="h-4 w-4 flex-shrink-0" /> <span>{completeError}</span>
                </div>
              )}

              {label === 'Completed' && (
                <div className="text-xs font-semibold text-green-700 dark:text-green-400 bg-green-50 dark:bg-green-950/20 border border-green-100 dark:border-green-800/30 p-3 rounded-xl flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 flex-shrink-0" />
                  <span>
                    Marked complete{a.completedAt ? ` on ${formatDate(a.completedAt)}` : ''} — with the campaign team for sign-off
                    {a.paymentStatus === 'paid' ? ' · payout released' : ' and payout'}.
                  </span>
                </div>
              )}

              {!loggedPosts.length ? (
                <p className="text-xs text-gray-400 py-2">No live post URLs logged for this assignment yet.</p>
              ) : (
                <div className="space-y-3.5">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {[
                      { label: 'Total reach', value: totals.reach },
                      { label: 'Total views', value: totals.views },
                      { label: 'Total likes', value: totals.likes },
                      { label: 'Total comments', value: totals.comments },
                    ].map((t) => (
                      <div key={t.label} className="p-3 rounded-xl bg-slate-50/40 dark:bg-slate-900/20 border border-slate-100 dark:border-slate-800">
                        <span className="text-[9px] font-bold text-gray-400 uppercase tracking-wider block">{t.label}</span>
                        <span className="text-sm font-bold text-gray-900 dark:text-slate-100">{t.value.toLocaleString('en-IN')}</span>
                      </div>
                    ))}
                  </div>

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
                          <span className="text-[9px] text-gray-400 uppercase tracking-wider block">Views</span>
                          <span className="text-xs font-bold text-gray-905 dark:text-slate-200">{post.views?.toLocaleString() || 0}</span>
                        </div>
                        <div>
                          <span className="text-[9px] text-gray-400 uppercase tracking-wider block">Likes</span>
                          <span className="text-xs font-bold text-gray-905 dark:text-slate-200">{post.likes?.toLocaleString() || 0}</span>
                        </div>
                        <div>
                          <span className="text-[9px] text-gray-400 uppercase tracking-wider block">Comments</span>
                          <span className="text-xs font-bold text-gray-905 dark:text-slate-200">{post.comments?.toLocaleString() || 0}</span>
                        </div>
                        {post.metricsSource && post.metricsSource !== 'manual' && (
                          <div title={post.metricsSource === 'ocr' ? 'Auto-read from screenshot' : 'Screenshot-assisted, edited'}>
                            <span className="text-[9px] text-emerald-500 uppercase tracking-wider block">OCR</span>
                            <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400">{post.metricsSource === 'ocr' ? 'auto' : 'edited'}</span>
                          </div>
                        )}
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
                <span className={`inline-flex px-2.5 py-0.5 rounded text-[9px] font-bold uppercase border ${STATUS_CLASSES[label] || STATUS_CLASSES['Assigned']}`}>
                  {label}
                </span>
                <span className="text-xs font-bold text-gray-900 dark:text-slate-100">₹{amountVal.toLocaleString('en-IN')}</span>
              </div>

              <div className="border-t border-slate-50 dark:border-slate-800 pt-4 space-y-3.5 text-xs font-semibold">
                {/* No sponsor row: campaignBrief() withholds client identity from the portal. */}
                <DetailRow label="Contract amount" value={`₹${amountVal.toLocaleString('en-IN')}`} />
                <DetailRow
                  label="Timeframe deadline"
                  value={c?.deadline ? formatDate(c.deadline) : 'No deadline set'}
                  hint={deadlineInfo.text}
                  hintClass={deadlineInfo.isOverdue ? 'text-red-500 font-bold' : 'text-gray-400'}
                  bordered
                />
                <DetailRow label="Offer structure" value={`${isFixed ? 'Fixed' : 'Auction'} payout`} bordered />
                {!isFixed && !!c?.budgetMax && (
                  <DetailRow label="Budget cap" value={`₹${Number(c.budgetMax).toLocaleString('en-IN')}`} bordered />
                )}
                <DetailRow label="Content type" value={c?.mediaType ? c.mediaType : '—'} capitalize bordered />
                <DetailRow label="Campaign status" value={c?.status || '—'} bordered />
                <DetailRow label="Assigned on" value={formatDate(a.createdAt)} bordered />
                <DetailRow
                  label="Payment"
                  value={a.paymentStatus === 'paid' ? `Paid ${a.paidAt ? `· ${formatDate(a.paidAt)}` : ''}` : 'Pending'}
                  valueClass={a.paymentStatus === 'paid' ? 'text-green-600 dark:text-green-400' : ''}
                  bordered
                />
              </div>
            </div>

            {a.bid && (
              <div className="bg-white dark:bg-[#162033] rounded-xl border border-[#EAECEF] dark:border-slate-800 p-6 shadow-xs space-y-3.5">
                <h4 className="text-xs font-bold text-gray-800 dark:text-slate-200 uppercase tracking-wider">Your winning proposal</h4>
                <div className="text-xs font-semibold space-y-3">
                  <DetailRow label="Bid amount" value={`₹${Number(a.bid.amount || 0).toLocaleString('en-IN')}`} />
                  <DetailRow label="Declared followers" value={Number(a.bid.declaredFollowers || 0).toLocaleString('en-IN')} bordered />
                  <DetailRow label="Declared likes" value={Number(a.bid.declaredLikes || 0).toLocaleString('en-IN')} bordered />
                  <DetailRow label="Declared comments" value={Number(a.bid.declaredComments || 0).toLocaleString('en-IN')} bordered />
                </div>
                {a.bid.note && (
                  <p className="text-[11px] text-gray-500 dark:text-slate-400 leading-relaxed border-t border-slate-50 dark:border-slate-800 pt-3 whitespace-pre-line">
                    {a.bid.note}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>

        {logPostModal}
        {completeDialog}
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
          label="In Delivery"
          value={statInDelivery}
          subtitle="Links logged, not yet complete"
          icon={Clock}
          iconBgClass="bg-amber-500/10"
          iconTextClass="text-amber-500"
        />
        <StatCard
          label="Completed"
          value={statCompleted}
          subtitle="Marked complete by you"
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
              <option value="Completed">Completed</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <span>Platform:</span>
            <select
              value={platformFilter}
              onChange={(e) => setPlatformFilter(e.target.value)}
              className="portal-select h-10 text-xs border border-gray-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 focus:outline-none cursor-pointer font-semibold text-gray-700 dark:text-slate-200"
            >
              {uniquePlatforms.map(p => (
                <option key={p} value={p}>{p === 'All' ? 'All Platforms' : p}</option>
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
                  Once the platform awards you a campaign, its brief, deliverables and deadline appear here.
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
              <WorkflowStep num="1" title="Bid Placed" desc="You pitch on a published auction, or accept a fixed offer" />
              <div className="hidden md:block h-0.5 flex-1 bg-slate-100 dark:bg-slate-800" />
              <WorkflowStep num="2" title="Bid Awarded" desc="The platform admin picks the winning creator" />
              <div className="hidden md:block h-0.5 flex-1 bg-slate-100 dark:bg-slate-800" />
              <WorkflowStep num="3" title="Assignment Created" desc="Brief, deadline and contract amount appear here" />
              <div className="hidden md:block h-0.5 flex-1 bg-slate-100 dark:bg-slate-800" />
              <WorkflowStep num="4" title="Deliverables Logged" desc="You submit each live post link with its metrics" />
              <div className="hidden md:block h-0.5 flex-1 bg-slate-100 dark:bg-slate-800" />
              <WorkflowStep num="5" title="Marked Complete" desc="You confirm delivery once every link is logged" />
              <div className="hidden md:block h-0.5 flex-1 bg-slate-100 dark:bg-slate-800" />
              <WorkflowStep num="6" title="Payout Released" desc="The platform signs off and marks the payment paid" />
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
                <span className="text-xs font-bold text-gray-800 dark:text-slate-250 block">1. Log Links As They Go Live</span>
                <p className="text-[10px] text-gray-450 dark:text-slate-400 mt-1 font-medium leading-normal">Each assignment shows the campaign deadline — submit every post URL before it passes.</p>
              </div>
              <div className="p-4 bg-slate-50/40 dark:bg-slate-900/20 border border-slate-100 dark:border-slate-800 rounded-xl">
                <span className="text-xs font-bold text-gray-800 dark:text-slate-250 block">2. Upload A Screenshot</span>
                <p className="text-[10px] text-gray-450 dark:text-slate-400 mt-1 font-medium leading-normal">The log form reads reach, views, likes and comments straight off your post screenshot.</p>
              </div>
              <div className="p-4 bg-slate-50/40 dark:bg-slate-900/20 border border-slate-100 dark:border-slate-800 rounded-xl">
                <span className="text-xs font-bold text-gray-800 dark:text-slate-250 block">3. Finish Every Deliverable</span>
                <p className="text-[10px] text-gray-450 dark:text-slate-400 mt-1 font-medium leading-normal">Mark as Completed unlocks only once all expected posts are logged.</p>
              </div>
              <div className="p-4 bg-slate-50/40 dark:bg-slate-900/20 border border-slate-100 dark:border-slate-800 rounded-xl">
                <span className="text-xs font-bold text-gray-800 dark:text-slate-250 block">4. Follow The Brief</span>
                <p className="text-[10px] text-gray-450 dark:text-slate-400 mt-1 font-medium leading-normal">Publish on the listed platforms and use the campaign assets and reference links provided.</p>
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* ── Premium Assignment Workspace Cards: 2-col grid ── */
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {filteredAssignments.map((a) => {
            const amountVal  = contractAmount(a);
            const deadlineInfo = getRemainingDays(a.campaign?.deadline);
            const loggedPosts  = postsFor(a._id);
            const label        = statusLabel(a.status);

            /* ── Assignment short ID ── */
            const asnId = `ASN-${String(a._id).slice(-5).toUpperCase()}`;

            /* ── Progress + stage, both driven by the deliverables logged ── */
            const { expected, pct: progressPct, stage: currentStage, barColor } =
              assignmentProgress(a, loggedPosts.length);

            /* ── What the campaign asked for ── */
            const deliverablesSummary = `${expected} post${expected > 1 ? 's' : ''}`
              + (a.campaign?.platforms?.length ? ` · ${a.campaign.platforms.join(', ')}` : '');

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

            const statusCls = STATUS_CLASSES[label] || STATUS_CLASSES['Assigned'];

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
                      {a.campaign?.title || 'Campaign no longer available'}
                    </h3>
                    {/* Deliverables asked for (the client's identity is not sent to the portal) */}
                    <p className="text-[11px] font-semibold text-gray-400 dark:text-slate-500">
                      {deliverablesSummary}
                    </p>
                  </div>

                  {/* Status Badge */}
                  <span className={`flex-shrink-0 inline-flex px-2.5 py-1 rounded-full text-[9px] font-bold uppercase tracking-wide border mt-0.5 ${statusCls}`}>
                    {label}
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
                      {loggedPosts.length} of {expected} deliverable{expected !== 1 ? 's' : ''} submitted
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
                  <div className="flex items-center gap-2">
                    {/* Same gate the API applies — every deliverable must be logged first. */}
                    {loggedPosts.length >= expected && label !== 'Completed' && (
                      <button
                        onClick={() => setCompleteTarget(a)}
                        disabled={completingId === a._id}
                        className="h-8.5 px-3 rounded-xl font-bold text-xs text-white bg-green-600 hover:bg-green-700 transition shadow-xs cursor-pointer flex items-center gap-1.5 active:scale-95 disabled:opacity-60"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {completingId === a._id ? 'Submitting…' : 'Mark Completed'}
                      </button>
                    )}
                    <button
                      onClick={() => handleViewDetails(a)}
                      className="h-8.5 px-4 rounded-xl font-bold text-xs text-white bg-[#F97316] hover:bg-[#EA580C] dark:bg-[#2563EB] dark:hover:bg-[#3b82f6] transition shadow-xs cursor-pointer flex items-center gap-1.5 active:scale-95"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      View Details
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {logPostModal}
      {completeDialog}

    </div>
  );
};

const DetailRow = ({ label, value, hint, hintClass = 'text-gray-400', valueClass = '', capitalize, bordered }) => (
  <div className={`flex justify-between gap-3 ${bordered ? 'border-t border-slate-50 dark:border-slate-800 pt-3' : ''}`}>
    <span className="text-gray-400 font-normal flex-shrink-0">{label}</span>
    <span className="text-right min-w-0">
      <span className={`text-gray-805 dark:text-slate-100 block truncate ${capitalize ? 'capitalize' : ''} ${valueClass}`}>{value}</span>
      {hint && <span className={`block text-[10px] font-medium mt-0.5 ${hintClass}`}>{hint}</span>}
    </span>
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

export default Assignments;
