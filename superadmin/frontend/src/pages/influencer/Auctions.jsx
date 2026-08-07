import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Gavel, Image, Video, Hash, Search, Calendar,
  DollarSign, Clock, CheckCircle, AlertCircle, Eye,
  ArrowLeft, FileText, ExternalLink, Briefcase, Shield,
  RefreshCw, Send, Award, ListChecks,
  UserCheck, Smartphone, FolderHeart
} from 'lucide-react';
import inf, { API_URL } from './api';
import { useTheme } from './ThemeContext';
// Same rule the assignment workspace uses, so a creator is never quoted one scope
// while bidding and a different one after winning.
import { expectedDeliverables } from '../../components/assignmentProgress';
// Campaign platforms are free-form strings written by the admin form ("X (Twitter)")
// or carried in from a tenant request ("X"); canonicalPlatform collapses the
// spellings so a filter and a match score both compare like for like.
import { canonicalPlatform, SOCIAL_PLATFORMS } from '../../components/socialPlatforms';
import PlatformBriefBoard from '../../components/PlatformBriefBoard';
import { useRegisterRefresh } from '../../components/PageRefresh';

const ORANGE = '#F97316';

const MEDIA_ICON = { 
  topic: Hash, 
  image: Image, 
  video: Video 
};

// The brief withholds the client's identity by design, so the content format is the
// only real way to categorise a campaign on a card.
const MEDIA_LABEL = { topic: 'Topic', image: 'Image', video: 'Video' };

// Cover gradients for campaigns with no image asset, keyed by the same format.
const MEDIA_COVER = {
  topic: '#FFF7ED, #FED7AA',
  image: '#EFF6FF, #BFDBFE',
  video: '#F5F3FF, #DDD6FE'
};

const mediaKey = (c) => (MEDIA_LABEL[c.mediaType] ? c.mediaType : 'topic');

