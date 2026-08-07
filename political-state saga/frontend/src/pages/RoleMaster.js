import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { ShieldCheck, Plus, X, Edit2, Trash2, ArrowLeft, Crown, Users, Lock, Check, Search } from 'lucide-react';
import { toast } from 'sonner';
import api from '../lib/api';
import { registerRoles } from '../lib/roles';

// Same clustering ModulePermissions uses, so a role's default grant reads the
// same way as a user's own grant.
const groupFeatures = (features = []) => {
    const order = [];
    const byGroup = {};
    features.forEach((feat) => {
        const key = feat.group || '';
        if (!byGroup[key]) { byGroup[key] = []; order.push(key); }
        byGroup[key].push(feat);
    });
    return order.map((group) => ({ group: group || null, features: byGroup[group] }));
};

const emptyForm = { name: '', description: '', permissions: {} };

/**
 * Role Master — where a tenant defines its own roles.
 *
 * A role carries a name and a DEFAULT set of module permissions. A user created
 * with that role inherits the defaults; assigning permissions to that user
 * individually (Module Permissions) still overrides them.
 *
 * `base_role` decides which built-in role the backend's route guards treat this
 * one as, which is what lets a brand new role call the existing APIs.
 */
const RoleMaster = ({ onBack, canManage = true }) => {
    const [roles, setRoles] = useState([]);
    const [pages, setPages] = useState([]);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [deletingId, setDeletingId] = useState(null);

    const [showModal, setShowModal] = useState(false);
    const [editingRole, setEditingRole] = useState(null);
    const [form, setForm] = useState(emptyForm);
    const [search, setSearch] = useState('');

    const load = useCallback(async () => {
        try {
            setLoading(true);
            const [rolesRes, pagesRes] = await Promise.all([api.get('/roles'), api.get('/rbac/pages')]);
            setRoles(rolesRes.data || []);
            registerRoles(rolesRes.data || []);
            setPages(pagesRes.data || []);
        } catch (error) {
            toast.error(error?.response?.data?.message || 'Failed to load roles');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { load(); }, [load]);

    // Access Management is granted by role, not assigned as a page, so it is not
    // offered here — same rule the per-user editor applies.
    const assignablePages = useMemo(
        () => pages.filter((p) => p.path !== '/access-management'),
        [pages]
    );

    const visiblePages = useMemo(() => {
        const term = search.trim().toLowerCase();
        if (!term) return assignablePages;
        return assignablePages.filter((p) =>
            p.name.toLowerCase().includes(term) || p.path.toLowerCase().includes(term)
        );
    }, [assignablePages, search]);

    const openCreate = () => {
        setEditingRole(null);
        setForm(emptyForm);
        setSearch('');
        setShowModal(true);
    };

    const openEdit = (role) => {
        setEditingRole(role);
        setForm({
            name: role.name || '',
            description: role.description || '',
            permissions: role.permissions || {},
        });
        setSearch('');
        setShowModal(true);
    };

    const togglePage = (pagePath) => {
        setForm((prev) => {
            const current = prev.permissions[pagePath] || { enabled: false, features: [] };
            const enabled = !current.enabled;
            const pageData = pages.find((p) => p.path === pagePath);
            const allFeatures = pageData?.features?.map((f) => f.id) || [];
            return {
                ...prev,
                permissions: {
                    ...prev.permissions,
                    [pagePath]: { ...current, enabled, features: enabled ? allFeatures : [] },
                },
            };
        });
    };

    const toggleFeature = (pagePath, featureId) => {
        setForm((prev) => {
            const current = prev.permissions[pagePath] || { enabled: true, features: [] };
            const has = current.features.includes(featureId);
            return {
                ...prev,
                permissions: {
                    ...prev.permissions,
                    [pagePath]: {
                        ...current,
                        enabled: true,
                        features: has ? current.features.filter((f) => f !== featureId) : [...current.features, featureId],
                    },
                },
            };
        });
    };

    const handleSave = async () => {
        if (!form.name.trim()) {
            toast.error('Role name is required');
            return;
        }
        try {
            setSaving(true);
            if (editingRole) {
                await api.put(`/roles/${editingRole.id}`, form);
                toast.success(`"${form.name}" updated`);
            } else {
                await api.post('/roles', form);
                toast.success(`"${form.name}" created`);
            }
            setShowModal(false);
            await load();
        } catch (error) {
            toast.error(error?.response?.data?.message || 'Failed to save role');
        } finally {
            setSaving(false);
        }
    };

    const handleDelete = async (role) => {
        if (!window.confirm(`Delete the role "${role.name}"? This cannot be undone.`)) return;
        try {
            setDeletingId(role.id);
            await api.delete(`/roles/${role.id}`);
            toast.success(`"${role.name}" deleted`);
            await load();
        } catch (error) {
            toast.error(error?.response?.data?.message || 'Failed to delete role');
        } finally {
            setDeletingId(null);
        }
    };

    const enabledCount = (role) => Object.values(role.permissions || {}).filter((p) => p?.enabled).length;

    return (
        <div className="space-y-5">
            <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-3">
                    {onBack && (
                        <button
                            onClick={onBack}
                            className="p-2 rounded-lg border border-gray-200 text-gray-500 hover:bg-gray-50"
                            title="Back to users"
                        >
                            <ArrowLeft size={16} />
                        </button>
                    )}
                    <div className="w-10 h-10 rounded-lg bg-indigo-50 flex items-center justify-center">
                        <ShieldCheck size={20} className="text-indigo-600" />
                    </div>
                    <div>
                        <h2 className="text-lg font-bold text-gray-900">Role Master</h2>
                        <p className="text-xs text-gray-500">
                            Define the roles this tenant uses and the modules each one gets by default.
                        </p>
                    </div>
                </div>
                {canManage && (
                    <button
                        onClick={openCreate}
                        className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700"
                    >
                        <Plus size={16} /> New Role
                    </button>
                )}
            </div>

            <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
                {loading ? (
                    <div className="py-16 text-center text-sm text-gray-500">Loading roles…</div>
                ) : roles.length === 0 ? (
                    <div className="py-16 text-center text-sm text-gray-500">No roles defined yet.</div>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full min-w-[720px]">
                            <thead className="bg-gray-50 border-b border-gray-200">
                                <tr className="text-left text-[11px] uppercase tracking-wide text-gray-500">
                                    <th className="px-4 py-3 font-semibold">Role</th>
                                    <th className="px-4 py-3 font-semibold">Default modules</th>
                                    <th className="px-4 py-3 font-semibold">Users</th>
                                    <th className="px-4 py-3 font-semibold text-right">Actions</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-100">
                                {roles.map((role) => (
                                    <tr key={role.id} className="hover:bg-gray-50/60">
                                        <td className="px-4 py-3">
                                            <div className="flex items-center gap-2">
                                                <span className="font-semibold text-gray-900 text-sm">{role.name}</span>
                                                {role.is_system && (
                                                    <span
                                                        className="inline-flex items-center gap-1 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded border border-gray-200 text-gray-500"
                                                        title="Built in — cannot be deleted"
                                                    >
                                                        <Lock size={10} /> Built-in
                                                    </span>
                                                )}
                                                {role.is_active === false && (
                                                    <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-gray-100 text-gray-500">
                                                        Inactive
                                                    </span>
                                                )}
                                            </div>
                                            {role.description && (
                                                <p className="text-xs text-gray-500 mt-0.5">{role.description}</p>
                                            )}
                                        </td>
                                        <td className="px-4 py-3 text-xs text-gray-600">
                                            {role.base_role === 'admin' ? (
                                                <span className="inline-flex items-center gap-1 font-semibold text-amber-700">
                                                    <Crown size={12} /> All modules
                                                </span>
                                            ) : (
                                                `${enabledCount(role)} module${enabledCount(role) === 1 ? '' : 's'}`
                                            )}
                                        </td>
                                        <td className="px-4 py-3">
                                            <span className="inline-flex items-center gap-1 text-xs text-gray-600">
                                                <Users size={12} /> {role.user_count ?? 0}
                                            </span>
                                        </td>
                                        <td className="px-4 py-3">
                                            <div className="flex items-center justify-end gap-1">
                                                {canManage && (
                                                    <button
                                                        onClick={() => openEdit(role)}
                                                        className="p-1.5 rounded-md text-gray-400 hover:text-indigo-600 hover:bg-indigo-50"
                                                        title="Edit role"
                                                    >
                                                        <Edit2 size={14} />
                                                    </button>
                                                )}
                                                {canManage && !role.is_system && (
                                                    <button
                                                        onClick={() => handleDelete(role)}
                                                        disabled={deletingId === role.id}
                                                        className="p-1.5 rounded-md text-gray-400 hover:text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                                                        title="Delete role"
                                                    >
                                                        <Trash2 size={14} />
                                                    </button>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            {showModal && (
                <div className="fixed inset-0 z-50 bg-black/40 flex items-start justify-center p-4 overflow-y-auto">
                    <div className="bg-white rounded-xl shadow-xl w-full max-w-3xl my-8">
                        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200">
                            <h3 className="font-bold text-gray-900">
                                {editingRole ? `Edit "${editingRole.name}"` : 'New Role'}
                            </h3>
                            <button onClick={() => setShowModal(false)} className="p-1 text-gray-400 hover:text-gray-600">
                                <X size={18} />
                            </button>
                        </div>

                        <div className="px-5 py-4 space-y-4">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-xs font-semibold text-gray-600 mb-1">Role name</label>
                                    <input
                                        value={form.name}
                                        onChange={(e) => setForm({ ...form, name: e.target.value })}
                                        placeholder="e.g. Field Supervisor"
                                        className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm"
                                    />
                                    {editingRole && (
                                        <p className="text-[11px] text-gray-400 mt-1">
                                            Renaming relabels everyone holding this role — their access is unchanged.
                                        </p>
                                    )}
                                </div>
                                <div>
                                    <label className="block text-xs font-semibold text-gray-600 mb-1">Description</label>
                                    <input
                                        value={form.description}
                                        onChange={(e) => setForm({ ...form, description: e.target.value })}
                                        placeholder="What this role is for"
                                        className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm"
                                    />
                                </div>
                            </div>

                            {editingRole?.base_role === 'admin' ? (
                                <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
                                    The built-in Admin role always has every module. There is nothing to pick.
                                </div>
                            ) : (
                                <div className="border border-gray-200 rounded-lg">
                                    <div className="flex items-center justify-between gap-3 px-3 py-2 border-b border-gray-100">
                                        <span className="text-xs font-semibold text-gray-600">
                                            Default modules for this role
                                        </span>
                                        <div className="relative">
                                            <Search size={13} className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400" />
                                            <input
                                                value={search}
                                                onChange={(e) => setSearch(e.target.value)}
                                                placeholder="Find a module"
                                                className="pl-7 pr-2 py-1 text-xs border border-gray-200 rounded-md w-44"
                                            />
                                        </div>
                                    </div>
                                    <div className="max-h-[320px] overflow-y-auto divide-y divide-gray-100">
                                        {visiblePages.map((page) => {
                                            const perm = form.permissions[page.path] || { enabled: false, features: [] };
                                            return (
                                                <div key={page.path} className="px-3 py-2">
                                                    <label className="flex items-center gap-2 cursor-pointer">
                                                        <input
                                                            type="checkbox"
                                                            checked={!!perm.enabled}
                                                            onChange={() => togglePage(page.path)}
                                                            className="rounded border-gray-300"
                                                        />
                                                        <span className="text-sm font-medium text-gray-800">{page.name}</span>
                                                        <span className="text-[11px] text-gray-400">{page.path}</span>
                                                    </label>
                                                    {perm.enabled && page.features?.length > 0 && (
                                                        <div className="mt-2 ml-6 space-y-2">
                                                            {groupFeatures(page.features).map(({ group, features }) => (
                                                                <div key={group || 'ungrouped'}>
                                                                    {group && (
                                                                        <p className="text-[10px] font-bold uppercase tracking-wide text-gray-400 mb-1">
                                                                            {group}
                                                                        </p>
                                                                    )}
                                                                    <div className="flex flex-wrap gap-1.5">
                                                                        {features.map((feat) => {
                                                                            const on = perm.features?.includes(feat.id);
                                                                            return (
                                                                                <button
                                                                                    key={feat.id}
                                                                                    type="button"
                                                                                    onClick={() => toggleFeature(page.path, feat.id)}
                                                                                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] border ${on
                                                                                        ? 'bg-indigo-50 border-indigo-200 text-indigo-700 font-semibold'
                                                                                        : 'bg-white border-gray-200 text-gray-500'}`}
                                                                                >
                                                                                    {on && <Check size={10} />} {feat.label}
                                                                                </button>
                                                                            );
                                                                        })}
                                                                    </div>
                                                                </div>
                                                            ))}
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}

                            <p className="text-[11px] text-gray-400">
                                These are defaults. A user who has been given their own module permissions keeps them.
                            </p>
                        </div>

                        <div className="flex items-center justify-end gap-2 px-5 py-4 border-t border-gray-200">
                            <button
                                onClick={() => setShowModal(false)}
                                className="px-3 py-2 rounded-lg text-sm text-gray-600 hover:bg-gray-50"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={handleSave}
                                disabled={saving}
                                className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-60"
                            >
                                {saving ? 'Saving…' : editingRole ? 'Save changes' : 'Create role'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default RoleMaster;
