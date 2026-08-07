import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { Navigate } from 'react-router-dom';
import {
    ShieldCheck, Users, Crown, Plus, X, UserPlus, Edit2, Trash2,
    Search, SlidersHorizontal, UserCheck, UserX, Power, History, Check, FileSpreadsheet
} from 'lucide-react';
import { toast } from 'sonner';
import api from '../lib/api';
import { useRbac } from '../contexts/RbacContext';
import ModulePermissions from './ModulePermissions';
import LoginHistory from './LoginHistory';
import TablePagination from '../components/TablePagination';
import { useRegisterRefresh } from '../components/PageRefresh';
import { exportRowsToExcel } from '../lib/excelExport';

// role value -> display label. 'level-1' stays the stored role value (route-level
// authorize() checks elsewhere still key off it) — only the label shown to admins
// changed to "Officer". Legacy 'level-2' users also display as "Officer".
const ROLE_LABELS = { admin: 'Admin', 'level-1': 'Officer', 'level-2': 'Officer' };
const roleLabel = (role) => ROLE_LABELS[role] || role;

const getInitials = (name) => {
    if (!name) return '?';
    return name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2);
};

// is_active is only absent on legacy docs created before the flag existed —
// treat those as active.
const isUserActive = (u) => u?.is_active !== false;

// last_login comes from the audit trail, so users created before their first
// sign-in (or before login auditing) simply have none.
const formatLastLogin = (value) => {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    return date.toLocaleString(undefined, {
        day: '2-digit', month: 'short', year: 'numeric',
        hour: '2-digit', minute: '2-digit'
    });
};

const StatCard = ({ icon: Icon, label, value, tone }) => {
    const tones = {
        indigo: 'bg-indigo-50 text-indigo-600',
        emerald: 'bg-emerald-50 text-emerald-600',
        rose: 'bg-rose-50 text-rose-600'
    };
    return (
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-4 flex items-center gap-4">
            <div className={`w-11 h-11 rounded-lg flex items-center justify-center flex-shrink-0 ${tones[tone]}`}>
                <Icon size={20} />
            </div>
            <div className="min-w-0">
                <p className="text-2xl font-bold text-gray-900 leading-tight">{value}</p>
                <p className="text-xs font-medium text-gray-500 uppercase tracking-wide">{label}</p>
            </div>
        </div>
    );
};

