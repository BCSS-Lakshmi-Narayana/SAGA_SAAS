const PagePermission = require('../models/PagePermission');
const User = require('../models/User');
const Tenant = require('../models/Tenant');
const AuditLog = require('../models/AuditLog');
const { withTenant } = require('../utils/tenantFilter');
const { logHistory } = require('../services/historyLogService');
const { ALL_PAGES, PAGE_FEATURES } = require('../config/rbacConfig');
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
      .select('id email full_name role is_active')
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
      const defaultPermissions = buildDefaultPermissions();
      return res.json({
        user_id: userId,
        allowed_pages: enabledPagesFromPermissions(defaultPermissions),
        permissions: defaultPermissions,
        has_custom_permissions: false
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

    if (user.role === 'admin') {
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
// Only two tenant-assignable roles: 'admin' and 'level-1' (shown as "Officer" in
// the UI). Legacy 'level-2' users keep working but the role is no longer offered.
const ALLOWED_CREATE_ROLES = ['admin', 'level-1'];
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

    const finalRole = ALLOWED_CREATE_ROLES.includes(role) ? role : 'level-1';
    const normalizedEmail = String(email).trim().toLowerCase();

    // Email is unique across the platform (login is by email) — block duplicates.
    const escaped = normalizedEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const exists = await User.findOne({ email: { $regex: new RegExp(`^${escaped}$`, 'i') } });
    if (exists) {
      return res.status(400).json({ message: 'A user with this email already exists' });
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    // Bind the new user to the CALLER'S tenant — never trust a body tenant_id.
    const user = await User.create({
      email: normalizedEmail,
      password: hashedPassword,
      full_name: String(full_name).trim(),
      role: finalRole,
      tenant_id: req.tenantId,
      is_active: true
    });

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

// Shared guard for activate/deactivate. Returns an error message when the
// change would lock the tenant out (last active admin) or the caller out of
// their own account, otherwise null.
const validateStatusChange = async (req, user, nextActive) => {
  if (nextActive) return null;

  if (user.id === req.user.id) {
    return 'You cannot deactivate your own account';
  }
  if (user.role === 'admin') {
    const activeAdmins = await User.countDocuments({ ...withTenant(req), role: 'admin', is_active: true });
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

    // Prevent downgrading the last admin (basic safeguard)
    if (user.role === 'admin' && role !== 'admin') {
      const adminCount = await User.countDocuments({ ...withTenant(req), role: 'admin' });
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
    user.role = role || user.role;

    // Only update password if provided
    if (password && password.trim() !== '') {
      const bcrypt = require('bcryptjs');
      const salt = await bcrypt.genSalt(10);
      user.password = await bcrypt.hash(password, salt);
    }

    await user.save();

    logHistory(req, { module: 'users', action: 'update', recordId: user.id, recordLabel: user.full_name || user.email, changes: { full_name: user.full_name, email: user.email, role: user.role, is_active: user.is_active } });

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

    if (user.role === 'admin') {
      const adminCount = await User.countDocuments({ ...withTenant(req), role: 'admin' });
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
    const adminCount = await User.countDocuments({ ...withTenant(req), role: 'admin' });
    const adminsRequested = users.filter((u) => u.role === 'admin').length;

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
      if (user.role === 'admin' && adminCount - adminsRequested < 1) {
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
  ALL_PAGES,
  PAGE_FEATURES
};