const Auctions = () => {
  const { theme } = useTheme();
  const navigate = useNavigate();
  const [campaigns, setCampaigns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [profile, setProfile] = useState(null);
  // Awarded campaigns leave /campaigns (the admin flips their status to Awarded and
  // that endpoint serves Published only), so the won count can only come from
  // /assignments. null = not known yet, and the tile shows a dash rather than a 0.
  const [wonCount, setWonCount] = useState(null);

  // Three view states: 'list' | 'detail' | 'proposal'
  const [activeView, setActiveView] = useState('list'); // 'list' | 'detail' | 'proposal'
  const [selectedCampaign, setSelectedCampaign] = useState(null);

  // Filter states
  const [searchQuery, setSearchQuery] = useState('');
  const [platformFilter, setPlatformFilter] = useState('All');
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [statusFilter, setStatusFilter] = useState('All');
  const [sortBy, setSortBy] = useState('Newest');

  // Proposal form states
  const [proposalAmount, setProposalAmount] = useState('');
  const [proposalTimeline, setProposalTimeline] = useState('');
  const [proposalPitch, setProposalPitch] = useState('');
  const [proposalPortfolio, setProposalPortfolio] = useState('');
  const [proposalSimilarCampaigns, setProposalSimilarCampaigns] = useState('');
  const [proposalFollowers, setProposalFollowers] = useState('');
  const [proposalLikes, setProposalLikes] = useState('');
  const [proposalComments, setProposalComments] = useState('');
  const [savingProposal, setSavingProposal] = useState(false);
  const [proposalError, setProposalError] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const [campaignsRes, profileRes, assignmentsRes] = await Promise.all([
        inf.get('/campaigns'),
        inf.get('/me').catch(() => null),
        inf.get('/assignments').catch(() => null)
      ]);
      setCampaigns(campaignsRes.data.campaigns || []);
      if (profileRes && profileRes.data.influencer) {
        setProfile(profileRes.data.influencer);
      }
      setWonCount(assignmentsRes ? (assignmentsRes.data.assignments || []).length : null);
      setErr('');
    } catch (e) {
      setErr(e.response?.data?.message || 'Could not load campaigns.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  // load() reads no state — it re-fetches all three endpoints and every filter is
  // applied client-side — so there is nothing for the closure to go stale on.
  useRegisterRefresh(() => load(), []);

  const accept = async (c) => {
    if (!window.confirm(`Accept this fixed-price offer of ₹${Number(c.fixedAmount || 0).toLocaleString()}?`)) return;
    try {
      await inf.post(`/campaigns/${c._id}/accept`, {});
      load();
      if (selectedCampaign && selectedCampaign._id === c._id) {
        const refreshed = { ...selectedCampaign, myBid: { status: 'Active', amount: c.fixedAmount } };
        setSelectedCampaign(refreshed);
      }
    } catch (e) {
      // The API refuses an offer that closed between render and click; say so
      // instead of leaving the button looking like it did nothing.
      window.alert(e.response?.data?.message || 'Could not accept this offer.');
    }
  };

  /**
   * Share of the campaign's platforms the creator has actually connected.
   *
   * Platform overlap is the only real signal in the brief — no niche reaches the
   * portal, so there is nothing else to score against. Returns null when either
   * side lists nothing, and the caller then renders no match line at all: a
   * creator reads a percentage as fact when deciding where to spend a bid.
   */
  const calculateMatchScore = (c) => {
    const campaignPlatforms = (c.platforms || []).map(p => canonicalPlatform(p).toLowerCase()).filter(Boolean);
    const creatorPlatforms = (profile?.socialHandles || []).map(h => canonicalPlatform(h.platform).toLowerCase()).filter(Boolean);
    if (!campaignPlatforms.length || !creatorPlatforms.length) return null;
    const matching = campaignPlatforms.filter(p => creatorPlatforms.includes(p));
    return Math.round((matching.length / campaignPlatforms.length) * 100);
  };

  /**
   * When the campaign stops taking bids: whichever of the bidding window and the
   * delivery deadline lands first, which is the same rule isBiddingClosed() applies
   * server-side. Null when the admin set neither, i.e. it stays open until awarded.
   */
  const biddingCutoff = (c) => {
    const ends = [c.biddingEnd, c.deadline].filter(Boolean).map(d => new Date(d).getTime());
    return ends.length ? Math.min(...ends) : null;
  };

  const getCampaignStatus = (c) => {
    const OPEN = { label: 'Open', cls: 'bg-green-50 text-green-700 border-green-200 dark:bg-green-950/20 dark:text-green-400 dark:border-green-800/30' };
    const cutoff = biddingCutoff(c);
    // biddingClosed is the server's own verdict; trust it over the local clock.
    if (c.biddingClosed || (cutoff !== null && cutoff <= Date.now())) {
      return { label: 'Closed', cls: 'bg-slate-50 text-slate-500 border-slate-205 dark:bg-slate-900 dark:text-slate-400 dark:border-slate-800' };
    }
    if (cutoff === null) return OPEN;
    if (cutoff - Date.now() < 3 * 24 * 3600000) {
      return { label: 'Closing Soon', cls: 'bg-red-50 text-red-700 border-red-200 animate-pulse dark:bg-red-950/20 dark:text-red-400 dark:border-red-800/30' };
    }
    return OPEN;
  };

  // Only budgetMax reaches the portal — there is no published floor, so an auction
  // is quoted as a ceiling rather than a range the creator would read as agreed.
  const getBudgetRangeStr = (c) => {
    if (c.offerType === 'fixed') {
      return `₹${Number(c.fixedAmount || 0).toLocaleString()}`;
    }
    const max = c.budgetMax || 0;
    if (max === 0) return 'Undisclosed';
    return `Up to ₹${max.toLocaleString()}`;
  };

  const handleOpenProposal = (c) => {
    setSelectedCampaign(c);
    const existing = c.myBid || {};
    setProposalAmount(existing.amount || '');
    setProposalTimeline(() => {
      if (!existing.note) return '';
      const match = existing.note.match(/Expected Timeline:\s*(.*)/);
      return match ? match[1] : '';
    });
    setProposalPitch(() => {
      if (!existing.note) return '';
      const match = existing.note.match(/Proposal Pitch:\s*(.*)/);
      if (match) return match[1];
      if (existing.note.includes('Expected Timeline:')) return '';
      return existing.note;
    });
    setProposalPortfolio(() => {
      if (!existing.note) return '';
      const match = existing.note.match(/Portfolio Links:\s*(.*)/);
      return match ? match[1] : '';
    });
    setProposalSimilarCampaigns(() => {
      if (!existing.note) return '';
      const match = existing.note.match(/Similar Campaigns:\s*(.*)/);
      return match ? match[1] : '';
    });
    setProposalFollowers(existing.declaredFollowers || '');
    setProposalLikes(existing.declaredLikes || '');
    setProposalComments(existing.declaredComments || '');
    setProposalError('');
    setActiveView('proposal');
  };

  const handleViewDetails = (c) => {
    setSelectedCampaign(c);
    setActiveView('detail');
  };

  // The detail and proposal screens render off the selectedCampaign snapshot taken
  // at click time, so re-point it at the refreshed record whenever the list reloads
  // — otherwise a Refresh leaves bid count, bidding-closed state and myBid stale.
  // Depends on `campaigns` alone: including selectedCampaign would re-run on the
  // very setState below and loop.
  useEffect(() => {
    if (!selectedCampaign) return;
    const fresh = campaigns.find((c) => String(c._id) === String(selectedCampaign._id));
    if (fresh && fresh !== selectedCampaign) setSelectedCampaign(fresh);
  }, [campaigns]); // eslint-disable-line react-hooks/exhaustive-deps

  const submitProposal = async (e) => {
    e.preventDefault();
    if (!proposalAmount || Number(proposalAmount) <= 0) {
      setProposalError('Please specify a valid proposal valuation.');
      return;
    }
    setSavingProposal(true);
    setProposalError('');
    
    const noteContent = `Proposal Pitch: ${proposalPitch || 'N/A'}\nExpected Timeline: ${proposalTimeline || 'N/A'}\nPortfolio Links: ${proposalPortfolio || 'N/A'}\nSimilar Campaigns: ${proposalSimilarCampaigns || 'N/A'}`;
    
    try {
      await inf.post(`/campaigns/${selectedCampaign._id}/bid`, {
        amount: Number(proposalAmount),
        note: noteContent,
        declaredFollowers: Number(proposalFollowers) || 0,
        declaredLikes: Number(proposalLikes) || 0,
        declaredComments: Number(proposalComments) || 0,
      });
      setCampaigns(prev => prev.map(item => {
        if (item._id === selectedCampaign._id) {
          return {
            ...item,
            myBid: {
              status: 'Active',
              amount: Number(proposalAmount),
              note: noteContent,
              declaredFollowers: Number(proposalFollowers) || 0,
              declaredLikes: Number(proposalLikes) || 0,
              declaredComments: Number(proposalComments) || 0,
            }
          };
        }
        return item;
      }));
      setActiveView('list');
      load();
    } catch (e2) {
      setProposalError(e2.response?.data?.message || 'Failed to submit proposal.');
    } finally {
      setSavingProposal(false);
    }
  };

  const getFilteredCampaigns = () => {
    let list = [...campaigns];
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      list = list.filter(c =>
        (c.title || '').toLowerCase().includes(q) ||
        (c.description || '').toLowerCase().includes(q)
      );
    }
    if (platformFilter !== 'All') {
      list = list.filter(c =>
        (c.platforms || []).some(p => canonicalPlatform(p).toLowerCase() === platformFilter.toLowerCase())
      );
    }
    if (categoryFilter !== 'All') {
      list = list.filter(c => mediaKey(c) === categoryFilter);
    }
    if (statusFilter !== 'All') {
      list = list.filter(c => {
        const stat = getCampaignStatus(c).label;
        if (statusFilter === 'Open') return stat === 'Open' || stat === 'Closing Soon';
        if (statusFilter === 'Closed') return stat === 'Closed';
        return true;
      });
    }
    list.sort((x, y) => {
      if (sortBy === 'Newest') return new Date(y.createdAt).getTime() - new Date(x.createdAt).getTime();
      if (sortBy === 'Closing Soon') {
        // Same cutoff the "Closing Soon" badge uses, so the order matches the badges.
        const dX = biddingCutoff(x) ?? Infinity;
        const dY = biddingCutoff(y) ?? Infinity;
        return dX - dY;
      }
      if (sortBy === 'Highest Budget') {
        const bX = x.offerType === 'fixed' ? (x.fixedAmount || 0) : (x.budgetMax || 0);
        const bY = y.offerType === 'fixed' ? (y.fixedAmount || 0) : (y.budgetMax || 0);
        return bY - bX;
      }
      return 0;
    });
    return list;
  };

  const filteredCampaigns = getFilteredCampaigns();
  // Distinguishes "nothing is published" from "your filters hid everything" so the
  // empty state doesn't tell a creator the marketplace is bare when it isn't.
  const filtersActive = Boolean(searchQuery.trim()) || platformFilter !== 'All' || categoryFilter !== 'All' || statusFilter !== 'All';

  const clearFilters = () => {
    setSearchQuery('');
    setPlatformFilter('All');
    setCategoryFilter('All');
    setStatusFilter('All');
  };

  // Tile numbers, each counted straight off the loaded records.
  const statOpenCount = campaigns.filter(c => getCampaignStatus(c).label !== 'Closed').length;
  // Only an Active bid is still in the running — Lost/Withdrawn ones are decided.
  const statActiveBidCount = campaigns.filter(c => c.myBid && c.myBid.status === 'Active').length;
  const statClosingSoonCount = campaigns.filter(c => getCampaignStatus(c).label === 'Closing Soon').length;

  if (activeView === 'detail' && selectedCampaign) {
    const c = selectedCampaign;
    const Icon = MEDIA_ICON[c.mediaType] || Hash;
    const statusInfo = getCampaignStatus(c);
    const budgetRange = getBudgetRangeStr(c);
    const matchScore = calculateMatchScore(c);
    const formatLabel = MEDIA_LABEL[mediaKey(c)];
    const platforms = c.platforms || [];
    const hashtags = c.hashtags || [];
    const postCount = expectedDeliverables({ campaign: c });
    const postWord = `post${postCount === 1 ? '' : 's'}`;

    /* The admin states a count only sometimes; when they haven't, the contract is
       literally one post per requested platform, so list it that way rather than
       hand the creator a total they'd have to split themselves. */
    const deliverables = Number(c.deliverablesCount) > 0 || platforms.length === 0
      ? [platforms.length ? `${postCount} ${postWord} across ${platforms.join(', ')}` : `${postCount} ${postWord}`]
      : platforms.map(p => `1 post on ${p}`);
    deliverables.push(`${formatLabel} post`);

    return (
      <div className="space-y-6 max-w-6xl mx-auto animate-fade-in text-slate-800 dark:text-slate-100 pb-16 text-left">
        <div className="flex items-center gap-3">
          <button onClick={() => setActiveView('list')}
            className="p-2 border border-gray-250 hover:bg-gray-50 dark:hover:bg-slate-800 rounded-xl text-gray-500 transition cursor-pointer" title="Back to auctions">
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div>
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Auctions / Campaign Details</p>
            <h2 className="font-extrabold text-2xl text-gray-900 dark:text-slate-100 mt-1">{c.title}</h2>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 items-start">
          <div className="lg:col-span-2 space-y-6">
            <div className="bg-white dark:bg-[#162033] rounded-2xl border border-gray-150 p-8 shadow-xs space-y-4">
              <h3 className="font-semibold text-lg text-gray-900 dark:text-slate-100">Campaign Overview</h3>
              <p className="text-sm text-gray-600 dark:text-slate-350 leading-relaxed whitespace-pre-line">{c.description}</p>
            </div>
            
            <div className="bg-white dark:bg-[#162033] rounded-2xl border border-gray-150 p-8 shadow-xs space-y-4">
              <div className="flex items-baseline justify-between gap-3">
                <h3 className="font-semibold text-lg text-gray-900 dark:text-slate-100">Deliverables Required</h3>
                <span className="text-xs font-bold text-[#F97316]">{postCount} {postWord} required</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {deliverables.map((d, idx) => (
                  <div key={idx} className="flex items-center gap-2.5 p-3.5 bg-slate-50/50 dark:bg-slate-900/40 border border-slate-100 dark:border-slate-800 rounded-xl text-xs font-semibold text-gray-700 dark:text-slate-300">
                    <CheckCircle className="h-4 w-4 text-orange-500" /> {d}
                  </div>
                ))}
              </div>

              {c.caption && (
                <div className="space-y-1.5 pt-1">
                  <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Copy to post</p>
                  <p className="text-xs text-gray-700 dark:text-slate-300 leading-relaxed whitespace-pre-line p-3.5 bg-slate-50/50 dark:bg-slate-900/40 border border-slate-100 dark:border-slate-800 rounded-xl">
                    {c.caption}
                  </p>
                </div>
              )}

              {hashtags.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {/* Tags are stored bare, but ones carried in from a tenant request can arrive with the hash already on. */}
                  {hashtags.map((h, idx) => (
                    <span key={idx} className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-[#FFF7ED] dark:bg-orange-500/10 text-[#F97316] border border-[#F97316]/15">
                      #{String(h).replace(/^#/, '')}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* The same board the awarded creator gets in their workspace. It belongs here
                too: a bid is a price for a body of work, and the work is per-platform —
                three tailored posts is not the same job as one caption reposted thrice.
                Seeing it only after winning is too late to price. */}
            <PlatformBriefBoard campaign={c} />

            {(c.assets || []).length > 0 && (
              <div className="bg-white dark:bg-[#162033] rounded-2xl border border-gray-150 p-8 shadow-xs space-y-4">
                <h3 className="font-semibold text-lg text-gray-900 dark:text-slate-100">Brand Guides & Assets</h3>
                <div className="flex flex-wrap gap-2">
                  {c.assets.map((a, i) => (
                    <a key={i} href={`${API_URL}${a.url}`} target="_blank" rel="noreferrer"
                      className="text-xs font-semibold px-3 py-2 rounded-xl bg-blue-50 dark:bg-blue-950/20 text-blue-700 dark:text-blue-400 border border-blue-150 dark:border-blue-800/30 hover:underline flex items-center gap-1.5 transition">
                      {a.type === 'video' ? '🎬' : '🖼️'} {a.originalName || 'Asset reference'} <ExternalLink className="h-3 w-3" />
                    </a>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="space-y-6">
            <div className="bg-white dark:bg-[#162033] rounded-2xl border border-gray-150 p-6 shadow-xs space-y-5">
              <div className="flex justify-between items-start">
                <span className={`inline-flex px-2.5 py-0.5 rounded text-[9px] font-bold uppercase border ${statusInfo.cls}`}>
                  {statusInfo.label}
                </span>
                {matchScore !== null && (
                  <span className="text-xs font-bold text-blue-600 dark:text-blue-400">{matchScore}% platform match</span>
                )}
              </div>
              
              <div className="border-t border-slate-50 dark:border-slate-800 pt-4 space-y-3.5 text-xs font-semibold">
                <div className="flex justify-between">
                  <span className="text-gray-400 font-normal">Budget</span>
                  <span className="text-sm font-bold text-gray-900 dark:text-slate-100">{budgetRange}</span>
                </div>
                <div className="flex justify-between border-t border-slate-50 dark:border-slate-800 pt-3">
                  <span className="text-gray-400 font-normal">Offer type</span>
                  <span className="capitalize">{c.offerType} payout</span>
                </div>
                <div className="flex justify-between border-t border-slate-50 dark:border-slate-800 pt-3">
                  <span className="text-gray-400 font-normal">Format</span>
                  <span>{formatLabel} post</span>
                </div>
                <div className="flex justify-between gap-3 border-t border-slate-50 dark:border-slate-800 pt-3">
                  <span className="text-gray-400 font-normal flex-shrink-0">Platforms</span>
                  <span className="text-right">{platforms.length ? platforms.join(', ') : 'Not specified'}</span>
                </div>
                <div className="flex justify-between border-t border-slate-50 dark:border-slate-800 pt-3">
                  <span className="text-gray-400 font-normal">Deliverables</span>
                  <span>{postCount} {postWord}</span>
                </div>
                {c.deadline && (
                  <div className="flex justify-between border-t border-slate-50 dark:border-slate-800 pt-3">
                    <span className="text-gray-400 font-normal">Deadline</span>
                    <span>{new Date(c.deadline).toLocaleDateString()}</span>
                  </div>
                )}
              </div>

              <div className="pt-2">
                {c.biddingClosed ? (
                  <div className="w-full text-center p-3 rounded-xl bg-slate-50 dark:bg-slate-900 text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-800 text-xs font-bold">
                    Bidding closed for this campaign
                  </div>
                ) : c.offerType === 'fixed' ? (
                  /* A withdrawn bid is no longer an acceptance — the offer is open again. */
                  c.myBid && c.myBid.status !== 'Withdrawn' ? (
                    <div className="w-full text-center p-3 rounded-xl bg-green-50 dark:bg-green-950/20 text-green-700 dark:text-green-400 border border-green-200 dark:border-green-800/30 text-xs font-bold">
                      Offer accepted · {c.myBid.status}
                    </div>
                  ) : (
                    <button onClick={() => accept(c)}
                      className="w-full h-10 rounded-lg font-bold text-xs text-white hover:opacity-90 transition cursor-pointer flex items-center justify-center gap-1.5" style={{ background: ORANGE }}>
                      <CheckCircle className="h-4 w-4" /> Accept Fixed Offer
                    </button>
                  )
                ) : (
                  <button onClick={() => handleOpenProposal(c)}
                    className="w-full h-10 rounded-lg font-bold text-xs text-white hover:opacity-90 transition cursor-pointer flex items-center justify-center gap-1.5" style={{ background: ORANGE }}>
                    <Gavel className="h-4 w-4" /> {c.myBid ? 'Update Proposal' : 'Submit Valuation Bid'}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (activeView === 'proposal' && selectedCampaign) {
    const c = selectedCampaign;
    return (
      <div className="space-y-6 max-w-2xl mx-auto animate-fade-in text-slate-800 dark:text-slate-100 pb-16 text-left">
        <div className="flex items-center gap-3">
          <button onClick={() => setActiveView('detail')}
            className="p-2 border border-gray-250 hover:bg-gray-50 dark:hover:bg-slate-800 rounded-xl text-gray-500 transition cursor-pointer">
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div>
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Campaign Proposal</p>
            <h2 className="font-extrabold text-2xl text-gray-900 dark:text-slate-100 mt-1">Proposal for “{c.title}”</h2>
          </div>
        </div>

        <form onSubmit={submitProposal} className="bg-white dark:bg-[#162033] rounded-2xl border border-gray-150 p-8 shadow-xs space-y-6">
          <div className="space-y-2">
            <label className="text-xs font-bold text-gray-600 dark:text-slate-400 uppercase tracking-wide">Bid Amount (₹)</label>
            <input type="number" min={1} required value={proposalAmount} onChange={(e) => setProposalAmount(e.target.value)}
              placeholder="e.g. 15000" className="w-full h-11 px-3.5 text-sm border border-gray-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 focus:outline-none" />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-2">
              <label className="text-xs font-bold text-gray-600 dark:text-slate-400 uppercase tracking-wide">Followers Reach</label>
              <input type="number" min={0} value={proposalFollowers} onChange={(e) => setProposalFollowers(e.target.value)}
                placeholder="e.g. 50000" className="w-full h-11 px-3.5 text-sm border border-gray-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 focus:outline-none" />
            </div>
            <div className="space-y-2">
              <label className="text-xs font-bold text-gray-600 dark:text-slate-400 uppercase tracking-wide">Avg Likes</label>
              <input type="number" min={0} value={proposalLikes} onChange={(e) => setProposalLikes(e.target.value)}
                placeholder="e.g. 1200" className="w-full h-11 px-3.5 text-sm border border-gray-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 focus:outline-none" />
            </div>
            <div className="space-y-2">
              <label className="text-xs font-bold text-gray-600 dark:text-slate-400 uppercase tracking-wide">Avg Comments</label>
              <input type="number" min={0} value={proposalComments} onChange={(e) => setProposalComments(e.target.value)}
                placeholder="e.g. 150" className="w-full h-11 px-3.5 text-sm border border-gray-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 focus:outline-none" />
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-xs font-bold text-gray-600 dark:text-slate-400 uppercase tracking-wide">Valuation Pitch</label>
            <textarea rows={3} value={proposalPitch} onChange={(e) => setProposalPitch(e.target.value)}
              placeholder="Why is your profile matching this brand sponsor campaign?" className="w-full text-sm border border-gray-200 dark:border-slate-700 rounded-xl p-3.5 bg-white dark:bg-slate-800 focus:outline-none" />
          </div>

          <div className="space-y-2">
            <label className="text-xs font-bold text-gray-600 dark:text-slate-400 uppercase tracking-wide">Expected Timeline / Delivery</label>
            <input type="text" value={proposalTimeline} onChange={(e) => setProposalTimeline(e.target.value)}
              placeholder="e.g. 4 days after assets release" className="w-full h-11 px-3.5 text-sm border border-gray-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 focus:outline-none" />
          </div>

          <div className="space-y-2">
            <label className="text-xs font-bold text-gray-600 dark:text-slate-400 uppercase tracking-wide">Portfolio link references</label>
            <input type="text" value={proposalPortfolio} onChange={(e) => setProposalPortfolio(e.target.value)}
              placeholder="https://..." className="w-full h-11 px-3.5 text-sm border border-gray-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 focus:outline-none" />
          </div>

          <div className="space-y-2">
            <label className="text-xs font-bold text-gray-600 dark:text-slate-400 uppercase tracking-wide">Similar collaborations</label>
            <input type="text" value={proposalSimilarCampaigns} onChange={(e) => setProposalSimilarCampaigns(e.target.value)}
              placeholder="e.g. Brand Welfare 2025" className="w-full h-11 px-3.5 text-sm border border-gray-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 focus:outline-none" />
          </div>

          {proposalError && (
            <div className="text-xs font-semibold text-red-505 dark:text-red-400 bg-red-50 dark:bg-red-950/20 border border-red-100 dark:border-red-800/30 p-2.5 rounded-lg flex items-center gap-1.5 animate-pulse">
              <AlertCircle className="h-4 w-4" /> <span>{proposalError}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-100 dark:border-slate-800">
            <button type="button" onClick={() => setActiveView('detail')}
              className="h-10 px-4 rounded-xl border border-gray-200 text-xs font-bold text-gray-500 bg-white hover:bg-gray-50 dark:hover:bg-slate-800 transition cursor-pointer">
              Cancel
            </button>
            <button type="submit" disabled={savingProposal}
              className="h-10 px-6 rounded-xl font-bold text-xs text-white bg-[#F97316] hover:bg-[#EA580C] dark:bg-[#2563EB] dark:hover:bg-[#3b82f6] transition shadow-xs cursor-pointer flex items-center gap-1.5">
              <Send className="h-4 w-4" /> {savingProposal ? 'Submitting proposal...' : 'Submit Proposal'}
            </button>
          </div>
        </form>
      </div>
    );
  }

  // RENDER: Auctions list view
  return (
    <div className="space-y-6 max-w-6xl mx-auto animate-fade-in text-slate-800 dark:text-slate-100 pb-16 text-left relative">
      
      {/* 1. Subtle Shrunk Hero Container Section */}
      <div 
        className="rounded-2xl p-5 md:py-6 md:px-8 shadow-xs relative overflow-hidden flex flex-col md:flex-row md:items-center justify-between gap-6 border border-[#E8ECF2] dark:border-slate-800"
        style={{
          boxShadow: '0 4px 16px rgba(15, 23, 42, 0.01)',
          background: theme === 'dark' 
            ? 'radial-gradient(circle at 10% 20%, #152033 0%, transparent 40%), radial-gradient(circle at 50% 50%, #0F172A 0%, #0B1220 100%)'
            : '#FFFFFF'
        }}
      >
        <div className="space-y-2 text-left z-10 max-w-3xl">
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[9px] font-bold uppercase bg-slate-500/10 text-slate-500 tracking-wider">
            <span>Marketplace</span>
          </div>
          <h1 className="text-2xl font-extrabold text-[#0F172A] dark:text-slate-100 tracking-tight leading-tight">
            Discover Campaigns
          </h1>
          <p className="text-xs text-[#64748B] dark:text-[#94A3B8] font-medium leading-relaxed">
            Every campaign open for bidding, in one place. Pick one and send your proposal.
          </p>
        </div>
      </div>

      {/* 2. Redesigned Stats Cards - Height 90-100px, Left Icon Circle, Muted Colors */}
      {/* A dash while the records are still in flight — a 0 would read as a fact. */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          label="Open to bid"
          value={loading ? '—' : statOpenCount}
          subtitle="Still accepting bids"
          icon={Briefcase}
          iconBgClass="bg-blue-500/10"
          iconTextClass="text-blue-500"
        />
        <StatCard
          label="Your live bids"
          value={loading ? '—' : statActiveBidCount}
          subtitle="Placed and not yet decided"
          icon={FileText}
          iconBgClass="bg-orange-500/10"
          iconTextClass="text-orange-500"
        />
        <StatCard
          label="Closing soon"
          value={loading ? '—' : statClosingSoonCount}
          subtitle="Bidding ends within 3 days"
          icon={Clock}
          iconBgClass="bg-red-500/10"
          iconTextClass="text-red-500"
        />
        <StatCard
          label="Won"
          value={wonCount === null ? '—' : wonCount}
          subtitle="Campaigns awarded to you"
          icon={Award}
          iconBgClass="bg-emerald-500/10"
          iconTextClass="text-emerald-500"
        />
      </div>

      {/* 3. Premium Unified Filter Toolbar */}
      <div className="bg-[#F8FAFC] dark:bg-[#162033] p-4 rounded-2xl border border-[#EAECEF] dark:border-slate-800 flex flex-col lg:flex-row gap-5 items-center shadow-xs">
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
            <span>Format:</span>
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="portal-select h-10 text-xs border border-gray-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 focus:outline-none cursor-pointer font-semibold text-gray-700 dark:text-slate-200"
            >
              <option value="All">All Formats</option>
              <option value="topic">Topic</option>
              <option value="image">Image</option>
              <option value="video">Video</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <span>Platform:</span>
            <select
              value={platformFilter}
              onChange={(e) => setPlatformFilter(e.target.value)}
              className="portal-select h-10 text-xs border border-gray-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 focus:outline-none cursor-pointer font-semibold text-gray-700 dark:text-slate-200"
            >
              <option value="All">All Platforms</option>
              {/* Values are the canonical spellings campaigns are actually stored with. */}
              {SOCIAL_PLATFORMS.map((p) => (
                <option key={p.value} value={p.value}>{p.label}</option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2">
            <span>Status:</span>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="portal-select h-10 text-xs border border-gray-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 focus:outline-none cursor-pointer font-semibold text-gray-700 dark:text-slate-200"
            >
              <option value="All">All Statuses</option>
              <option value="Open">Open</option>
              <option value="Closed">Closed</option>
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
              <option value="Closing Soon">Closing Soon</option>
              <option value="Highest Budget">Highest Budget</option>
            </select>
          </div>
        </div>
      </div>

      {/* Campaigns Listing or Full-Width Redesigned Empty State */}
      {loading ? (
        <div className="flex items-center justify-center py-16">
          <div className="h-8 w-8 rounded-full border-4 border-gray-200 border-t-orange-500 animate-spin" />
        </div>
      ) : err ? (
        <div className="bg-white dark:bg-[#162033] rounded-2xl border border-red-150 p-12 text-center shadow-xs max-w-xl mx-auto my-12 space-y-5">
          <div className="h-16 w-16 bg-red-50 dark:bg-red-950/20 border border-red-100 rounded-2xl text-red-500 flex items-center justify-center mx-auto shadow-xs">
            <AlertCircle className="h-8 w-8" />
          </div>
          <div className="space-y-2">
            <h3 className="font-semibold text-lg text-gray-900 dark:text-slate-100">Failed to load campaigns</h3>
            <p className="text-xs text-gray-450 dark:text-slate-400 max-w-sm mx-auto leading-relaxed">
              {err || 'An error occurred while fetching available collaborations. Please try again.'}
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
      ) : !filteredCampaigns.length ? (
        /* 4 & 5. Full-width Split Empty State Card with Guidelines Checklist */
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
            {/* Left Side: Modern illustration icon container (reduced size) */}
            <div className="w-full lg:w-1/4 flex justify-center">
              <div className="h-20 w-20 bg-[#FFF7ED] dark:bg-orange-950/20 border border-orange-100 dark:border-orange-900/30 rounded-2xl flex items-center justify-center text-[#F97316] shadow-xs relative">
                <Gavel className="h-9 w-9" />
              </div>
            </div>

            {/* Right Side: Copywriting details & Actions */}
            <div className="flex-1 space-y-4">
              <div>
                <h3 className="font-semibold text-lg text-gray-900 dark:text-slate-100">
                  {filtersActive ? 'No campaigns match your filters' : 'No campaigns are open right now'}
                </h3>
                <p className="text-xs text-gray-450 dark:text-slate-400 font-semibold leading-relaxed mt-2 max-w-xl">
                  {filtersActive
                    ? 'Clear the search and filters above to see every campaign currently open for bidding.'
                    : 'Nothing is open for bidding at the moment. New campaigns appear here as soon as they are published — every approved creator sees the same list.'}
                </p>
              </div>

              <div className="flex items-center gap-5 pt-1">
                {filtersActive ? (
                  <button
                    onClick={clearFilters}
                    className="h-11 px-6 rounded-xl font-semibold text-xs text-white bg-[#F97316] hover:bg-[#EA580C] dark:bg-[#2563EB] dark:hover:bg-[#3b82f6] transition shadow-xs cursor-pointer flex items-center gap-1.5"
                  >
                    <Search className="h-4 w-4" />
                    <span>Clear Filters</span>
                  </button>
                ) : (
                  <button
                    onClick={() => navigate('/influencer/profile')}
                    className="h-11 px-6 rounded-xl font-semibold text-xs text-white bg-[#F97316] hover:bg-[#EA580C] dark:bg-[#2563EB] dark:hover:bg-[#3b82f6] transition shadow-xs cursor-pointer flex items-center gap-1.5"
                  >
                    <UserCheck className="h-4 w-4" />
                    <span>Go to Profile</span>
                  </button>
                )}

                <button
                  onClick={load}
                  className="h-11 px-6 rounded-xl font-semibold text-xs border border-slate-200 dark:border-slate-700 text-gray-700 dark:text-slate-250 bg-white dark:bg-slate-800 hover:bg-gray-50 dark:hover:bg-slate-700 transition cursor-pointer flex items-center gap-1.5"
                >
                  <RefreshCw className="h-3.5 w-3.5 text-gray-450" />
                  <span>Refresh</span>
                </button>
              </div>
            </div>
          </div>

          {/* Workflow Timeline Illustration */}
          <div className="bg-white dark:bg-[#162033] rounded-2xl border border-gray-150 dark:border-slate-800 p-8 shadow-xs space-y-6 text-left">
            <h4 className="font-semibold text-sm text-gray-800 dark:text-slate-200 uppercase tracking-wider">How an auction works</h4>
            <div className="flex flex-col md:flex-row items-center justify-between gap-6 relative">
              <WorkflowStep num="1" title="Campaign published" desc="It appears here, open for bids" />
              <div className="hidden md:block h-0.5 flex-1 bg-slate-100 dark:bg-slate-800" />
              <WorkflowStep num="2" title="Bid submitted" desc="Your amount, pitch and reach" />
              <div className="hidden md:block h-0.5 flex-1 bg-slate-100 dark:bg-slate-800" />
              <WorkflowStep num="3" title="Bidding closes" desc="At the deadline, no new bids" />
              <div className="hidden md:block h-0.5 flex-1 bg-slate-100 dark:bg-slate-800" />
              <WorkflowStep num="4" title="Awarded" desc="The SAGA team picks the winners" />
              <div className="hidden md:block h-0.5 flex-1 bg-slate-100 dark:bg-slate-800" />
              <WorkflowStep num="5" title="Assignment" desc="Your workspace opens to deliver" />
            </div>
          </div>

          {/* 9. Guidance while the board is empty — every item points at a field that exists. */}
          <div className="bg-white dark:bg-[#162033] rounded-2xl border border-gray-150 dark:border-slate-800 p-6 shadow-xs space-y-4 text-left">
            <h4 className="font-semibold text-xs text-gray-800 dark:text-slate-200 uppercase tracking-wider">What makes a bid stronger</h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
              <TipItem icon={UserCheck} title="Complete your profile" desc="Bio, niche and location" />
              <TipItem icon={Smartphone} title="Add your handles" desc="Platform match uses them" />
              <TipItem icon={FolderHeart} title="Link past work" desc="Portfolio field on the bid form" />
              <TipItem icon={Shield} title="Upload your ID" desc="Verification documents in profile" />
            </div>
          </div>
        </div>
      ) : (
        /* ── Campaign Grid: 3-col image-first marketplace cards ── */
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {filteredCampaigns.map((c) => {
            const Icon = MEDIA_ICON[c.mediaType] || Hash;
            const statusInfo = getCampaignStatus(c);
            const budgetRange = getBudgetRangeStr(c);
            const format = mediaKey(c);
            const postCount = expectedDeliverables({ campaign: c });

            /* ── Cover image: use first asset if available ── */
            const coverAsset = (c.assets || []).find(a => a.type === 'image');
            const coverSrc = coverAsset ? `${API_URL}${coverAsset.url}` : null;

            /* ── "Posted X ago" helper ── */
            const postedAgo = (() => {
              if (!c.createdAt) return null;
              const diffMs = Date.now() - new Date(c.createdAt).getTime();
              const mins = Math.floor(diffMs / 60000);
              if (mins < 60) return `${mins}m ago`;
              const hrs = Math.floor(mins / 60);
              if (hrs < 24) return `${hrs}h ago`;
              const days = Math.floor(hrs / 24);
              if (days < 30) return `${days}d ago`;
              return `${Math.floor(days / 30)}mo ago`;
            })();

            /* ── Deadline label ── */
            const deadlineLabel = c.deadline
              ? new Date(c.deadline).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
              : 'Open-ended';

            return (
              <div
                key={c._id}
                className="group bg-white dark:bg-[#162033] rounded-2xl border border-[#EAECEF] dark:border-slate-800 overflow-hidden shadow-xs hover:shadow-lg hover:-translate-y-1 transition-all duration-300 flex flex-col text-left cursor-pointer"
                onClick={() => handleViewDetails(c)}
              >
                {/* ── Cover Image ── */}
                <div className="relative w-full h-44 overflow-hidden bg-gradient-to-br from-slate-100 to-slate-200 dark:from-slate-800 dark:to-slate-900 flex-shrink-0">
                  {coverSrc ? (
                    <img
                      src={coverSrc}
                      alt={c.title}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                    />
                  ) : (
                    /* Gradient placeholder when no image */
                    <div
                      className="w-full h-full flex items-center justify-center"
                      style={{ background: `linear-gradient(135deg, ${MEDIA_COVER[format]})` }}
                    >
                      <Icon className="h-12 w-12 opacity-25 text-slate-500 dark:text-slate-400" />
                    </div>
                  )}

                  {/* Format pill — top-left */}
                  <span className="absolute top-3 left-3 inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[9px] font-bold uppercase tracking-wide bg-white/90 dark:bg-slate-900/80 text-slate-700 dark:text-slate-200 shadow-sm backdrop-blur-sm border border-white/60">
                    {MEDIA_LABEL[format]}
                  </span>

                  {/* Posted ago pill — top-right */}
                  {postedAgo && (
                    <span className="absolute top-3 right-3 inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[9px] font-semibold bg-black/40 text-white backdrop-blur-sm">
                      <Clock className="h-2.5 w-2.5" />
                      {postedAgo}
                    </span>
                  )}

                  {/* Status badge — bottom-left */}
                  <span className={`absolute bottom-3 left-3 inline-flex px-2 py-0.5 rounded text-[8px] font-bold uppercase border ${statusInfo.cls} backdrop-blur-sm`}>
                    {statusInfo.label}
                  </span>
                </div>

                {/* ── Card Body ── */}
                <div className="flex flex-col flex-1 p-5 space-y-3">

                  {/* Commercial shape of the offer — the client behind it stays hidden. */}
                  <p className="text-[10px] font-bold text-[#F97316] uppercase tracking-wide truncate">
                    {c.offerType === 'fixed' ? 'Fixed payout' : 'Open auction'}
                  </p>

                  {/* Campaign title */}
                  <h3 className="font-bold text-sm text-gray-900 dark:text-slate-100 leading-snug line-clamp-2">
                    {c.title}
                  </h3>

                  {/* Description */}
                  <p className="text-xs text-gray-500 dark:text-slate-400 leading-relaxed line-clamp-3 flex-1">
                    {c.description || 'No description provided for this campaign.'}
                  </p>

                  {/* ── Metadata row ── */}
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-1 border-t border-slate-100 dark:border-slate-800 mt-auto">
                    {/* Budget */}
                    <div className="flex items-center gap-1 text-[10px] font-semibold text-gray-700 dark:text-slate-300">
                      <DollarSign className="h-3 w-3 text-emerald-500" />
                      <span>{budgetRange}</span>
                    </div>

                    {/* Deadline */}
                    <div className="flex items-center gap-1 text-[10px] font-semibold text-gray-500 dark:text-slate-400">
                      <Calendar className="h-3 w-3 text-blue-400" />
                      <span>{deadlineLabel}</span>
                    </div>

                    {/* Deliverables — how many posts winning this actually commits them to */}
                    <div className="flex items-center gap-1 text-[10px] font-semibold text-gray-500 dark:text-slate-400">
                      <ListChecks className="h-3 w-3 text-purple-400" />
                      <span>{postCount} post{postCount === 1 ? '' : 's'}</span>
                    </div>

                    {/* Platforms */}
                    {(c.platforms || []).length > 0 && (
                      <div className="flex items-center gap-1 flex-wrap">
                        {(c.platforms || []).slice(0, 2).map(p => (
                          <span key={p} className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-[#FFF7ED] dark:bg-orange-500/10 text-[#F97316] border border-[#F97316]/15">
                            {p}
                          </span>
                        ))}
                        {(c.platforms || []).length > 2 && (
                          <span className="text-[9px] font-bold text-slate-400">+{c.platforms.length - 2}</span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* ── CTA buttons ── */}
                  <div
                    className="flex items-center gap-2 pt-1"
                    onClick={e => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => handleViewDetails(c)}
                      className="flex-1 h-9 rounded-xl border border-gray-200 dark:border-slate-700 text-xs font-semibold text-gray-700 dark:text-slate-200 bg-white dark:bg-slate-800 hover:bg-gray-50 dark:hover:bg-slate-700 transition active:scale-95 cursor-pointer flex items-center justify-center gap-1.5"
                    >
                      <Eye className="h-3.5 w-3.5 text-gray-400" />
                      View Details
                    </button>

                    {c.biddingClosed ? (
                      /* Past its bidding window — the API refuses new bids from here on. */
                      <span className="flex-1 h-9 rounded-xl flex items-center justify-center text-xs font-semibold bg-slate-50 text-slate-500 border border-slate-200 dark:bg-slate-900 dark:text-slate-400 dark:border-slate-800">
                        <Clock className="h-3.5 w-3.5 mr-1" /> Bidding closed
                      </span>
                    ) : c.offerType === 'fixed' ? (
                      c.myBid && c.myBid.status !== 'Withdrawn' ? (
                        <span className="flex-1 h-9 rounded-xl flex items-center justify-center text-xs font-semibold bg-green-50 text-green-700 border border-green-200 dark:bg-green-950/20 dark:text-green-400 dark:border-green-800/30">
                          <CheckCircle className="h-3.5 w-3.5 mr-1" /> Accepted
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => accept(c)}
                          className="flex-1 h-9 rounded-xl font-bold text-xs text-white bg-[#F97316] hover:bg-[#EA580C] dark:bg-[#2563EB] dark:hover:bg-[#3b82f6] transition shadow-xs active:scale-95 cursor-pointer"
                        >
                          Apply Now
                        </button>
                      )
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleOpenProposal(c)}
                        className="flex-1 h-9 rounded-xl font-bold text-xs text-white bg-[#F97316] hover:bg-[#EA580C] dark:bg-[#2563EB] dark:hover:bg-[#3b82f6] transition shadow-xs active:scale-95 cursor-pointer flex items-center justify-center gap-1.5"
                      >
                        <Gavel className="h-3.5 w-3.5" />
                        {c.myBid ? 'Update Bid' : 'Apply Now'}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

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

const TipItem = ({ icon: Icon, title, desc }) => (
  <div className="flex gap-2.5 items-start p-3 bg-slate-50/40 dark:bg-slate-900/20 border border-slate-100 dark:border-slate-800 rounded-xl text-left">
    <Icon className="h-4 w-4 text-[#F97316] flex-shrink-0 mt-0.5" />
    <div className="space-y-0.5">
      <p className="text-xs font-semibold text-gray-800 dark:text-slate-200">{title}</p>
      <p className="text-[9px] text-gray-400 dark:text-slate-400 font-medium leading-tight">{desc}</p>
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

export default Auctions;
