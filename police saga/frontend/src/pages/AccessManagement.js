import React, { useState, useEffect, useCallback } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { ShieldCheck, Check, Users, Crown, Plus, X, Save, UserPlus, ChevronDown, Edit2, Trash2, ArrowLeft, Calendar, Hash } from 'lucide-react';
import { toast } from 'sonner';
import api from '../lib/api';
import { useTenant } from '../context/TenantContext';
import DistrictMultiSelect from '../components/DistrictMultiSelect';
import { useRbac } from '../contexts/RbacContext';
import { useScopedLocation } from '../hooks/useScopedLocation';

// role value -> display label. 'level-1' stays as the underlying role value
// (route-level authorize() checks elsewhere still key off it) — only the label
// shown to admins changed to "Officer".
const ROLE_LABELS = { admin: 'Admin', 'level-1': 'Officer' };
const roleLabel = (role) => ROLE_LABELS[role] || role;

// Monitoring volume limits. Kept in sync with backend utils/monitoringLimits.js
// DEFAULT_LIMITS. The form PRE-FILLS these defaults so the admin always sees the
// concrete number in effect (rather than a blank box); they can override any
// field. Clearing a field back to blank still falls back to the default on save.
const LIMIT_DEFAULTS = { platform: 100, events: 10, keywords: 50 };
const LIMIT_PLATFORMS = [
    { key: 'x', label: 'X (Twitter)', badge: 'X', badgeCls: 'bg-gray-900 text-white' },
    { key: 'instagram', label: 'Instagram', badge: 'IG', badgeCls: 'bg-gradient-to-tr from-amber-500 via-pink-500 to-purple-600 text-white text-[9px]' },
    { key: 'facebook', label: 'Facebook', badge: 'f', badgeCls: 'bg-blue-600 text-white' },
    { key: 'youtube', label: 'YouTube', badge: '▶', badgeCls: 'bg-red-600 text-white text-[9px]' },
];

// A fresh monitoring_limits form object PRE-FILLED with the system defaults, so
// new officers show 100/100/100/100 profiles, 10 events, 50 keywords by default.
const emptyLimits = () => ({
    per_platform: {
        x: String(LIMIT_DEFAULTS.platform),
        instagram: String(LIMIT_DEFAULTS.platform),
        facebook: String(LIMIT_DEFAULTS.platform),
        youtube: String(LIMIT_DEFAULTS.platform),
    },
    max_active_events: String(LIMIT_DEFAULTS.events),
    max_keywords_per_event: String(LIMIT_DEFAULTS.keywords),
});

// Convert a stored monitoring_limits doc (or null) into the form shape. A field
// the admin never set (null/undefined) shows its system default; an explicitly
// stored value (including 0) is preserved exactly.
const limitsToForm = (ml) => {
    if (!ml || typeof ml !== 'object') return emptyLimits();
    const pp = ml.per_platform || {};
    const s = (v, def) => (v === null || v === undefined ? String(def) : String(v));
    return {
        per_platform: {
            x: s(pp.x, LIMIT_DEFAULTS.platform),
            instagram: s(pp.instagram, LIMIT_DEFAULTS.platform),
            facebook: s(pp.facebook, LIMIT_DEFAULTS.platform),
            youtube: s(pp.youtube, LIMIT_DEFAULTS.platform),
        },
        max_active_events: s(ml.max_active_events, LIMIT_DEFAULTS.events),
        max_keywords_per_event: s(ml.max_keywords_per_event, LIMIT_DEFAULTS.keywords),
    };
};

