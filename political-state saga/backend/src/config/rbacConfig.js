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
  { path: '/dashboard', name: 'Overview', icon: 'LayoutDashboard' },
  // Position mirrors Layout.js allNavigation, where the brief sits second.
  // No PAGE_FEATURES entry on purpose: the brief has no sub-permission the server
  // checks, and listing checkboxes nothing enforces would promise control that does
  // not exist. Page-level grant only — see briefRoutes.js for what reads it.
  { path: '/brief', name: 'Intelligence Brief', icon: 'FileSearch' },
  { path: '/constituency-map', name: 'State Map', icon: 'Globe' },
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
    { id: 'leader_popularity_tab_access', label: 'Constituency Leader Popularity Tab', group: 'Tabs Settings' },
    // Read-only configuration probes (T3.1): the location-classifier preview and
    // the model-server check. Grantable separately because the Ollama probe can
    // optionally spend GPU time on a shared card.
    { id: 'diagnostics_tab_access', label: 'Diagnostics Tab', group: 'Tabs Settings' },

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

/**
 * The cards on /dashboard, as a catalogue an admin can switch on or off per
 * user (Access Management > Dashboard widgets).
 *
 * `tenant_types` is which product this widget exists in at all: a
 * single-politician tenant shows one leader and their own seat's map, a state
 * party shows a statewide leaderboard and the state map. Offering a user a
 * widget their tenant never renders would be a switch that does nothing, so the
 * scope-options endpoint filters this list by the tenant's own type.
 *
 * Ids are stored on the user, so renaming one orphans an existing assignment —
 * change the label, not the id.
 */
const DASHBOARD_WIDGETS = [
  {
    id: 'leader_sentiment',
    label: 'Leader Sentiment',
    description: "The tenant leader's positive / negative / neutral split.",
    tenant_types: ['political']
  },
  {
    id: 'constituency_map',
    label: 'Constituency Map',
    description: "The tenant's own seat, shaded by mention sentiment.",
    tenant_types: ['political']
  },
  {
    id: 'leader_leaderboard',
    label: 'Statewide Leader Sentiment',
    description: 'Every seat ranked by positivity, filterable by party.',
    tenant_types: ['state']
  },
  {
    id: 'state_map',
    label: 'State Constituency Map',
    description: 'The whole state by constituency, shaded by sentiment.',
    tenant_types: ['state']
  },
  {
    id: 'grievance_analytics',
    label: 'Grievance Analytics',
    description: 'Mentions broken down by category.',
    tenant_types: ['political', 'state']
  },
  {
    id: 'alerts_summary',
    label: 'Alerts',
    description: 'Alert counts by status and platform.',
    tenant_types: ['political', 'state']
  }
];

const DASHBOARD_WIDGET_IDS = new Set(DASHBOARD_WIDGETS.map((w) => w.id));

module.exports = {
  ALL_PAGES,
  PAGE_FEATURES,
  GRIEVANCE_FEATURE_ALIASES,
  DASHBOARD_WIDGETS,
  DASHBOARD_WIDGET_IDS
};
