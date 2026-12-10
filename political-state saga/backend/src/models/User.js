const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

const tenantModel = require('./tenantModel');

// The user's single active session (see utils/sessionSecurity.js). Populated for
// every role. `_id: false` — a plain embedded record, not its own document.
const activeSessionSchema = new mongoose.Schema({
  session_id: { type: String, default: null },      // also embedded in the JWT as `sid`
  device: { type: String, default: '' },            // "Chrome on Windows" (best-effort UA parse)
  user_agent: { type: String, default: '' },        // raw UA (truncated), for support/audit
  ip: { type: String, default: '' },
  login_at: { type: Date, default: null },
  last_active_at: { type: Date, default: null },
  expires_at: { type: Date, default: null },         // mirrors the access-token 24h lifetime
}, { _id: false });

const userSchema = new mongoose.Schema({
  id: {
    type: String,
    default: uuidv4,
    unique: true
  },
  email: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    lowercase: true
  },
  password: {
    type: String,
    required: true
  },
  full_name: {
    type: String,
    required: true
  },
  // Holds a Role.slug. Roles are tenant-defined (see models/Role.js and the Role
  // Master in Access Management), so this cannot be a fixed enum any more — a
  // tenant naming a role "Field Supervisor" must be able to store it. The values
  // the product ships with ('admin', 'level-1', …) are still just slugs, so
  // existing users are unaffected. Validity is enforced where roles are assigned
  // (rbacController checks the slug against the tenant's own roles) rather than
  // here, which would otherwise reject every tenant's custom role.
  role: {
    type: String,
    default: 'level-1'
  },
  tenant_id: {
    type: String,
    required: true,
    index: true
  },
  is_active: {
    type: Boolean,
    default: true
  },

  // ── Data scope ────────────────────────────────────────────────────────────
  // Page permissions decide which SCREENS a user can open; these decide which
  // RECORDS they see once inside. Assigned from Access Management by an admin.
  //
  // Both default to "everything", so every existing user and every new one is
  // unrestricted until someone deliberately narrows them — turning the feature
  // on can never silently take data away from an account that already worked.
  //
  // Superadmins ignore all of this (see services/userScopeService).
  allow_all_profiles: {
    type: Boolean,
    default: true
  },
  // Ids of the profiles this user may see. Holds Source ids (Settings >
  // Profiles, which drive Alerts) and GrievanceSource ids (the accounts behind
  // Mentions) in one list — they are distinct id spaces, so each side matches
  // only its own and an id of the other kind simply never matches.
  allowed_profiles: {
    type: [String],
    default: []
  },
  allow_all_keywords: {
    type: Boolean,
    default: true
  },
  // Keyword ids (Settings > Keywords). Applies to Alerts, which record which
  // keyword matched; Mentions carry no monitoring-keyword link to filter on.
  allowed_keywords: {
    type: [String],
    default: []
  },
  // Assembly constituencies (and, through them, districts) this user covers.
  // Values are AC names exactly as the tenant's location_config.assembly_segments
  // spells them, because that is the vocabulary the location tagger writes into
  // detected_location.constituency. Only meaningful for a tenant that has a
  // geography configured — a 'political' tenant holding a single AC has nothing
  // to divide up, while a PC or state tenant has 17 or 68 seats to hand out.
  allow_all_constituencies: {
    type: Boolean,
    default: true
  },
  allowed_constituencies: {
    type: [String],
    default: []
  },
  // Which of the party's candidates this user follows. Only a state-party tenant
  // keeps a candidate roster — a single-politician tenant has one leader and
  // nothing to divide — so the assignment is offered only where candidates
  // exist. Holds Candidate ids; drives the Candidates page and the dashboard's
  // Statewide Leader Sentiment board.
  allow_all_candidates: {
    type: Boolean,
    default: true
  },
  allowed_candidates: {
    type: [String],
    default: []
  },
  // Which cards this user sees on /dashboard. Ids come from
  // config/rbacConfig.DASHBOARD_WIDGETS. Same default-open shape as the scopes
  // above, so an existing user keeps the full dashboard until an admin narrows
  // it. This one only hides CARDS — the data inside each card is still cut by
  // the profile / keyword / constituency scopes.
  allow_all_widgets: {
    type: Boolean,
    default: true
  },
  enabled_widgets: {
    type: [String],
    default: []
  },
  // `select: false` keeps this OUT of every normal query by default, so it can
  // never leak through getMe, the RBAC user lists, or any existing controller.
  // The places that need it (login, logout, the two auth gates) opt in with
  // `.select('+active_session')`.
  active_session: {
    type: activeSessionSchema,
    default: null,
    select: false
  },
  /**
   * The roster seat this login was provisioned from (`PoliticalEntity.key`).
   *
   * Null for every hand-created account, so it doubles as "was this provisioned?".
   * Kept as the roster KEY rather than its canonical name because a key is stable
   * across a rename — renaming an MLA on the roster must not orphan their login.
   */
  provisioned_from_entity_key: {
    type: String,
    default: null,
    index: true
  },
  passwordResetToken: String,
  passwordResetExpires: Date,
  passwordChangedAt: Date,
  created_at: {
    type: Date,
    default: Date.now
  }
});

module.exports = tenantModel('User', userSchema);