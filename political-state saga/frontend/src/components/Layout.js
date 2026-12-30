import React, { useState, useEffect, useRef, useCallback, Suspense } from 'react';
import { Outlet, Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useNotification } from '../context/NotificationContext';
import { useRbac } from '../contexts/RbacContext';
import { useTenant } from '../context/TenantContext';
import { useCandidate } from '../context/CandidateContext';
import { resolveMediaUrl } from '../lib/api';
import { roleLabel } from '../lib/roles';
import AccessDenied from './AccessDenied';
import FullPageLoader from './FullPageLoader';
import { PageRefreshProvider, usePageRefresh } from './PageRefresh';
import {
  LayoutDashboard,
  AlertTriangle,
  BarChart3,
  Settings,
  LogOut,
  Menu,
  Moon,
  Sun,
  Globe,
  CalendarDays,
  BellOff,
  MessageSquare,
  UserSearch,
  Shield,
  Megaphone,
  ChevronDown,
  ChevronUp,
  Map,
  Sparkles,
  History,
  RefreshCw,
  FileSearch,
  HelpCircle
} from 'lucide-react';
import { Button } from './ui/button';
import { toast } from 'sonner';

// In-content loader for page-to-page navigation — fills the main area (sidebar
// and header stay put). Dual-ring spinner mirrors the full-page FullPageLoader.
const ContentLoader = () => (
  <div className="w-full h-full min-h-[60vh] flex flex-col items-center justify-center gap-4">
    <div className="relative h-14 w-14">
      <div className="absolute inset-0 rounded-full border-2 border-slate-200 dark:border-slate-700" />
      <div className="absolute inset-0 rounded-full border-2 border-transparent border-t-[hsl(43,96%,50%)] animate-spin" />
      <div className="absolute inset-2 rounded-full border-2 border-transparent border-t-slate-400 animate-spin [animation-direction:reverse] [animation-duration:1.2s]" />
    </div>
    <p className="text-xs font-bold uppercase tracking-widest text-slate-400">Loading…</p>
  </div>
);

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

// Re-runs the mounted page's loader. Pages opt in via useRegisterRefresh(); on a
// route that registers nothing (the AccessDenied branch, for instance) canRefresh
// stays false and the button disables itself rather than lying about being live.
const HeaderRefreshButton = () => {
  const { refresh, refreshing, lastRefreshedAt, canRefresh } = usePageRefresh();
  // timeAgo() is a pure formatter of a timestamp that never changes, so nothing
  // would repaint the caption as the minutes pass — this counter forces it.
  const [, setTick] = useState(0);

  useEffect(() => {
    const interval = setInterval(() => setTick((t) => t + 1), 30000);
    return () => clearInterval(interval);
  }, []);

  return (
    <div className="flex items-center gap-2">
      <Button
        variant="ghost"
        size="icon"
        onClick={refresh}
        disabled={refreshing || !canRefresh}
        data-testid="page-refresh-btn"
        title="Refresh this page"
        // Same white-on-brand treatment as the sibling header buttons — the bar is
        // painted from the tenant's primaryColor, so nothing here names a colour.
        className="text-white hover:bg-white/10 h-9 w-9 lg:h-10 lg:w-10 disabled:opacity-40"
        aria-label="Refresh this page"
      >
        <RefreshCw className={`h-4 w-4 lg:h-5 lg:w-5 ${refreshing ? 'animate-spin' : ''}`} />
      </Button>
      {lastRefreshedAt && (
        <span className="hidden lg:block text-[10px] text-amber-100 font-medium leading-tight whitespace-nowrap">
          Updated {timeAgo(lastRefreshedAt).toLowerCase()}
        </span>
      )}
    </div>
  );
};

