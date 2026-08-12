import React, { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import axios from 'axios';
import { ThemeProvider } from './pages/influencer/ThemeContext';

// Redirect to /login on any 401 (no token / expired token) so we never render
// authed pages that immediately fail their API calls with 401 spam.
axios.interceptors.response.use(
  (res) => res,
  (err) => {
    if (err?.response?.status === 401) {
      localStorage.removeItem('super_admin_token');
      if (!window.location.pathname.startsWith('/login')) {
        window.location.replace('/login');
      }
    }
    return Promise.reject(err);
  }
);

// Route guard: only render the super-admin app when a token is present.
const RequireAuth = ({ children }) => {
  const token = localStorage.getItem('super_admin_token');
  return token ? children : <Navigate to="/login" replace />;
};

// Influencer portal guard — checks the separate influencer token.
const RequireInfluencerAuth = ({ children }) => {
  const token = localStorage.getItem('influencer_token');
  return token ? children : <Navigate to="/influencer/login" replace />;
};

const SuperAdminLogin = lazy(() => import('./pages/SuperAdminLogin'));
const SuperAdminLayout = lazy(() => import('./pages/SuperAdminLayout'));
const Dashboard = lazy(() => import('./pages/Dashboard'));
const Tenants = lazy(() => import('./pages/Tenants'));
const TenantOnboarding = lazy(() => import('./pages/TenantOnboarding'));
const TenantDetail = lazy(() => import('./pages/TenantDetail'));
const Health = lazy(() => import('./pages/Health'));
const Backups = lazy(() => import('./pages/Backups'));
const Storage = lazy(() => import('./pages/Storage'));
const SmtpSettings = lazy(() => import('./pages/SmtpSettings'));

// Influencer module — super-admin management pages
const Influencers = lazy(() => import('./pages/influencers/Influencers'));
const InfluencerCampaigns = lazy(() => import('./pages/influencers/Campaigns'));
const InfluencerPerformance = lazy(() => import('./pages/influencers/Performance'));
const ViralRequests = lazy(() => import('./pages/influencers/ViralRequests'));
const AiSuggestions = lazy(() => import('./pages/influencers/Suggestions'));

// Influencer module — self-service portal (separate auth principal)
const InfluencerAuth = lazy(() => import('./pages/influencer/InfluencerAuth'));
const InfluencerResetPassword = lazy(() => import('./pages/influencer/InfluencerResetPassword'));
const PortalLayout = lazy(() => import('./pages/influencer/PortalLayout'));
const PortalDashboard = lazy(() => import('./pages/influencer/Dashboard'));
const PortalMyProfile = lazy(() => import('./pages/influencer/MyProfile'));
const PortalAuctions = lazy(() => import('./pages/influencer/Auctions'));
const PortalMyBids = lazy(() => import('./pages/influencer/MyBids'));
const PortalAssignments = lazy(() => import('./pages/influencer/Assignments'));
const PortalSettings = lazy(() => import('./pages/influencer/Settings'));
const PortalHelp = lazy(() => import('./pages/influencer/Help'));

const PageLoader = () => (
  <div className="flex items-center justify-center min-h-screen bg-gray-50">
    <div className="flex flex-col items-center gap-3">
      <div className="h-10 w-10 rounded-full border-4 border-gray-200 border-t-amber-400 animate-spin" />
      <p className="text-sm text-gray-400 font-medium">Loading…</p>
    </div>
  </div>
);

function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={<PageLoader />}>
        <Routes>
          <Route path="/login" element={<SuperAdminLogin />} />

          {/* Influencer self-service portal (separate auth principal) */}
          <Route path="/influencer/login" element={<InfluencerAuth mode="login" />} />
          <Route path="/influencer/register" element={<InfluencerAuth mode="register" />} />
          <Route path="/influencer/reset-password/:token" element={<InfluencerResetPassword />} />
          <Route path="/influencer" element={<RequireInfluencerAuth><ThemeProvider><PortalLayout /></ThemeProvider></RequireInfluencerAuth>}>
            <Route index element={<Navigate to="/influencer/dashboard" replace />} />
            <Route path="dashboard" element={<PortalDashboard />} />
            <Route path="profile" element={<PortalMyProfile />} />
            <Route path="auctions" element={<PortalAuctions />} />
            <Route path="bids" element={<PortalMyBids />} />
            <Route path="assignments" element={<PortalAssignments />} />
            <Route path="settings" element={<PortalSettings />} />
            <Route path="help" element={<PortalHelp />} />
          </Route>

          <Route path="/" element={<RequireAuth><SuperAdminLayout /></RequireAuth>}>
            <Route index element={<Navigate to="/dashboard" replace />} />
            <Route path="dashboard" element={<Dashboard />} />
            <Route path="tenants" element={<Tenants />} />
            <Route path="onboarding" element={<TenantOnboarding />} />
            <Route path="tenant/:tenantId/:type" element={<TenantDetail />} />
            <Route path="influencers" element={<Influencers />} />
            <Route path="suggestions" element={<AiSuggestions />} />
            <Route path="viral-requests" element={<ViralRequests />} />
            <Route path="influencer-campaigns" element={<InfluencerCampaigns />} />
            <Route path="influencer-performance" element={<InfluencerPerformance />} />
            <Route path="backups" element={<Backups />} />
            <Route path="storage" element={<Storage />} />
            <Route path="health" element={<Health />} />
            <Route path="settings/smtp" element={<SmtpSettings />} />
          </Route>
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}

export default App;
