import React, { useEffect, useRef, useState } from 'react';
import { Outlet, NavLink, Navigate, useNavigate } from 'react-router-dom';
import { LayoutDashboard, Gavel, ListChecks, Briefcase, LogOut, Megaphone, Bell, CheckCheck } from 'lucide-react';
import inf, { INF_TOKEN_KEY, getInfluencerUser, clearInfluencerSession } from './api';

const DEEP_BLUE = '#033A66';
const ORANGE = '#E05F27';

const NAV = [
  { name: 'Dashboard', href: '/influencer/dashboard', icon: LayoutDashboard },
  { name: 'Auctions', href: '/influencer/auctions', icon: Gavel },
  { name: 'My Bids', href: '/influencer/bids', icon: ListChecks },
  { name: 'Assignments', href: '/influencer/assignments', icon: Briefcase },
];

export const RequireInfluencerAuth = ({ children }) => {
  const token = localStorage.getItem(INF_TOKEN_KEY);
  return token ? children : <Navigate to="/influencer/login" replace />;
};

const PortalLayout = () => {
  const navigate = useNavigate();
  const user = getInfluencerUser();

  const logout = () => {
    clearInfluencerSession();
    navigate('/influencer/login');
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <header className="sticky top-0 z-20 flex items-center justify-between px-6 h-16 shadow-sm" style={{ background: DEEP_BLUE }}>
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-lg flex items-center justify-center" style={{ background: ORANGE }}>
            <Megaphone className="h-5 w-5 text-white" />
          </div>
          <div>
            <p className="text-white font-bold text-sm tracking-wide">Influencer Portal</p>
            <p className="text-blue-200/70 text-[10px]">{user?.email}</p>
          </div>
        </div>
        <div className="flex items-center gap-4">
          <NotificationBell />
          <button onClick={logout} className="flex items-center gap-2 text-white/70 hover:text-white text-sm font-medium">
            <LogOut className="h-4 w-4" /> Logout
          </button>
        </div>
      </header>

      <nav className="flex gap-1 px-4 bg-white border-b border-gray-100 overflow-x-auto">
        {NAV.map(({ name, href, icon: Icon }) => (
          <NavLink key={href} to={href}
            className={({ isActive }) =>
              `flex items-center gap-2 px-4 py-3 text-sm font-semibold border-b-2 whitespace-nowrap transition ${
                isActive ? 'text-gray-800' : 'text-gray-400 border-transparent hover:text-gray-600'
              }`}
            style={({ isActive }) => isActive ? { borderColor: ORANGE } : {}}>
            <Icon className="h-4 w-4" /> {name}
          </NavLink>
        ))}
      </nav>

      <main className="max-w-5xl mx-auto p-6">
        <Outlet />
      </main>
    </div>
  );
};

const ORANGE_BADGE = '#E05F27';
const TYPE_DOT = {
  auction: 'bg-blue-500', award: 'bg-green-500', approval: 'bg-green-500',
  rejection: 'bg-red-500', assignment: 'bg-purple-500',
};

// Bell with unread badge + dropdown feed. Polls every 30s. Uses the influencer axios
// instance so it stays within the portal's own auth/principal.
const NotificationBell = () => {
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

  // Close on outside click.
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
    if (n.link) navigate(n.link);
  };

  const markAll = async () => {
    try { await inf.put('/notifications/read-all'); } catch { /* noop */ }
    setItems((arr) => arr.map((x) => ({ ...x, read: true })));
    setUnread(0);
  };

  return (
    <div className="relative" ref={ref}>
      <button onClick={() => setOpen((o) => !o)} className="relative text-white/70 hover:text-white">
        <Bell className="h-5 w-5" />
        {unread > 0 && (
          <span className="absolute -top-1.5 -right-1.5 min-w-[16px] h-4 px-1 rounded-full text-[10px] font-bold text-white flex items-center justify-center"
            style={{ background: ORANGE_BADGE }}>
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 mt-2 w-80 max-h-96 overflow-y-auto bg-white rounded-xl shadow-2xl border border-gray-100 z-50">
          <div className="flex items-center justify-between px-4 py-3 border-b border-gray-50 sticky top-0 bg-white">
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

export default PortalLayout;
