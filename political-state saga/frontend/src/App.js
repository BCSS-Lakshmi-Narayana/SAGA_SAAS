import React, { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Toaster } from './components/ui/sonner';
import { TooltipProvider } from "./components/ui/tooltip";
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { DashboardProvider } from './contexts/DashboardContext';
import ProtectedRoute from './components/ProtectedRoute';
import Layout from './components/Layout';
import Login from './pages/Login';
import ForgotPassword from './pages/ForgotPassword';
import ResetPassword from './pages/ResetPassword';
import FullPageLoader from './components/FullPageLoader';


// Lazy load heavy pages
const PartyDashboard = lazy(() => import('./pages/PartyDashboard'));
const DashboardNew = lazy(() => import('./pages/DashboardNew'));
const AndhraPradeshMap = lazy(() => import('./pages/AndhraPradeshMap'));
const Sources = lazy(() => import('./pages/Sources'));
const IntelligenceBrief = lazy(() => import('./pages/IntelligenceBrief'));
const ContentFeed = lazy(() => import('./pages/ContentFeed'));
const YouTubeMonitor = lazy(() => import('./pages/YouTubeMonitor'));
const XMonitor = lazy(() => import('./pages/XMonitor'));
const FacebookMonitor = lazy(() => import('./pages/FacebookMonitor'));
const InstagramMonitor = lazy(() => import('./pages/InstagramMonitor'));
const InstagramProfile = lazy(() => import('./pages/InstagramProfile'));
const Grievances = lazy(() => import('./pages/Grievances'));
const Alerts = lazy(() => import('./pages/Alerts'));
const Analytics = lazy(() => import('./pages/Analytics'));
const Settings = lazy(() => import('./pages/Settings'));
const ActiveThreats = lazy(() => import('./pages/ActiveThreats'));
const Surveillance = lazy(() => import('./pages/Surveillance'));
const IntelProcessed = lazy(() => import('./pages/IntelProcessed'));
const CaseReports = lazy(() => import('./pages/CaseReports'));
const AuditLogs = lazy(() => import('./pages/AuditLogs'));
const HistoryLog = lazy(() => import('./pages/HistoryLog'));
const HelpGuide = lazy(() => import('./pages/HelpGuide'));
const GlobalSearch = lazy(() => import('./pages/GlobalSearch'));
const Events = lazy(() => import('./pages/Events'));
const Candidates = lazy(() => import('./pages/Candidates'));
const ViralCampaigns = lazy(() => import('./pages/ViralCampaigns'));
const AiSuggestions = lazy(() => import('./pages/AiSuggestions'));
const Announcements = lazy(() => import('./pages/Announcements'));
const Reports = lazy(() => import('./pages/Reports'));
const GenerateReport = lazy(() => import('./pages/GenerateReport'));
const Dial100IncidentReporting = lazy(() => import('./pages/Dial100IncidentReporting'));
const UnifiedMonitors = lazy(() => import('./pages/UnifiedMonitors'));
const UnifiedReports = lazy(() => import('./pages/UnifiedReports'));
const IntelligenceDashboard = lazy(() => import('./pages/IntelligenceDashboard'));
const PolicyManager = lazy(() => import('./components/PolicyManager'));
const PersonOfInterest = lazy(() => import('./pages/POI/PersonOfInterest'));
const POIDetail = lazy(() => import('./pages/POI/POIDetail'));
//const DeepfakeAnalysis = lazy(() => import('./pages/Deepfake/DeepfakeAnalysis'));
const AccessManagement = lazy(() => import('./pages/AccessManagement'));
const ModulePermissions = lazy(() => import('./pages/ModulePermissions'));
const LoginHistory = lazy(() => import('./pages/LoginHistory'));
const DeepfakeAnalysis = lazy(() => import('./pages/Deepfake/DeepfakeAnalysis'));
const Telegram = lazy(() => import('./pages/Telegram'));
const MlaProfile = lazy(() => import('./pages/MlaProfile'));
const UnrestPredictor = lazy(() => import('./pages/UnrestPredictor'));
const EventsReport = lazy(() => import('./pages/EventsReport'));
const SearchAnalytics = lazy(() => import('./pages/SearchAnalytics'));
const GeographicIntelligence = lazy(() => import('./pages/GeographicIntelligence'));
const GeographicIntelligenceDistrict = lazy(() => import('./pages/GeographicIntelligenceDistrict'));

// Super Admin Pages

// Loading fallback shown while a lazy-loaded route chunk downloads. Uses the
// same branded loader as the tenant/RBAC gate in Layout so every page load
// looks identical.
const PageLoader = () => <FullPageLoader label="Loading" subLabel="Please wait…" />;

import { NotificationProvider } from './context/NotificationContext';
import { InstagramCacheProvider } from './contexts/InstagramCacheContext';
import { RbacProvider, useRbac } from './contexts/RbacContext';
import { landingPathFor } from './lib/landing';
import { TenantProvider } from './context/TenantContext';
import { CandidateProvider } from './context/CandidateContext';
import './App.css';

// "/" resolves to the first page the signed-in user actually holds. Sending
// everyone to /constituency-map meant a role without that page landed on
// Access Denied at the app's own entry point.
const RootRedirect = () => {
  const { user } = useAuth();
  const { allowedPages } = useRbac();
  return <Navigate to={landingPathFor(allowedPages, user?.role)} replace />;
};