const LayoutInner = () => {
  const { user, logout } = useAuth();
  const { hasAccess, normalizeRoutePath, loading: rbacLoading } = useRbac();
  const { unreadCount, markAllRead } = useNotification();
  const { tenant, loading: tenantLoading, politicianName, partyName, constituency, appName, primaryColor } = useTenant();
  const { candidates, selectedId, selectCandidate } = useCandidate();
  const location = useLocation();
  const navigate = useNavigate();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(true);
  const [isMobile, setIsMobile] = useState(false);

  // The icon-only nav can overflow on smaller screens once enough items are
  // visible for a tenant. Rather than a plain (easy-to-miss) scrollbar, a single
  // button at the bottom of the rail scrolls the list down; once fully scrolled
  // it flips to an up-arrow that scrolls back to the top — same button, toggled
  // by scroll position.
  const navRef = useRef(null);
  const [navScroll, setNavScroll] = useState({ atTop: true, atBottom: true });
  const updateNavScroll = useCallback(() => {
    const el = navRef.current;
    if (!el) return;
    setNavScroll({
      atTop: el.scrollTop <= 1,
      atBottom: el.scrollTop + el.clientHeight >= el.scrollHeight - 1,
    });
  }, []);
  const scrollNav = useCallback(() => {
    const el = navRef.current;
    if (!el) return;
    el.scrollTo({ top: navScroll.atBottom ? 0 : el.scrollHeight, behavior: 'smooth' });
  }, [navScroll.atBottom]);

  // Generate thick gradient from primary color
  const getGradientStyle = (color) => {
    return {
      background: `linear-gradient(to right, ${color}, ${color}, ${color})`,
      transition: 'background 0.3s ease'
    };
  };

  const getSidebarGradientStyle = (color) => {
    return {
      background: `linear-gradient(to bottom, ${color}, ${color}, ${color})`,
      transition: 'background 0.3s ease'
    };
  };

  useEffect(() => {
    const checkMobile = () => {
      const mobile = window.innerWidth < 1024;
      setIsMobile(mobile);
      if (!mobile) {
        setSidebarOpen(true);
      }
    };

    checkMobile();
    window.addEventListener('resize', checkMobile);
    return () => window.removeEventListener('resize', checkMobile);
  }, []);

  useEffect(() => {
    if (isMobile) {
      setSidebarOpen(false);
    }
  }, [location.pathname, isMobile]);

  useEffect(() => {
    if (isMobile && sidebarOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isMobile, sidebarOpen]);

  // Track whether the nav rail can scroll further, and re-measure whenever its
  // content changes size (e.g. once the tenant/permissions load and add/remove
  // items) or the window resizes — not just once at mount.
  useEffect(() => {
    const el = navRef.current;
    if (!el) return;
    updateNavScroll();
    el.addEventListener('scroll', updateNavScroll, { passive: true });
    const ro = new ResizeObserver(updateNavScroll);
    ro.observe(el);
    window.addEventListener('resize', updateNavScroll);
    return () => {
      el.removeEventListener('scroll', updateNavScroll);
      ro.disconnect();
      window.removeEventListener('resize', updateNavScroll);
    };
  }, [updateNavScroll]);

  const toggleDarkMode = () => {
    setDarkMode(!darkMode);
    document.documentElement.classList.toggle('dark');
  };

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  const stateName = tenant?.state_config?.state || tenant?.political_config?.state || tenant?.location_config?.state_name;
  // Single-politician tenants (type 'political') have no Candidate docs — the
  // Candidates page/selector is a state-party ('state' type) concept only.
  const isSinglePolitician = tenant?.type === 'political';
  /**
   * The Intelligence Brief reads across every module, so the backend gates it on ANY of
   * these page permissions (briefRoutes.js `requireAnyPage`) rather than demanding the
   * '/brief' permission alone, which no existing user's record would contain.
   *
   * '/brief' IS now a real page in the backend's ALL_PAGES, so it is grantable and
   * revocable in Access Management and admins hold it automatically — but the fallbacks
   * stay, so nobody configured before it existed loses the page.
   *
   * This list must stay identical to the one in briefRoutes.js: a mismatch either hides a
   * page the API would serve, or shows one the API will 403.
   */
  const BRIEF_ACCESS = [
    '/brief', '/intelligence-dashboard', '/analytics', '/unified-reports', '/dashboard',
  ];

  /** hasAccess for one page, or for the first of several that is allowed. */
  const hasAnyAccess = (paths) => (Array.isArray(paths)
    ? paths.some((pth) => hasAccess(pth))
    : hasAccess(paths));

  const allNavigation = [
    // Same order and names as the JSP clone: the state map first, labelled with the state.
    { name: isSinglePolitician ? 'Constituency' : (stateName || 'State Map'), href: '/constituency-map', icon: Globe },
    // State-wide, so not offered to a seat login (the API refuses it too).
    ...(user?.allow_all_constituencies === false ? [] : [{ name: 'Intelligence Brief', href: '/brief', icon: FileSearch, accessVia: BRIEF_ACCESS }]),
    { name: 'Geo Intel', href: '/geographic-intelligence', icon: Map },
    { name: 'Overview', href: '/dashboard', icon: LayoutDashboard },
    { name: 'Candidates', href: '/candidates', icon: UserSearch, stateOnly: true },
    { name: 'Mentions', href: '/grievances', icon: MessageSquare },
    { name: 'Alerts', href: '/alerts', icon: AlertTriangle },
    { name: 'Reports', href: '/intelligence-dashboard', icon: BarChart3 },
    { name: 'Events', href: '/events', icon: CalendarDays },
    { name: 'Viral Campaign', href: '/viral-campaigns', icon: Megaphone },
    { name: 'AI Suggestions', href: '/ai-suggestions', icon: Sparkles },
    { name: 'Search', href: '/global-search', icon: Globe },
    //{ name: 'Profile', href: '/person-of-interest', icon: UserSearch },
    { name: 'Settings', href: '/settings', icon: Settings },
    { name: 'History Log', href: '/history-log', icon: History },
    { name: 'Help', href: '/help', icon: HelpCircle, open: true }
  ].filter((item) => !item.stateOnly || !isSinglePolitician);

  const roleFilteredNavigation = user?.role === 'dial100'
    ? allNavigation.filter((item) => item.href === '/dial-100-incident-reporting')
    : allNavigation.filter((item) => !item.roles || item.roles.includes(user?.role));
  const navigation = roleFilteredNavigation.filter((item) => item.open || hasAnyAccess(item.accessVia || item.href));

  /**
   * Routes whose permission is borrowed from another page. Keep in step with the
   * accessVia entries above AND with the backend route guard - a mismatch either
   * hides a page the API would serve, or shows one the API will 403.
   */
  const ACCESS_ALIASES = { '/brief': BRIEF_ACCESS };
  // A constituency's own page has no menu entry; it opens from the maps and the leaderboard, so it is
  // open to whoever can open one of those. The page itself keeps a seat login on its own seat.
  const SEAT_ACCESS = ['/constituency-map', '/dashboard', '/geographic-intelligence'];

  const normalizedPath = normalizeRoutePath(location.pathname);
  // The guide is open to everyone signed in; it lists only the modules they can open.
  const isRouteAllowed = location.pathname === '/' || normalizedPath === '/help'
    || hasAnyAccess(normalizedPath.startsWith('/mla/') ? SEAT_ACCESS : ACCESS_ALIASES[normalizedPath] || normalizedPath);
  const showAccessDenied = !rbacLoading && !isRouteAllowed;
  const isFullWidthPage = (location.pathname.includes('/person-of-interest/') && location.pathname.split('/').length > 2) ||
    location.pathname.startsWith('/reports/generate/') ||
    location.pathname === '/sources' ||
    location.pathname === '/telegram' ||
    location.pathname === '/settings' ||
    location.pathname === '/help';

  // Hold off on rendering the app chrome until BOTH are ready:
  //  1. Tenant branding — else the header/sidebar paints with the default navy
  //     and then transitions to the tenant's real colour (blue→orange flash).
  //  2. RBAC permissions — else the sidebar renders ALL nav items (hasAccess
  //     returns true while loading) and then filters them out once permissions
  //     arrive, making menu items visibly appear and disappear. Waiting here
  //     shows one clean loader instead of that flicker.
  if ((tenantLoading && !tenant) || rbacLoading) {
    return <FullPageLoader label="Loading" subLabel="Please wait…" />;
  }

  return (
    <div className="h-screen w-full flex flex-col bg-background overflow-hidden relative print:h-auto print:overflow-visible">
      {isMobile && sidebarOpen && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-40 transition-opacity duration-300"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      <header
        className="fixed top-0 left-0 right-0 h-16 lg:h-20 z-50 shadow-lg select-none"
        style={getGradientStyle(primaryColor)}
      >
        <div className="flex items-center justify-between h-full px-4 lg:px-6 relative">
          <div className="flex items-center gap-3 lg:gap-4 relative z-10">
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setSidebarOpen((prev) => !prev)}
              data-testid="sidebar-toggle-btn"
              className="text-white hover:bg-white/10 h-10 w-10 lg:h-11 lg:w-11"
              aria-label={sidebarOpen ? 'Close menu' : 'Open menu'}
            >
              <Menu className="h-5 w-5 lg:h-6 lg:w-6" />
            </Button>

            <div className="flex items-center gap-3 lg:gap-4">
              <div className="relative h-10 w-10 lg:h-14 lg:w-14 rounded-full ring-2 ring-amber-200/80 shadow-lg overflow-hidden bg-white/10 flex items-center justify-center">
                {tenant?.branding?.logo_url ? (
                  <img
                    src={resolveMediaUrl(tenant.branding.logo_url)}
                    alt={appName || 'Logo'}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <Shield className="h-6 w-6 lg:h-8 lg:w-8 text-white" />
                )}
                <span className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full bg-emerald-400 border-2 border-white" />
              </div>

              <div className="flex flex-col items-start justify-start text-left leading-tight">
                <h1 className="text-base lg:text-2xl font-heading font-bold text-white tracking-wider uppercase drop-shadow-md">
                  {appName}
                </h1>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 lg:gap-4">
            {/* Company / platform logo — the same for every tenant. */}
            <img
              src="/Logo.png"
              alt="Company Logo"
              referrerPolicy="no-referrer"
              className="h-8 lg:h-10 w-auto object-contain"
            />

            <div className="hidden sm:block h-6 lg:h-8 w-px bg-white/20"></div>

            {/* Candidate switcher (state‑party product) — scopes the whole app to one candidate. */}


            {unreadCount > 0 && (
              <Button
                variant="ghost"
                size="icon"
                onClick={async () => {
                  try {
                    await markAllRead();
                    toast.success('Notifications cleared');
                  } catch {
                    toast.error('Failed to clear notifications');
                  }
                }}
                data-testid="clear-all-notifications-btn"
                className="text-white hover:bg-white/10 h-9 w-9 lg:h-10 lg:w-10"
                aria-label="Clear all notifications"
              >
                <BellOff className="h-4 w-4 lg:h-5 lg:w-5" />
              </Button>
            )}

            {/* Re-runs the current page's loader without a browser reload. */}
            <HeaderRefreshButton />

            {/*
            <Button
              variant="ghost"
              size="icon"
              onClick={toggleDarkMode}
              data-testid="theme-toggle-btn"
              className="text-white hover:bg-white/10 h-9 w-9 lg:h-10 lg:w-10"
              aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
            >
              {darkMode ? <Sun className="h-4 w-4 lg:h-5 lg:w-5 text-[hsl(43,96%,70%)]" /> : <Moon className="h-4 w-4 lg:h-5 lg:w-5" />}
            </Button>
            */}

            {/* <div className="hidden sm:block h-6 lg:h-8 w-px bg-white/20"></div> */}

            <div className="flex items-center gap-2 lg:gap-3">
              <div className="text-right hidden sm:block">
                <div className="text-xs lg:text-sm font-semibold text-white truncate max-w-[120px] lg:max-w-none">
                  {user?.full_name}
                </div>
                <div className="text-[10px] lg:text-xs text-amber-100 font-medium uppercase tracking-wide">
                  {user?.role_label || roleLabel(user?.role)}
                </div>
              </div>
              <Button
                variant="ghost"
                size="icon"
                onClick={handleLogout}
                data-testid="logout-btn"
                className="text-white hover:bg-red-500/20 hover:text-red-200 h-9 w-9 lg:h-10 lg:w-10"
                aria-label="Logout"
              >
                <LogOut className="h-4 w-4 lg:h-5 lg:w-5" />
              </Button>
            </div>
          </div>
        </div>
      </header>

      <aside
        className={`fixed top-16 lg:top-20 left-0 bottom-0 w-[82px] shadow-xl z-40 transform transition-transform duration-300 ease-in-out select-none flex flex-col ${sidebarOpen ? 'translate-x-0' : '-translate-x-full'}`}
        style={getSidebarGradientStyle(primaryColor)}
        data-testid="sidebar"
        role="navigation"
        aria-label="Main navigation"
      >
        {/* Scroll container fills the full rail height (no magic-number max-height,
            which used to clip items once enough of them were visible for a tenant). */}
        <div className="relative flex-1 min-h-0">
          <nav
            ref={navRef}
            className="h-full flex flex-col items-center gap-0.5 py-3 overflow-y-auto scrollbar-hide"
          >
            {navigation.map((item) => {
              const Icon = item.icon;
              const isActive = location.pathname === item.href;
              return (
                <Link
                  key={item.name}
                  to={item.href}
                  data-testid={`nav-${item.name.toLowerCase().replace(' ', '-')}`}
                  className={`relative flex flex-col items-center justify-center w-[70px] py-2.5 rounded-xl text-center transition-all duration-200 group shrink-0 ${isActive ? 'bg-white/[0.08] text-white' : 'text-white/50 hover:bg-white/[0.05] hover:text-white/80'}`}
                >
                  <div className="relative">
                    <Icon className={`h-[22px] w-[22px] mb-1 ${isActive ? 'text-white' : 'text-white/50 group-hover:text-white/80'}`} />
                    {item.name === 'Alerts' && unreadCount > 0 && (
                      <span className="absolute -top-1.5 -right-2.5 bg-red-500 text-white text-[9px] font-bold min-w-[18px] h-[18px] flex items-center justify-center rounded-full shadow-lg shadow-red-500/30">
                        {unreadCount > 99 ? '99+' : unreadCount}
                      </span>
                    )}
                  </div>
                  <span className={`text-[10px] leading-tight font-medium ${isActive ? 'text-white' : 'text-white/40 group-hover:text-white/70'}`}>
                    {item.name}
                  </span>
                </Link>
              );
            })}
          </nav>

          {/* Scroll toggle — a plain scrollbar on an 82px icon rail is easy for a
              new user to miss, so a single clickable chevron scrolls the list to
              the bottom; once there, it flips to an up-arrow that scrolls back to
              the top (same button, direction toggles with scroll position). Only
              shown when the list actually overflows. */}
          {(!navScroll.atTop || !navScroll.atBottom) && (
            <div className="pointer-events-none absolute bottom-0 inset-x-0 h-10 bg-gradient-to-t from-black/30 to-transparent flex items-end justify-center pb-1">
              <button
                type="button"
                onClick={scrollNav}
                aria-label={navScroll.atBottom ? 'Scroll navigation up' : 'Scroll navigation down'}
                className="pointer-events-auto h-6 w-6 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center transition-colors"
              >
                {navScroll.atBottom
                  ? <ChevronUp className="h-4 w-4 text-white/90" />
                  : <ChevronDown className="h-4 w-4 text-white/90" />}
              </button>
            </div>
          )}
        </div>
      </aside>

      <div
        className={`flex-1 flex flex-col min-h-0 pt-16 lg:pt-20 transition-all duration-300 print:pt-0 print:pl-0 print:h-auto print:overflow-visible ${sidebarOpen && !isMobile ? 'lg:pl-[82px]' : 'pl-0'}`}
      >
        <main className={`flex-1 min-h-0 ${isFullWidthPage ? 'p-0' : 'p-4 lg:p-8'} overflow-auto scroll-smooth print:h-auto print:overflow-visible`}>
          {/* Inner Suspense so navigating between pages keeps the sidebar/header
              mounted and shows the page loader only in the content area, instead
              of the whole screen flashing to the full-page loader on first visit. */}
          <Suspense fallback={<ContentLoader />}>
            {showAccessDenied ? <AccessDenied /> : <Outlet />}
          </Suspense>
        </main>
      </div>
    </div>
  );
};

// The header lives inside the provider too — the refresh button reads the same
// context the routed page (rendered further down in <Outlet />) writes to.
const Layout = () => (
  <PageRefreshProvider>
    <LayoutInner />
  </PageRefreshProvider>
);

export default Layout;
