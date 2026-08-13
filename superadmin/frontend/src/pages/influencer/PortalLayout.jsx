import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Outlet, NavLink, Link, Navigate, useNavigate, useLocation } from 'react-router-dom';
import { LayoutDashboard, User, Gavel, ListChecks, Briefcase, LogOut, Megaphone, Bell, CheckCheck, ChevronLeft, ChevronRight, Search, ChevronDown, MessageSquare, Send, Settings, Lock, HelpCircle, Paperclip, Smile, Sun, Moon, Palette, Sparkles, X, RefreshCw } from 'lucide-react';
import inf, { INF_TOKEN_KEY, getInfluencerUser, clearInfluencerSession, API_URL } from './api';
import { useTheme } from './ThemeContext';
import { PageRefreshProvider, usePageRefresh } from '../../components/PageRefresh';
import logoImg from '../../assets/logo.png';

const ORANGE = '#F97316';
const ORANGE_HOVER = '#EA580C';

const NAV = [
  { name: 'Dashboard', href: '/influencer/dashboard', icon: LayoutDashboard },
  { name: 'My Profile', href: '/influencer/profile', icon: User },
  { name: 'Auctions', href: '/influencer/auctions', icon: Gavel },
  { name: 'My Bids', href: '/influencer/bids', icon: ListChecks },
  { name: 'Assignments', href: '/influencer/assignments', icon: Briefcase },
];

const PAGE_HEADERS = {
  '/influencer/dashboard': {
    title: 'Dashboard',
    subtitle: 'Manage your profile, auctions, bids and assignments.'
  },
  '/influencer/profile': {
    title: 'My Profile',
    subtitle: 'View and manage your creator profile and social accounts.'
  },
  '/influencer/auctions': {
    title: 'Auctions',
    subtitle: 'Browse available brand collaborations and submit proposals for campaigns that match your profile.'
  },
  '/influencer/bids': {
    title: 'My Bids',
    subtitle: "Track all campaign bids you've submitted and monitor their approval status."
  },
  '/influencer/assignments': {
    title: 'Assignments',
    subtitle: 'Manage your active collaborations, campaign deliverables, submissions, and deadlines.'
  },
  '/influencer/settings': {
    title: 'Account Settings',
    subtitle: 'Manage your account security, notification channels and system preferences.'
  },
  '/influencer/help': {
    title: 'Help & Support',
    subtitle: 'Find answers, report platform issues, or contact support operations.'
  }
};

// The only account state the API sends for the signed-in creator is `status`
// (publicInfluencer in influencerAuthController) — there is no role field to show.
const STATUS_LABEL = {
  approved: 'Approved Creator',
  pending: 'Pending Approval',
  rejected: 'Not Approved',
  incomplete: 'Profile Incomplete',
};

export const RequireInfluencerAuth = ({ children }) => {
  const token = localStorage.getItem(INF_TOKEN_KEY);
  return token ? children : <Navigate to="/influencer/login" replace />;
};

const ThemeToggle = ({ theme, setTheme }) => {
  const getThemeIcon = () => {
    switch (theme) {
      case 'light': return <Moon className="h-[19px] w-[19px]" />;
      case 'dark': return <Palette className="h-[19px] w-[19px] text-teal-600 dark:text-teal-400" />;
      case 'teal': return <Sparkles className="h-[19px] w-[19px] text-orange-500" />;
      case 'saga': return <Sun className="h-[19px] w-[19px]" />;
      default: return <Moon className="h-[19px] w-[19px]" />;
    }
  };

  const getThemeTitle = () => {
    switch (theme) {
      case 'light': return 'Switch to Dark Mode';
      case 'dark': return 'Switch to Enterprise Teal Mode';
      case 'teal': return 'Switch to Saga Tenant Mode';
      case 'saga': return 'Switch to Light Mode';
      default: return 'Switch Theme';
    }
  };

  const cycleTheme = () => {
    setTheme(prev => {
      if (prev === 'light') return 'dark';
      if (prev === 'dark') return 'teal';
      if (prev === 'teal') return 'saga';
      return 'light';
    });
  };

  return (
    <button
      type="button"
      onClick={cycleTheme}
      className="text-gray-500 dark:text-slate-400 hover:text-gray-800 dark:hover:text-slate-200 p-1.5 hover:bg-gray-100 dark:hover:bg-slate-800 rounded-lg border border-transparent dark:border-slate-700/40 transition-colors duration-200 focus:outline-none cursor-pointer flex items-center justify-center"
      title={getThemeTitle()}
    >
      {getThemeIcon()}
    </button>
  );
};

const timeAgo = (ts) => {
  if (!ts) return '';
  const mins = Math.floor((Date.now() - new Date(ts).getTime()) / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return days === 1 ? '1 day ago' : `${days} days ago`;
};

// Re-runs whichever portal page is mounted. Its own component, not part of the shell,
// so the caption's 30s tick repaints these two nodes instead of the whole layout
// (which would drag the routed <Outlet /> subtree along with it every half minute).
const HeaderRefreshButton = () => {
  const { refresh, refreshing, lastRefreshedAt, canRefresh } = usePageRefresh();
  // timeAgo() formats a timestamp that never changes, so nothing would repaint the
  // caption as the minutes pass — this counter forces it.
  const [, setTick] = useState(0);

  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, []);

  return (
    <>
      <button
        type="button"
        onClick={refresh}
        disabled={refreshing || !canRefresh}
        className="text-gray-500 dark:text-slate-400 hover:text-gray-800 dark:hover:text-slate-200 p-1.5 hover:bg-gray-100 dark:hover:bg-slate-800 rounded-lg border border-transparent dark:border-slate-700/40 transition-colors duration-200 focus:outline-none cursor-pointer flex items-center justify-center disabled:opacity-40 disabled:cursor-not-allowed"
        title="Refresh this page"
        aria-label="Refresh this page"
      >
        <RefreshCw className={`h-[19px] w-[19px] ${refreshing ? 'animate-spin' : ''}`} />
      </button>
      {lastRefreshedAt && (
        <span className="hidden xl:block text-[10px] text-[#64748B] dark:text-slate-500 leading-tight">
          Updated {timeAgo(lastRefreshedAt).toLowerCase()}
        </span>
      )}
    </>
  );
};