const DashboardWrapper = () => {
  return <DashboardNew />;
};

// Both tenant types get the same intelligence dashboard on /constituency-map.
// It reads the tenant's location_config, so a state party sees its whole state
// while a single-politician tenant sees only its own PC / AC and the districts
// that seat covers — same widgets, data cut to its geography.
const ConstituencyMapWrapper = () => <AndhraPradeshMap />;

function App() {
  return (
    <TenantProvider>
      <AuthProvider>
        <DashboardProvider>
          <NotificationProvider>
            <BrowserRouter>
              <RbacProvider>
                <CandidateProvider>
                  <InstagramCacheProvider>
                    <Toaster position="top-right" expand={true} richColors />
                    <Suspense fallback={<PageLoader />}>
                      <Routes>
                        <Route path="/login" element={<Login />} />
                        <Route path="/forgot-password" element={<ForgotPassword />} />
                        <Route path="/reset-password/:token" element={<ResetPassword />} />
                        <Route
                          path=""
                          element={
                            <ProtectedRoute>
                              <Layout />
                            </ProtectedRoute>
                          }
                        >
                          <Route index element={<RootRedirect />} />
                          <Route path="dashboard" element={<DashboardWrapper />} />
                          <Route path="andhra-pradesh-map" element={<AndhraPradeshMap />} />
                          <Route path="candidates" element={<Candidates />} />
                          <Route path="geographic-intelligence" element={<GeographicIntelligence />} />
                          <Route path="geographic-intelligence/:districtKey" element={<GeographicIntelligenceDistrict />} />
                          <Route path="sources" element={<Sources />} />
                          <Route path="content" element={<ContentFeed />} />
                          <Route path="youtube-monitor" element={<YouTubeMonitor />} />
                          <Route path="x-monitor" element={<XMonitor />} />
                          <Route path="facebook-monitor" element={<FacebookMonitor />} />
                          <Route path="instagram-monitor" element={<InstagramMonitor />} />
                          <Route path="instagram-monitor/:sourceId" element={<InstagramProfile />} />
                          <Route path="monitors" element={<UnifiedMonitors />} />
                          <Route path="grievances" element={<Grievances />} />
                          {/* The confidence gate's queue: verdicts awaiting a human. */}
                          <Route path="brief" element={<IntelligenceBrief />} />
                          <Route path="alerts" element={<Alerts />} />
                          <Route path="analytics" element={<Analytics />} />
                          <Route path="global-search" element={<GlobalSearch />} />
                          <Route path="events" element={<Events />} />
                          <Route path="viral-campaigns" element={<ViralCampaigns />} />
                          <Route path="ai-suggestions" element={<AiSuggestions />} />
                          <Route path="announcements" element={<Announcements />} />
                          <Route path="unified-reports" element={<UnifiedReports />} />
                          <Route path="settings" element={<Settings />} />
                          <Route path="intelligence-dashboard" element={<IntelligenceDashboard />} />
                          <Route path="policies" element={<PolicyManager />} />
                          <Route path="active-threats" element={<ActiveThreats />} />
                          <Route path="surveillance" element={<Surveillance />} />
                          <Route path="intel-processed" element={<IntelProcessed />} />
                          <Route path="case-reports" element={<CaseReports />} />
                          <Route path="reports" element={<Reports />} />
                          <Route path="reports/generate/:id" element={<GenerateReport />} />
                          <Route path="dial-100-incident-reporting" element={<Dial100IncidentReporting />} />
                          <Route path="audit-logs" element={<AuditLogs />} />
                          <Route path="history-log" element={<HistoryLog />} />
                          <Route path="access-management" element={<AccessManagement />} />
                          <Route path="access-management/permissions/:userId" element={<ModulePermissions />} />
                          <Route path="access-management/login-history" element={<LoginHistory />} />
                          <Route path="access-management/login-history/:userId" element={<LoginHistory />} />
                          <Route path="person-of-interest" element={<PersonOfInterest />} />
                          <Route path="person-of-interest/:id" element={<POIDetail />} />
                          <Route path="deepfake-analysis" element={<DeepfakeAnalysis />} />
                          <Route path="telegram" element={<Telegram />} />
                          <Route path="constituency-map" element={<ConstituencyMapWrapper />} />
                          <Route path="mla/:constituency" element={<MlaProfile />} />
                          {/* Back-compat: old bookmarks/links to /telangana-map still work */}
                          <Route path="telangana-map" element={<Navigate to="/constituency-map" replace />} />
                          <Route path="unrest-predictor" element={<UnrestPredictor />} />
                          <Route path="events-report" element={<EventsReport />} />
                          <Route path="search-analytics" element={<SearchAnalytics />} />
                          <Route path="deepfake/forensics" element={<DeepfakeAnalysis />} />
                          <Route path="help" element={<HelpGuide />} />
                        </Route>
                      </Routes>
                    </Suspense>
                  </InstagramCacheProvider>
                </CandidateProvider>
              </RbacProvider>
            </BrowserRouter>
          </NotificationProvider>
        </DashboardProvider>
      </AuthProvider>
    </TenantProvider>
  );
}

export default App;
