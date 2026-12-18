const PagePermission = require('../models/PagePermission');
const User = require('../models/User');
const Tenant = require('../models/Tenant');
const AuditLog = require('../models/AuditLog');
const { withTenant } = require('../utils/tenantFilter');
const { logHistory } = require('../services/historyLogService');
const roleService = require('../services/roleService');
const { ALL_PAGES, PAGE_FEATURES, DASHBOARD_WIDGETS, DASHBOARD_WIDGET_IDS } = require('../config/rbacConfig');
const seatProvisioning = require('../services/seatProvisioningService');
const { resolveTenantGeo } = require('../services/tenantGeoService');
const {
  PAGE_PATHS,
  FEATURE_IDS_BY_PAGE,
  normalizePath,
  uniqueStrings,
  buildPermissionsFromAllowedPages,
  buildDefaultPermissions,
  buildAdminPermissions,
  normalizePermissionsForRead,
  enabledPagesFromPermissions,
  resolveUserPermissions
} = require('../services/rbacService');

// Candidates only exist for state-party tenants (type: 'state') — a single
// politician tenant (type: 'political') has no Candidate docs and the page is
// hidden from its nav, so it shouldn't appear as an assignable permission either.
const pagesForTenantType = (tenantType) => (
  tenantType === 'political' ? ALL_PAGES.filter((page) => page.path !== '/candidates') : ALL_PAGES
);

const validateAndNormalizePermissions = (rawPermissions = {}) => {
  const sanitized = {};
  const errors = [];

  Object.entries(rawPermissions || {}).forEach(([rawPagePath, rawPermission]) => {
    const pagePath = normalizePath(rawPagePath);
    if (!PAGE_PATHS.has(pagePath)) {
      errors.push(`Invalid page path: ${rawPagePath}`);
      return;
    }

    if (!rawPermission || typeof rawPermission !== 'object') {
      errors.push(`Invalid permission object for ${pagePath}`);
      return;
    }

    const enabled = Boolean(rawPermission.enabled);
    const featureSet = FEATURE_IDS_BY_PAGE[pagePath];
    let features = uniqueStrings(rawPermission.features);

    if (featureSet && featureSet.size > 0) {
      const invalidFeatures = features.filter((featureId) => !featureSet.has(featureId));
      if (invalidFeatures.length > 0) {
        errors.push(`Invalid feature ids for ${pagePath}: ${invalidFeatures.join(', ')}`);
      }
      features = features.filter((featureId) => featureSet.has(featureId));
      if (enabled && features.length === 0) {
        errors.push(`At least one feature must be enabled for ${pagePath}`);
      }
    } else {
      if (features.length > 0) {
        errors.push(`Page ${pagePath} does not support feature-level permissions`);
      }
      features = [];
    }

    sanitized[pagePath] = { enabled, features };
  });

  return { sanitized, errors };
};