const AccessManagement = () => {
    const { user } = useAuth();
    const { hasFeatureAccess } = useRbac();
    const isAdmin = user?.role === 'admin';
    const canAssignPermissions = isAdmin || hasFeatureAccess('/settings', 'assign_permissions');
    const canAddUser = isAdmin || hasFeatureAccess('/settings', 'add_user');
    const canEditUser = isAdmin || hasFeatureAccess('/settings', 'edit_user');
    const canDeleteUser = isAdmin || hasFeatureAccess('/settings', 'delete_user');

    // State
    const [users, setUsers] = useState([]);
    const [loadingUsers, setLoadingUsers] = useState(true);
    const [search, setSearch] = useState('');
    const [statusFilter, setStatusFilter] = useState('all');
    const [roleFilter, setRoleFilter] = useState('all');
    const [togglingId, setTogglingId] = useState(null);

    // Selection + pagination
    const [selectedIds, setSelectedIds] = useState([]);
    const [bulkDeleting, setBulkDeleting] = useState(false);
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(10);

    // When set, the Module Permissions / Login History screen replaces this list.
    // Kept as local state (not a route push) so it also works inside the
    // Settings > Access Management tab, where navigating away would drop the
    // user out of Settings.
    const [view, setView] = useState({ type: 'list', userId: null });

    // Create User Modal State
    const [showCreateModal, setShowCreateModal] = useState(false);
    const [newUserForm, setNewUserForm] = useState({
        full_name: '',
        email: '',
        password: '',
        role: 'level-1'
    });
    const [creatingUser, setCreatingUser] = useState(false);

    // Edit User Modal State
    const [editingUser, setEditingUser] = useState(null);
    const [editUserForm, setEditUserForm] = useState({
        full_name: '',
        email: '',
        password: '',
        role: 'level-1'
    });
    const [updatingUser, setUpdatingUser] = useState(false);
    const [deletingId, setDeletingId] = useState(null);

    const fetchUsers = useCallback(async () => {
        const usersRes = await api.get('/rbac/users');
        setUsers(usersRes.data);
        return usersRes.data;
    }, []);

    useEffect(() => {
        const load = async () => {
            try {
                setLoadingUsers(true);
                await fetchUsers();
            } catch (error) {
                toast.error('Failed to load users');
                console.error(error);
            } finally {
                setLoadingUsers(false);
            }
        };
        load();
    }, [fetchUsers]);

    // Registered here rather than by the Settings page that hosts this as a tab:
    // Radix unmounts inactive TabsContent, so this entry exists only while
    // Access Management is genuinely on screen — and the same registration
    // serves the standalone /access-management route. Called above every early
    // return so the hook order never changes.
    // loadingUsers is deliberately left alone: a header refresh swaps the rows
    // in place instead of replacing the table with the mount spinner.
    useRegisterRefresh(async () => {
        try {
            await fetchUsers();
        } catch (error) {
            // fetchUsers rejects on failure and the provider only logs, so the
            // operator-facing toast has to be raised here.
            toast.error('Failed to load users');
            console.error(error);
        }
    }, [fetchUsers]);

    const stats = useMemo(() => {
        const active = users.filter(isUserActive).length;
        return { total: users.length, active, inactive: users.length - active };
    }, [users]);

    const filteredUsers = useMemo(() => {
        const term = search.trim().toLowerCase();
        return users.filter(u => {
            if (statusFilter === 'active' && !isUserActive(u)) return false;
            if (statusFilter === 'inactive' && isUserActive(u)) return false;
            if (roleFilter === 'admin' && u.role !== 'admin') return false;
            if (roleFilter === 'officer' && u.role === 'admin') return false;
            if (!term) return true;
            return (
                (u.full_name || '').toLowerCase().includes(term) ||
                (u.email || '').toLowerCase().includes(term)
            );
        });
    }, [users, search, statusFilter, roleFilter]);

    // Filters changing can shrink the list below the current page.
    useEffect(() => { setPage(1); }, [search, statusFilter, roleFilter, pageSize]);

    const pageUsers = useMemo(
        () => filteredUsers.slice((page - 1) * pageSize, page * pageSize),
        [filteredUsers, page, pageSize]
    );

    // Admins and your own account are never bulk-deletable — the backend
    // enforces the same rules and reports them back as `skipped`.
    const isSelectable = useCallback(
        (u) => canDeleteUser && u.role !== 'admin' && u.id !== user?.id,
        [canDeleteUser, user]
    );

    const selectablePageUsers = useMemo(
        () => pageUsers.filter(isSelectable),
        [pageUsers, isSelectable]
    );

    const allPageSelected = selectablePageUsers.length > 0 &&
        selectablePageUsers.every(u => selectedIds.includes(u.id));

    const toggleSelect = (id) => {
        setSelectedIds(prev => (
            prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
        ));
    };

    const toggleSelectPage = () => {
        const pageIds = selectablePageUsers.map(u => u.id);
        setSelectedIds(prev => (
            allPageSelected
                ? prev.filter(id => !pageIds.includes(id))
                : [...new Set([...prev, ...pageIds])]
        ));
    };

    const handleCreateUser = async (e) => {
        e.preventDefault();
        try {
            setCreatingUser(true);
            // Tenant-scoped officer creation — the backend binds the new user to the
            // authenticated admin's tenant (no tenant_id needed in the body).
            await api.post('/rbac/users', newUserForm);

            toast.success(`User ${newUserForm.full_name} created successfully!`);
            await fetchUsers();

            setShowCreateModal(false);
            setNewUserForm({
                full_name: '',
                email: '',
                password: '',
                role: 'level-1'
            });
        } catch (error) {
            const msg = error.response?.data?.message || 'Failed to create user. Email may already exist.';
            toast.error(msg);
        } finally {
            setCreatingUser(false);
        }
    };

    const handleEditUserClick = (target) => {
        setEditUserForm({
            full_name: target.full_name,
            email: target.email,
            password: '', // Blank password means don't change it
            role: target.role
        });
        setEditingUser(target);
    };

    const handleUpdateUser = async (e) => {
        e.preventDefault();
        if (!editingUser) return;

        try {
            setUpdatingUser(true);
            const payload = { ...editUserForm };
            // If password is empty, remove it from the payload
            if (!payload.password) {
                delete payload.password;
            }

            await api.put(`/rbac/users/${editingUser.id}`, payload);
            toast.success('User updated successfully!');

            await fetchUsers();
            setEditingUser(null);
        } catch (error) {
            const msg = error.response?.data?.message || 'Failed to update user.';
            toast.error(msg);
        } finally {
            setUpdatingUser(false);
        }
    };

    const handleToggleStatus = async (target) => {
        const nextActive = !isUserActive(target);
        if (!nextActive && !window.confirm(`Deactivate ${target.full_name}? They will not be able to log in.`)) {
            return;
        }

        try {
            setTogglingId(target.id);
            await api.patch(`/rbac/users/${target.id}/status`, { is_active: nextActive });
            setUsers(prev => prev.map(u => (u.id === target.id ? { ...u, is_active: nextActive } : u)));
            toast.success(`${target.full_name} ${nextActive ? 'activated' : 'deactivated'}.`);
        } catch (error) {
            const msg = error.response?.data?.message || 'Failed to update user status.';
            toast.error(msg);
        } finally {
            setTogglingId(null);
        }
    };

    const handleDeleteUser = async (target) => {
        // Prevent self-deletion
        if (target.id === user?.id) {
            toast.error("You cannot delete your own account.");
            return;
        }

        if (!window.confirm(`Are you sure you want to delete ${target.full_name}? This action cannot be undone.`)) {
            return;
        }

        try {
            setDeletingId(target.id);
            await api.delete(`/rbac/users/${target.id}`);
            toast.success('User deleted successfully.');
            setSelectedIds(prev => prev.filter(id => id !== target.id));
            await fetchUsers();
        } catch (error) {
            const msg = error.response?.data?.message || 'Failed to delete user.';
            toast.error(msg);
        } finally {
            setDeletingId(null);
        }
    };

    // Exports everything the current search/filters match — not just the page
    // on screen — so the sheet matches what the header count says.
    const handleExportExcel = () => {
        if (filteredUsers.length === 0) {
            toast.error('No users to export.');
            return;
        }

        try {
            exportRowsToExcel({
                rows: filteredUsers.map(u => ({
                    'Full Name': u.full_name || '',
                    'Email': u.email || '',
                    'Role': roleLabel(u.role),
                    'Status': isUserActive(u) ? 'Active' : 'Inactive',
                    'Last Login': formatLastLogin(u.last_login) || 'Never'
                })),
                sheetName: 'Users',
                fileName: 'access_management_users'
            });
            toast.success(`Exported ${filteredUsers.length} user(s) to Excel.`);
        } catch (error) {
            console.error('Excel Export Error:', error);
            toast.error('Could not generate the Excel file.');
        }
    };

    const handleBulkDelete = async () => {
        if (selectedIds.length === 0) return;
        if (!window.confirm(`Delete ${selectedIds.length} selected user(s)? This action cannot be undone.`)) {
            return;
        }

        try {
            setBulkDeleting(true);
            const res = await api.post('/rbac/users/bulk-delete', { user_ids: selectedIds });
            const { deleted_count = 0, skipped = [] } = res.data || {};

            if (deleted_count > 0) {
                toast.success(`${deleted_count} user(s) deleted.`);
            }
            if (skipped.length > 0) {
                toast.warning(`${skipped.length} skipped — ${skipped[0].reason}`);
            }

            setSelectedIds([]);
            await fetchUsers();
        } catch (error) {
            const msg = error.response?.data?.message || 'Failed to delete users.';
            toast.error(msg);
        } finally {
            setBulkDeleting(false);
        }
    };

    // Admins always have access; officers need the Access Management tab granted.
    if (!isAdmin && !hasFeatureAccess('/settings', 'access_management_tab_access')) {
        return <Navigate to="/dashboard" replace />;
    }

    // Permissions and history live on their own screens — the list is replaced entirely.
    if (view.type === 'permissions') {
        return (
            <ModulePermissions
                userId={view.userId}
                onBack={() => setView({ type: 'list', userId: null })}
            />
        );
    }
    if (view.type === 'history') {
        return (
            <LoginHistory
                userId={view.userId}
                onBack={() => setView({ type: 'list', userId: null })}
            />
        );
    }

    return (
        <div className="p-6 max-w-7xl mx-auto">
            {/* Header */}
            <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                    <div className="p-2 bg-indigo-50 rounded-lg">
                        <ShieldCheck className="text-indigo-600" size={24} />
                    </div>
                    <div>
                        <h1 className="text-2xl font-bold text-gray-900">Access Management</h1>
                        <p className="text-sm text-gray-500">Manage users and their page and feature-level permissions</p>
                    </div>
                </div>
                <div className="flex items-center gap-2">
                    <button
                        onClick={handleExportExcel}
                        disabled={filteredUsers.length === 0}
                        className="flex items-center gap-2 px-4 py-2.5 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        <FileSpreadsheet size={16} />
                        Export Excel
                    </button>
                    <button
                        onClick={() => setView({ type: 'history', userId: null })}
                        className="flex items-center gap-2 px-4 py-2.5 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors text-sm font-medium"
                    >
                        <History size={16} />
                        Login History
                    </button>
                    {canAddUser && (
                        <button
                            onClick={() => setShowCreateModal(true)}
                            className="flex items-center gap-2 px-4 py-2.5 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors text-sm font-medium shadow-sm"
                        >
                            <Plus size={16} />
                            Add User
                        </button>
                    )}
                </div>
            </div>

            {/* Stats Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
                <StatCard icon={Users} label="Total Users" value={stats.total} tone="indigo" />
                <StatCard icon={UserCheck} label="Active" value={stats.active} tone="emerald" />
                <StatCard icon={UserX} label="Inactive" value={stats.inactive} tone="rose" />
            </div>

            {/* Users Card */}
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm">
                {/* Toolbar */}
                <div className="p-4 border-b border-gray-200 flex flex-wrap items-center justify-between gap-3">
                    <h2 className="font-semibold text-gray-700 flex items-center gap-2">
                        <Users size={18} className="text-gray-400" />
                        Users
                        <span className="text-sm font-normal text-gray-400">({filteredUsers.length})</span>
                    </h2>
                    <div className="flex flex-wrap items-center gap-2">
                        <div className="relative">
                            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                            <input
                                type="text"
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                                placeholder="Search name or email..."
                                className="w-60 pl-9 pr-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                            />
                        </div>
                        <select
                            value={roleFilter}
                            onChange={(e) => setRoleFilter(e.target.value)}
                            className="px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 cursor-pointer"
                        >
                            <option value="all">All Roles</option>
                            <option value="admin">Admin</option>
                            <option value="officer">Officer</option>
                        </select>
                        <select
                            value={statusFilter}
                            onChange={(e) => setStatusFilter(e.target.value)}
                            className="px-3 py-2 bg-gray-50 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 cursor-pointer"
                        >
                            <option value="all">All Status</option>
                            <option value="active">Active</option>
                            <option value="inactive">Inactive</option>
                        </select>
                    </div>
                </div>

                {/* Bulk Action Bar */}
                {selectedIds.length > 0 && (
                    <div className="px-4 py-3 bg-indigo-50/60 border-b border-indigo-100 flex flex-wrap items-center justify-between gap-3">
                        <p className="text-sm font-medium text-indigo-900">
                            {selectedIds.length} user{selectedIds.length > 1 ? 's' : ''} selected
                        </p>
                        <div className="flex items-center gap-2">
                            <button
                                onClick={() => setSelectedIds([])}
                                className="px-3 py-1.5 text-sm text-gray-600 hover:bg-white border border-gray-300 rounded-md transition-colors"
                            >
                                Clear Selection
                            </button>
                            <button
                                onClick={handleBulkDelete}
                                disabled={bulkDeleting}
                                className="flex items-center gap-1.5 px-3 py-1.5 bg-red-600 text-white rounded-md text-sm font-medium hover:bg-red-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                <Trash2 size={14} />
                                {bulkDeleting ? 'Deleting...' : 'Delete Selected'}
                            </button>
                        </div>
                    </div>
                )}

                {/* Table */}
                {loadingUsers ? (
                    <div className="flex items-center justify-center py-20">
                        <div className="animate-spin rounded-full h-8 w-8 border-2 border-indigo-500 border-t-transparent"></div>
                    </div>
                ) : filteredUsers.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-16 px-8 text-center">
                        <div className="w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mb-4">
                            <Users size={28} className="text-gray-400" />
                        </div>
                        <h3 className="text-gray-700 font-medium mb-1">No Users Found</h3>
                        <p className="text-sm text-gray-500 max-w-xs">
                            {users.length === 0
                                ? 'Create your first user to start assigning permissions.'
                                : 'No users match the current search or filters.'}
                        </p>
                    </div>
                ) : (
                    <>
                        <div className="overflow-x-auto">
                            <table className="w-full min-w-[860px]">
                                <thead>
                                    <tr className="bg-gray-50/70 border-b border-gray-200">
                                        {canDeleteUser && (
                                            <th className="w-10 px-4 py-3">
                                                <button
                                                    onClick={toggleSelectPage}
                                                    disabled={selectablePageUsers.length === 0}
                                                    title="Select all on this page"
                                                    className={`w-4 h-4 rounded border flex items-center justify-center transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${allPageSelected
                                                        ? 'bg-indigo-600 border-indigo-600 text-white'
                                                        : 'bg-white border-gray-300 hover:border-indigo-400'
                                                        }`}
                                                >
                                                    {allPageSelected && <Check size={11} />}
                                                </button>
                                            </th>
                                        )}
                                        <th className="text-left px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">User</th>
                                        <th className="text-left px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Role</th>
                                        <th className="text-left px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Status</th>
                                        <th className="text-left px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Last Login</th>
                                        <th className="text-right px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Actions</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-100">
                                    {pageUsers.map(u => {
                                        const active = isUserActive(u);
                                        const isSelf = u.id === user?.id;
                                        const canEditThis = canEditUser && !(!isAdmin && isSelf);
                                        const canDeleteThis = canDeleteUser && u.role !== 'admin' && !isSelf;
                                        const canToggleThis = canEditUser && !isSelf;
                                        const selected = selectedIds.includes(u.id);
                                        const lastLogin = formatLastLogin(u.last_login);

                                        return (
                                            <tr
                                                key={u.id}
                                                className={`transition-colors ${selected ? 'bg-indigo-50/40' : 'hover:bg-gray-50/60'}`}
                                            >
                                                {canDeleteUser && (
                                                    <td className="px-4 py-3">
                                                        <button
                                                            onClick={() => toggleSelect(u.id)}
                                                            disabled={!isSelectable(u)}
                                                            title={isSelectable(u) ? 'Select user' : 'This user cannot be bulk deleted'}
                                                            className={`w-4 h-4 rounded border flex items-center justify-center transition-colors disabled:opacity-30 disabled:cursor-not-allowed ${selected
                                                                ? 'bg-indigo-600 border-indigo-600 text-white'
                                                                : 'bg-white border-gray-300 hover:border-indigo-400'
                                                                }`}
                                                        >
                                                            {selected && <Check size={11} />}
                                                        </button>
                                                    </td>
                                                )}
                                                <td className="px-4 py-3">
                                                    <div className="flex items-center gap-3">
                                                        <div className="w-9 h-9 rounded-full bg-indigo-100 text-indigo-600 flex items-center justify-center text-xs font-semibold flex-shrink-0">
                                                            {getInitials(u.full_name)}
                                                        </div>
                                                        <div className="min-w-0">
                                                            <p className="text-sm font-medium text-gray-900 truncate">
                                                                {u.full_name}
                                                                {isSelf && <span className="ml-2 text-xs font-normal text-gray-400">(You)</span>}
                                                            </p>
                                                            <p className="text-xs text-gray-500 truncate">{u.email}</p>
                                                        </div>
                                                    </div>
                                                </td>
                                                <td className="px-4 py-3">
                                                    <span className={`inline-flex items-center px-2 py-1 text-xs font-medium rounded-md border ${u.role === 'admin'
                                                        ? 'bg-purple-100 text-purple-700 border-purple-200'
                                                        : 'bg-gray-100 text-gray-700 border-gray-200'
                                                        }`}>
                                                        {u.role === 'admin' && <Crown size={12} className="mr-1" />}
                                                        {roleLabel(u.role)}
                                                    </span>
                                                </td>
                                                <td className="px-4 py-3">
                                                    <span className={`inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium rounded-md border ${active
                                                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                                        : 'bg-rose-50 text-rose-700 border-rose-200'
                                                        }`}>
                                                        <span className={`w-1.5 h-1.5 rounded-full ${active ? 'bg-emerald-500' : 'bg-rose-500'}`}></span>
                                                        {active ? 'Active' : 'Inactive'}
                                                    </span>
                                                </td>
                                                <td className="px-4 py-3">
                                                    {lastLogin ? (
                                                        <span className="text-sm text-gray-600">{lastLogin}</span>
                                                    ) : (
                                                        <span className="text-sm text-gray-400">Never</span>
                                                    )}
                                                </td>
                                                <td className="px-4 py-3">
                                                    <div className="flex items-center justify-end gap-1.5">
                                                        {canAssignPermissions && u.role !== 'admin' && (
                                                            <button
                                                                onClick={() => setView({ type: 'permissions', userId: u.id })}
                                                                title="Module permissions"
                                                                className="flex items-center gap-1.5 px-2.5 py-1.5 border border-gray-300 text-gray-700 rounded-md text-xs font-medium hover:bg-gray-50 transition-colors"
                                                            >
                                                                <SlidersHorizontal size={14} />
                                                                Permissions
                                                            </button>
                                                        )}
                                                        <button
                                                            onClick={() => setView({ type: 'history', userId: u.id })}
                                                            title="Login history"
                                                            className="p-1.5 border border-gray-300 text-gray-600 rounded-md hover:bg-gray-50 transition-colors"
                                                        >
                                                            <History size={14} />
                                                        </button>
                                                        {canToggleThis && (
                                                            <button
                                                                onClick={() => handleToggleStatus(u)}
                                                                disabled={togglingId === u.id}
                                                                title={active ? 'Deactivate user' : 'Activate user'}
                                                                className={`p-1.5 border rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${active
                                                                    ? 'border-gray-300 text-gray-600 hover:bg-gray-50'
                                                                    : 'border-emerald-200 text-emerald-600 hover:bg-emerald-50'
                                                                    }`}
                                                            >
                                                                <Power size={14} />
                                                            </button>
                                                        )}
                                                        {canEditThis && (
                                                            <button
                                                                onClick={() => handleEditUserClick(u)}
                                                                title="Edit user"
                                                                className="p-1.5 border border-gray-300 text-gray-600 rounded-md hover:bg-gray-50 transition-colors"
                                                            >
                                                                <Edit2 size={14} />
                                                            </button>
                                                        )}
                                                        {canDeleteThis && (
                                                            <button
                                                                onClick={() => handleDeleteUser(u)}
                                                                disabled={deletingId === u.id}
                                                                title="Delete user"
                                                                className="p-1.5 border border-red-200 text-red-600 rounded-md hover:bg-red-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                                            >
                                                                <Trash2 size={14} />
                                                            </button>
                                                        )}
                                                    </div>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>

                        <TablePagination
                            page={page}
                            pageSize={pageSize}
                            totalItems={filteredUsers.length}
                            onPageChange={setPage}
                            onPageSizeChange={setPageSize}
                            label="users"
                        />
                    </>
                )}
            </div>

            {/* Create User Modal */}
            {showCreateModal && (
                <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
                    <div className="bg-white rounded-xl max-w-md w-full shadow-xl animate-in fade-in zoom-in duration-200">
                        <div className="p-6">
                            <div className="flex items-center justify-between mb-6">
                                <div className="flex items-center gap-3">
                                    <div className="p-2 bg-indigo-50 rounded-lg">
                                        <UserPlus size={20} className="text-indigo-600" />
                                    </div>
                                    <h2 className="text-lg font-semibold text-gray-900">Create New User</h2>
                                </div>
                                <button
                                    onClick={() => setShowCreateModal(false)}
                                    className="p-2 hover:bg-gray-100 rounded-lg transition-colors"
                                >
                                    <X size={18} className="text-gray-500" />
                                </button>
                            </div>

                            <form onSubmit={handleCreateUser} className="space-y-4">
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Full Name</label>
                                    <input
                                        type="text"
                                        required
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                                        placeholder="e.g. Inspector John Doe"
                                        value={newUserForm.full_name}
                                        onChange={(e) => setNewUserForm({ ...newUserForm, full_name: e.target.value })}
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Email Address</label>
                                    <input
                                        type="email"
                                        required
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                                        placeholder="user@example.com"
                                        value={newUserForm.email}
                                        onChange={(e) => setNewUserForm({ ...newUserForm, email: e.target.value })}
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Password</label>
                                    <input
                                        type="password"
                                        required
                                        minLength={6}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                                        placeholder="Minimum 6 characters"
                                        value={newUserForm.password}
                                        onChange={(e) => setNewUserForm({ ...newUserForm, password: e.target.value })}
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Role</label>
                                    <select
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                                        value={newUserForm.role}
                                        onChange={(e) => setNewUserForm({ ...newUserForm, role: e.target.value })}
                                    >
                                        <option value="admin">Admin</option>
                                        <option value="level-1">Officer</option>
                                    </select>
                                </div>
                                <div className="flex gap-3 pt-4">
                                    <button
                                        type="button"
                                        onClick={() => setShowCreateModal(false)}
                                        className="flex-1 px-4 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors"
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="submit"
                                        disabled={creatingUser}
                                        className="flex-1 px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700 transition-colors disabled:bg-indigo-400 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                                    >
                                        {creatingUser ? (
                                            <>
                                                <div className="animate-spin rounded-full h-4 w-4 border-2 border-white border-t-transparent"></div>
                                                Creating...
                                            </>
                                        ) : 'Create User'}
                                    </button>
                                </div>
                            </form>
                        </div>
                    </div>
                </div>
            )}

            {/* Edit User Modal */}
            {editingUser && (
                <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
                    <div className="bg-white rounded-xl max-w-md w-full shadow-xl animate-in fade-in zoom-in duration-200">
                        <div className="p-6">
                            <div className="flex items-center justify-between mb-6">
                                <div className="flex items-center gap-3">
                                    <div className="p-2 bg-indigo-50 rounded-lg">
                                        <Edit2 size={20} className="text-indigo-600" />
                                    </div>
                                    <h2 className="text-lg font-semibold text-gray-900">Edit User</h2>
                                </div>
                                <button
                                    onClick={() => setEditingUser(null)}
                                    className="p-2 hover:bg-gray-100 rounded-lg transition-colors"
                                >
                                    <X size={18} className="text-gray-500" />
                                </button>
                            </div>

                            <form onSubmit={handleUpdateUser} className="space-y-4">
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Full Name</label>
                                    <input
                                        type="text"
                                        required
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                                        value={editUserForm.full_name}
                                        onChange={(e) => setEditUserForm({ ...editUserForm, full_name: e.target.value })}
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Email Address</label>
                                    <input
                                        type="email"
                                        required
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                                        value={editUserForm.email}
                                        onChange={(e) => setEditUserForm({ ...editUserForm, email: e.target.value })}
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">New Password (Optional)</label>
                                    <input
                                        type="password"
                                        minLength={6}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                                        placeholder="Leave blank to keep current password"
                                        value={editUserForm.password}
                                        onChange={(e) => setEditUserForm({ ...editUserForm, password: e.target.value })}
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Role</label>
                                    <select
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                                        value={editUserForm.role}
                                        onChange={(e) => setEditUserForm({ ...editUserForm, role: e.target.value })}
                                    >
                                        <option value="admin">Admin</option>
                                        <option value="level-1">Officer</option>
                                        {editUserForm.role === 'level-2' && <option value="level-2">Officer (legacy)</option>}
                                    </select>
                                </div>
                                <div className="flex gap-3 pt-4">
                                    <button
                                        type="button"
                                        onClick={() => setEditingUser(null)}
                                        className="flex-1 px-4 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors"
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="submit"
                                        disabled={updatingUser}
                                        className="flex-1 px-4 py-2 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700 transition-colors disabled:bg-indigo-400 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                                    >
                                        {updatingUser ? (
                                            <>
                                                <div className="animate-spin rounded-full h-4 w-4 border-2 border-white border-t-transparent"></div>
                                                Saving...
                                            </>
                                        ) : 'Save Changes'}
                                    </button>
                                </div>
                            </form>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default AccessManagement;
