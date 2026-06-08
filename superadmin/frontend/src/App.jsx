import React, { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import axios from 'axios';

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

const SuperAdminLogin = lazy(() => import('./pages/SuperAdminLogin'));
const SuperAdminLayout = lazy(() => import('./pages/SuperAdminLayout'));
const Dashboard = lazy(() => import('./pages/Dashboard'));
const Tenants = lazy(() => import('./pages/Tenants'));
const TenantOnboarding = lazy(() => import('./pages/TenantOnboarding'));
const TenantDetail = lazy(() => import('./pages/TenantDetail'));
const Health = lazy(() => import('./pages/Health'));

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
          <Route path="/" element={<RequireAuth><SuperAdminLayout /></RequireAuth>}>
            <Route index element={<Navigate to="/dashboard" replace />} />
            <Route path="dashboard" element={<Dashboard />} />
            <Route path="tenants" element={<Tenants />} />
            <Route path="onboarding" element={<TenantOnboarding />} />
            <Route path="tenant/:tenantId/:type" element={<TenantDetail />} />
            <Route path="health" element={<Health />} />
          </Route>
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}

export default App;
