import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { 
  CheckCircle, Clock, XCircle, AlertCircle, Edit3, Gavel, Briefcase, 
  Bell, ArrowRight, UserCheck, Activity, Calendar, ShieldAlert, 
  Sparkles, ArrowUpRight, Shield, User, FileText, MessageSquare, 
  ShieldCheck, Zap, BookOpen, Megaphone, X 
} from 'lucide-react';
import inf from './api';

const STATUS_BADGE = {
  approved: { label: 'Approved & Active', cls: 'bg-green-50 text-green-700 border-green-200', textCls: 'text-green-800', Icon: CheckCircle },
  pending: { label: 'Pending Admin Review', cls: 'bg-amber-50 text-amber-700 border-amber-200', textCls: 'text-amber-800', Icon: Clock },
  rejected: { label: 'Rejected / Action Required', cls: 'bg-red-50 text-red-700 border-red-200', textCls: 'text-red-800', Icon: XCircle },
  incomplete: { label: 'Profile Incomplete', cls: 'bg-gray-50 text-gray-600 border-gray-200', textCls: 'text-gray-700', Icon: AlertCircle },
};

const getUpdateIcon = (type) => {
  switch (type) {
    case 'message':
      return <MessageSquare className="h-5 w-5 text-blue-500" />;
    case 'assignment':
      return <Briefcase className="h-5 w-5 text-purple-500" />;
    case 'bid':
      return <Gavel className="h-5 w-5 text-amber-500" />;
    case 'profile':
      return <ShieldCheck className="h-5 w-5 text-green-500" />;
    case 'payout':
      return <Zap className="h-5 w-5 text-emerald-500" />;
    default:
      return <FileText className="h-5 w-5 text-slate-500" />;
  }
};