const PortalLayoutInner = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const user = getInfluencerUser();
  const { theme, setTheme } = useTheme();
  const [isCollapsed, setIsCollapsed] = useState(() => {
    const saved = localStorage.getItem('inf_sidebar_collapsed');
    if (saved === null) return true;
    return saved === 'true';
  });
  const [profileDropdownAnchor, setProfileDropdownAnchor] = useState(null); // null, 'header', or 'sidebar'
  const [supportPanelOpen, setSupportPanelOpen] = useState(false);
  const [unreadMessagesCount, setUnreadMessagesCount] = useState(0);

  const loadUnreadMessagesCount = async () => {
    try {
      const res = await inf.get('/chat?markRead=false');
      if (res.data.ok) {
        const msgList = res.data.messages || [];
        const count = msgList.filter(m => m.sender === 'admin' && !m.read).length;
        setUnreadMessagesCount(count);
      }
    } catch (err) {
      console.error('Failed to load unread messages', err);
    }
  };

  useEffect(() => {
    loadUnreadMessagesCount();
    const t = setInterval(loadUnreadMessagesCount, 15000);
    return () => clearInterval(t);
  }, []);

  const sidebarRef = useRef(null);

  useEffect(() => {
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = originalOverflow;
    };
  }, []);

  useEffect(() => {
    const sidebar = sidebarRef.current;
    if (!sidebar) return;

    const handleWheel = (e) => {
      const { scrollTop, scrollHeight, clientHeight } = sidebar;
      const delta = e.deltaY;
      const isScrollingDown = delta > 0;

      e.stopPropagation();

      if (scrollHeight > clientHeight) {
        if (isScrollingDown && scrollTop + clientHeight >= scrollHeight) {
          e.preventDefault();
        } else if (!isScrollingDown && scrollTop <= 0) {
          e.preventDefault();
        }
      } else {
        e.preventDefault();
      }
    };

    sidebar.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      sidebar.removeEventListener('wheel', handleWheel);
    };
  }, []);

  const toggleSidebar = () => {
    setIsCollapsed(prev => {
      localStorage.setItem('inf_sidebar_collapsed', !prev);
      return !prev;
    });
  };

  const logout = () => {
    clearInfluencerSession();
    navigate('/influencer/login');
  };

  const activeNav = NAV.find(item => item.href === location.pathname);
  const pageTitle = activeNav ? activeNav.name : 'Influencer Portal';

  // Extract initials for avatar fallback
  const getInitials = (name) => {
    if (!name) return 'IP';
    return name.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();
  };

  return (
    <div className="h-screen overflow-hidden flex bg-[#F7F9FC] dark:bg-[#0B1220] font-sans text-[#0F172A]">
      {/* Collapsible Left Sidebar - Premium Unified Shell */}
      <aside 
        className={`relative z-30 bg-[#E4ECF7] border-r border-[#D3DEEC] dark:bg-[#0B1320] dark:border-slate-800/80 flex flex-col transition-all duration-300 flex-shrink-0 ${
          isCollapsed ? 'w-[76px]' : 'w-[250px]'
        }`}
      >
        {/* Collapse Button floating on right border */}
        <button 
          onClick={toggleSidebar} 
          className="absolute top-7 -right-3 h-6 w-6 rounded-full border border-gray-200 bg-white flex items-center justify-center text-gray-400 hover:text-gray-600 shadow-sm z-50 hover:bg-gray-50 transition-colors focus:outline-none"
          title={isCollapsed ? "Expand Sidebar" : "Collapse Sidebar"}
        >
          {isCollapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronLeft className="h-3.5 w-3.5" />}
        </button>

        <div 
          ref={sidebarRef}
          className="flex-1 flex flex-col justify-between overflow-y-auto overscroll-contain"
          style={{ overscrollBehavior: 'contain' }}
        >

        <div>
          {/* Branding Section */}
          <div className={`flex items-center gap-3 px-5 h-[76px] border-b border-[#D3DEEC] dark:border-slate-800 ${isCollapsed ? 'justify-center' : ''}`}>
            <div className="h-9 w-9 rounded-xl flex items-center justify-center flex-shrink-0" style={{ backgroundColor: ORANGE }}>
              <Megaphone className="h-5 w-5 text-white" />
            </div>
            {!isCollapsed && (
              <div className="min-w-0">
                <p className="font-extrabold text-sm tracking-widest text-[#0B2740] dark:text-slate-100 uppercase leading-none">Blura Saga</p>
                <p className="text-[#64748B] text-[9px] uppercase font-bold tracking-widest mt-1.5 font-medium">Influencer Portal</p>
              </div>
            )}
          </div>

          {/* Section Title */}
          {!isCollapsed && (
            <div className="px-6 pt-4 pb-1">
              <span className="text-[10px] font-bold text-[#64748B] uppercase tracking-widest">Workspace</span>
            </div>
          )}

          {/* Navigation Links */}
          <nav className="p-4 pt-1 space-y-2">
            {NAV.map(({ name, href, icon: Icon }) => (
              <NavLink 
                key={href} 
                to={href}
                className={({ isActive }) =>
                  `relative flex items-center gap-3 h-12 px-4 rounded-xl text-sm font-semibold transition-all duration-200 overflow-hidden ${
                    isActive 
                      ? 'text-[#EA580C] bg-[#FFF7ED] dark:bg-[#1A2740] dark:text-white shadow-sm' 
                      : 'text-[#475569] hover:bg-[#D9E6F5] dark:hover:bg-white/5 hover:text-[#0F172A] dark:hover:text-white'
                  } ${isCollapsed ? 'justify-center' : ''}`
                }
                title={isCollapsed ? name : ''}
              >
                {({ isActive }) => (
                  <>
                    {/* Thicker Left Accent Bar (4px) */}
                    {isActive && (
                      <span className="absolute left-0 top-2.5 bottom-2.5 w-[4px] bg-[#F97316] rounded-r" />
                    )}
                    <Icon className={`h-[18px] w-[18px] flex-shrink-0 transition-colors ${isActive ? 'text-[#F97316]' : 'text-[#64748B]'}`} />
                    {!isCollapsed && <span>{name}</span>}
                  </>
                )}
              </NavLink>
            ))}
          </nav>
        </div>
        
        {/* Bottom Section */}
        <div className="p-4 border-t border-[#D3DEEC] dark:border-slate-800 space-y-4">
          {!isCollapsed ? (
            <div className="px-3 py-1 flex flex-col items-center text-center gap-2 opacity-80 hover:opacity-100 transition-opacity">
              <span className="text-[10px] text-[#64748B] dark:text-[#94A3B8] font-bold uppercase tracking-wider text-center">Powered by</span>
              <img src={logoImg} alt="Blue Cloud Softech" className="h-14 object-contain dark:invert dark:brightness-200" />
            </div>
          ) : (
            <div className="flex justify-center opacity-80 hover:opacity-100 transition-opacity" title="Powered by Blue Cloud Softech">
              <img src={logoImg} alt="BCS" className="h-6 w-6 rounded object-cover dark:invert dark:brightness-200" />
            </div>
          )}

          {/* Logout Button */}
          <button 
            onClick={logout} 
            className={`w-full flex items-center gap-2.5 px-3 py-2 text-xs font-bold text-[#475569] hover:text-red-500 hover:bg-red-50/50 rounded-xl transition-all ${
              isCollapsed ? 'justify-center' : ''
            }`}
            title="Log Out"
          >
            <LogOut className="h-[15px] w-[15px] flex-shrink-0 text-gray-400" />
            {!isCollapsed && <span>Log Out</span>}
          </button>
        </div>
      </div>
    </aside>

      <div 
        className="flex-1 flex flex-col h-screen overflow-hidden bg-[#F7F9FC] dark:bg-[#0B1220] transition-all duration-300"
      >
        {/* Global Toolbar Header */}
        <header className="sticky top-0 z-20 flex-shrink-0 flex items-center justify-between pl-14 pr-10 h-[76px] border-b border-[#D3DEEC] dark:border-slate-800 bg-[#E4ECF7]/95 dark:bg-[#0B1220]/95 backdrop-blur-md">
          {/* Global Search Bar on the far left */}
          <GlobalSearch />

          {/* Right Actions */}
          <div className="flex items-center">
            <div className="flex items-center gap-3">
              <HeaderRefreshButton />
              <ThemeToggle theme={theme} setTheme={setTheme} />
              <NotificationBell onOpenChat={() => setSupportPanelOpen(true)} />
              <button 
                type="button"
                onClick={() => {
                  setSupportPanelOpen(true);
                  setUnreadMessagesCount(0);
                }}
                className="relative text-gray-500 hover:text-gray-800 p-1.5 hover:bg-gray-100 rounded-lg transition-all focus:outline-none"
                title="Support Messages"
              >
                <MessageSquare className="h-[19px] w-[19px]" />
                {unreadMessagesCount > 0 && (
                  <span className="absolute top-1.5 right-1.5 min-w-[15px] h-3.5 px-0.5 rounded-full text-[9px] font-bold text-white flex items-center justify-center animate-pulse"
                    style={{ background: '#F97316' }}>
                    {unreadMessagesCount}
                  </span>
                )}
              </button>
            </div>
            
            {/* Subtle vertical divider */}
            <div className="h-6 w-[1px] bg-[#D3DEEC] ml-4 mr-2" />

            <div className="relative">
              <button 
                onClick={() => setProfileDropdownAnchor(prev => prev === 'header' ? null : 'header')}
                className="profile-trigger flex items-center pl-2 pr-3 py-1.5 hover:bg-[#D9E6F5] rounded-xl transition-all duration-200 group flex-shrink-0 focus:outline-none"
                title="Open Profile Menu"
              >
                <div className="h-10 w-10 rounded-full bg-[#FFF7ED] text-[#F97316] border border-[#F97316]/10 flex items-center justify-center text-sm font-extrabold flex-shrink-0 overflow-hidden">
                  {getInitials(user?.name)}
                </div>

                <div className="flex flex-col text-left ml-3 hidden sm:flex">
                  <span className="text-[15px] font-semibold text-[#111827] leading-tight group-hover:text-[#EA580C] transition-colors">
                    {user?.name || 'Creator'}
                  </span>
                  <span className="text-[13px] text-[#6B7280] font-normal mt-0.5">
                    {STATUS_LABEL[user?.status] || 'Creator'}
                  </span>
                </div>
                
                <ChevronDown className="h-4 w-4 text-[#6B7280] group-hover:text-gray-600 transition-colors ml-2 flex-shrink-0" />
              </button>
              {profileDropdownAnchor === 'header' && (
                <ProfileDropdown 
                  user={user} 
                  onClose={() => setProfileDropdownAnchor(null)} 
                  position="header" 
                  logout={logout}
                  navigate={navigate}
                />
              )}
            </div>
          </div>
        </header>

        {/* Content Body with Dynamic Page Header & 32px spacing */}
        <main className="flex-1 overflow-y-auto pt-8 pb-10 pl-14 pr-10 max-w-7xl w-full mx-auto space-y-8">
          {(() => {
            if (
              location.pathname === '/influencer/auctions' || 
              location.pathname === '/influencer/bids' ||
              location.pathname === '/influencer/assignments'
            ) return null;
            const headerInfo = PAGE_HEADERS[location.pathname];
            if (!headerInfo) return null;
            return (
              <div className="space-y-1">
                <h1 className="text-3xl font-extrabold text-[#0F172A] tracking-tight">{headerInfo.title}</h1>
                <p className="text-sm text-[#64748B] font-normal">{headerInfo.subtitle}</p>
              </div>
            );
          })()}
          <div>
            <Outlet />
          </div>
        </main>
      </div>
      <SupportPanel 
        open={supportPanelOpen} 
        onClose={() => setSupportPanelOpen(false)} 
      />
    </div>
  );
};

