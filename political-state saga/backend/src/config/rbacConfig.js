const ALL_PAGES = [
  { path: '/constituency-map', name: 'Constituency Map', icon: 'Globe' },
  { path: '/dashboard', name: 'Overview', icon: 'LayoutDashboard' },
  { path: '/candidates', name: 'Candidates', icon: 'Users' },
  { path: '/alerts', name: 'Alerts', icon: 'AlertTriangle' },
  { path: '/monitors', name: 'Profiles Live Monitor', icon: 'Monitor' },
  { path: '/grievances', name: 'Grievances', icon: 'MessageSquare' },
  { path: '/global-search', name: 'Global Search', icon: 'Globe' },
  { path: '/events', name: 'Events', icon: 'CalendarDays' },
  { path: '/viral-campaigns', name: 'Viral Campaign', icon: 'Megaphone' },
  { path: '/campaign-suggestions', name: 'AI Campaign Suggestions', icon: 'Sparkles' },
  { path: '/unified-reports', name: 'Unified Reports', icon: 'FileText' },
  { path: '/intelligence-dashboard', name: 'Reports', icon: 'BarChart3' },
  { path: '/settings', name: 'Settings', icon: 'Settings' },
  // { path: '/help', name: 'Help Guide', icon: 'HelpCircle' },
  { path: '/announcements', name: 'Announcements', icon: 'Megaphone' },
  { path: '/sources', name: 'Sources', icon: 'Rss' },
  { path: '/person-of-interest', name: 'Profile', icon: 'UserSearch' },
  { path: '/access-management', name: 'Access Management', icon: 'ShieldCheck' }
];

// Each feature may carry a `group` — for /settings this clusters sub-permissions
// under their tab (Configuration / Profiles / Keywords / Access Management) for
// display, matching Settings.js's own tabs (general/sources/keywords/access).
// Storage stays a flat feature-id list per page; `group` only drives grouped
// rendering in the Access Management UI.
const PAGE_FEATURES = {
  '/alerts': [
    { id: 'active', label: 'Active' },
    { id: 'false_positive', label: 'False Positive' },
    { id: 'acknowledged', label: 'Acknowledged' },
    { id: 'escalated', label: 'Escalated' },
    { id: 'reports', label: 'Reports' }
  ],
  '/monitors': [
    { id: 'x', label: 'X Monitor' },
    { id: 'facebook', label: 'Facebook Monitor' },
    { id: 'instagram', label: 'Instagram Monitor' },
    { id: 'youtube', label: 'YouTube Monitor' }
  ],
  // Political-state saga's Grievances page is a social-media monitoring board
  // (platforms/keywords/tweet-tracking), not police saga's status-pipeline
  // (pending/closed/FIR) — these ids match the actual buttons on the page.
  '/grievances': [
    { id: 'sentiment_leaders', label: 'Sentiment Leaders' },
    { id: 'add_tweet', label: 'Add Tweet' },
    { id: 'keywords', label: 'Keywords' },
    { id: 'add_account', label: 'Add Account' },
    { id: 'reports', label: 'Reports' }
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
  // Political's Reports page has the same 4 report tabs as police's, plus a
  // 5th ("anti-campaign") tab police has no equivalent of.
  '/intelligence-dashboard': [
    { id: 'alerts_reports', label: 'Alerts Reports' },
    { id: 'grievances_reports', label: 'Grievances Reports' },
    { id: 'profiles_reports', label: 'Profiles Reports' },
    { id: 'events_report', label: 'Events Report' },
    { id: 'anti_campaign_reports', label: 'Anti-Campaign Reports' }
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