const formatRelativeTime = (dateStr) => {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now - date;
  if (diffMs < 0) return 'Just now';
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);

  if (diffMins < 1) return 'Just now';
  if (diffMins < 60) return `${diffMins}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  if (diffDays === 1) return 'Yesterday';
  if (diffDays < 7) return `${diffDays} days ago`;
  
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

const Dashboard = () => {
  const [profile, setProfile] = useState(null);
  const [notifications, setNotifications] = useState([]);
  const [bids, setBids] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showUpdatesModal, setShowUpdatesModal] = useState(false);

  const loadData = async () => {
    try {
      // Load Profile
      try {
        const res = await inf.get('/me');
        setProfile(res.data.influencer);
      } catch (err) {
        console.error('Failed to load profile', err);
      }

      // Load Notifications
      try {
        const res = await inf.get('/notifications');
        setNotifications(res.data.notifications || []);
      } catch (err) {
        console.error('Failed to load notifications', err);
      }

      // Load Bids
      try {
        const res = await inf.get('/bids');
        setBids(res.data.bids || []);
      } catch (err) {
        console.error('Failed to load bids', err);
      }

      // Load Assignments
      try {
        const res = await inf.get('/assignments');
        setAssignments(res.data.assignments || []);
      } catch (err) {
        console.error('Failed to load assignments', err);
      }
    } catch (err) {
      console.error('Failed to load dashboard data', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const calculateCompletion = (p) => {
    let pct = 0;
    if (p.name) pct += 20;
    if (p.phone) pct += 15;
    if (p.niche) pct += 15;
    if (p.location) pct += 15;
    if (p.bio) pct += 15;
    if (p.socialHandles && p.socialHandles.length > 0) pct += 20;
    return Math.min(pct, 100);
  };

  const getRemainingTasks = (p) => {
    const tasks = [];
    if (!p.name) tasks.push('Add your display name');
    if (!p.phone) tasks.push('Verify contact number');
    if (!p.niche) tasks.push('Add your creator niche');
    if (!p.location) tasks.push('Provide your location');
    if (!p.bio) tasks.push('Write a short biography');
    if (!p.socialHandles || p.socialHandles.length === 0) tasks.push('Add a social handle');
    return tasks;
  };

  const getExtendedUpdates = () => {
    return notifications.map(n => ({
      title: n.title,
      body: n.body,
      createdAt: n.createdAt,
      type: n.type
    }));
  };

  if (loading) return <div className="text-gray-400 text-sm">Loading workspace…</div>;
  if (!profile) return <div className="text-gray-400 text-sm">No profile data found.</div>;

  const badge = STATUS_BADGE[profile.status] || STATUS_BADGE.incomplete;
  const completionPct = calculateCompletion(profile);
  const remainingTasks = getRemainingTasks(profile);
  const activeBidsCount = bids.filter(b => b.status === 'Active' || b.status === 'Active' || b.status === 'Active').length;  return (
    <div className="space-y-8 animate-fade-in text-slate-800 pb-12">
      
      {/* 2. Large Welcome Hero Banner with Premium Organic Background */}
      <div 
        className="rounded-3xl p-8 md:p-10 text-left relative overflow-hidden flex flex-col lg:flex-row lg:items-center lg:justify-between gap-8"
        style={{
          border: '1px solid rgba(148, 163, 184, 0.25)',
          boxShadow: 'inset 0 1px 3px rgba(255, 255, 255, 0.6), inset 0 -4px 12px rgba(15, 23, 42, 0.04), 0 4px 20px rgba(15, 23, 42, 0.03)',
          background: 'radial-gradient(ellipse at center, #FAF8F5 0%, #DCE6F2 70%, #C8D6E8 100%)'
        }}
      >
        {/* Soft Ambient Background Glow / Subtle Radial Highlights */}
        <div 
          className="absolute top-0 right-0 w-[550px] h-[550px] rounded-full pointer-events-none -mr-40 -mt-40 filter blur-[120px] opacity-75"
          style={{ background: 'radial-gradient(circle, #FDE68A 0%, transparent 70%)' }}
        />
        <div 
          className="absolute bottom-0 left-0 w-[550px] h-[550px] rounded-full pointer-events-none -ml-40 -mb-40 filter blur-[120px] opacity-75"
          style={{ background: 'radial-gradient(circle, #7DD3FC 0%, transparent 70%)' }}
        />
        {/* Focal Point Glow behind Welcome Text */}
        <div 
          className="absolute top-[10%] left-[5%] w-[450px] h-[450px] rounded-full pointer-events-none filter blur-[90px] opacity-80"
          style={{ background: 'radial-gradient(circle, #FFFFFF 0%, transparent 75%)' }}
        />

        {/* Left Side */}
        <div className="relative z-10 space-y-4 max-w-xl text-left">
          <div className="flex items-center gap-1.5 text-gray-400 text-xs font-bold uppercase tracking-wider">
            <Sparkles className="h-4 w-4 text-[#F97316]" />
            <span>CREATOR WORKSPACE</span>
          </div>
          <h1 className="text-3xl md:text-4xl font-extrabold tracking-tight text-[#0F172A]">
            {profile.status === 'incomplete' ? 'Welcome' : 'Welcome back'}, {profile.name || 'Creator'}.
          </h1>
          <p className="text-sm md:text-base text-gray-505 text-gray-500 max-w-2xl font-normal leading-relaxed">
            This is your private workspace inside Blura Saga. Manage your creator profile, respond to active auctions, submit bids and track every campaign the brand team assigns to you — in one place.
          </p>
          <div className="flex items-center gap-3 pt-2">
            <Link 
              to="/influencer/auctions"
              className="h-11 px-6 rounded-xl font-bold text-sm bg-[#0F172A] text-white hover:bg-slate-800 transition flex items-center gap-2 shadow-xs"
            >
              <Megaphone className="h-4 w-4" />
              <span>Browse Auctions</span>
            </Link>
            <Link 
              to="/influencer/profile"
              className="h-11 px-6 rounded-xl font-bold text-sm bg-white hover:bg-gray-50 text-gray-700 border border-gray-200 transition flex items-center gap-1.5 shadow-xs"
            >
              <span>{completionPct < 100 ? 'Complete Profile' : 'View Profile'}</span>
              <ArrowUpRight className="h-4 w-4 text-gray-450" />
            </Link>
          </div>
        </div>

        {/* Right Side - Three Compact Summary Cards (Stacked) */}
        <div className="relative z-10 flex flex-col gap-3 lg:w-[320px] w-full flex-shrink-0">
          
          {/* Card 1: Profile Completion */}
          <div className="bg-white border border-gray-150 rounded-xl p-4 shadow-xs flex flex-col text-left">
            <div className="flex items-center gap-1.5 text-xs font-bold uppercase text-gray-450 tracking-wider">
              <span className="h-1.5 w-1.5 rounded-full bg-blue-500" />
              <span>PROFILE COMPLETION</span>
            </div>
            <span className="text-3xl font-black text-gray-900 mt-1">{completionPct}%</span>
            <span className="text-xs text-gray-450 mt-1 font-semibold">
              {remainingTasks.length > 0 ? `Add ${remainingTasks[0].toLowerCase().replace('add ', '').replace('provide ', '')} to reach 100%` : 'Profile 100% complete'}
            </span>
          </div>

          {/* Card 2: Active Bids */}
          <div className="bg-white border border-gray-150 rounded-xl p-4 shadow-xs flex flex-col text-left">
            <div className="flex items-center gap-1.5 text-xs font-bold uppercase text-gray-450 tracking-wider">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
              <span>ACTIVE BIDS</span>
            </div>
            <span className="text-3xl font-black text-gray-900 mt-1">{activeBidsCount}</span>
            <span className="text-xs text-gray-450 mt-1 font-semibold">
              {activeBidsCount === 1 ? '1 active bid placed' : `${activeBidsCount} active bids placed`}
            </span>
          </div>

          {/* Card 3: Assignments */}
          <div className="bg-white border border-gray-150 rounded-xl p-4 shadow-xs flex flex-col text-left">
            <div className="flex items-center gap-1.5 text-xs font-bold uppercase text-gray-450 tracking-wider">
              <span className="h-1.5 w-1.5 rounded-full bg-green-500" />
              <span>ASSIGNMENTS</span>
            </div>
            <span className="text-3xl font-black text-gray-900 mt-1">{assignments.length}</span>
            <span className="text-xs text-gray-450 mt-1 font-semibold">
              {assignments.length === 1 ? '1 due in the next 30 days' : `${assignments.length} due in the next 30 days`}
            </span>
          </div>

        </div>
      </div>

      {/* 3. Row of Four Equal-Height Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
        
        {/* Card 1: Profile Status */}
        <div className="bg-white rounded-2xl border border-gray-150 p-6 shadow-xs flex flex-col justify-between text-left">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-gray-400 uppercase tracking-wider">Profile Status</h3>
              <Shield className="h-4.5 w-4.5 text-gray-300" />
            </div>
            <p className="text-2xl font-extrabold text-gray-800 tracking-tight mt-1">
              {profile.status === 'approved' && 'Approved'}
              {profile.status === 'pending' && 'Pending Approval'}
              {profile.status === 'rejected' && 'Action Required'}
              {profile.status === 'incomplete' && 'Incomplete'}
            </p>
            <p className="text-xs text-gray-450 leading-relaxed font-semibold">
              {profile.status === 'approved' && 'Compliance review finished successfully.'}
              {profile.status === 'pending' && 'Compliance team is reviewing your details.'}
              {profile.status === 'rejected' && `Rejection cause: ${profile.rejectionReason || 'Correct social handles.'}`}
              {profile.status === 'incomplete' && 'Please complete all profile checklists.'}
            </p>
          </div>
          <div className="pt-4">
            <span className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold border ${badge.cls}`}>
              <badge.Icon className="h-4 w-4" /> {badge.label}
            </span>
          </div>
        </div>

        {/* Card 2: Profile Completion */}
        <div className="bg-white rounded-2xl border border-gray-150 p-6 shadow-xs flex flex-col justify-between text-left">
          <div className="space-y-3 w-full">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-gray-400 uppercase tracking-wider">Profile Completion</h3>
              <User className="h-4.5 w-4.5 text-gray-300" />
            </div>
            <p className="text-2xl font-extrabold text-gray-800 tracking-tight mt-1">{completionPct}%</p>
            <div className="h-2 w-full bg-gray-100 rounded-full overflow-hidden">
              <div className="h-full bg-orange-500 rounded-full transition-all duration-300" style={{ width: `${completionPct}%` }} />
            </div>
          </div>
          <div className="pt-2 text-xs text-gray-450 leading-relaxed font-semibold">
            {remainingTasks.length > 0 ? (
              <span className="text-[#F97316]">Next: {remainingTasks[0]}</span>
            ) : (
              <span className="text-green-600">All checklists completed!</span>
            )}
          </div>
        </div>

        {/* Card 3: Recent Activity */}
        <div className="bg-white rounded-2xl border border-gray-150 p-6 shadow-xs flex flex-col justify-between text-left">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-gray-400 uppercase tracking-wider">Recent Activity</h3>
              <Clock className="h-4.5 w-4.5 text-gray-300" />
            </div>
            {notifications.length > 0 ? (
              <div className="space-y-3 mt-1">
                <div className="flex gap-2.5 items-start">
                  <div className="h-8 w-8 rounded-lg bg-gray-50 text-gray-400 flex items-center justify-center flex-shrink-0 mt-0.5 border border-gray-100">
                    <FileText className="h-4.5 w-4.5" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-gray-800 leading-tight truncate">{notifications[0].title}</p>
                    <p className="text-[11px] text-gray-400 mt-0.5">Latest Update</p>
                  </div>
                </div>
                {notifications.length > 1 && (
                  <div className="flex gap-2.5 items-start border-t border-gray-55 pt-2.5">
                    <div className="h-8 w-8 rounded-lg bg-gray-50 text-gray-400 flex items-center justify-center flex-shrink-0 mt-0.5 border border-gray-100">
                      <Briefcase className="h-4.5 w-4.5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-gray-800 leading-tight truncate">{notifications[1].title}</p>
                      <p className="text-[11px] text-gray-450 mt-0.5">Fulfill deliverable details</p>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <p className="text-sm text-gray-400">No recent activity logged.</p>
            )}
          </div>
          <div className="pt-2 text-xs text-gray-400">
            Realtime updates logged
          </div>
        </div>

        {/* Card 4: Quick Actions (Dark background) */}
        <div className="bg-[#0B2740] rounded-2xl p-6 shadow-xs flex flex-col justify-between text-left text-white">
          <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
            <h3 className="text-xs font-bold text-blue-200/60 uppercase tracking-wider">Quick Actions</h3>
            <ArrowRight className="h-4.5 w-4.5 text-blue-200/50" />
          </div>
          <div className="grid grid-cols-1 gap-2 pt-2 flex-1 mt-1 justify-center">
            <Link to="/influencer/profile" className="flex items-center gap-2 px-3 py-2 text-xs font-bold text-white hover:bg-white/10 rounded-lg transition-all text-left">
              <User className="h-4 w-4 text-blue-200/60" />
              <span>Edit Profile</span>
            </Link>
            <Link to="/influencer/auctions" className="flex items-center gap-2 px-3 py-2 text-xs font-bold text-white hover:bg-white/10 rounded-lg transition-all text-left">
              <Gavel className="h-4 w-4 text-blue-200/60" />
              <span>Browse Auctions</span>
            </Link>
            <Link to="/influencer/assignments" className="flex items-center gap-2 px-3 py-2 text-xs font-bold text-white hover:bg-white/10 rounded-lg transition-all text-left">
              <Briefcase className="h-4 w-4 text-blue-200/60" />
              <span>View Assignments</span>
            </Link>
          </div>
        </div>

      </div>

      {/* 4. Latest Updates */}
      <div className="bg-white rounded-2xl border border-gray-150 p-6 md:p-8 shadow-xs text-left space-y-6">
        <div className="flex items-center justify-between pb-3 border-b border-gray-50">
          <div>
            <h3 className="text-base font-extrabold text-gray-800">Latest Updates</h3>
            <p className="text-xs text-gray-450 mt-0.5">Activity across your bids, assignments and profile</p>
          </div>
          <button 
            type="button"
            onClick={() => setShowUpdatesModal(true)}
            className="text-sm font-bold text-gray-450 hover:text-[#F97316] transition focus:outline-none cursor-pointer"
          >
            View all
          </button>
        </div>

        <div className="space-y-4 pt-1">
          {notifications.length > 0 ? (
            notifications.slice(0, 5).map((item, idx) => (
              <div key={idx} className="flex gap-3.5 items-start">
                <div className="h-9 w-9 rounded-lg bg-gray-50 border border-gray-100 text-gray-500 flex items-center justify-center flex-shrink-0 mt-0.5">
                  {getUpdateIcon(item.type)}
                </div>
                <div>
                  <p className="text-sm font-bold text-gray-800">{item.title}</p>
                  {item.body && <p className="text-xs text-gray-500 mt-1 leading-relaxed">{item.body}</p>}
                  <p className="text-xs text-gray-400 mt-1 font-semibold">{formatRelativeTime(item.createdAt)}</p>
                </div>
              </div>
            ))
          ) : (
            <div className="flex flex-col items-center justify-center text-center py-10 px-4">
              <div className="h-12 w-12 rounded-full bg-slate-50 border border-slate-100 flex items-center justify-center text-slate-400 mb-4">
                <Activity className="h-6 w-6 text-slate-400" />
              </div>
              <h4 className="text-base font-extrabold text-gray-800">No recent activity</h4>
              <p className="text-xs text-gray-500 max-w-sm mt-2 leading-relaxed">
                Your recent bids, assignments, campaign updates, and notifications will appear here once you start using the platform.
              </p>
            </div>
          )}
        </div>
      </div>

      {/* 5. Updates Modal */}
      {showUpdatesModal && (
        <div className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4 overflow-y-auto animate-fade-in backdrop-blur-xs">
          {/* Backdrop Click Handler */}
          <div className="absolute inset-0 cursor-default" onClick={() => setShowUpdatesModal(false)} />
          
          {/* Modal Container */}
          <div className="relative bg-white rounded-3xl shadow-2xl border border-gray-100 w-full max-w-lg overflow-hidden flex flex-col max-h-[85vh] z-10">
            {/* Header */}
            <div className="px-6 py-5 border-b border-gray-100 flex items-center justify-between bg-slate-50">
              <div>
                <h3 className="text-lg font-extrabold text-gray-900">Latest Updates</h3>
                <p className="text-xs text-gray-400 mt-0.5">Activity history across bids, assignments, and profile</p>
              </div>
              <button 
                type="button"
                onClick={() => setShowUpdatesModal(false)}
                className="text-gray-400 hover:text-gray-600 p-2 rounded-xl hover:bg-gray-100 transition-colors focus:outline-none cursor-pointer"
                title="Close updates modal"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* List */}
            <div className="flex-1 overflow-y-auto p-6 space-y-5">
              {getExtendedUpdates().length > 0 ? (
                getExtendedUpdates().map((item, idx) => (
                  <div key={idx} className="flex gap-4 items-start pb-4 border-b border-slate-50 last:border-b-0 last:pb-0">
                    <div className="h-9 w-9 rounded-xl bg-slate-50 border border-slate-100 text-slate-500 flex items-center justify-center flex-shrink-0 mt-0.5">
                      {getUpdateIcon(item.type)}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-bold text-gray-800 leading-tight">{item.title}</p>
                      {item.body && <p className="text-xs text-gray-500 mt-1 font-medium leading-relaxed">{item.body}</p>}
                      <p className="text-[10px] text-gray-400 mt-1.5 font-bold uppercase tracking-wider">
                        {formatRelativeTime(item.createdAt)}
                      </p>
                    </div>
                  </div>
                ))
              ) : (
                <div className="flex flex-col items-center justify-center text-center py-12 px-4">
                  <div className="h-12 w-12 rounded-full bg-slate-50 border border-slate-100 flex items-center justify-center text-slate-400 mb-4">
                    <Activity className="h-6 w-6 text-slate-400" />
                  </div>
                  <h4 className="text-base font-extrabold text-gray-800">No recent activity</h4>
                  <p className="text-xs text-gray-500 max-w-sm mt-2 leading-relaxed">
                    Your recent bids, assignments, campaign updates, and notifications will appear here once you start using the platform.
                  </p>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="px-6 py-4 border-t border-gray-100 flex justify-end bg-slate-50">
              <button 
                type="button"
                onClick={() => setShowUpdatesModal(false)}
                className="h-10 px-5 rounded-xl font-bold text-xs bg-[#0F172A] text-white hover:bg-slate-800 transition shadow-xs focus:outline-none cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
};

export default Dashboard;