// The header lives inside the provider too — the refresh button reads the same
// context the routed page writes to via useRegisterRefresh().
const PortalLayout = () => (
  <PageRefreshProvider>
    <PortalLayoutInner />
  </PageRefreshProvider>
);

// The header renders on every page, so the searchable corpus is pulled lazily on first
// focus and kept at module scope — fetching three lists per page load would triple the
// portal's API traffic for a control most creators never touch.
const SEARCH_TTL_MS = 60000;
const searchCache = { at: 0, campaigns: [], bids: [], assignments: [], blocked: '' };

const matchesQuery = (text, q) => (text || '').toLowerCase().includes(q);

const formatDate = (value) =>
  new Date(value).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

const formatAmount = (value) => `₹${Number(value || 0).toLocaleString('en-IN')}`;

const GlobalSearch = () => {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [term, setTerm] = useState('');
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [blocked, setBlocked] = useState('');
  const [data, setData] = useState(null);
  const boxRef = useRef(null);
  const inFlightRef = useRef(false);

  useEffect(() => {
    const t = setTimeout(() => setTerm(query.trim().toLowerCase()), 200);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e) => { if (e.key === 'Escape') setOpen(false); };
    const onMouseDown = (e) => {
      if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onMouseDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onMouseDown);
    };
  }, [open]);

  const loadCorpus = async () => {
    if (inFlightRef.current) return;
    const fresh = searchCache.at && Date.now() - searchCache.at < SEARCH_TTL_MS;
    if (fresh) {
      setData({ campaigns: searchCache.campaigns, bids: searchCache.bids, assignments: searchCache.assignments });
      setBlocked(searchCache.blocked);
      setFailed(false);
      return;
    }
    inFlightRef.current = true;
    setLoading(true);
    setFailed(false);
    setBlocked('');
    try {
      const [campaignsRes, bidsRes, assignmentsRes] = await Promise.all([
        inf.get('/campaigns'),
        inf.get('/bids'),
        inf.get('/assignments'),
      ]);
      const next = {
        campaigns: campaignsRes.data.campaigns || [],
        bids: bidsRes.data.bids || [],
        assignments: assignmentsRes.data.assignments || [],
      };
      Object.assign(searchCache, next, { at: Date.now(), blocked: '' });
      setData(next);
    } catch (err) {
      // All three endpoints sit behind requireApproved — a creator awaiting approval
      // genuinely has nothing to search yet, which is not a failure worth an error.
      if (err?.response?.status === 403) {
        const message = err.response.data?.message || 'Your account is not approved yet.';
        Object.assign(searchCache, { campaigns: [], bids: [], assignments: [], at: Date.now(), blocked: message });
        setData({ campaigns: [], bids: [], assignments: [] });
        setBlocked(message);
      } else {
        setFailed(true);
      }
    } finally {
      setLoading(false);
      inFlightRef.current = false;
    }
  };

  const groups = useMemo(() => {
    if (!term || !data) return null;
    const hits = (campaign) => matchesQuery(campaign?.title, term) || matchesQuery(campaign?.description, term);
    return {
      campaigns: data.campaigns.filter((c) => hits(c)),
      bids: data.bids.filter((b) => hits(b.campaign)),
      assignments: data.assignments.filter((a) => hits(a.campaign)),
    };
  }, [term, data]);

  const totalHits = groups ? groups.campaigns.length + groups.bids.length + groups.assignments.length : 0;
  const showPanel = open && (loading || failed || !!blocked || !!term);

  const go = (path) => {
    setOpen(false);
    navigate(path);
  };

  const Row = ({ title, detail, onClick }) => (
    <button
      type="button"
      onClick={onClick}
      className="w-full text-left px-4 py-2.5 hover:bg-gray-50 dark:hover:bg-white/5 transition-colors focus:outline-none focus:bg-gray-50 dark:focus:bg-white/5"
    >
      <p className="text-sm font-semibold text-gray-800 dark:text-slate-100 truncate">{title}</p>
      <p className="text-[11px] text-gray-500 dark:text-slate-400 mt-0.5 truncate">{detail}</p>
    </button>
  );

  const Section = ({ label, children }) => (
    <div className="border-b border-gray-100 dark:border-slate-800 last:border-b-0">
      <p className="px-4 pt-3 pb-1 text-[10px] font-bold uppercase tracking-widest text-[#64748B]">{label}</p>
      {children}
    </div>
  );

  return (
    <div ref={boxRef} className="flex items-center relative w-full max-w-[650px]">
      <Search className="absolute left-4 h-4.5 w-4.5 text-gray-450 pointer-events-none" />
      <input
        type="text"
        value={query}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
        onFocus={() => { setOpen(true); loadCorpus(); }}
        placeholder="Search auctions, bids and assignments..."
        className="w-full h-11 pl-11 pr-4 py-2 text-sm bg-slate-50 dark:bg-[#162033] border border-slate-200 dark:border-slate-800 rounded-xl focus:bg-white dark:focus:bg-[#162033] focus:outline-none focus:ring-1 focus:ring-orange-500 focus:border-orange-500 text-gray-700 dark:text-slate-200 dark:placeholder-slate-500 transition-all duration-150 font-medium"
      />

      {showPanel && (
        <div className="absolute left-0 right-0 top-full mt-2 max-h-96 overflow-y-auto bg-white dark:bg-[#162033] rounded-xl shadow-2xl border border-gray-150 dark:border-slate-800 z-50">
          {loading ? (
            <p className="px-4 py-6 text-sm text-gray-400 dark:text-slate-500 text-center">Loading your auctions, bids and assignments…</p>
          ) : failed ? (
            <p className="px-4 py-6 text-sm text-red-500 text-center font-medium">Search is unavailable — we couldn't load your auctions, bids and assignments.</p>
          ) : blocked ? (
            <p className="px-4 py-6 text-sm text-gray-500 dark:text-slate-400 text-center font-medium">{blocked}</p>
          ) : !term ? null : totalHits === 0 ? (
            <p className="px-4 py-6 text-sm text-gray-400 dark:text-slate-500 text-center">No matches for “{query.trim()}”.</p>
          ) : (
            <>
              {groups.campaigns.length > 0 && (
                <Section label="Auctions">
                  {groups.campaigns.map((c) => (
                    <Row
                      key={c._id}
                      title={c.title}
                      detail={c.deadline ? `Deadline ${formatDate(c.deadline)}` : 'No deadline set'}
                      onClick={() => go('/influencer/auctions')}
                    />
                  ))}
                </Section>
              )}
              {groups.bids.length > 0 && (
                <Section label="My Bids">
                  {groups.bids.map((b) => (
                    <Row
                      key={b._id}
                      title={b.campaign?.title}
                      detail={`${formatAmount(b.amount)} · ${b.status}`}
                      onClick={() => go('/influencer/bids')}
                    />
                  ))}
                </Section>
              )}
              {groups.assignments.length > 0 && (
                <Section label="Assignments">
                  {groups.assignments.map((a) => (
                    <Row
                      key={a._id}
                      title={a.campaign?.title}
                      detail={a.finalAmount ? `${a.status} · ${formatAmount(a.finalAmount)}` : a.status}
                      onClick={() => go('/influencer/assignments')}
                    />
                  ))}
                </Section>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};

const ORANGE_BADGE = '#F97316';
const TYPE_DOT = {
  auction: 'bg-blue-500', award: 'bg-green-500', approval: 'bg-green-500',
  rejection: 'bg-red-500', assignment: 'bg-purple-500', chat: 'bg-orange-500',
};

const NotificationBell = ({ onOpenChat }) => {
  const navigate = useNavigate();
  const [items, setItems] = useState([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const ref = useRef();

  const load = async () => {
    try {
      const res = await inf.get('/notifications');
      setItems(res.data.notifications || []);
      setUnread(res.data.unread || 0);
    } catch { /* portal interceptor handles 401 */ }
  };

  useEffect(() => {
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const onClick = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, []);

  const openItem = async (n) => {
    if (!n.read) {
      try { await inf.put(`/notifications/${n._id}/read`); } catch { /* noop */ }
      setItems((arr) => arr.map((x) => (x._id === n._id ? { ...x, read: true } : x)));
      setUnread((u) => Math.max(0, u - 1));
    }
    setOpen(false);
    if (n.type === 'chat') {
      if (onOpenChat) onOpenChat();
    } else if (n.link) {
      navigate(n.link);
    }
  };

  const markAll = async () => {
    try { await inf.put('/notifications/read-all'); } catch { /* noop */ }
    setItems((arr) => arr.map((x) => ({ ...x, read: true })));
    setUnread(0);
  };

  return (
    <div className="relative flex items-center" ref={ref}>
      <button 
        type="button"
        onClick={() => setOpen((o) => !o)} 
        className="relative text-gray-500 hover:text-gray-800 p-1.5 hover:bg-gray-100 rounded-lg transition-all"
        title="Notifications"
      >
        <Bell className="h-[19px] w-[19px]" />
        {unread > 0 && (
          <span className="absolute top-1.5 right-1.5 min-w-[15px] h-3.5 px-0.5 rounded-full text-[9px] font-bold text-white flex items-center justify-center animate-pulse"
            style={{ background: ORANGE_BADGE }}>
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-2 w-80 max-h-96 overflow-y-auto bg-white rounded-xl shadow-2xl border border-gray-150 z-50">
          <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100 sticky top-0 bg-white">
            <p className="font-bold text-gray-800 text-sm">Notifications</p>
            {unread > 0 && (
              <button onClick={markAll} className="flex items-center gap-1 text-xs font-semibold text-gray-400 hover:text-gray-700">
                <CheckCheck className="h-3.5 w-3.5" /> Mark all read
              </button>
            )}
          </div>
          {!items.length ? (
            <p className="px-4 py-6 text-sm text-gray-400 text-center">No notifications yet.</p>
          ) : items.map((n) => (
            <button key={n._id} onClick={() => openItem(n)}
              className={`w-full text-left px-4 py-3 border-b border-gray-50 hover:bg-gray-50 transition ${n.read ? '' : 'bg-orange-50/40'}`}>
              <div className="flex items-start gap-2">
                <span className={`mt-1.5 h-2 w-2 rounded-full flex-shrink-0 ${TYPE_DOT[n.type] || 'bg-gray-400'}`} />
                <div className="min-w-0">
                  <p className={`text-sm ${n.read ? 'text-gray-600' : 'text-gray-900 font-semibold'}`}>{n.title}</p>
                  {n.body && <p className="text-xs text-gray-400 mt-0.5">{n.body}</p>}
                  <p className="text-[10px] text-gray-300 mt-1">{new Date(n.createdAt).toLocaleString()}</p>
                </div>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

const DateSeparator = ({ label }) => (
  <div className="flex justify-center my-6 select-none">
    <div className="bg-gray-100 dark:bg-slate-800 text-gray-500 dark:text-slate-400 text-[10px] font-bold px-3 py-1 rounded-full border border-gray-200/50 dark:border-slate-700/50 shadow-2xs uppercase tracking-wider">
      {label}
    </div>
  </div>
);

const SupportPanel = ({ open, onClose }) => {
  const [messages, setMessages] = useState([]);
  const [inputValue, setInputValue] = useState('');
  const messagesEndRef = useRef();
  const panelRef = useRef();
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

  const loadMessages = async () => {
    try {
      const res = await inf.get(`/chat?markRead=${open ? 'true' : 'false'}`);
      if (res.data.ok) {
        setMessages(res.data.messages || []);
      }
    } catch (err) {
      console.error('Failed to load chat messages', err);
    }
  };

  useEffect(() => {
    if (!open) return;
    isInitialLoadRef.current = true;
    loadMessages();
    const t = setInterval(loadMessages, 3000);
    return () => {
      clearInterval(t);
      attachments.forEach(a => {
        if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
      });
    };
  }, [open]);

  useEffect(() => {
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
  }, [messages, open]);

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

  // Handle Escape key to close
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && open) onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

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
          const res = await fetch(`${API_URL}/api/influencer-portal/chat/upload`, {
            method: 'POST',
            body: formData,
            headers: {
              'Authorization': `Bearer ${localStorage.getItem(INF_TOKEN_KEY)}`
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

      const res = await inf.post('/chat', {
        text: inputValue.trim(),
        attachments: uploadedAttachments
      });

      if (res.data.ok) {
        setMessages(prev => [...prev, res.data.message]);
        setInputValue('');
        attachments.forEach(a => {
          if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
        });
        setAttachments([]);
      }
    } catch (err) {
      console.error('Failed to send message', err);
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

  // A message with no server timestamp gets no timestamp — never a guessed one.
  const formatTime = (isoString) => {
    if (!isoString) return '';
    try {
      const d = new Date(isoString);
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  };

  const getMessageDateLabel = (dateStr) => {
    if (!dateStr) return '';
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

  let lastDateLabel = '';

  return (
    <>
      {/* Backdrop overlay */}
      <div 
        className={`fixed inset-0 bg-slate-900/40 z-40 transition-opacity duration-300 ${
          open ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
        onClick={onClose}
      />

      {/* Slide-over panel */}
      <div 
        ref={panelRef}
        className={`fixed right-0 top-0 bottom-0 z-50 h-full w-full sm:w-[420px] md:w-[450px] bg-white shadow-2xl border-l border-gray-100 flex flex-col overflow-hidden transition-transform duration-300 ease-in-out ${
          open ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        {/* Support Header */}
        <div className="bg-[#0B2740] text-white px-6 py-5 flex items-center justify-between flex-shrink-0 relative overflow-hidden">
          <div className="relative z-10 flex flex-col text-left">
            <div className="flex items-center gap-2">
              <h3 className="font-extrabold text-base tracking-tight">Creator Support</h3>
            </div>
            <p className="text-[11px] text-blue-100/70 mt-1 font-medium">Chat with the Super Admin</p>
          </div>
          <button 
            type="button" 
            onClick={onClose} 
            className="relative z-10 text-blue-200/80 hover:text-white hover:bg-white/10 p-1.5 rounded-lg transition-colors focus:outline-none"
          >
            <span className="sr-only">Close Support Panel</span>
            <span className="text-xl font-bold font-sans">✕</span>
          </button>
          
          {/* Subtle backdrop mesh pattern */}
          <div className="absolute right-0 bottom-0 top-0 w-1/2 bg-radial-gradient opacity-10 pointer-events-none" 
               style={{ backgroundImage: 'radial-gradient(circle, white 10%, transparent 11%)', backgroundSize: '12px 12px' }} />
        </div>

        {/* Message Feed Area */}
        <div ref={scrollContainerRef} onScroll={handleScroll} className="flex-1 overflow-y-auto p-5 space-y-4 bg-gray-50/50 relative">
          {messages.length === 0 ? (
            /* Support-themed Empty State */
            <div className="h-full flex flex-col items-center justify-center text-center p-6 space-y-4 my-auto select-none">
              <div className="h-16 w-16 rounded-2xl bg-orange-100/50 text-[#F97316] flex items-center justify-center border border-orange-200/20">
                <HelpCircle className="h-8 w-8" />
              </div>
              <div className="space-y-1.5 max-w-sm">
                <h4 className="font-bold text-gray-800 text-sm">Need help?</h4>
                <p className="text-xs text-gray-500 font-normal leading-relaxed">
                  Send a message to the Super Admin and we'll get back to you as soon as possible.
                </p>
              </div>
            </div>
          ) : (
            messages.map((m, idx) => {
              const dateLabel = getMessageDateLabel(m.createdAt);
              const showDivider = dateLabel !== lastDateLabel;
              lastDateLabel = dateLabel;

              return (
                <React.Fragment key={m._id || idx}>
                  {showDivider && dateLabel && <DateSeparator label={dateLabel} />}
                  
                  <div className={`flex gap-3 max-w-[85%] ${m.sender === 'influencer' ? 'ml-auto flex-row-reverse' : 'mr-auto'}`}>
                    {m.sender !== 'influencer' && (
                      <div className="h-8 w-8 rounded-full bg-[#0B2740] text-blue-100 border border-blue-900/10 flex items-center justify-center text-[10px] font-extrabold flex-shrink-0 mt-0.5 shadow-sm">
                        SA
                      </div>
                    )}
                    <div className="flex flex-col">
                      <div 
                        className={`rounded-[18px] px-4 py-2.5 text-xs leading-relaxed shadow-xs transition-colors hover:shadow-sm ${
                          m.sender === 'influencer' 
                            ? 'bg-[#F97316] text-white rounded-tr-none' 
                            : 'bg-white text-[#1F2937] rounded-tl-none border border-gray-200/80'
                        }`}
                      >
                        {m.text && <p className="whitespace-pre-wrap">{m.text}</p>}
                        {m.attachments && m.attachments.map((att, attIdx) => {
                          const isImg = /\.(jpg|jpeg|png|gif|webp)$/i.test(att.name) || (att.fileType && att.fileType.startsWith('image/'));
                          if (isImg) {
                            return (
                              <div 
                                key={attIdx} 
                                className="mt-2 max-w-[200px] cursor-pointer group relative overflow-hidden rounded-lg border border-black/5 dark:border-white/5"
                                onClick={() => setPreviewImage(`${API_URL}${att.url}`)}
                              >
                                <img src={`${API_URL}${att.url}`} alt={att.name} className="max-h-36 w-full object-cover rounded-lg transition-transform duration-300 group-hover:scale-105" />
                                <div className="absolute inset-0 bg-black/0 group-hover:bg-black/10 transition-colors duration-300" />
                              </div>
                            );
                          } else {
                            return (
                              <div 
                                key={attIdx} 
                                className={`mt-2 border rounded-xl p-2.5 flex items-center justify-between gap-3 max-w-[240px] shadow-2xs ${
                                  m.sender === 'influencer' 
                                    ? 'bg-white/10 border-white/20 text-white' 
                                    : 'bg-gray-50 border-gray-200 text-[#1F2937]'
                                }`}
                              >
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <span className="text-lg flex-shrink-0">📄</span>
                                  <div className="min-w-0 text-left">
                                    <p className={`text-[11px] font-bold truncate leading-snug ${
                                      m.sender === 'influencer' ? 'text-white' : 'text-[#1F2937]'
                                    }`}>
                                      {att.name}
                                    </p>
                                    <p className={`text-[9px] mt-0.5 font-medium ${
                                      m.sender === 'influencer' ? 'text-white/70' : 'text-gray-500'
                                    }`}>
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
                                    m.sender === 'influencer' ? 'text-white hover:text-white/80' : 'text-gray-600 hover:text-gray-800'
                                  }`}
                                >
                                  Download
                                </a>
                              </div>
                            );
                          }
                        })}
                        <div className={`text-[9px] mt-1.5 text-right font-semibold select-none leading-none ${
                          m.sender === 'influencer' ? 'text-white/70' : 'text-[#9CA3AF]'
                        }`}>
                          {formatTime(m.createdAt)}
                        </div>
                      </div>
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
              className="bg-[#F97316] hover:bg-[#EA580C] text-white p-2.5 rounded-full shadow-lg transition-all duration-200 flex items-center justify-center active:scale-95 focus:outline-none"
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
          <div className="px-5 py-2.5 border-t border-red-100 bg-red-50/50 flex items-center justify-between gap-2 flex-shrink-0 text-[11px] text-red-500 font-bold">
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
          <div className="px-5 py-2.5 border-t border-red-100 bg-red-50/50 flex items-center justify-between gap-2 flex-shrink-0 text-[11px] text-red-500 font-bold">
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

        {/* Message Input Composer */}
        <div className="p-4 border-t border-gray-100 bg-white flex flex-col gap-3 flex-shrink-0 relative">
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
            
            {/* Emoji Button & Popover */}
            <div className="relative">
              <button 
                type="button" 
                onClick={() => setShowEmojiPicker(!showEmojiPicker)}
                disabled={uploading}
                className={`p-2 rounded-lg hover:bg-gray-55 transition-colors focus:outline-none disabled:opacity-50 ${showEmojiPicker ? 'text-[#F97316] bg-gray-50' : 'text-gray-400 hover:text-gray-600'}`}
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

            <input 
              type="text" 
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') handleSend(e); }}
              disabled={uploading}
              placeholder={uploading ? "Uploading attachments..." : "Type your message..."}
              className="flex-1 px-4 py-2.5 text-xs bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:border-[#F97316] focus:ring-1 focus:ring-[#F97316] text-gray-700 font-medium placeholder-gray-400 transition-all disabled:opacity-75"
            />
            
            <button 
              type="button"
              onClick={handleSend}
              disabled={uploading}
              className={`p-2.5 text-white rounded-xl transition-all shadow-xs flex-shrink-0 flex items-center justify-center active:scale-95 focus:outline-none ${
                uploading ? 'bg-gray-400 cursor-not-allowed' : 'bg-[#F97316] hover:bg-[#EA580C]'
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
    </>
  );
};

const ProfileDropdown = ({ user, onClose, position, logout, navigate }) => {
  const ref = useRef();

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    const handleClickOutside = (e) => {
      if (ref.current && !ref.current.contains(e.target)) {
        if (e.target.closest('.profile-trigger')) return;
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [onClose]);

  const menuItems = [
    {
      icon: <User className="h-4 w-4" />,
      label: 'My Profile',
      desc: 'View and edit your creator profile.',
      action: () => {
        navigate('/influencer/profile');
        onClose();
      }
    },
    {
      icon: <Settings className="h-4 w-4" />,
      label: 'Account Settings',
      desc: 'Manage account preferences.',
      action: () => {
        navigate('/influencer/settings');
        onClose();
      }
    },
    {
      icon: <Lock className="h-4 w-4" />,
      label: 'Change Password',
      desc: 'Update login credentials.',
      action: () => {
        navigate('/influencer/settings?openPasswordModal=true');
        onClose();
      }
    },
    {
      icon: <HelpCircle className="h-4 w-4" />,
      label: 'Help & Support',
      desc: 'Contact support or view documentation.',
      action: () => {
        navigate('/influencer/help');
        onClose();
      }
    },
  ];

  const positionClass = position === 'header' 
    ? 'right-0 top-full mt-2 origin-top-right' 
    : 'left-4 bottom-20 origin-bottom-left';

  const getInitials = (name) => {
    if (!name) return 'IP';
    return name.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();
  };

  return (
    <div 
      ref={ref}
      className={`absolute w-72 bg-white rounded-2xl shadow-2xl border border-gray-150 z-50 p-2 flex flex-col overflow-hidden animate-fade-in ${positionClass}`}
    >
      {/* User Info Header Section */}
      <div className="flex items-center gap-3 p-3 border-b border-gray-100 flex-shrink-0">
        <div className="h-12 w-12 rounded-full bg-[#FFF7ED] text-[#F97316] border border-[#F97316]/10 flex items-center justify-center text-base font-extrabold flex-shrink-0 overflow-hidden">
          {getInitials(user?.name)}
        </div>
        <div className="min-w-0 flex-1 text-left">
          <p className="text-sm font-bold text-gray-900 truncate leading-tight">{user?.name || 'Creator'}</p>
          <p className="text-xs text-[#F97316] font-semibold mt-0.5">{STATUS_LABEL[user?.status] || 'Creator'}</p>
          <p className="text-[11px] text-gray-400 truncate mt-0.5">{user?.email}</p>
        </div>
      </div>

      {/* Menu Items List */}
      <div className="py-1.5 space-y-0.5">
        {menuItems.map((item, idx) => (
          <button
            key={idx}
            onClick={item.action}
            className="w-full flex items-start gap-3 p-2.5 rounded-xl text-left hover:bg-gray-50 transition-all duration-150 group"
          >
            <div className="mt-0.5 flex-shrink-0 text-gray-400 group-hover:text-gray-600">
              {item.icon}
            </div>
            <div>
              <p className="text-xs font-bold text-gray-800 leading-none group-hover:text-gray-900">
                {item.label}
              </p>
              <p className="text-[10px] text-gray-400 mt-1 font-medium">
                {item.desc}
              </p>
            </div>
          </button>
        ))}
      </div>

      {/* Divider */}
      <div className="border-t border-gray-100 my-1" />

      {/* Logout Item at the bottom */}
      <button
        onClick={() => {
          logout();
          onClose();
        }}
        className="w-full flex items-start gap-3 p-2.5 rounded-xl text-left hover:bg-red-50 transition-all duration-150 group"
      >
        <div className="mt-0.5 flex-shrink-0 text-red-400 group-hover:text-red-600">
          <LogOut className="h-4 w-4" />
        </div>
        <div>
          <p className="text-xs font-bold text-red-500 leading-none group-hover:text-red-700">
            Logout
          </p>
          <p className="text-[10px] text-red-400 mt-1 font-medium">
            Sign out of your account.
          </p>
        </div>
      </button>
    </div>
  );
};

export default PortalLayout;