// @access  Private (superadmin only)
const getAllPages = async (req, res) => {
  try {
    const tenant = await Tenant.findOne({ id: req.tenantId }).select('type').lean();
    const pagesWithFeatures = pagesForTenantType(tenant?.type).map((page) => ({
      ...page,
      features: PAGE_FEATURES[page.path] || []
    }));
    res.json(pagesWithFeatures);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// Login attempts are recorded on the audit trail (authController), so the most
// recent successful one per user doubles as "last login" without a second field
// on the User document.
const LOGIN_ACTIONS = ['login', 'login_failed'];

const lastLoginByUser = async (req) => {
  const rows = await AuditLog.aggregate([
    { $match: withTenant(req, { resource_type: 'user', action: 'login' }) },
    { $group: { _id: '$user_id', last_login: { $max: '$timestamp' } } }
  ]);
  return rows.reduce((acc, row) => {
    acc[row._id] = row.last_login;
    return acc;
  }, {});
};

// @desc    Get all users (for admin dropdown)
// @route   GET /api/rbac/users
// @access  Private (superadmin only)
const getAllUsers = async (req, res) => {
  try {
    const users = await User.find(withTenant(req))
      .select('id email full_name role is_active allow_all_profiles allowed_profiles allow_all_keywords allowed_keywords allow_all_constituencies allowed_constituencies allow_all_candidates allowed_candidates allow_all_widgets enabled_widgets')
      .sort({ full_name: 1 })
      .lean();

    let lastLogins = {};
    try {
      lastLogins = await lastLoginByUser(req);
    } catch (aggError) {
      // A missing/empty audit collection must not break user management.
      console.error(`[rbac] last-login lookup failed: ${aggError.message}`);
    }

    res.json(users.map((u) => ({ ...u, last_login: lastLogins[u.id] || null })));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    The profiles, keywords and constituencies an admin can assign to a user
// @route   GET /api/rbac/scope-options
// @access  Private (tenant admin)
// Served from here rather than /sources and /keywords so assigning a scope does
// not require the assigning admin to also hold those pages.
const getScopeOptions = async (req, res) => {
  try {
    const Source = require('../models/Source');
    const Keyword = require('../models/Keyword');
    const GrievanceSource = require('../models/GrievanceSource');
    const Candidate = require('../models/Candidate');
    const { resolveTenantGeo } = require('../services/tenantGeoService');

    const [sources, grievanceSources, keywords, geo, candidateRows] = await Promise.all([
      Source.find(withTenant(req), { id: 1, display_name: 1, identifier: 1, platform: 1 }).sort({ display_name: 1 }).lean(),
      GrievanceSource.find(withTenant(req), { id: 1, display_name: 1, handle: 1, platform: 1 }).sort({ display_name: 1 }).lean(),
      Keyword.find(withTenant(req), { id: 1, keyword: 1, category: 1 }).sort({ keyword: 1 }).lean(),
      resolveTenantGeo(req.tenantId),
      Candidate.find(withTenant(req), { id: 1, name: 1, party_name: 1, position: 1, 'constituency.selected_constituency': 1 })
        .sort({ name: 1 }).lean()
    ]);

    // The seats come from the tenant's own configured geography, so an MLA
    // tenant offers its one segment and a state party offers all of them. The
    // id IS the name — that is the vocabulary the location tagger writes.
    const constituencies = (geo.constituencies || []).map((c) => ({
      id: c.name,
      label: c.name,
      sublabel: c.district,
      group: c.district || 'Unassigned district'
    }));

    // Only the widgets this tenant's dashboard actually renders — a state
    // party has no single-leader card, a politician has no statewide board.
    const tenantType = geo.tenantType || req.tenant?.type || null;
    const widgets = DASHBOARD_WIDGETS
      .filter((w) => !tenantType || w.tenant_types.includes(tenantType))
      .map((w) => ({ id: w.id, label: w.label, sublabel: w.description }));

    // Gated on the roster actually existing rather than on the tenant type: a
    // single-politician tenant tracks one leader and keeps no Candidate records,
    // so this comes back empty there and the form drops the section — without
    // hardcoding a rule that would break if such a tenant ever adds candidates.
    const candidates = candidateRows.map((c) => ({
      id: c.id,
      label: c.name,
      sublabel: [c.position ? String(c.position).toUpperCase() : '', c.constituency?.selected_constituency]
        .filter(Boolean).join(' · '),
      group: c.party_name || 'Unaffiliated'
    }));

    res.json({
      constituencies,
      candidates,
      widgets,
      // Shown by the form as a caption; a single-seat tenant has nothing to
      // divide, and saying so beats an assignment box with one entry in it.
      geography: {
        level: geo.constituencyLevel || null,
        state_name: geo.stateName,
        selected_constituency: geo.selectedConstituency,
        total_constituencies: constituencies.length
      },
      // One list, two origins: monitored profiles drive Alerts, mention
      // accounts drive Mentions. `group` lets the UI label them apart.
      profiles: [
        ...sources.map((s) => ({
          id: s.id,
          label: s.display_name || s.identifier,
          sublabel: s.platform,
          group: 'Monitored profiles (Alerts)'
        })),
        ...grievanceSources.map((s) => ({
          id: s.id,
          label: s.display_name || s.handle,
          sublabel: s.platform,
          group: 'Mention accounts'
        }))
      ],
      keywords: keywords.map((k) => ({ id: k.id, label: k.keyword, sublabel: k.category }))
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Login access history for this tenant (optionally one user)
// @route   GET /api/rbac/login-history
// @access  Private (tenant admin)
const getLoginHistory = async (req, res) => {
  try {
    const { user_id, status = 'all', days, limit = 200 } = req.query;

    const filter = { resource_type: 'user', action: { $in: LOGIN_ACTIONS } };
    if (status === 'success') filter.action = 'login';
    if (status === 'failed') filter.action = 'login_failed';
    if (user_id) filter.user_id = user_id;

    const dayCount = parseInt(days, 10);
    if (Number.isFinite(dayCount) && dayCount > 0) {
      filter.timestamp = { $gte: new Date(Date.now() - dayCount * 24 * 60 * 60 * 1000) };
    }

    const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 200, 1), 1000);

    const logs = await AuditLog.find(withTenant(req, filter))
      .sort({ timestamp: -1 })
      .limit(safeLimit)
      .lean();

    res.json(logs.map((log) => ({
      id: log.id,
      user_id: log.user_id,
      user_name: log.user_name,
      user_email: log.user_email,
      status: log.action === 'login' ? 'success' : 'failed',
      reason: log.details?.reason || null,
      ip: log.details?.ip || null,
      user_agent: log.details?.user_agent || null,
      timestamp: log.timestamp
    })));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Get permissions for a specific user
// @route   GET /api/rbac/permissions/:userId
// @access  Private (superadmin only)
const getUserPermissions = async (req, res) => {
  try {
    const { userId } = req.params;

    const user = await User.findOne({ ...withTenant(req), id: userId });
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    const permissionDoc = await PagePermission.findOne({ user_id: userId });

    if (!permissionDoc) {
      // Users created before roles carried defaults have no document of their
      // own. Show what they actually get — their role's defaults — rather than
      // an empty checklist that contradicts the access they really have.
      const roleDefaults = await roleService.defaultPermissionsFor(req.tenantId, user.role);
      const defaultPermissions = roleDefaults
        ? normalizePermissionsForRead(roleDefaults, { fillMissingFeatures: true })
        : buildDefaultPermissions();
      return res.json({
        user_id: userId,
        allowed_pages: enabledPagesFromPermissions(defaultPermissions),
        permissions: defaultPermissions,
        has_custom_permissions: false,
        from_role_defaults: Boolean(roleDefaults)
      });
    }

    const permissions = permissionDoc.permissions
      ? normalizePermissionsForRead(permissionDoc.permissions, { fillMissingFeatures: true })
      : buildPermissionsFromAllowedPages(permissionDoc.allowed_pages || []);

    res.json({
      user_id: userId,
      allowed_pages: enabledPagesFromPermissions(permissions),
      permissions,
      has_custom_permissions: true,
      updated_by: permissionDoc.updated_by,
      updated_at: permissionDoc.updated_at
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Set/update permissions for a specific user
// @route   PUT /api/rbac/permissions/:userId
// @access  Private (superadmin only)
const updateUserPermissions = async (req, res) => {
  try {
    const { userId } = req.params;
    const { permissions } = req.body;

    if (!permissions || typeof permissions !== 'object' || Array.isArray(permissions)) {
      return res.status(400).json({ message: 'permissions must be an object' });
    }

    const user = await User.findOne({ ...withTenant(req), id: userId });
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    // Admin-based roles always hold every page, so there is nothing to assign.
    if (await isAdminUser(req.tenantId, user.role)) {
      return res.status(403).json({ message: 'Cannot modify admin permissions' });
    }

    const { sanitized, errors } = validateAndNormalizePermissions(permissions);
    if (errors.length > 0) {
      return res.status(400).json({
        message: 'Invalid permissions payload',
        errors
      });
    }

    const allowedPages = enabledPagesFromPermissions(sanitized);

    const permissionDoc = await PagePermission.findOneAndUpdate(
      { user_id: userId },
      {
        user_id: userId,
        allowed_pages: allowedPages,
        permissions: sanitized,
        updated_by: req.user.id,
        updated_at: new Date()
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    res.json({
      message: 'Permissions updated successfully',
      user_id: userId,
      allowed_pages: permissionDoc.allowed_pages,
      permissions: permissionDoc.permissions,
      has_custom_permissions: true,
      updated_by: permissionDoc.updated_by,
      updated_at: permissionDoc.updated_at
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Get permissions for the currently logged-in user
// @route   GET /api/rbac/my-permissions
// @access  Private
const getMyPermissions = async (req, res) => {
  try {
    const result = await resolveUserPermissions(req.user);
    res.json(result);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Create a new user for THIS tenant (officer)
// @route   POST /api/rbac/users
// @access  Private (admin only) — tenant resolved from the authenticated context
// Assignable roles come from the tenant's own Role Master rather than a fixed
// list, so a role a tenant defines is immediately usable here. An unrecognised
// slug falls back to Officer — never to an admin role.
const resolveAssignableRole = async (tenantId, requested) => {
  const allowed = await roleService.assignableSlugs(tenantId);
  return allowed.includes(requested) ? requested : roleService.OFFICER;
};

/**
 * Count of users holding an admin-based role. The last-admin guards below used
 * to compare role === 'admin' literally, which would miss a tenant's own
 * admin-based role and let the final administrator be removed.
 */
const countAdmins = async (req, extra = {}) => {
  const roles = await roleService.listRoles(req.tenantId);
  const adminSlugs = roles.filter((r) => r.base_role === roleService.ADMIN).map((r) => r.slug);
  if (!adminSlugs.includes(roleService.ADMIN)) adminSlugs.push(roleService.ADMIN);
  return User.countDocuments({ ...withTenant(req), role: { $in: adminSlugs }, ...extra });
};

const isAdminUser = async (tenantId, role) => roleService.isAdminRole(tenantId, role);

/**
 * Write the role's default page grant onto the user as their own permissions.
 *
 * Roles carry defaults, but leaving them implicit meant the Module Permissions
 * screen opened blank for a freshly created user — the defaults were applied at
 * login yet invisible (and un-editable) to the admin who assigned the role.
 * Materialising them here makes what the user got the same thing the admin sees
 * and can adjust.
 *
 * Admin-based roles hold every page implicitly, so they get no document at all —
 * storing one would go stale the moment a page is added.
 */
const applyRoleDefaultPermissions = async (req, user) => {
  if (await isAdminUser(req.tenantId, user.role)) {
    await PagePermission.findOneAndDelete({ user_id: user.id });
    return;
  }

  const defaults = await roleService.defaultPermissionsFor(req.tenantId, user.role);
  const permissions = normalizePermissionsForRead(defaults || {}, { fillMissingFeatures: true });

  await PagePermission.findOneAndUpdate(
    { user_id: user.id },
    {
      user_id: user.id,
      tenant_id: req.tenantId,
      allowed_pages: enabledPagesFromPermissions(permissions),
      permissions,
      updated_by: req.user?.id,
      updated_at: new Date()
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
};

/**
 * Read the data-scope fields off a request body.
 *
 * Absent fields mean "unrestricted" rather than "empty": a caller that never
 * sends them (an older client, or a form that doesn't show the section) must
 * not silently strip a user's access down to nothing.
 */
/** Widget ids the catalogue actually defines — an unknown id is dropped. */
const knownWidgets = (value) => uniqueStrings(value).filter((id) => DASHBOARD_WIDGET_IDS.has(id));

const readScopeFromBody = (body = {}) => {
  const allowAllProfiles = body.allow_all_profiles !== false;
  const allowAllKeywords = body.allow_all_keywords !== false;
  const allowAllConstituencies = body.allow_all_constituencies !== false;
  const allowAllCandidates = body.allow_all_candidates !== false;
  const allowAllWidgets = body.allow_all_widgets !== false;
  return {
    allow_all_profiles: allowAllProfiles,
    // Only meaningful when the matching toggle is off; cleared otherwise so a
    // stale list cannot resurface if the toggle is switched back later.
    allowed_profiles: allowAllProfiles ? [] : uniqueStrings(body.allowed_profiles),
    allow_all_keywords: allowAllKeywords,
    allowed_keywords: allowAllKeywords ? [] : uniqueStrings(body.allowed_keywords),
    allow_all_constituencies: allowAllConstituencies,
    allowed_constituencies: allowAllConstituencies ? [] : uniqueStrings(body.allowed_constituencies),
    allow_all_candidates: allowAllCandidates,
    allowed_candidates: allowAllCandidates ? [] : uniqueStrings(body.allowed_candidates),
    allow_all_widgets: allowAllWidgets,
    enabled_widgets: allowAllWidgets ? [] : knownWidgets(body.enabled_widgets)
  };
};

/**
 * Apply a scope change to an existing user, one half at a time.
 *
 * Each scope — profiles, keywords, constituencies — is updated independently: a
 * request that mentions only profiles must leave the other two exactly as they
 * were. Treating an absent field as "allow all" would mean a caller touching one
 * silently wipes the others — which is precisely the kind of quiet permission
 * widening this feature exists to prevent.
 */
/**
 * An administrator runs the tenant, so no assignment applies to them.
 *
 * Written back rather than only ignored at read time: a narrowed officer who is
 * promoted to admin would otherwise keep restrictions that the form no longer
 * shows and nobody can clear, and demoting them later would silently reinstate
 * a scope the admin never set.
 */
const clearScopeIfAdmin = async (tenantId, user) => {
  if (!(await roleService.isAdminRole(tenantId, user.role))) return false;
  const wasNarrowed = user.allow_all_profiles === false
    || user.allow_all_keywords === false
    || user.allow_all_constituencies === false
    || user.allow_all_candidates === false
    || user.allow_all_widgets === false;

  user.allow_all_profiles = true;
  user.allowed_profiles = [];
  user.allow_all_keywords = true;
  user.allowed_keywords = [];
  user.allow_all_constituencies = true;
  user.allowed_constituencies = [];
  user.allow_all_candidates = true;
  user.allowed_candidates = [];
  user.allow_all_widgets = true;
  user.enabled_widgets = [];
  return wasNarrowed;
};

const applyScopeFromBody = (user, body = {}) => {
  const applyHalf = (allowKey, listKey, clean = uniqueStrings) => {
    if (!(allowKey in body) && !(listKey in body)) return;
    const allowAll = body[allowKey] !== false;
    user[allowKey] = allowAll;
    user[listKey] = allowAll ? [] : clean(body[listKey]);
  };

  applyHalf('allow_all_profiles', 'allowed_profiles');
  applyHalf('allow_all_keywords', 'allowed_keywords');
  applyHalf('allow_all_constituencies', 'allowed_constituencies');
  applyHalf('allow_all_candidates', 'allowed_candidates');
  applyHalf('allow_all_widgets', 'enabled_widgets', knownWidgets);
};

const createUser = async (req, res) => {
  try {
    const bcrypt = require('bcryptjs');
    const { full_name, email, password, role } = req.body;

    if (!full_name || !email || !password) {
      return res.status(400).json({ message: 'full_name, email and password are required' });
    }
    if (!req.tenantId) {
      return res.status(400).json({ message: 'Tenant context missing' });
    }

    const finalRole = await resolveAssignableRole(req.tenantId, role);
    const normalizedEmail = String(email).trim().toLowerCase();

    // Email is unique across the platform (login is by email) — block duplicates.
    const escaped = normalizedEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const exists = await User.findOne({ email: { $regex: new RegExp(`^${escaped}$`, 'i') } });
    if (exists) {
      return res.status(400).json({ message: 'A user with this email already exists' });
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    const scope = readScopeFromBody(req.body);
    // Bind the new user to the CALLER'S tenant — never trust a body tenant_id.
    const user = new User({
      email: normalizedEmail,
      password: hashedPassword,
      full_name: String(full_name).trim(),
      role: finalRole,
      tenant_id: req.tenantId,
      is_active: true,
      ...scope
    });
    await clearScopeIfAdmin(req.tenantId, user);
    await user.save();

    // The new user starts with their role's default modules, visible and
    // editable on the Module Permissions screen straight away.
    await applyRoleDefaultPermissions(req, user);

    logHistory(req, { module: 'users', action: 'create', recordId: user.id, recordLabel: user.full_name || user.email, changes: { full_name: user.full_name, email: user.email, role: user.role } });

    res.status(201).json({
      id: user.id,
      email: user.email,
      full_name: user.full_name,
      role: user.role,
      tenant_id: user.tenant_id
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(400).json({ message: 'Email already exists' });
    }
    res.status(500).json({ message: error.message });
  }
};

/* ─── SEAT LOGIN PROVISIONING (tracker T2.8) ──────────────────────────────────
 *
 * The seat comes from the tenant's roster, not from a text box, so the scope is
 * correct by construction. See services/seatProvisioningService for why that
 * matters and for the MLA / MP split.
 */

const getProvisionableSeats = async (req, res) => {
  try {
    const seats = await seatProvisioning.listProvisionableSeats(req);
    const geo = await resolveTenantGeo(req.tenantId);
    res.json({
      seats,
      // The same AC list the MP picker needs. Sent here so the dialog needs one
      // request, and so the names it offers are necessarily the ones the scope
      // validator will accept.
      constituencies: (geo.constituencies || []).map((c) => ({
        id: c.name,
        label: c.name,
        sublabel: c.district,
        group: c.district || 'Unassigned district',
      })),
      geography: {
        level: geo.constituencyLevel || null,
        state_name: geo.stateName,
        total_constituencies: (geo.constituencies || []).length,
      },
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

const provisionSeatLogin = async (req, res) => {
  try {
    const bcrypt = require('bcryptjs');
    const PoliticalEntity = require('../models/PoliticalEntity');
    const { entity_key: entityKey, email, role, allowed_constituencies: pickedACs, full_name: fullNameOverride } = req.body || {};

    if (!req.tenantId) return res.status(400).json({ message: 'Tenant context missing' });
    if (!entityKey) return res.status(400).json({ message: 'entity_key is required' });
    if (!email) return res.status(400).json({ message: 'email is required' });

    // Roster row first: everything else is derived from it.
    const entity = await PoliticalEntity.findOne({
      ...withTenant(req), key: String(entityKey), type: 'person', active: true,
    }).lean();
    if (!entity) {
      return res.status(404).json({ message: 'That roster entry does not exist, is not a person, or is inactive.' });
    }

    const seatKind = seatProvisioning.seatKindOf(entity);
    if (!seatKind) {
      return res.status(400).json({
        message: `${entity.canonical} is not recorded as holding a seat (no MLA/MP role and no constituency), `
          + 'so there is nothing to scope a login to.',
      });
    }

    // One login per seat. Without this an admin who clicks twice gets two
    // accounts for one person and no way to tell which is the live one.
    const already = await User.findOne({ ...withTenant(req), provisioned_from_entity_key: entity.key })
      .select('id email full_name').lean();
    if (already) {
      return res.status(409).json({
        message: `${entity.canonical} already has a provisioned login (${already.email}). `
          + 'Edit that account from Access Management rather than creating a second one.',
        existing_login: { id: already.id, email: already.email, full_name: already.full_name },
      });
    }

    // A seat login defaults to the Constituency role, not the Dashboard-only Officer.
    const finalRole = await resolveAssignableRole(req.tenantId, role || roleService.CONSTITUENCY);
    const roleError = await seatProvisioning.assertNonAdminRole(req.tenantId, finalRole);
    if (roleError) return res.status(400).json({ message: roleError });

    const scoped = await seatProvisioning.resolveSeatScope({
      tenantId: req.tenantId,
      entity,
      seatKind,
      requestedConstituencies: pickedACs,
    });
    if (scoped.error) return res.status(400).json({ message: scoped.error });

    const normalizedEmail = String(email).trim().toLowerCase();
    // Login is by email across the platform, so the uniqueness check is global —
    // matching createUser above rather than inventing a per-tenant rule here.
    const escaped = normalizedEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const exists = await User.findOne({ email: { $regex: new RegExp(`^${escaped}$`, 'i') } });
    if (exists) return res.status(400).json({ message: 'A user with this email already exists' });

    const password = seatProvisioning.generatePassword();
    const hashedPassword = await bcrypt.hash(password, await bcrypt.genSalt(10));

    const user = new User({
      email: normalizedEmail,
      password: hashedPassword,
      // The roster's canonical name, unless the admin supplied a different one —
      // the login holder may be a staffer acting for the seat, not the member.
      full_name: String(fullNameOverride || entity.canonical).trim(),
      role: finalRole,
      tenant_id: req.tenantId,
      is_active: true,
      provisioned_from_entity_key: entity.key,
      ...scoped.scope,
    });
    await user.save();

    // Same default modules any new user of this role gets. Deliberately NOT a
    // special page set for seat logins: a second, parallel notion of "what a
    // constituency user may open" would drift from the role the admin chose.
    await applyRoleDefaultPermissions(req, user);

    // The password is NOT in `changes` — history is readable by every admin.
    logHistory(req, {
      module: 'users',
      action: 'create',
      recordId: user.id,
      recordLabel: user.full_name || user.email,
      changes: {
        email: user.email,
        role: user.role,
        provisioned_from_entity_key: entity.key,
        seat_kind: seatKind,
        allowed_constituencies: scoped.scope.allowed_constituencies,
      },
    });

    res.status(201).json({
      id: user.id,
      email: user.email,
      full_name: user.full_name,
      role: user.role,
      seat_kind: seatKind,
      allowed_constituencies: scoped.scope.allowed_constituencies,
      /**
       * Shown once and never retrievable: it is not stored in plaintext anywhere
       * and does not reach the history log. If the admin loses it the account
       * needs a password reset, which is the correct outcome.
       */
      temporary_password: password,
    });
  } catch (error) {
    if (error.code === 11000) return res.status(400).json({ message: 'Email already exists' });
    res.status(500).json({ message: error.message });
  }
};

// Shared guard for activate/deactivate. Returns an error message when the
// change would lock the tenant out (last active admin) or the caller out of
// their own account, otherwise null.
const validateStatusChange = async (req, user, nextActive) => {
  if (nextActive) return null;

  if (user.id === req.user.id) {
    return 'You cannot deactivate your own account';
  }
  if (await isAdminUser(req.tenantId, user.role)) {
    const activeAdmins = await countAdmins(req, { is_active: true });
    if (activeAdmins <= 1) {
      return 'Cannot deactivate the last active admin in this tenant';
    }
  }
  return null;
};

// @desc    Activate / deactivate a user (an inactive user cannot log in)
// @route   PATCH /api/rbac/users/:userId/status
// @access  Private (tenant admin)
const updateUserStatus = async (req, res) => {
  try {
    const { userId } = req.params;
    const { is_active } = req.body;

    if (typeof is_active !== 'boolean') {
      return res.status(400).json({ message: 'is_active must be a boolean' });
    }

    const user = await User.findOne({ ...withTenant(req), id: userId });
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    const statusError = await validateStatusChange(req, user, is_active);
    if (statusError) {
      return res.status(400).json({ message: statusError });
    }

    user.is_active = is_active;
    await user.save();

    logHistory(req, { module: 'users', action: 'update', recordId: user.id, recordLabel: user.full_name || user.email, changes: { is_active: user.is_active } });

    res.json({
      message: `User ${is_active ? 'activated' : 'deactivated'} successfully`,
      user: {
        id: user.id,
        email: user.email,
        full_name: user.full_name,
        role: user.role,
        is_active: user.is_active
      }
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Update user details (name, email, role, password)
// @route   PUT /api/rbac/users/:userId
// @access  Private (superadmin only)
const updateUser = async (req, res) => {
  try {
    const { userId } = req.params;
    const { full_name, email, role, password, is_active } = req.body;

    const user = await User.findOne({ ...withTenant(req), id: userId });
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    // Prevent downgrading the last admin (basic safeguard). Both sides go through
    // the Role Master so an admin-based custom role counts on either side.
    const wasAdmin = await isAdminUser(req.tenantId, user.role);
    const staysAdmin = role ? await isAdminUser(req.tenantId, role) : wasAdmin;
    if (wasAdmin && !staysAdmin) {
      const adminCount = await countAdmins(req);
      if (adminCount <= 1) {
        return res.status(400).json({ message: 'Cannot change the role of the last admin in this tenant' });
      }
    }

    if (typeof is_active === 'boolean' && is_active !== user.is_active) {
      const statusError = await validateStatusChange(req, user, is_active);
      if (statusError) {
        return res.status(400).json({ message: statusError });
      }
      user.is_active = is_active;
    }

    user.full_name = full_name || user.full_name;
    user.email = email || user.email;
    // Validated against the tenant's Role Master, so a stale or hand-crafted
    // slug cannot be written onto the user.
    const previousRole = user.role;
    if (role) user.role = await resolveAssignableRole(req.tenantId, role);
    const roleChanged = user.role !== previousRole;

    // Each half is rewritten only when the caller actually sent it, so editing a
    // name — or changing just the profile scope — leaves the rest untouched.
    applyScopeFromBody(user, req.body);
    // Runs after the body is applied so a promotion to admin clears whatever the
    // request carried, not just whatever was already stored.
    const clearedScope = await clearScopeIfAdmin(req.tenantId, user);

    // Only update password if provided
    if (password && password.trim() !== '') {
      const bcrypt = require('bcryptjs');
      const salt = await bcrypt.genSalt(10);
      user.password = await bcrypt.hash(password, salt);
    }

    await user.save();

    // A role change re-seeds the user's permissions from the new role's
    // defaults: the grants that came with the old role no longer describe what
    // this user is meant to have. Editing any other field leaves an admin's
    // hand-tuned permissions alone.
    if (roleChanged) await applyRoleDefaultPermissions(req, user);

    logHistory(req, {
      module: 'users',
      action: 'update',
      recordId: user.id,
      recordLabel: user.full_name || user.email,
      changes: {
        full_name: user.full_name,
        email: user.email,
        role: user.role,
        is_active: user.is_active,
        // Worth a trail: a promotion silently widening someone's data access is
        // exactly the sort of change an audit should be able to explain.
        ...(clearedScope ? { data_scope: 'cleared — admins are unrestricted' } : {})
      }
    });

    res.json({
      message: 'User updated successfully',
      user: {
        id: user.id,
        email: user.email,
        full_name: user.full_name,
        role: user.role,
        is_active: user.is_active
      }
    });

  } catch (error) {
    if (error.code === 11000) {
      return res.status(400).json({ message: 'Email already exists' });
    }
    res.status(500).json({ message: error.message });
  }
};

// @desc    Delete a user
// @route   DELETE /api/rbac/users/:userId
// @access  Private (superadmin only)
const deleteUser = async (req, res) => {
  try {
    const { userId } = req.params;

    const user = await User.findOne({ ...withTenant(req), id: userId });
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    if (await isAdminUser(req.tenantId, user.role)) {
      const adminCount = await countAdmins(req);
      if (adminCount <= 1) {
        return res.status(400).json({ message: 'Cannot delete the last admin in this tenant' });
      }
    }

    // Prevent self-deletion
    if (user.id === req.user.id) {
      return res.status(400).json({ message: 'Cannot delete your own account' });
    }

    await User.findOneAndDelete({ ...withTenant(req), id: userId });

    // Cleanup related permissions
    await PagePermission.findOneAndDelete({ user_id: userId });

    logHistory(req, { module: 'users', action: 'delete', recordId: userId, recordLabel: user.full_name || user.email, changes: { full_name: user.full_name, email: user.email, role: user.role } });

    res.json({ message: 'User deleted successfully' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Delete several users at once
// @route   POST /api/rbac/users/bulk-delete
// @access  Private (tenant admin)
// Partial success is the norm here: undeletable rows (yourself, the last admin,
// ids from another tenant) are reported back as `skipped` rather than failing
// the whole batch.
const bulkDeleteUsers = async (req, res) => {
  try {
    const ids = Array.isArray(req.body?.user_ids) ? uniqueStrings(req.body.user_ids) : [];
    if (ids.length === 0) {
      return res.status(400).json({ message: 'user_ids must be a non-empty array' });
    }

    const users = await User.find({ ...withTenant(req), id: { $in: ids } }).lean();
    const found = new Map(users.map((u) => [u.id, u]));
    const adminCount = await countAdmins(req);
    // Resolved once per batch rather than per user, so a tenant's own
    // admin-based role is counted without a lookup inside the loop.
    const adminSlugs = new Set(
      (await roleService.listRoles(req.tenantId))
        .filter((r) => r.base_role === roleService.ADMIN)
        .map((r) => r.slug)
        .concat(roleService.ADMIN)
    );
    const adminsRequested = users.filter((u) => adminSlugs.has(u.role)).length;

    const deleted = [];
    const skipped = [];

    for (const id of ids) {
      const user = found.get(id);
      if (!user) {
        skipped.push({ id, reason: 'User not found' });
        continue;
      }
      if (user.id === req.user.id) {
        skipped.push({ id, name: user.full_name, reason: 'Cannot delete your own account' });
        continue;
      }
      // Every admin in the batch must leave at least one admin behind.
      if (adminSlugs.has(user.role) && adminCount - adminsRequested < 1) {
        skipped.push({ id, name: user.full_name, reason: 'Cannot delete the last admin in this tenant' });
        continue;
      }

      await User.findOneAndDelete({ ...withTenant(req), id });
      await PagePermission.findOneAndDelete({ user_id: id });
      deleted.push(id);

      logHistory(req, { module: 'users', action: 'delete', recordId: id, recordLabel: user.full_name || user.email, changes: { full_name: user.full_name, email: user.email, role: user.role, bulk: true } });
    }

    res.json({
      message: `${deleted.length} user(s) deleted`,
      deleted_count: deleted.length,
      deleted,
      skipped
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};


module.exports = {
  getAllPages,
  getAllUsers,
  getUserPermissions,
  updateUserPermissions,
  getMyPermissions,
  createUser,
  updateUser,
  updateUserStatus,
  deleteUser,
  bulkDeleteUsers,
  getLoginHistory,
  getScopeOptions,
  getProvisionableSeats,
  provisionSeatLogin,
  ALL_PAGES,
  PAGE_FEATURES
};
