import React, { useState, useEffect } from 'react';
import { ArrowLeft, UserPlus, Edit2, Save } from 'lucide-react';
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

/**
 * Create / edit a user, on its own screen rather than in a dialog.
 *
 * The account details and the data scope together are far more than a modal can
 * hold — a state party has 68 assembly seats to choose from — so this is a full
 * page with the identity fields on the left and the scope on the right.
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

    // A create form opened right after the roles finish loading starts on a role
    // that did not exist yet; adopt the real default once it arrives.
    useEffect(() => {
        if (isEdit) return;
        setForm((prev) => (prev.role ? prev : { ...prev, role: defaultRole }));
    }, [isEdit, defaultRole]);

    const handleSubmit = async (e) => {
        e.preventDefault();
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
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
                    <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-5 space-y-4">
                        <h2 className="text-sm font-semibold text-gray-700">Account details</h2>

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

                    <div className="space-y-4">
                        <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-5">
                            <h2 className="text-sm font-semibold text-gray-700 mb-3">Data access</h2>
                            <DataScopeFields
                                value={form}
                                onChange={setForm}
                                options={scopeOptions}
                                role={form.role}
                            />
                        </div>

                        <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-5">
                            <h2 className="text-sm font-semibold text-gray-700 mb-1">Dashboard</h2>
                            <p className="text-[11px] text-gray-400 mb-3">
                                Which cards this user sees. The figures inside them still follow the data
                                access above.
                            </p>
                            <DashboardWidgetFields
                                value={form}
                                onChange={setForm}
                                options={scopeOptions}
                            />
                        </div>
                    </div>
                </div>

                <div className="flex justify-end gap-3 mt-5">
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