// The "Monitoring Volume Configuration" fields, reused by the Create and Edit
// officer modals. Only rendered for District Officers (role 'level-1'). `form`
// is the parent modal's form object; `setForm` its setter.
const MonitoringLimitsFields = ({ form, setForm }) => {
    const ml = form.monitoring_limits || emptyLimits();
    const setPlatform = (key, value) => {
        const clean = value.replace(/[^0-9]/g, '');
        setForm((prev) => ({
            ...prev,
            monitoring_limits: {
                ...(prev.monitoring_limits || emptyLimits()),
                per_platform: { ...((prev.monitoring_limits || emptyLimits()).per_platform), [key]: clean },
            },
        }));
    };
    const setField = (field, value) => {
        const clean = value.replace(/[^0-9]/g, '');
        setForm((prev) => ({
            ...prev,
            monitoring_limits: { ...(prev.monitoring_limits || emptyLimits()), [field]: clean },
        }));
    };
    const numInput = 'w-full px-4 py-2.5 rounded-xl border border-gray-200 bg-white shadow-sm text-sm text-gray-900 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-400 transition';
    const badge = (cls, content) => (
        <span className={`w-6 h-6 shrink-0 rounded-lg flex items-center justify-center text-[11px] font-bold leading-none ${cls}`}>{content}</span>
    );
    const sectionLabel = 'text-[11px] font-semibold uppercase tracking-wider text-gray-400';

    return (
        <div className="mt-6 pt-6 border-t border-gray-200">
            <h4 className="text-base font-semibold text-gray-900">Monitoring Volume Configuration</h4>
            <p className="text-xs text-gray-500 mt-1 mb-5">
                Caps how much this officer can actively monitor (rations the shared API quota). Officers may add unlimited profiles and events, but only the numbers below can be <span className="font-medium text-gray-700">active</span> at once. Defaults are pre-filled — adjust as needed.
            </p>

            {/* ── Profile limits ── */}
            <p className={`${sectionLabel} mb-3`}>Profile Limits <span className="normal-case font-normal text-gray-400">— active profiles per platform</span></p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-5 gap-y-4">
                {LIMIT_PLATFORMS.map((p) => (
                    <div key={p.key}>
                        <div className="flex items-center gap-2 mb-1.5">
                            {badge(p.badgeCls, p.badge)}
                            <span className="text-sm font-medium text-gray-700">{p.label}</span>
                        </div>
                        <input
                            type="number" min="0" inputMode="numeric"
                            value={ml.per_platform?.[p.key] ?? ''}
                            onChange={(e) => setPlatform(p.key, e.target.value)}
                            placeholder={`Default ${LIMIT_DEFAULTS.platform}`}
                            className={numInput}
                        />
                    </div>
                ))}
            </div>

            {/* ── Event limits ── */}
            <p className={`${sectionLabel} mt-6 mb-3`}>Event Limits <span className="normal-case font-normal text-gray-400">— manual events only</span></p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-5 gap-y-4">
                <div>
                    <div className="flex items-center gap-2 mb-1.5">
                        {badge('bg-violet-100 text-violet-600', <Calendar className="w-3.5 h-3.5" />)}
                        <span className="text-sm font-medium text-gray-700">Active manual events</span>
                    </div>
                    <input
                        type="number" min="0" inputMode="numeric"
                        value={ml.max_active_events ?? ''}
                        onChange={(e) => setField('max_active_events', e.target.value)}
                        placeholder={`Default ${LIMIT_DEFAULTS.events}`}
                        className={numInput}
                    />
                </div>
                <div>
                    <div className="flex items-center gap-2 mb-1.5">
                        {badge('bg-emerald-100 text-emerald-600', <Hash className="w-3.5 h-3.5" />)}
                        <span className="text-sm font-medium text-gray-700">Keywords per event</span>
                    </div>
                    <input
                        type="number" min="0" inputMode="numeric"
                        value={ml.max_keywords_per_event ?? ''}
                        onChange={(e) => setField('max_keywords_per_event', e.target.value)}
                        placeholder={`Default ${LIMIT_DEFAULTS.keywords}`}
                        className={numInput}
                    />
                </div>
            </div>
        </div>
    );
};

// Clusters a page's features by their optional `group` (e.g. Settings' features
// carry group: 'Configuration' | 'Profiles' | ... to mirror Settings.js's own
// tabs). Ungrouped features come first as a single unlabeled bucket.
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

// Read-only summary of an officer's EFFECTIVE monitoring limits, shown in the
// selected-officer panel so the admin sees the defined caps at a glance without
// opening the edit modal. Unset fields fall back to the system default and are
// shown greyed; custom (admin-set) values are highlighted.
const MonitoringLimitsSummary = ({ user }) => {
    const ml = (user && user.monitoring_limits) || {};
    const pp = ml.per_platform || {};
    const eff = (stored, def) => {
        const v = (stored === null || stored === undefined || stored === '') ? null : Number(stored);
        // Treat an unset field OR one explicitly equal to the system default as
        // "default" (shown grey); only a value that differs is a custom cap.
        if (v === null || v === def) return { value: def, isDefault: true };
        return { value: v, isDefault: false };
    };
    const rows = [
        ...LIMIT_PLATFORMS.map((p) => ({ label: p.label, ...eff(pp[p.key], LIMIT_DEFAULTS.platform) })),
        { label: 'Active events', ...eff(ml.max_active_events, LIMIT_DEFAULTS.events) },
        { label: 'Keywords / event', ...eff(ml.max_keywords_per_event, LIMIT_DEFAULTS.keywords) },
    ];
    return (
        <div className="mt-3 pt-3 border-t border-gray-200/60 dark:border-slate-700/60">
            <p className="text-[11px] font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide mb-1.5">Monitoring Limits</p>
            <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                {rows.map((r) => (
                    <div key={r.label} className="flex justify-between gap-2">
                        <span className="text-gray-500 dark:text-gray-400 truncate">{r.label}</span>
                        <span className={r.isDefault ? 'text-gray-400 dark:text-gray-500' : 'font-semibold text-indigo-600 dark:text-indigo-400'}>{r.value}</span>
                    </div>
                ))}
            </div>
            <p className="text-[10px] text-gray-400 dark:text-gray-500 mt-1.5">
                Grey = default · <span className="text-indigo-600 dark:text-indigo-400 font-medium">colour</span> = custom
            </p>
        </div>
    );
};

