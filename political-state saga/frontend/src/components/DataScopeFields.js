import React from 'react';
import { MultiSelect, Toggle } from './ScopePicker';

/**
 * The "which records can this user see" section of the create/edit user forms.
 *
 * Three independent scopes, each an allow-all toggle plus a multi-select that
 * only appears once the toggle is off:
 *   - Profiles       → filters Alerts and Mentions
 *   - Keywords       → filters Alerts (a mention records no monitoring keyword)
 *   - Constituencies → filters every geography-keyed screen: Mentions, News,
 *                      Candidates, the maps and Geographic Intelligence
 *
 * All three default to allow-all, so a user is unrestricted until someone
 * chooses otherwise. Superadmins ignore this entirely and are told so rather
 * than shown a control that would do nothing.
 */
const DataScopeFields = ({ value, onChange, options, role }) => {
    const isSuperadmin = role === 'superadmin' || role === 'super_admin';
    const seatCount = options.constituencies?.length || 0;
    const seatLabel = options.geography?.selected_constituency || options.constituencies?.[0]?.label || '';
    const restricted = !value.allow_all_profiles
        || !value.allow_all_keywords
        || !value.allow_all_constituencies;

    if (isSuperadmin) {
        return (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-[11px] text-amber-800">
                Super Admins are never restricted — they see every profile, keyword and constituency.
            </div>
        );
    }

    return (
        <div className="space-y-3 rounded-lg border border-gray-200 p-3">
            <p className="text-xs font-semibold text-gray-600">Data access</p>

            <Toggle
                label="Allow all profiles"
                hint="Off: pick exactly which profiles this user sees in Alerts and Mentions."
                checked={value.allow_all_profiles}
                onChange={(next) => onChange({ ...value, allow_all_profiles: next, allowed_profiles: next ? [] : value.allowed_profiles })}
            />
            {!value.allow_all_profiles && (
                <MultiSelect
                    options={options.profiles}
                    selected={value.allowed_profiles}
                    onChange={(next) => onChange({ ...value, allowed_profiles: next })}
                    emptyHint="No profiles exist yet. Add them under Settings > Profiles."
                />
            )}

            <div className="border-t border-gray-100" />

            <Toggle
                label="Allow all keywords"
                hint="Off: pick exactly which keywords this user sees in Alerts."
                checked={value.allow_all_keywords}
                onChange={(next) => onChange({ ...value, allow_all_keywords: next, allowed_keywords: next ? [] : value.allowed_keywords })}
            />
            {!value.allow_all_keywords && (
                <MultiSelect
                    options={options.keywords}
                    selected={value.allowed_keywords}
                    onChange={(next) => onChange({ ...value, allowed_keywords: next })}
                    emptyHint="No keywords exist yet. Add them under Settings > Keywords."
                />
            )}

            {/* A tenant covering a single seat has nothing to divide up, so the
                control is replaced by a line saying so rather than offering a
                choice of one. */}
            {seatCount > 1 ? (
                <>
                    <div className="border-t border-gray-100" />
                    <Toggle
                        label="Allow all constituencies"
                        hint="Off: pick which assembly seats this user covers across Mentions, News, Candidates and the maps."
                        checked={value.allow_all_constituencies}
                        onChange={(next) => onChange({
                            ...value,
                            allow_all_constituencies: next,
                            allowed_constituencies: next ? [] : value.allowed_constituencies
                        })}
                    />
                    {!value.allow_all_constituencies && (
                        <MultiSelect
                            options={options.constituencies}
                            selected={value.allowed_constituencies}
                            onChange={(next) => onChange({ ...value, allowed_constituencies: next })}
                            emptyHint="This tenant has no assembly segments configured."
                        />
                    )}
                </>
            ) : seatLabel ? (
                <>
                    <div className="border-t border-gray-100" />
                    <p className="text-[11px] text-gray-500">
                        This tenant covers a single seat — <span className="font-medium text-gray-700">{seatLabel}</span> —
                        so there is nothing to divide between users.
                    </p>
                </>
            ) : null}

            {restricted && (
                <p className="text-[11px] text-gray-400">
                    Records with no profile, keyword or location recorded on them stay visible to everyone.
                </p>
            )}
        </div>
    );
};

export const EMPTY_SCOPE = {
    allow_all_profiles: true,
    allowed_profiles: [],
    allow_all_keywords: true,
    allowed_keywords: [],
    allow_all_constituencies: true,
    allowed_constituencies: [],
};

export const scopeFromUser = (user) => ({
    allow_all_profiles: user?.allow_all_profiles !== false,
    allowed_profiles: Array.isArray(user?.allowed_profiles) ? user.allowed_profiles : [],
    allow_all_keywords: user?.allow_all_keywords !== false,
    allowed_keywords: Array.isArray(user?.allowed_keywords) ? user.allowed_keywords : [],
    allow_all_constituencies: user?.allow_all_constituencies !== false,
    allowed_constituencies: Array.isArray(user?.allowed_constituencies) ? user.allowed_constituencies : [],
});

export default DataScopeFields;
