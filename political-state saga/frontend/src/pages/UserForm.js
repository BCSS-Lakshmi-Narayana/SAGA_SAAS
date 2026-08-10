import React, { useState, useEffect, useMemo } from 'react';
import { ArrowLeft, UserPlus, Edit2, Save, User, SlidersHorizontal, LayoutDashboard, Crown } from 'lucide-react';
import { toast } from 'sonner';
import api from '../lib/api';
import { roleLabel } from '../lib/roles';
import DataScopeFields, { EMPTY_SCOPE, scopeFromUser } from '../components/DataScopeFields';
import DashboardWidgetFields, { EMPTY_WIDGETS, widgetsFromUser } from '../components/DashboardWidgetFields';

const getInitials = (name) => {
    if (!name) return '?';
    return name.split(' ').map((n) => n[0]).join('').toUpperCase().slice(0, 2);
};

const blankForm = (defaultRole) => ({
    full_name: '',
    email: '',
    password: '',
    role: defaultRole,
    ...EMPTY_SCOPE,
    ...EMPTY_WIDGETS
});

const Field = ({ label, hint, children }) => (
    <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">{label}</label>
        {children}
        {hint && <p className="text-[11px] text-gray-400 mt-1">{hint}</p>}
    </div>
);

const inputClass = 'w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500';

const ALL_TABS = [
    { id: 'details', label: 'User details', icon: User },
    { id: 'data', label: 'Data access', icon: SlidersHorizontal },
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard }
];

/**
 * Create / edit a user, on its own screen rather than in a dialog.
 *
 * Split across three tabs, one per question being answered: who this account is
 * (four fields), which records it may reach (three assignment pickers, one of
 * them 68 constituencies long), and which dashboard cards it is laid out. On one
 * page the short sections left most of the width empty while the long ones
 * wrapped into a cramped column.
 *
 * One <form> spans all three, so a save from any tab submits everything. The
 * inactive tabs are unmounted rather than hidden — their state lives in `form`,
 * not the DOM — which is why the required fields are checked in JS below: the
 * browser cannot validate an input it has not rendered.
 *
 * It follows the same two-mode convention as ModulePermissions: rendered inline
 * from the Access Management list (including inside the Settings tab, where
 * routing away would drop the user out of Settings), taking `onBack`/`onSaved`
 * as props instead of touching the router.
 */
