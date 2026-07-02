import React, { useEffect, useState } from 'react';
import { Outlet, useNavigate, NavLink, useLocation } from 'react-router-dom';
import {
  LayoutDashboard, Building2, UserPlus, LogOut,
  Activity, Menu, Users, Megaphone, BarChart3, Rocket, Sparkles
} from 'lucide-react';

const DEEP_BLUE = '#033A66';
const MEDIUM_BLUE = '#2E6893';
const LIGHT_BLUE = '#C5E7F7';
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
  { name: 'Health', href: '/health', icon: Activity },
];

const SuperAdminLayout = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [superAdmin, setSuperAdmin] = useState(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);

  useEffect(() => {
    const token = localStorage.getItem('super_admin_token');
    if (!token) { navigate('/login'); return; }
    setSuperAdmin(JSON.parse(localStorage.getItem('super_admin') || '{}'));
  }, [navigate]);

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
    <div className="flex flex-col h-full" style={{ background: DEEP_BLUE }}>
      {/* Nav */}
      <nav className="flex-1 overflow-y-auto py-3 px-2">
        <ul className="space-y-1">
          {NAV_ITEMS.map(({ name, href, icon: Icon }) => (
            <li key={href}>
              <NavLink to={href}
                className={({ isActive }) =>
                  `flex flex-col items-center justify-center gap-1 px-1 py-2 rounded-lg text-[10px] font-medium transition-all
                  ${isActive
                    ? 'text-white'
                    : 'text-white/60 hover:text-white hover:bg-white/10'
                  }`
                }
                style={({ isActive }) => isActive ? { background: MEDIUM_BLUE } : {}}
              >
                {({ isActive }) => (
                  <>
                    <Icon className={`h-5 w-5 ${isActive ? 'text-white' : 'text-white/60'}`} />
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
          className="w-full flex flex-col items-center justify-center gap-1 px-1 py-2 rounded-lg text-white/60 hover:text-white hover:bg-white/10 transition text-[10px] font-medium">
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
        style={{ width: sidebarW, top: headerH }}>
        <SidebarContent />
      </div>

      {/* Desktop sidebar — below header, toggleable */}
      <aside className={`hidden lg:flex flex-col fixed left-0 z-30 shadow-xl transition-all duration-300
        ${sidebarOpen ? 'translate-x-0 opacity-100' : '-translate-x-full opacity-0 pointer-events-none'}`}
        style={{ width: sidebarW, top: headerH, bottom: 0 }}>
        <SidebarContent />
      </aside>

      {/* Desktop header — full width top with hamburger */}
      <header className="hidden lg:flex fixed top-0 left-0 right-0 z-30 h-20 items-center justify-between px-6 shadow-sm"
        style={{ background: DEEP_BLUE }}>
        <div className="flex items-center gap-3">
          <button onClick={() => setSidebarOpen((o) => !o)}
            className="h-9 w-9 flex items-center justify-center rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition">
            <Menu className="h-5 w-5" />
          </button>
          <PageTitle pathname={location.pathname} />
        </div>
        <div className="flex items-center gap-3">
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
      <header className="lg:hidden fixed top-0 left-0 right-0 z-30 h-20 flex items-center justify-between px-6 shadow-sm"
        style={{ background: DEEP_BLUE }}>
        <div className="flex items-center gap-3">
          <button onClick={() => setMobileOpen((o) => !o)}
            className="h-9 w-9 flex items-center justify-center rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition">
            <Menu className="h-5 w-5" />
          </button>
          <PageTitle pathname={location.pathname} />
        </div>
        <div className="flex items-center gap-3">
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

const PAGE_TITLES = {
  '/dashboard': { title: 'Dashboard', sub: 'Platform overview' },
  '/tenants': { title: 'Tenants', sub: 'Manage all client applications' },
  '/onboarding': { title: 'Create Tenant', sub: 'Onboard a new client' },
  '/influencers': { title: 'Influencers', sub: 'Onboarding approvals & roster' },
  '/suggestions': { title: 'AI Suggestions', sub: 'AI-detected campaigns from grievances & alerts' },
  '/viral-requests': { title: 'Viral Campaign', sub: 'Tenant requests → validate & auction' },
  '/influencer-campaigns': { title: 'Campaigns', sub: 'Run auctions & assign content' },
  '/influencer-performance': { title: 'Performance', sub: 'Reach, likes & comments per client' },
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
