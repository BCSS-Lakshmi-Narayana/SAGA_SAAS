// Only pages that are real sidebar nav destinations are assignable permissions.
// Non-nav routes (monitors, campaign-suggestions, unified-reports, announcements,
// standalone sources, person-of-interest) were removed — they cluttered the
// Access Management checklist without corresponding to anything the officer can
// navigate to. /access-management stays (it's filtered out of the checklist in
// the UI, but the permission plumbing still references it).
// Order mirrors the tenant sidebar (Layout.js allNavigation) so the Access
// Management checklist reads top-to-bottom in the same sequence the officer
// sees in the nav. /access-management stays last (it's filtered out of the
// checklist in the UI, but the permission plumbing still references it).
const ALL_PAGES = [
  { path: '/dashboard', name: 'Dashboard', icon: 'LayoutDashboard' },
  { path: '/constituency-map', name: 'Overview', icon: 'Globe' },
  { path: '/candidates', name: 'Candidates', icon: 'Users' },
  { path: '/geographic-intelligence', name: 'Geographic Intelligence', icon: 'Map' },
  { path: '/grievances', name: 'Mentions', icon: 'MessageSquare' },
  { path: '/alerts', name: 'Alerts', icon: 'AlertTriangle' },
  { path: '/intelligence-dashboard', name: 'Reports', icon: 'BarChart3' },
  { path: '/events', name: 'Events', icon: 'CalendarDays' },
  { path: '/viral-campaigns', name: 'Viral Campaign', icon: 'Megaphone' },
  { path: '/ai-suggestions', name: 'AI Suggestions', icon: 'Sparkles' },
  { path: '/global-search', name: 'Search', icon: 'Globe' },
  { path: '/settings', name: 'Settings', icon: 'Settings' },
  { path: '/history-log', name: 'History Log', icon: 'History' },
  { path: '/access-management', name: 'Access Management', icon: 'ShieldCheck' }
];

// Each feature may carry a `group` — for /settings this clusters sub-permissions
// under their tab (Configuration / Profiles / Keywords / Access Management) for
// display, matching Settings.js's own tabs (general/sources/keywords/access).
// Storage stays a flat feature-id list per page; `group` only drives grouped
// rendering in the Access Management UI.
const PAGE_FEATURES = {
  '/geographic-intelligence': [
    { id: 'district_view', label: 'District View' },
    { id: 'city_view', label: 'City View' },
    { id: 'risk_score', label: 'Risk Score' }
  ],
  // Candidates page (state-party tenants only) — add/edit/delete a tracked
  // candidate. Viewing a candidate's data is the page's core purpose, so it's
  // covered by page-level access, not a sub-permission.
  '/candidates': [
    { id: 'add_candidate', label: 'Add Candidate' },
    { id: 'edit_candidate', label: 'Edit Candidate' },
    { id: 'delete_candidate', label: 'Delete Candidate' }
  ],
  // The Alerts page's visible filter tabs are sentiment/risk categories, so the
  // sub-permissions mirror those tabs: an officer only sees alerts (and the chip)
  // for the categories granted to them. 'negative'/'moderate'/'positive' map to
  // risk_level high/medium/low; 'viral' is the velocity/high-engagement bucket.
  '/grievances': [
    { id: 'sentiment_leaders', label: 'Sentiment Leaders' },
    { id: 'add_tweet', label: 'Add Tweet' },
    { id: 'keywords', label: 'Keywords' },
    { id: 'add_account', label: 'Add Account' },
  ],
  '/alerts': [
    { id: 'negative', label: 'Negative' },
    { id: 'moderate', label: 'Moderate' },
    { id: 'positive', label: 'Positive' },
    { id: 'viral', label: 'Viral' },
    { id: 'add_resource', label: 'Add Resource' },
    { id: 'frequent_engagers', label: 'Frequent Engagers' }
  ],
  '/events': [
    { id: 'hcp_recurring', label: 'HCP Recurring' },
    { id: 'hcp_non_recurring', label: 'HCP Non-Recurring' },
    { id: 'api_settings', label: 'API Settings' },
    { id: 'new_event', label: 'New Event' }
  ],
  '/viral-campaigns': [
    { id: 'raise_request', label: 'Raise Request' }
  ],
  '/global-search': [
    { id: 'search_history', label: 'History' }
  ],
  // Political's Reports page has the same 4 report tabs as police's, plus a
  // 5th ("anti-campaign") tab police has no equivalent of.
  '/intelligence-dashboard': [
    { id: 'alerts_reports', label: 'Alerts Reports', group: 'Report Tabs' },
    { id: 'grievances_reports', label: 'Grievances Reports', group: 'Report Tabs' },
    { id: 'profiles_reports', label: 'Profiles Reports', group: 'Report Tabs' },
    { id: 'events_report', label: 'Events Report', group: 'Report Tabs' },
    { id: 'anti_campaign_reports', label: 'Anti-Campaign Reports', group: 'Report Tabs' },
    { id: 'export_pdf', label: 'Export PDF', group: 'Export' },
    { id: 'export_excel', label: 'Export Excel', group: 'Export' }
  ],
  // Political's Settings tabs are Unrest Predictor / Profiles / Keywords /
  // Access Management / Configuration — no Report Templates or Policy Manager
  // tabs exist here (those are police-only pages), so those groups are omitted.
  '/settings': [
    { id: 'unrest_predictor_tab_access', label: 'Unrest Predictor Tab', group: 'Tabs Settings' },
    { id: 'profile_tab_access', label: 'Profiles Tab', group: 'Tabs Settings' },
    { id: 'Keywords_tab_access', label: 'Keywords Tab', group: 'Tabs Settings' },
    { id: 'access_management_tab_access', label: 'Access Management Tab', group: 'Tabs Settings' },
    { id: 'configuration_tab_access', label: 'Configuration Tab', group: 'Tabs Settings' },

    { id: 'profile_monitoring', label: 'Profile Monitoring', group: 'Configuration' },
    { id: 'risk_levels', label: 'Risk Levels', group: 'Configuration' },
    { id: 'viral_alerts', label: 'Viral Alerts', group: 'Configuration' },
    { id: 'events_monitoring', label: 'Events Monitoring', group: 'Configuration' },
    { id: 'grievance_monitoring', label: 'Grievance Monitoring', group: 'Configuration' },

    { id: 'add_profile', label: 'Add Profile', group: 'Profiles' },

    { id: 'add_keywords', label: 'Add Keywords', group: 'Keywords' },

    { id: 'add_user', label: 'Add User', group: 'Access Management' },
    { id: 'edit_user', label: 'Edit User', group: 'Access Management' },
    { id: 'delete_user', label: 'Delete User', group: 'Access Management' },
    { id: 'assign_permissions', label: 'Assign Module Permissions', group: 'Access Management' }
  ]
};

const GRIEVANCE_FEATURE_ALIASES = {
  escalated: 'pending'
};

module.exports = {
  ALL_PAGES,
  PAGE_FEATURES,
  GRIEVANCE_FEATURE_ALIASES
};