const AccessManagement = () => {
    const { user } = useAuth();
    const { hasFeatureAccess } = useRbac();
    const { districts: tenantDistricts, state: tenantState } = useTenant();
    const { districtOptions: ownScopedDistricts } = useScopedLocation();
    const location = useLocation();
    const navigate = useNavigate();

    // Non-admins who reach this page via a granted `access_management_tab_access`
    // permission must only be able to assign users to their OWN district(s), not
    // every district in the tenant — true admins keep the full tenant list.
    const isAdmin = user?.role === 'admin';
    const assignableDistricts = isAdmin ? tenantDistricts : ownScopedDistricts;

    // State
    const [users, setUsers] = useState([]);
    const [pages, setPages] = useState([]);
    const [selectedUserId, setSelectedUserId] = useState('');
    const [selectedUser, setSelectedUser] = useState(null);
    const [permissions, setPermissions] = useState({});
    const [hasCustomPermissions, setHasCustomPermissions] = useState(false);
    const [loadingUsers, setLoadingUsers] = useState(true);
    const [loadingPerms, setLoadingPerms] = useState(false);
    const [saving, setSaving] = useState(false);
    const [isDirty, setIsDirty] = useState(false);

    // Create User Modal State
    const [showCreateModal, setShowCreateModal] = useState(false);
    const [newUserForm, setNewUserForm] = useState({
        full_name: '',
        email: '',
        password: '',
        role: 'level-1',
        districts: [],
        monitoring_limits: emptyLimits()
    });
    const [creatingUser, setCreatingUser] = useState(false);

    // Edit User Modal State
    const [showEditModal, setShowEditModal] = useState(false);
    const [editUserForm, setEditUserForm] = useState({
        full_name: '',
        email: '',
        password: '',
        role: 'level-1',
        districts: [],
        monitoring_limits: emptyLimits()
    });
    const [updatingUser, setUpdatingUser] = useState(false);
    const [deletingUser, setDeletingUser] = useState(false);

    // Fetch users and pages on mount
    useEffect(() => {
        const fetchInitialData = async () => {
            try {
                setLoadingUsers(true);
                const [usersRes, pagesRes] = await Promise.all([
                    api.get('/rbac/users'),
                    api.get('/rbac/pages')
                ]);
                setUsers(usersRes.data);
                setPages(pagesRes.data);
            } catch (error) {
                toast.error('Failed to load data');
                console.error(error);
            } finally {
                setLoadingUsers(false);
            }
        };

        fetchInitialData();
    }, []);

    // Fetch permissions when a user is selected
    const fetchUserPermissions = useCallback(async (userId) => {
        if (!userId) return;
        if (!hasFeatureAccess('/settings', 'assign_permissions')) return;
        try {
            setLoadingPerms(true);
            const res = await api.get(`/rbac/permissions/${userId}`);
            setPermissions(res.data.permissions || {});
            setHasCustomPermissions(res.data.has_custom_permissions || false);
            setIsDirty(false);
        } catch (error) {
            toast.error('Failed to load permissions');
            console.error(error);
        } finally {
            setLoadingPerms(false);
        }
    }, [hasFeatureAccess]);

    const handleUserChange = (e) => {
        const userId = e.target.value;
        setSelectedUserId(userId);
        const foundUser = users.find(u => u.id === userId);
        setSelectedUser(foundUser || null);
        if (userId) {
            fetchUserPermissions(userId);
        } else {
            setPermissions({});
            setSelectedUser(null);
            setIsDirty(false);
        }
    };

    const togglePage = (pagePath) => {
        setPermissions(prev => {
            const current = prev[pagePath] || { enabled: false, features: [] };
            const enabled = !current.enabled;
            const pageData = pages.find(p => p.path === pagePath);
            const allFeatures = pageData?.features?.map(f => f.id) || [];

            setIsDirty(true);
            return {
                ...prev,
                [pagePath]: {
                    ...current,
                    enabled,
                    features: enabled ? allFeatures : []
                }
            };
        });
    };

    const toggleFeature = (pagePath, featureId) => {
        setPermissions(prev => {
            const current = prev[pagePath] || { enabled: true, features: [] };
            const isCurrentlySelected = current.features.includes(featureId);

            const newFeatures = isCurrentlySelected
                ? current.features.filter(f => f !== featureId)
                : [...current.features, featureId];

            setIsDirty(true);
            return {
                ...prev,
                [pagePath]: {
                    ...current,
                    features: newFeatures
                }
            };
        });
    };

    const selectAll = () => {
        const availablePages = pages.filter(p => p.path !== '/access-management');
        const newPerms = {};
        availablePages.forEach(p => {
            newPerms[p.path] = {
                enabled: true,
                features: p.features ? p.features.map(f => f.id) : []
            };
        });
        setPermissions(newPerms);
        setIsDirty(true);
    };

    const deselectAll = () => {
        setPermissions({});
        setIsDirty(true);
    };

    const handleSave = async () => {
        if (!selectedUserId) return;

        const validationErrors = [];
        pages.forEach((page) => {
            const hasSubFeatures = Array.isArray(page.features) && page.features.length > 0;
            const pagePerm = permissions[page.path];
            if (!hasSubFeatures || !pagePerm?.enabled) return;
            if (!Array.isArray(pagePerm.features) || pagePerm.features.length === 0) {
                validationErrors.push(`${page.name} requires at least one feature`);
            }
        });

        if (validationErrors.length > 0) {
            toast.error(validationErrors[0]);
            return;
        }

        try {
            setSaving(true);
            await api.put(`/rbac/permissions/${selectedUserId}`, {
                permissions: permissions
            });
            setHasCustomPermissions(true);
            setIsDirty(false);
            toast.success(`Permissions updated for ${selectedUser?.full_name || 'user'}`);
        } catch (error) {
            const msg = error.response?.data?.message || 'Failed to save permissions';
            toast.error(msg);
        } finally {
            setSaving(false);
        }
    };

    const handleCreateUser = async (e) => {
        e.preventDefault();
        if (newUserForm.role !== 'admin' && newUserForm.districts.length === 0) {
            toast.error('Select at least one district for this role.');
            return;
        }
        try {
            setCreatingUser(true);
            const payload = { ...newUserForm, state: tenantState };
            await api.post('/rbac/users', payload);

            toast.success(`User ${newUserForm.full_name} created successfully!`);

            const usersRes = await api.get('/rbac/users');
            setUsers(usersRes.data);

            setShowCreateModal(false);
            setNewUserForm({
                full_name: '',
                email: '',
                password: '',
                role: 'level-1',
                districts: [],
                monitoring_limits: emptyLimits()
            });
        } catch (error) {
            const msg = error.response?.data?.message || 'Failed to create user. Email may already exist.';
            toast.error(msg);
        } finally {
            setCreatingUser(false);
        }
    };

    const handleEditUserClick = () => {
        if (!selectedUser) return;
        setEditUserForm({
            full_name: selectedUser.full_name,
            email: selectedUser.email,
            password: '', // Blank password means don't change it
            role: selectedUser.role,
            districts: selectedUser.districts || [],
            monitoring_limits: limitsToForm(selectedUser.monitoring_limits)
        });
        setShowEditModal(true);
    };

    const handleUpdateUser = async (e) => {
        e.preventDefault();
        if (!selectedUser) return;
        if (editUserForm.role !== 'admin' && editUserForm.districts.length === 0) {
            toast.error('Select at least one district for this role.');
            return;
        }

        try {
            setUpdatingUser(true);
            const payload = { ...editUserForm, state: tenantState };
            // If password is empty, remove it from the payload
            if (!payload.password) {
                delete payload.password;
            }

            const updRes = await api.put(`/rbac/users/${selectedUser.id}`, payload);
            toast.success(`User updated successfully!`);
            // Surface auto-pause reconciliation so it's never silent.
            const rec = updRes.data?.reconciled;
            const paused = (rec?.paused_profiles || 0) + (rec?.paused_events || 0);
            if (paused > 0) {
                toast.info(`Paused ${rec.paused_profiles || 0} profile(s) and ${rec.paused_events || 0} event(s) to fit the new limits.`);
            }

            // Refresh user list
            const usersRes = await api.get('/rbac/users');
            setUsers(usersRes.data);

            // Update selected user state
            const updatedUser = usersRes.data.find(u => u.id === selectedUser.id);
            setSelectedUser(updatedUser);

            setShowEditModal(false);
        } catch (error) {
            const msg = error.response?.data?.message || 'Failed to update user.';
            toast.error(msg);
        } finally {
            setUpdatingUser(false);
        }
    };

    const handleDeleteUser = async () => {
        if (!selectedUser) return;

        // Prevent self-deletion
        if (selectedUser.id === user?.id) {
            toast.error("You cannot delete your own account.");
            return;
        }

        if (window.confirm(`Are you sure you want to delete ${selectedUser.full_name}? This action cannot be undone.`)) {
            try {
                setDeletingUser(true);
                await api.delete(`/rbac/users/${selectedUser.id}`);
                toast.success('User deleted successfully.');

                // Refresh user list and deselect
                const usersRes = await api.get('/rbac/users');
                setUsers(usersRes.data);
                setSelectedUserId('');
                setSelectedUser(null);
                setPermissions({});
                setIsDirty(false);
            } catch (error) {
                const msg = error.response?.data?.message || 'Failed to delete user.';
                toast.error(msg);
            } finally {
                setDeletingUser(false);
            }
        }
    };

    // Mobile: toggle between user list and permissions
    const [mobileView, setMobileView] = useState('users');

    const getInitials = (name) => {
        if (!name) return '?';
        return name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2);
    };

    const getRoleColor = (role) => {
        switch (role) {
            case 'admin': return 'bg-purple-100 text-purple-700 border-purple-200 dark:bg-purple-950 dark:text-purple-300 dark:border-purple-800';
            default: return 'bg-gray-100 text-gray-700 border-gray-200 dark:bg-slate-800 dark:text-gray-300 dark:border-slate-600';
        }
    };

    // Admins always have access; officers need the Access Management tab granted.
    if (user?.role !== 'admin' && !hasFeatureAccess('/settings', 'access_management_tab_access')) {
        return <Navigate to="/dashboard" replace />;
    }

    return (
        <div className="p-3 sm:p-4 lg:p-6 max-w-7xl mx-auto">
            {/* Header */}
            <div className="mb-4 lg:mb-6">
                <div className="flex items-center gap-3 mb-2">
                    {location.state?.fromTools && (
                        <button onClick={() => navigate('/analysis-tools')} className="w-8 h-8 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 flex items-center justify-center text-gray-500 hover:text-indigo-600 hover:border-indigo-400 transition-colors shrink-0">
                            <ArrowLeft className="w-4 h-4" />
                        </button>
                    )}
                    <div className="p-2 bg-indigo-50 dark:bg-indigo-950 rounded-lg">
                        <ShieldCheck className="text-indigo-600" size={24} />
                    </div>
                    <div>
                        <h1 className="text-xl sm:text-2xl font-bold text-gray-900 dark:text-white">Access Management</h1>
                        <p className="text-xs sm:text-sm text-gray-500 dark:text-gray-400">Assign page and feature-level permissions to officers</p>
                    </div>
                </div>
            </div>

            {/* Mobile View Toggle */}
            <div className="flex lg:hidden gap-2 mb-3">
                <button onClick={() => setMobileView('users')} className={`flex-1 py-2 text-sm font-medium rounded-lg transition-colors ${mobileView === 'users' ? 'bg-indigo-600 text-white' : 'bg-gray-100 text-gray-600 dark:bg-slate-800 dark:text-gray-400'}`}>Officers</button>
                <button onClick={() => setMobileView('permissions')} className={`flex-1 py-2 text-sm font-medium rounded-lg transition-colors ${mobileView === 'permissions' ? 'bg-indigo-600 text-white' : 'bg-gray-100 text-gray-600 dark:bg-slate-800 dark:text-gray-400'}`}>Permissions</button>
            </div>

            {/* Main Content - Side by Side on desktop, stacked on mobile */}
            <div className="flex flex-col lg:flex-row gap-4 lg:gap-6 lg:h-[calc(100vh-12rem)] lg:min-h-[600px]">
                {/* Left Panel - User Selection */}
                <div className={`w-full lg:w-80 lg:flex-shrink-0 ${mobileView !== 'users' ? 'hidden lg:block' : ''}`}>
                    <div className="bg-white dark:bg-slate-900 rounded-xl border border-gray-200 dark:border-slate-700 shadow-sm h-full flex flex-col">
                        {/* Panel Header */}
                        <div className="p-4 border-b border-gray-200 dark:border-slate-700">
                            <div className="flex items-center justify-between mb-4">
                                <h2 className="font-semibold text-gray-700 dark:text-gray-300 flex items-center gap-2">
                                    <Users size={18} className="text-gray-400 dark:text-gray-500" />
                                    Officers
                                </h2>
                                {hasFeatureAccess('/settings', 'add_user') && (
                                <button
                                    onClick={() => setShowCreateModal(true)}
                                    className="flex items-center gap-1 px-3 py-1.5 bg-indigo-50 text-indigo-600 rounded-lg hover:bg-indigo-100 transition-colors text-sm font-medium"
                                >
                                    <Plus size={16} />
                                    New
                                </button>
                                )}
                            </div>

                            {/* Search/Select */}
                            <div className="relative">
                                <select
                                    className="w-full px-4 py-2.5 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-lg text-sm dark:text-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 appearance-none cursor-pointer"
                                    value={selectedUserId}
                                    onChange={handleUserChange}
                                >
                                    <option value="">Select an officer...</option>
                                    {users.map(u => (
                                        <option key={u.id} value={u.id}>
                                            {u.full_name} ({roleLabel(u.role)})
                                        </option>
                                    ))}
                                </select>
                                <ChevronDown size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
                            </div>
                        </div>

                        {/* Selected User Card */}
                        {selectedUser && (
                            <div className="p-4 border-b border-gray-200 dark:border-slate-700 bg-gray-50/50 dark:bg-slate-800/50">
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 rounded-full bg-indigo-100 dark:bg-indigo-900 flex items-center justify-center text-indigo-600 dark:text-indigo-400 font-semibold text-sm flex-shrink-0">
                                        {getInitials(selectedUser.full_name)}
                                    </div>
                                    <div className="min-w-0 flex-1">
                                        <p className="font-medium text-gray-900 dark:text-white truncate">{selectedUser.full_name}</p>
                                        <p className="text-xs text-gray-500 dark:text-gray-400 truncate">{selectedUser.email}</p>
                                    </div>
                                </div>
                                <div className="flex items-center gap-2 mt-3">
                                    <span className={`px-2 py-1 text-xs font-medium rounded-md border ${getRoleColor(selectedUser.role)}`}>
                                        {selectedUser.role === 'admin' && <Crown size={12} className="inline mr-1" />}
                                        {roleLabel(selectedUser.role).toUpperCase()}
                                    </span>
                                    {selectedUser.districts?.length > 0 && (
                                        <span className="px-2 py-1 text-xs font-medium rounded-md bg-gray-100 text-gray-600 border border-gray-200 dark:bg-slate-800 dark:text-gray-300 dark:border-slate-600">
                                            {selectedUser.districts.join(', ')}
                                        </span>
                                    )}
                                    {hasCustomPermissions && (
                                        <span className="px-2 py-1 text-xs font-medium rounded-md bg-amber-50 text-amber-700 border border-amber-200">
                                            Custom
                                        </span>
                                    )}
                                </div>
                                {selectedUser.created_by && (
                                    <p className="text-[11px] text-gray-400 mt-2">
                                        Added by {users.find(u => u.id === selectedUser.created_by)?.full_name || 'a former officer'}
                                    </p>
                                )}

                                {/* Defined monitoring volume limits (officers only) — visible at a glance. */}
                                {selectedUser.role !== 'admin' && (
                                    <MonitoringLimitsSummary user={selectedUser} />
                                )}

                                {/* Edit/Delete Actions — a non-admin officer can't edit/delete their own
                                    account here even with the grant, matching the backend restriction. */}
                                <div className="flex gap-2 mt-4 pt-4 border-t border-gray-200/60 dark:border-slate-700/60">
                                    {hasFeatureAccess('/settings', 'edit_user') && !(user?.role !== 'admin' && selectedUser.id === user?.id) && (
                                    <button
                                        onClick={handleEditUserClick}
                                        className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 bg-white dark:bg-slate-800 border border-gray-300 dark:border-slate-600 text-gray-700 dark:text-gray-300 rounded-md text-xs font-medium hover:bg-gray-50 dark:hover:bg-slate-700 transition-colors"
                                    >
                                        <Edit2 size={14} />
                                        Edit Details
                                    </button>
                                    )}
                                    {selectedUser.role !== 'admin' && selectedUser.id !== user?.id && hasFeatureAccess('/settings', 'delete_user') && (
                                        <button
                                            onClick={handleDeleteUser}
                                            disabled={deletingUser}
                                            className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 bg-white dark:bg-slate-800 border border-red-200 dark:border-red-800 text-red-600 dark:text-red-400 rounded-md text-xs font-medium hover:bg-red-50 dark:hover:bg-red-950 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                        >
                                            <Trash2 size={14} />
                                            {deletingUser ? 'Deleting...' : 'Delete Officer'}
                                        </button>
                                    )}
                                </div>
                            </div>
                        )}

                        {/* Users List */}
                        <div className="flex-1 overflow-y-auto p-2 max-h-[40vh] lg:max-h-none">
                            {loadingUsers ? (
                                <div className="flex items-center justify-center h-32">
                                    <div className="animate-spin rounded-full h-6 w-6 border-2 border-indigo-500 border-t-transparent"></div>
                                </div>
                            ) : (
                                <div className="space-y-1">
                                    {users.map(u => (
                                        <button
                                            key={u.id}
                                            onClick={() => { handleUserChange({ target: { value: u.id } }); setMobileView('permissions'); }}
                                            className={`w-full flex items-center gap-3 p-3 rounded-lg transition-all ${selectedUserId === u.id
                                                ? 'bg-indigo-50 border-indigo-200 shadow-sm dark:bg-indigo-950 dark:border-indigo-800'
                                                : 'hover:bg-gray-50 border-transparent dark:hover:bg-slate-800'
                                                } border`}
                                        >
                                            <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-medium ${selectedUserId === u.id
                                                ? 'bg-indigo-200 text-indigo-700 dark:bg-indigo-800 dark:text-indigo-300'
                                                : 'bg-gray-200 text-gray-600 dark:bg-slate-700 dark:text-gray-400'
                                                }`}>
                                                {getInitials(u.full_name)}
                                            </div>
                                            <div className="flex-1 text-left min-w-0">
                                                <p className="text-sm font-medium text-gray-900 dark:text-white truncate">{u.full_name}</p>
                                                <p className="text-xs text-gray-500 dark:text-gray-400 truncate">{u.email}</p>
                                            </div>
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                {/* Right Panel - Permissions */}
                <div className={`flex-1 ${mobileView !== 'permissions' ? 'hidden lg:block' : ''}`}>
                    <div className="bg-white dark:bg-slate-900 rounded-xl border border-gray-200 dark:border-slate-700 shadow-sm h-full flex flex-col">
                        {/* Panel Header */}
                        <div className="p-4 border-b border-gray-200 dark:border-slate-700 flex items-center justify-between">
                            <div className="flex items-center gap-3">
                                <h2 className="font-semibold text-gray-700 dark:text-gray-300">Module Permissions</h2>
                                {selectedUser && selectedUser.role !== 'admin' && (
                                    <span className="text-sm text-gray-500">
                                        {Object.values(permissions).filter(p => p.enabled).length} / {pages.filter(p => p.path !== '/access-management').length} enabled
                                    </span>
                                )}
                            </div>

                            {selectedUser && selectedUser.role !== 'admin' && (
                                <div className="flex items-center gap-2">
                                    <button
                                        onClick={selectAll}
                                        className="px-3 py-1.5 text-sm text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-slate-800 rounded-lg transition-colors"
                                        disabled={loadingPerms}
                                    >
                                        Select All
                                    </button>
                                    <button
                                        onClick={deselectAll}
                                        className="px-3 py-1.5 text-sm text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-slate-800 rounded-lg transition-colors"
                                        disabled={loadingPerms}
                                    >
                                        Clear
                                    </button>
                                </div>
                            )}
                        </div>

                        {/* Content Area */}
                        <div className="flex-1 overflow-hidden">
                            {!selectedUserId ? (
                                <div className="h-full flex flex-col items-center justify-center p-8 text-center">
                                    <div className="w-16 h-16 bg-gray-100 dark:bg-slate-800 rounded-full flex items-center justify-center mb-4">
                                        <Users size={28} className="text-gray-400 dark:text-gray-500" />
                                    </div>
                                    <h3 className="text-gray-700 dark:text-gray-300 font-medium mb-1">No Officer Selected</h3>
                                    <p className="text-sm text-gray-500 dark:text-gray-400 max-w-xs">Choose an officer from the left panel to manage their permissions</p>
                                </div>
                            ) : selectedUser?.role === 'admin' ? (
                                <div className="h-full flex flex-col items-center justify-center p-8 text-center">
                                    <div className="w-16 h-16 bg-purple-100 rounded-full flex items-center justify-center mb-4">
                                        <Crown size={28} className="text-purple-600" />
                                    </div>
                                    <h3 className="text-gray-700 dark:text-gray-300 font-medium mb-1">Super Admin Access</h3>
                                    <p className="text-sm text-gray-500 dark:text-gray-400 max-w-xs">Super admins have unrestricted access to all modules and features</p>
                                </div>
                            ) : !hasFeatureAccess('/settings', 'assign_permissions') ? (
                                <div className="h-full flex flex-col items-center justify-center p-8 text-center">
                                    <div className="w-16 h-16 bg-red-50 dark:bg-red-950 rounded-full flex items-center justify-center mb-4">
                                        <ShieldCheck size={28} className="text-red-400" />
                                    </div>
                                    <h3 className="text-gray-700 dark:text-gray-300 font-medium mb-1">Access Denied</h3>
                                    <p className="text-sm text-gray-500 dark:text-gray-400 max-w-xs">You don't have permission to assign module permissions.</p>
                                </div>
                            ) : loadingPerms ? (
                                <div className="h-full flex items-center justify-center">
                                    <div className="animate-spin rounded-full h-8 w-8 border-2 border-indigo-500 border-t-transparent"></div>
                                </div>
                            ) : (
                                <div className="h-full flex flex-col">
                                    {/* Permissions Table - Scrollable */}
                                    <div className="flex-1 overflow-y-auto p-3 sm:p-4">
                                        <div className="space-y-2">
                                            {pages
                                                .filter(page => page.path !== '/access-management')
                                                .map(page => {
                                                    const perm = permissions[page.path] || { enabled: false, features: [] };
                                                    const isActive = perm.enabled;
                                                    const hasSubFeatures = page.features && page.features.length > 0;

                                                    return (
                                                        <div
                                                            key={page.path}
                                                            className={`border rounded-lg transition-all ${isActive ? 'border-indigo-200 bg-indigo-50/30 dark:border-indigo-800 dark:bg-indigo-950/30' : 'border-gray-200 dark:border-slate-700'
                                                                }`}
                                                        >
                                                            {/* Page Row */}
                                                            <div className="p-3 flex items-center gap-3">
                                                                <button
                                                                    onClick={() => togglePage(page.path)}
                                                                    className={`w-5 h-5 flex-shrink-0 rounded border flex items-center justify-center transition-colors ${isActive
                                                                        ? 'bg-indigo-600 border-indigo-600 text-white'
                                                                        : 'border-gray-300 hover:border-indigo-400 dark:border-slate-600'
                                                                        }`}
                                                                >
                                                                    {isActive && <Check size={12} />}
                                                                </button>
                                                                <div className="flex-1 min-w-0">
                                                                    <div className="flex flex-col sm:flex-row sm:items-center gap-0.5 sm:gap-2">
                                                                        <span className="font-medium text-gray-900 dark:text-white truncate">{page.name}</span>
                                                                        <span className="text-xs text-gray-400 truncate hidden sm:inline">{page.path}</span>
                                                                    </div>
                                                                </div>
                                                            </div>

                                                            {/* Features — grouped under sub-headers when the page
                                                                (e.g. Settings) clusters permissions by tab via feat.group */}
                                                            {hasSubFeatures && isActive && (
                                                                <div className="px-3 pb-3 pl-11 space-y-3">
                                                                    {groupFeatures(page.features).map(({ group, features }) => (
                                                                        <div key={group || '_ungrouped'}>
                                                                            {group && (
                                                                                <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400 mb-1.5">{group}</p>
                                                                            )}
                                                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                                                                {features.map(feat => {
                                                                                    const isFeatSelected = perm.features.includes(feat.id);
                                                                                    return (
                                                                                        <label
                                                                                            key={feat.id}
                                                                                            className="flex items-center gap-2 cursor-pointer group"
                                                                                        >
                                                                                            <button
                                                                                                onClick={() => toggleFeature(page.path, feat.id)}
                                                                                                className={`w-4 h-4 flex-shrink-0 rounded border flex items-center justify-center transition-colors ${isFeatSelected
                                                                                                    ? 'bg-indigo-600 border-indigo-600 text-white'
                                                                                                    : 'border-gray-300 group-hover:border-indigo-400 dark:border-slate-600'
                                                                                                    }`}
                                                                                            >
                                                                                                {isFeatSelected && <Check size={10} />}
                                                                                            </button>
                                                                                            <span className="text-sm text-gray-600 dark:text-gray-400">{feat.label}</span>
                                                                                        </label>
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

                                    {/* Save Bar */}
                                    <div className="p-4 border-t border-gray-200 dark:border-slate-700 bg-gray-50/50 dark:bg-slate-800/50">
                                        <div className="flex items-center justify-end gap-4">
                                            {isDirty && (
                                                <span className="text-sm text-amber-600 dark:text-amber-400 flex items-center gap-1">
                                                    <span className="w-1.5 h-1.5 bg-amber-500 rounded-full"></span>
                                                    Unsaved changes
                                                </span>
                                            )}
                                            <button
                                                onClick={handleSave}
                                                disabled={saving || !isDirty || !hasFeatureAccess('/settings', 'assign_permissions') || (user?.role !== 'admin' && selectedUser?.id === user?.id)}
                                                className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all ${saving || !isDirty
                                                    ? 'bg-gray-100 text-gray-400 cursor-not-allowed dark:bg-slate-800 dark:text-gray-600'
                                                    : 'bg-indigo-600 text-white hover:bg-indigo-700 shadow-sm hover:shadow'
                                                    }`}
                                            >
                                                <Save size={16} />
                                                {saving ? 'Saving...' : 'Save Permissions'}
                                            </button>
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            </div>

            {/* Create User Modal */}
            {showCreateModal && (
                <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
                    <div className="bg-white dark:bg-slate-900 rounded-xl max-w-2xl w-full shadow-xl animate-in fade-in zoom-in duration-200">
                        <div className="p-6 max-h-[88vh] overflow-y-auto">
                            <div className="flex items-center justify-between mb-6">
                                <div className="flex items-center gap-3">
                                    <div className="p-2 bg-indigo-50 dark:bg-indigo-950 rounded-lg">
                                        <UserPlus size={20} className="text-indigo-600 dark:text-indigo-400" />
                                    </div>
                                    <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Create New Officer</h2>
                                </div>
                                <button
                                    onClick={() => setShowCreateModal(false)}
                                    className="p-2 hover:bg-gray-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
                                >
                                    <X size={18} className="text-gray-500 dark:text-gray-400" />
                                </button>
                            </div>

                            <form onSubmit={handleCreateUser} className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-4">
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Full Name</label>
                                    <input
                                        type="text"
                                        required
                                        className="w-full px-3 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-sm dark:bg-slate-800 dark:text-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                                        placeholder="e.g. Inspector John Doe"
                                        value={newUserForm.full_name}
                                        onChange={(e) => setNewUserForm({ ...newUserForm, full_name: e.target.value })}
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Email Address</label>
                                    <input
                                        type="email"
                                        required
                                        className="w-full px-3 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-sm dark:bg-slate-800 dark:text-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                                        placeholder="officer@example.com"
                                        value={newUserForm.email}
                                        onChange={(e) => setNewUserForm({ ...newUserForm, email: e.target.value })}
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Password</label>
                                    <input
                                        type="password"
                                        required
                                        minLength={8}
                                        className="w-full px-3 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-sm dark:bg-slate-800 dark:text-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                                        placeholder="Minimum 8 characters"
                                        value={newUserForm.password}
                                        onChange={(e) => setNewUserForm({ ...newUserForm, password: e.target.value })}
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Role</label>
                                    <select
                                        className="w-full px-3 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-sm dark:bg-slate-800 dark:text-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                                        value={newUserForm.role}
                                        onChange={(e) => setNewUserForm({ ...newUserForm, role: e.target.value, districts: e.target.value === 'admin' ? [] : newUserForm.districts })}
                                    >
                                        <option value="admin">Admin</option>
                                        <option value="level-1">Officer</option>
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">State</label>
                                    <input
                                        disabled
                                        value={tenantState || 'No state assigned'}
                                        className="w-full px-3 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-sm bg-gray-50 dark:bg-slate-800 text-gray-500 dark:text-gray-400"
                                    />
                                </div>
                                {newUserForm.role !== 'admin' && (
                                    <div>
                                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Districts</label>
                                        <DistrictMultiSelect
                                            options={assignableDistricts}
                                            value={newUserForm.districts}
                                            onChange={(v) => setNewUserForm({ ...newUserForm, districts: v })}
                                        />
                                    </div>
                                )}
                                {newUserForm.role !== 'admin' && (
                                    <div className="sm:col-span-2">
                                        <MonitoringLimitsFields form={newUserForm} setForm={setNewUserForm} />
                                    </div>
                                )}
                                <div className="flex gap-3 pt-4 sm:col-span-2">
                                    <button
                                        type="button"
                                        onClick={() => setShowCreateModal(false)}
                                        className="flex-1 px-4 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-800 transition-colors"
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
                                        ) : 'Create Officer'}
                                    </button>
                                </div>
                            </form>
                        </div>
                    </div>
                </div>
            )}
            {/* Edit User Modal */}
            {
                showEditModal && (
                    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
                        <div className="bg-white dark:bg-slate-900 rounded-xl max-w-2xl w-full shadow-xl animate-in fade-in zoom-in duration-200">
                            <div className="p-6 max-h-[88vh] overflow-y-auto">
                                <div className="flex items-center justify-between mb-6">
                                    <div className="flex items-center gap-3">
                                        <div className="p-2 bg-indigo-50 dark:bg-indigo-950 rounded-lg">
                                            <Edit2 size={20} className="text-indigo-600 dark:text-indigo-400" />
                                        </div>
                                        <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Edit Officer</h2>
                                    </div>
                                    <button
                                        onClick={() => setShowEditModal(false)}
                                        className="p-2 hover:bg-gray-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
                                    >
                                        <X size={18} className="text-gray-500 dark:text-gray-400" />
                                    </button>
                                </div>

                                <form onSubmit={handleUpdateUser} className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-4">
                                    <div>
                                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Full Name</label>
                                        <input
                                            type="text"
                                            required
                                            className="w-full px-3 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-sm dark:bg-slate-800 dark:text-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                                            value={editUserForm.full_name}
                                            onChange={(e) => setEditUserForm({ ...editUserForm, full_name: e.target.value })}
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Email Address</label>
                                        <input
                                            type="email"
                                            required
                                            className="w-full px-3 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-sm dark:bg-slate-800 dark:text-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                                            value={editUserForm.email}
                                            onChange={(e) => setEditUserForm({ ...editUserForm, email: e.target.value })}
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">New Password (Optional)</label>
                                        <input
                                            type="password"
                                            minLength={8}
                                            className="w-full px-3 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-sm dark:bg-slate-800 dark:text-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                                            placeholder="Leave blank to keep current password"
                                            value={editUserForm.password}
                                            onChange={(e) => setEditUserForm({ ...editUserForm, password: e.target.value })}
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Role</label>
                                        <select
                                            className="w-full px-3 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-sm dark:bg-slate-800 dark:text-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                                            value={editUserForm.role}
                                            onChange={(e) => setEditUserForm({ ...editUserForm, role: e.target.value, districts: e.target.value === 'admin' ? [] : editUserForm.districts })}
                                        >
                                            <option value="admin">Admin</option>
                                            <option value="level-1">Officer</option>
                                        </select>
                                    </div>
                                    <div>
                                        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">State</label>
                                        <input
                                            disabled
                                            value={tenantState || 'No state assigned'}
                                            className="w-full px-3 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-sm bg-gray-50 dark:bg-slate-800 text-gray-500 dark:text-gray-400"
                                        />
                                    </div>
                                    {editUserForm.role !== 'admin' && (
                                        <div>
                                            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Districts</label>
                                            <DistrictMultiSelect
                                                options={assignableDistricts}
                                                value={editUserForm.districts}
                                                onChange={(v) => setEditUserForm({ ...editUserForm, districts: v })}
                                            />
                                        </div>
                                    )}
                                    {editUserForm.role !== 'admin' && (
                                        <div className="sm:col-span-2">
                                            <MonitoringLimitsFields form={editUserForm} setForm={setEditUserForm} />
                                        </div>
                                    )}
                                    <div className="flex gap-3 pt-4 sm:col-span-2">
                                        <button
                                            type="button"
                                            onClick={() => setShowEditModal(false)}
                                            className="flex-1 px-4 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-800 transition-colors"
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
                )
            }
        </div >
    );
};

export default AccessManagement;
