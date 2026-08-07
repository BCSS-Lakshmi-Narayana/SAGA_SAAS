const Role = require('../models/Role');
const User = require('../models/User');
const { withTenant } = require('../utils/tenantFilter');
const { logHistory } = require('../services/historyLogService');
const roleService = require('../services/roleService');
const { normalizePermissionsForRead, buildAdminPermissions } = require('../services/rbacService');

// Admin's grant is computed, never stored — surface it so the UI can show the
// checklist as fully ticked and read-only.
const withResolvedPermissions = (role) => ({
  ...role,
  permissions: role.base_role === roleService.ADMIN ? buildAdminPermissions() : (role.permissions || {}),
  user_count: role.user_count
});

// @desc    List roles (seeds the built-ins on first call)
// @route   GET /api/roles
// @access  Private (tenant admin)
const getRoles = async (req, res) => {
  try {
    const roles = await roleService.listRoles(req.tenantId);

    // How many users hold each role — the UI needs it to explain why a role
    // cannot be deleted.
    const counts = await User.aggregate([
      { $match: { tenant_id: req.tenantId } },
      { $group: { _id: '$role', count: { $sum: 1 } } }
    ]);
    const countBySlug = Object.fromEntries(counts.map((row) => [row._id, row.count]));

    res.status(200).json(roles.map((role) => withResolvedPermissions({
      ...role,
      user_count: countBySlug[role.slug] || 0
    })));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Create a role
// @route   POST /api/roles
// @access  Private (tenant admin)
const createRole = async (req, res) => {
  try {
    const { name, description, permissions } = req.body;

    if (!name || !String(name).trim()) {
      return res.status(400).json({ message: 'Role name is required' });
    }

    const slug = roleService.slugify(name);
    if (!slug) {
      return res.status(400).json({ message: 'Role name must contain at least one letter or number' });
    }

    // Seed first so a name colliding with a built-in is caught here rather than
    // by the index on the very first call for a tenant.
    await roleService.listRoles(req.tenantId);

    const existing = await Role.findOne({ ...withTenant(req), slug });
    if (existing) {
      return res.status(400).json({ message: `A role named "${existing.name}" already exists` });
    }

    // A role a tenant creates is always a staff role: Admin already exists as a
    // built-in, so there is nothing to choose between and the form asks nothing.
    // base_role stays on the record because the backend's route guards name the
    // built-in roles literally (authorize('admin', 'level-1', …)) and need a
    // built-in to match a custom slug against — it is an internal detail now,
    // not a user-facing option, and the request body cannot set it.
    const role = await Role.create({
      ...withTenant(req),
      name: String(name).trim(),
      slug,
      description: description || '',
      base_role: roleService.OFFICER,
      permissions: normalizePermissionsForRead(permissions || {}),
      is_system: false,
      is_active: true,
      created_by: req.user?.email || req.user?.id
    });

    logHistory(req, {
      module: 'roles',
      action: 'create',
      recordId: role.id,
      recordLabel: role.name,
      changes: { name: role.name, slug: role.slug, modules: Object.keys(role.permissions || {}).join(', ') || 'none' }
    });

    res.status(201).json(withResolvedPermissions(role.toObject()));
  } catch (error) {
    if (error.code === 11000) {
      return res.status(400).json({ message: 'A role with this name already exists' });
    }
    res.status(500).json({ message: error.message });
  }
};

// @desc    Update a role
// @route   PUT /api/roles/:id
// @access  Private (tenant admin)
const updateRole = async (req, res) => {
  try {
    const { name, description, permissions, is_active } = req.body;

    const role = await Role.findOne({ ...withTenant(req), id: req.params.id });
    if (!role) {
      return res.status(404).json({ message: 'Role not found' });
    }

    // The slug is what User.role stores, so it never changes — renaming a role
    // relabels its users instead of orphaning them.
    if (name && String(name).trim()) role.name = String(name).trim();
    if (description !== undefined) role.description = description;

    // base_role is not editable from anywhere: the built-ins' values are what the
    // route guards and last-admin checks rely on, and a tenant-created role is
    // always a staff role.
    if (!role.is_system && typeof is_active === 'boolean') {
      role.is_active = is_active;
    }

    if (permissions !== undefined && role.base_role !== roleService.ADMIN) {
      role.permissions = normalizePermissionsForRead(permissions || {});
      role.markModified('permissions');
    }

    role.updated_at = new Date();
    await role.save();

    logHistory(req, {
      module: 'roles',
      action: 'update',
      recordId: role.id,
      recordLabel: role.name,
      changes: { name: role.name, modules: Object.keys(role.permissions || {}).join(', ') || 'none', is_active: role.is_active }
    });

    res.status(200).json(withResolvedPermissions(role.toObject()));
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Delete a role
// @route   DELETE /api/roles/:id
// @access  Private (tenant admin)
const deleteRole = async (req, res) => {
  try {
    const role = await Role.findOne({ ...withTenant(req), id: req.params.id });
    if (!role) {
      return res.status(404).json({ message: 'Role not found' });
    }
    if (role.is_system) {
      return res.status(400).json({ message: `"${role.name}" is a built-in role and cannot be deleted` });
    }

    // Deleting a role out from under its users would leave them holding a slug
    // that resolves to nothing, so require them to be reassigned first.
    const inUse = await User.countDocuments({ ...withTenant(req), role: role.slug });
    if (inUse > 0) {
      return res.status(400).json({
        message: `${inUse} user${inUse === 1 ? ' is' : 's are'} still assigned this role. Move them to another role first.`
      });
    }

    await Role.deleteOne({ ...withTenant(req), id: req.params.id });

    logHistory(req, {
      module: 'roles',
      action: 'delete',
      recordId: role.id,
      recordLabel: role.name,
      changes: { name: role.name, slug: role.slug }
    });

    res.status(200).json({ message: 'Role deleted successfully' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

module.exports = { getRoles, createRole, updateRole, deleteRole };
