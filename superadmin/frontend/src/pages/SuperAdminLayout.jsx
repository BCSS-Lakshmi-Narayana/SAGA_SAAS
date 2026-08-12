import React, { useEffect, useState } from 'react';
import { Outlet, useNavigate, NavLink, useLocation } from 'react-router-dom';
import axios from 'axios';
import {
  LayoutDashboard, Building2, UserPlus, LogOut,
  Activity, Menu, Users, Megaphone, BarChart3, Rocket, Sparkles, Bell, RefreshCw, Mail, HardDrive, UploadCloud

} from 'lucide-react';
import { PageRefreshProvider, usePageRefresh } from '../components/PageRefresh';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

const TOP_NAV_BG = '#145C59';
const SIDEBAR_BG = '#145C59';
const HOVER_BG = '#18716D';
const BORDER_COLOR = 'rgba(255,255,255,0.08)';
const HEADER_BORDER = 'rgba(255,255,255,0.12)';
const ORANGE = '#E05F27';
const WHITE = '#FEFEFE';
const PAGE_BG = '#FFFFFF';

const NAV_ITEMS = [
  { name: 'Dashboard', href: '/dashboard', icon: LayoutDashboard },
  { name: 'Create Tenant', href: '/onboarding', icon: UserPlus },
  { name: 'Tenants', href: '/tenants', icon: Building2 },
  { name: 'Influencers', href: '/influencers', icon: Users },
  { name: 'AI Suggestions', href: '/suggestions', icon: Sparkles },
  { name: 'Viral Campaign', href: '/viral-requests', icon: Rocket },
  { name: 'Campaigns', href: '/influencer-campaigns', icon: Megaphone },
  { name: 'Performance', href: '/influencer-performance', icon: BarChart3 },
  { name: 'Backup', href: '/backups', icon: HardDrive },
  { name: 'Storage', href: '/storage', icon: UploadCloud },
  { name: 'Health', href: '/health', icon: Activity },
  { name: 'SMTP', href: '/settings/smtp', icon: Mail },
];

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

// Re-runs the mounted page's loader. Disabled on routes that never registered one
// (the onboarding wizard, for instance) so the icon can't lie about being live.
const HeaderRefreshButton = ({ showCaption = false }) => {
  const { refresh, refreshing, lastRefreshedAt, canRefresh } = usePageRefresh();
  // timeAgo() is a pure formatter of a timestamp that never changes, so nothing
  // would repaint the caption as the minutes pass — this counter forces it.
  const [, setTick] = useState(0);

  useEffect(() => {
    const interval = setInterval(() => setTick((t) => t + 1), 30000);
    return () => clearInterval(interval);
  }, []);

  return (
    <>
      <button onClick={refresh} disabled={refreshing || !canRefresh}
        title="Refresh this page" aria-label="Refresh this page"
        className="h-9 w-9 grid place-items-center p-0 rounded-lg text-white/70 hover:text-white hover:bg-[#18716D] transition disabled:opacity-40 disabled:cursor-not-allowed">
        <RefreshCw className={`h-5 w-5 block ${refreshing ? 'animate-spin' : ''}`} />
      </button>
      {showCaption && lastRefreshedAt && (
        <span className="hidden xl:block text-[10px] text-white/50 leading-tight">
          Updated {timeAgo(lastRefreshedAt).toLowerCase()}
        </span>
      )}
    </>
  );
};