const UserForm = ({ mode = 'create', user: target = null, roles = [], scopeOptions, onBack, onSaved }) => {
    const isEdit = mode === 'edit';
    const defaultRole = roles.find((r) => r.slug === 'level-1')?.slug || roles[0]?.slug || 'level-1';

    const [form, setForm] = useState(() => (
        isEdit && target
            ? {
                full_name: target.full_name,
                email: target.email,
                password: '',
                role: target.role,
                ...scopeFromUser(target),
                ...widgetsFromUser(target)
            }
            : blankForm(defaultRole)
    ));
    const [saving, setSaving] = useState(false);
    const [tab, setTab] = useState('details');

    // An administrator runs the tenant and is never scoped, so the two
    // assignment tabs would be controls that change nothing. The backend clears
    // any stored assignment on an admin for the same reason.
    const isAdminRole = useMemo(() => {
        const picked = roles.find((r) => r.slug === form.role);
        // base_role covers a tenant's own admin-based role; the slug is the
        // fallback for a legacy role no longer in the master.
        return picked ? picked.base_role === 'admin' : form.role === 'admin';
    }, [roles, form.role]);

    const tabs = useMemo(
        () => (isAdminRole ? ALL_TABS.filter((t) => t.id === 'details') : ALL_TABS),
        [isAdminRole]
    );

    // Switching an open form to an admin role removes the tab it is sitting on.
    useEffect(() => {
        if (isAdminRole && tab !== 'details') setTab('details');
    }, [isAdminRole, tab]);

    // A create form opened right after the roles finish loading starts on a role
    // that did not exist yet; adopt the real default once it arrives.
    useEffect(() => {
        if (isEdit) return;
        setForm((prev) => (prev.role ? prev : { ...prev, role: defaultRole }));
    }, [isEdit, defaultRole]);

    // How many assignments narrow this user, per tab. Shown as a badge so an
    // admin on one tab can still tell the account is restricted on another —
    // otherwise a restriction is invisible until you go looking for it.
    const restrictions = useMemo(() => ({
        data: [
            form.allow_all_profiles === false,
            form.allow_all_keywords === false,
            form.allow_all_constituencies === false,
            form.allow_all_candidates === false
        ].filter(Boolean).length,
        dashboard: form.allow_all_widgets === false ? 1 : 0
    }), [form]);

    const handleSubmit = async (e) => {
        e.preventDefault();

        // The details tab may be unmounted, so `required` cannot have run.
        const missing = !form.full_name.trim()
            || !form.email.trim()
            || (!isEdit && form.password.length < 6);
        if (missing) {
            setTab('details');
            toast.error(isEdit
                ? 'Name and email are required.'
                : 'Name, email and a password of at least 6 characters are required.');
            return;
        }

        try {
            setSaving(true);
            if (isEdit) {
                const payload = { ...form };
                // An empty box means "keep the current password", not "blank it".
                if (!payload.password) delete payload.password;
                await api.put(`/rbac/users/${target.id}`, payload);
                toast.success('User updated successfully!');
            } else {
                await api.post('/rbac/users', form);
                toast.success(`User ${form.full_name} created successfully!`);
            }
            await onSaved();
        } catch (error) {
            const fallback = isEdit
                ? 'Failed to update user.'
                : 'Failed to create user. Email may already exist.';
            toast.error(error?.response?.data?.message || fallback);
        } finally {
            setSaving(false);
        }
    };

    const Icon = isEdit ? Edit2 : UserPlus;

    return (
        <div className="p-6 max-w-5xl mx-auto">
            <div className="mb-6">
                <button
                    onClick={onBack}
                    className="inline-flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-900 mb-3 transition-colors"
                >
                    <ArrowLeft size={16} />
                    Back to Users
                </button>
                <div className="flex items-center gap-3">
                    <div className="p-2 bg-indigo-50 rounded-lg">
                        <Icon className="text-indigo-600" size={24} />
                    </div>
                    <div>
                        <h1 className="text-2xl font-bold text-gray-900">
                            {isEdit ? 'Edit User' : 'Create New User'}
                        </h1>
                        <p className="text-sm text-gray-500">
                            {isEdit
                                ? 'Update this account, its role and the data it can reach'
                                : 'Add an account, choose its role and the data it can reach'}
                        </p>
                    </div>
                </div>
            </div>

            {isEdit && target && (
                <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-4 mb-4 flex flex-wrap items-center gap-3">
                    <div className="w-11 h-11 rounded-full bg-indigo-100 flex items-center justify-center text-indigo-600 font-semibold text-sm flex-shrink-0">
                        {getInitials(target.full_name)}
                    </div>
                    <div className="min-w-0 flex-1">
                        <p className="font-semibold text-gray-900 truncate">{target.full_name}</p>
                        <p className="text-xs text-gray-500 truncate">{target.email}</p>
                    </div>
                    <span className="px-2 py-1 text-xs font-medium rounded-md border bg-gray-100 text-gray-700 border-gray-200">
                        {roleLabel(target.role).toUpperCase()}
                    </span>
                </div>
            )}

            <form onSubmit={handleSubmit}>
                {/* A single-tab strip is just a heading pretending to be a
                    control, so an admin gets no tabs and a note instead. */}
                {tabs.length > 1 ? (
                <div className="flex items-center gap-1 border-b border-gray-200 mb-4">
                    {tabs.map(({ id, label, icon: TabIcon }) => {
                        const active = tab === id;
                        const count = restrictions[id] || 0;
                        return (
                            <button
                                key={id}
                                type="button"
                                onClick={() => setTab(id)}
                                className={`flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors ${active
                                    ? 'border-indigo-600 text-indigo-700'
                                    : 'border-transparent text-gray-500 hover:text-gray-800'}`}
                            >
                                <TabIcon size={15} />
                                {label}
                                {count > 0 && (
                                    <span
                                        title={`${count} restriction${count > 1 ? 's' : ''} set`}
                                        className="ml-0.5 inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-indigo-100 text-indigo-700 text-[10px] font-bold"
                                    >
                                        {count}
                                    </span>
                                )}
                            </button>
                        );
                    })}
                </div>
                ) : (
                    <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 mb-4 text-[12px] text-amber-800">
                        <Crown size={14} className="mt-px shrink-0" />
                        <span>
                            Administrators have full access — every profile, keyword, constituency,
                            candidate and dashboard widget — so there is nothing to assign.
                        </span>
                    </div>
                )}

                {/* Every panel is the same full width so the action bar below
                    lines up with its right edge on all three tabs. The four
                    identity fields pair off instead of stretching. */}
                {tab === 'details' && (
                    <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-5 grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
                        <Field label="Full Name">
                            <input
                                type="text"
                                required
                                className={inputClass}
                                placeholder="e.g. Inspector John Doe"
                                value={form.full_name}
                                onChange={(e) => setForm({ ...form, full_name: e.target.value })}
                            />
                        </Field>

                        <Field label="Email Address">
                            <input
                                type="email"
                                required
                                className={inputClass}
                                placeholder="user@example.com"
                                value={form.email}
                                onChange={(e) => setForm({ ...form, email: e.target.value })}
                            />
                        </Field>

                        <Field label={isEdit ? 'New Password (Optional)' : 'Password'}>
                            <input
                                type="password"
                                required={!isEdit}
                                minLength={6}
                                className={inputClass}
                                placeholder={isEdit ? 'Leave blank to keep current password' : 'Minimum 6 characters'}
                                value={form.password}
                                onChange={(e) => setForm({ ...form, password: e.target.value })}
                            />
                        </Field>

                        <Field
                            label="Role"
                            hint={isEdit ? undefined : "Roles come from the Role Master. The new user starts with that role's default modules."}
                        >
                            <select
                                className={inputClass}
                                value={form.role}
                                onChange={(e) => setForm({ ...form, role: e.target.value })}
                            >
                                {roles.map((r) => (
                                    <option key={r.slug} value={r.slug}>{r.name}</option>
                                ))}
                                {/* A role that was deactivated or removed from the master
                                    still shows here so editing another field does not
                                    silently reassign this user. */}
                                {isEdit && form.role && !roles.some((r) => r.slug === form.role) && (
                                    <option value={form.role}>{roleLabel(form.role)} (legacy)</option>
                                )}
                            </select>
                        </Field>
                    </div>
                )}

                {tab === 'data' && (
                    <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-5">
                        <h2 className="text-sm font-semibold text-gray-700 mb-1">Data access</h2>
                        <p className="text-[11px] text-gray-400 mb-3">
                            Which records reach this user, across Alerts, Mentions, News, Candidates
                            and the maps.
                        </p>
                        <DataScopeFields
                            value={form}
                            onChange={setForm}
                            options={scopeOptions}
                            role={form.role}
                        />
                    </div>
                )}

                {tab === 'dashboard' && (
                    <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-5">
                        <h2 className="text-sm font-semibold text-gray-700 mb-1">Dashboard</h2>
                        <p className="text-[11px] text-gray-400 mb-3">
                            Which cards this user sees. The figures inside them still follow whatever
                            is set under Data access.
                        </p>
                        <DashboardWidgetFields
                            value={form}
                            onChange={setForm}
                            options={scopeOptions}
                        />
                    </div>
                )}

                {/* Anchored to the panel above by a full-width rule — right-aligned
                    buttons floating in open space read as belonging to nothing. */}
                <div className="flex items-center justify-end gap-3 mt-5 pt-4 border-t border-gray-200">
                    <button
                        type="button"
                        onClick={onBack}
                        className="px-4 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors"
                    >
                        Cancel
                    </button>
                    <button
                        type="submit"
                        disabled={saving}
                        className="px-5 py-2 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700 transition-colors disabled:bg-indigo-400 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                    >
                        {saving ? (
                            <>
                                <div className="animate-spin rounded-full h-4 w-4 border-2 border-white border-t-transparent"></div>
                                {isEdit ? 'Saving...' : 'Creating...'}
                            </>
                        ) : (
                            <>
                                <Save size={15} />
                                {isEdit ? 'Save Changes' : 'Create User'}
                            </>
                        )}
                    </button>
                </div>
            </form>
        </div>
    );
};

export default UserForm;