const SuperAdminLayoutInner = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [superAdmin, setSuperAdmin] = useState(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [unreadNotifications, setUnreadNotifications] = useState([]);
  const [notifDropdownOpen, setNotifDropdownOpen] = useState(false);

  useEffect(() => {
    const token = localStorage.getItem('super_admin_token');
    if (!token) { navigate('/login'); return; }
    setSuperAdmin(JSON.parse(localStorage.getItem('super_admin') || '{}'));
  }, [navigate]);

  useEffect(() => {
    const token = localStorage.getItem('super_admin_token');
    if (!token) return;

    const fetchNotifications = async () => {
      try {
        const authHeader = { headers: { Authorization: `Bearer ${token}` } };
        const [unreadRes, infRes, notifRes] = await Promise.all([
          axios.get(`${API_URL}/api/influencer-admin/chat/unread`, authHeader).catch(() => ({ data: { counts: {} } })),
          axios.get(`${API_URL}/api/influencer-admin/influencers`, authHeader).catch(() => ({ data: { influencers: [] } })),
          axios.get(`${API_URL}/api/influencer-admin/notifications`, authHeader).catch(() => ({ data: { notifications: [] } }))
        ]);

        const counts = unreadRes.data.counts || {};
        const influencers = infRes.data.influencers || [];

        const list = [];

        // Platform events raised by the creator side (assignment completed, …).
        (notifRes.data.notifications || []).forEach((n) => {
          const inf = influencers.find(i => i._id === n.influencerId);
          list.push({
            id: n._id,
            title: n.title,
            message: n.body,
            time: n.read ? timeAgo(n.createdAt) : 'New',
            link: n.link || '/influencers',
            avatar: inf ? inf.profile_image : null,
            persisted: true
          });
        });

        // Unread creator chat messages.
        Object.keys(counts).forEach(infId => {
          const count = counts[infId];
          if (count > 0) {
            const inf = influencers.find(i => i._id === infId);
            list.push({
              id: infId,
              title: inf ? inf.name : 'Unknown Creator',
              message: `Sent ${count} unread message${count > 1 ? 's' : ''}`,
              time: 'New',
              link: '/influencers',
              avatar: inf ? inf.profile_image : null
            });
          }
        });

        setUnreadNotifications(list);
      } catch (err) {
        console.error('Failed to load notifications', err);
      }
    };

    fetchNotifications();
    const interval = setInterval(fetchNotifications, 15000);
    return () => clearInterval(interval);
  }, []);

  // Opening an item clears it from the queue (chat rows clear themselves once the
  // conversation is read, so only persisted ones are marked server-side).
  const openNotification = async (notif) => {
    if (notif.persisted) {
      setUnreadNotifications((list) =>
        list.map((n) => (n.id === notif.id ? { ...n, time: timeAgo(Date.now()) } : n))
      );
      const token = localStorage.getItem('super_admin_token');
      axios
        .put(`${API_URL}/api/influencer-admin/notifications/${notif.id}/read`, {}, {
          headers: { Authorization: `Bearer ${token}` },
        })
        .catch((err) => console.error('Failed to mark notification read', err));
    }
    navigate(notif.link || '/influencers');
  };

  useEffect(() => { setMobileOpen(false); }, [location.pathname]);

  const handleLogout = () => {
    localStorage.removeItem('super_admin_token');
    localStorage.removeItem('super_admin');
    navigate('/login');
  };

  const initials = (admin) => {
    if (!admin) return '?';
    const n = admin.full_name || admin.email || '';
    return n.split(' ').map((w) => w[0]).join('').toUpperCase().slice(0, 2);
  };

  const SidebarContent = () => (
    <div className="flex flex-col h-full" style={{ background: SIDEBAR_BG }}>
      {/* Nav */}
      <nav className="flex-1 overflow-y-auto py-3 px-2">
        <ul className="space-y-1">
          {NAV_ITEMS.map(({ name, href, icon: Icon }) => (
            <li key={href}>
              <NavLink to={href}
                className={({ isActive }) =>
                  `flex flex-col items-center justify-center gap-1 px-1 py-2 rounded-lg text-[10px] font-medium transition-all
                   ${isActive
                     ? 'text-white font-bold'
                     : 'text-white/80 hover:text-white hover:bg-[#18716D]'
                   }`
                }
                style={({ isActive }) => isActive ? { 
                  background: '#18716D',
                  boxShadow: '0 4px 12px rgba(24,113,109,0.18)'
                } : {}}
              >
                {({ isActive }) => (
                  <>
                    <Icon className={`h-5 w-5 ${isActive ? 'text-white' : 'text-white/80'}`} />
                    <span className="text-center leading-tight">{name}</span>
                  </>
                )}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>

      {/* User section */}
      <div className="flex-shrink-0 p-2">
        <button onClick={handleLogout} title="Logout"
          className="w-full flex flex-col items-center justify-center gap-1 px-1 py-2 rounded-lg text-white/80 hover:text-white hover:bg-[#139EA9] transition text-[10px] font-medium">
          <LogOut className="h-4 w-4 flex-shrink-0" />
          <span>Logout</span>
        </button>
      </div>
    </div>
  );

  const sidebarW = 80;

  const headerH = 80;

  return (
    <div className="h-screen w-full overflow-hidden" style={{ background: PAGE_BG }}>
      {/* Mobile overlay */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 bg-black/50 lg:hidden" onClick={() => setMobileOpen(false)} />
      )}

      {/* Mobile sidebar */}
      <div className={`fixed inset-y-0 left-0 z-50 shadow-2xl transition-transform duration-300 lg:hidden
        ${mobileOpen ? 'translate-x-0' : '-translate-x-full'}`}
        style={{ width: sidebarW, top: headerH, borderRight: '1px solid rgba(255,255,255,0.08)' }}>
        <SidebarContent />
      </div>

      {/* Desktop sidebar — below header, toggleable */}
      <aside className={`hidden lg:flex flex-col fixed left-0 z-30 transition-all duration-300
        ${sidebarOpen ? 'translate-x-0 opacity-100' : '-translate-x-full opacity-0 pointer-events-none'}`}
        style={{ width: sidebarW, top: headerH, bottom: 0, borderRight: '1px solid rgba(255,255,255,0.08)' }}>
        <SidebarContent />
      </aside>

      {/* Desktop header — full width top with hamburger */}
      <header className="hidden lg:flex fixed top-0 left-0 right-0 z-30 h-20 items-center justify-between pl-4 pr-6 shadow-sm"
        style={{ background: TOP_NAV_BG, borderBottom: `1px solid ${HEADER_BORDER}` }}>
        <div className="flex items-center gap-3">
          <button onClick={() => setSidebarOpen((o) => !o)}
            className="h-9 w-9 grid place-items-center p-0 rounded-lg text-white/70 hover:text-white hover:bg-[#18716D] transition">
            <Menu className="h-5 w-5 block" />
          </button>
          <PageTitle pathname={location.pathname} />
        </div>
        <div className="flex items-center gap-3">
          <HeaderRefreshButton showCaption />
          {/* Notifications Dropdown */}
          <div className="relative">
            <button onClick={() => setNotifDropdownOpen(!notifDropdownOpen)}
              className="h-9 w-9 grid place-items-center p-0 rounded-lg text-white/70 hover:text-white hover:bg-[#18716D] transition relative">
              <Bell className="h-5 w-5 block" />
              {unreadNotifications.some(n => n.time === 'New') && (
                <span className="absolute top-2 right-2 h-2 w-2 rounded-full bg-rose-500 animate-pulse" />
              )}
            </button>
            {notifDropdownOpen && (
              <div className="absolute right-0 mt-2 w-80 rounded-xl shadow-2xl overflow-hidden border border-white/10 z-50"
                style={{ background: '#18716D' }}>
                <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between">
                  <span className="text-xs font-bold text-white uppercase tracking-wider">Notifications</span>
                  {unreadNotifications.filter(n => n.time === 'New').length > 0 && (
                    <span className="text-[10px] bg-rose-500 text-white font-bold px-2 py-0.5 rounded-full">
                      {unreadNotifications.filter(n => n.time === 'New').length} New
                    </span>
                  )}
                </div>
                <div className="max-h-64 overflow-y-auto divide-y divide-white/5">
                  {unreadNotifications.map((notif) => (
                    <div key={notif.id}
                      onClick={() => {
                        setNotifDropdownOpen(false);
                        openNotification(notif);
                      }}
                      className="px-4 py-3 hover:bg-[#18716D] transition cursor-pointer flex gap-3 items-start text-left">
                      <div className="h-8 w-8 rounded-full bg-white/10 flex items-center justify-center text-xs font-bold text-white flex-shrink-0">
                        {notif.avatar ? (
                          <img src={`${API_URL}${notif.avatar}`} alt="" className="h-full w-full rounded-full object-cover" />
                        ) : (
                          notif.title[0]
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-bold text-white truncate">{notif.title}</p>
                        <p className="text-[11px] text-white/70 mt-0.5 leading-snug">{notif.message}</p>
                        <span className="text-[9px] text-white/40 mt-1 block">{notif.time}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          {/* Vertical divider next to notifications and profile */}
          <div className="h-5 w-[1px] bg-white/15 mx-1" />
          <div className="hidden sm:block text-right">
            <p className="text-sm font-semibold text-white">{superAdmin?.full_name || superAdmin?.email}</p>
            <p className="text-xs text-white/60 uppercase tracking-wide">Super Admin</p>
          </div>
          <div className="h-9 w-9 rounded-full flex items-center justify-center text-xs font-bold text-white"
            style={{ background: ORANGE }}>
            {initials(superAdmin)}
          </div>
        </div>
      </header>

      {/* Mobile header — full width top with hamburger */}
      <header className="lg:hidden fixed top-0 left-0 right-0 z-30 h-20 flex items-center justify-between pl-4 pr-6 shadow-sm"
        style={{ background: TOP_NAV_BG, borderBottom: `1px solid ${HEADER_BORDER}` }}>
        <div className="flex items-center gap-3">
          <button onClick={() => setMobileOpen((o) => !o)}
            className="h-9 w-9 grid place-items-center p-0 rounded-lg text-white/70 hover:text-white hover:bg-[#18716D] transition">
            <Menu className="h-5 w-5 block" />
          </button>
          <PageTitle pathname={location.pathname} />
        </div>
        <div className="flex items-center gap-3">
          <HeaderRefreshButton />
          {/* Notifications Dropdown */}
          <div className="relative">
            <button onClick={() => setNotifDropdownOpen(!notifDropdownOpen)}
              className="h-9 w-9 grid place-items-center p-0 rounded-lg text-white/70 hover:text-white hover:bg-[#18716D] transition relative">
              <Bell className="h-5 w-5 block" />
              {unreadNotifications.some(n => n.time === 'New') && (
                <span className="absolute top-2 right-2 h-2 w-2 rounded-full bg-rose-500 animate-pulse" />
              )}
            </button>
            {notifDropdownOpen && (
              <div className="absolute right-0 mt-2 w-80 rounded-xl shadow-2xl overflow-hidden border border-white/10 z-50"
                style={{ background: '#0F8D97' }}>
                <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between">
                  <span className="text-xs font-bold text-white uppercase tracking-wider">Notifications</span>
                  {unreadNotifications.filter(n => n.time === 'New').length > 0 && (
                    <span className="text-[10px] bg-rose-500 text-white font-bold px-2 py-0.5 rounded-full">
                      {unreadNotifications.filter(n => n.time === 'New').length} New
                    </span>
                  )}
                </div>
                <div className="max-h-64 overflow-y-auto divide-y divide-white/5">
                  {unreadNotifications.map((notif) => (
                    <div key={notif.id}
                      onClick={() => {
                        setNotifDropdownOpen(false);
                        openNotification(notif);
                      }}
                      className="px-4 py-3 hover:bg-[#139EA9] transition cursor-pointer flex gap-3 items-start text-left">
                      <div className="h-8 w-8 rounded-full bg-white/10 flex items-center justify-center text-xs font-bold text-white flex-shrink-0">
                        {notif.avatar ? (
                          <img src={`${API_URL}${notif.avatar}`} alt="" className="h-full w-full rounded-full object-cover" />
                        ) : (
                          notif.title[0]
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-bold text-white truncate">{notif.title}</p>
                        <p className="text-[11px] text-white/70 mt-0.5 leading-snug">{notif.message}</p>
                        <span className="text-[9px] text-white/40 mt-1 block">{notif.time}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          {/* Vertical divider next to notifications and profile */}
          <div className="h-5 w-[1px] bg-white/15 mx-1" />
          <div className="h-9 w-9 rounded-full flex items-center justify-center text-xs font-bold text-white"
            style={{ background: ORANGE }}>
            {initials(superAdmin)}
          </div>
        </div>
      </header>

      {/* Page content — margin-left adjusts with sidebar */}
      <main className="overflow-y-auto transition-all duration-300"
        style={{
          marginLeft: sidebarOpen ? sidebarW : 0,
          marginTop: headerH,
          height: `calc(100vh - ${headerH}px)`,
        }}>
        <Outlet />
      </main>
    </div>
  );
};

// The headers live inside the provider too — the refresh button reads the same
// context the routed page writes to.
const SuperAdminLayout = () => (
  <PageRefreshProvider>
    <SuperAdminLayoutInner />
  </PageRefreshProvider>
);

const PAGE_TITLES = {
  '/dashboard': { title: 'Dashboard', sub: 'Platform overview' },
  '/tenants': { title: 'Tenants', sub: 'Manage all client applications' },
  '/onboarding': { title: 'Create Tenant', sub: 'Onboard a new client' },
  '/influencers': { title: 'Influencers', sub: 'Onboarding approvals & roster' },
  '/suggestions': { title: 'AI Suggestions', sub: 'AI-detected campaigns from grievances & alerts' },
  '/viral-requests': { title: 'Viral Campaign', sub: 'Tenant requests → validate & auction' },
  '/influencer-campaigns': { title: 'Campaigns', sub: 'Run auctions & assign content' },
  '/influencer-performance': { title: 'Performance', sub: 'Reach, likes & comments per client' },
  '/backups': { title: 'Backup', sub: 'Snapshot & download platform databases' },
  '/storage': { title: 'File Storage', sub: 'Where uploads and archives are kept' },
  '/health': { title: 'System Health', sub: 'Backend status & connectivity' },
};

const PageTitle = ({ pathname }) => {
  const entry = Object.entries(PAGE_TITLES).find(([k]) => pathname === k || pathname.startsWith(k + '/'));
  const { title, sub } = entry?.[1] || { title: 'Super Admin', sub: '' };
  return (
    <div>
      <h1 className="text-lg font-bold text-white leading-tight">{title}</h1>
      {sub && <p className="text-xs text-white/60 leading-tight">{sub}</p>}
    </div>
  );
};

export default SuperAdminLayout;
