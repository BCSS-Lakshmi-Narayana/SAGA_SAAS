import React from 'react';
import { MultiSelect, Toggle } from './ScopePicker';

/**
 * Which cards this user sees on /dashboard.
 *
 * Deliberately separate from the data scopes: those decide which RECORDS reach
 * a user, this only decides which CARDS are laid out for them. A user can be
 * shown every widget and still see only their own constituency's numbers inside
 * them — the two settings compose rather than overlap.
 *
 * The option list comes from the backend already filtered to the tenant's type,
 * so a state party is never offered the single-leader card and a politician is
 * never offered the statewide leaderboard.
 */
const DashboardWidgetFields = ({ value, onChange, options }) => {
    const widgets = options.widgets || [];

    return (
        <div className="space-y-3 rounded-lg border border-gray-200 p-3">
            <p className="text-xs font-semibold text-gray-600">Dashboard widgets</p>

            <Toggle
                label="Show all widgets"
                hint="Off: pick exactly which cards appear on this user's dashboard."
                checked={value.allow_all_widgets}
                onChange={(next) => onChange({
                    ...value,
                    allow_all_widgets: next,
                    // Switching off starts from everything ticked rather than
                    // nothing: an admin narrowing a dashboard almost always
                    // wants to remove a card or two, not rebuild it from empty.
                    enabled_widgets: next ? [] : (value.enabled_widgets.length > 0
                        ? value.enabled_widgets
                        : widgets.map((w) => w.id))
                })}
            />

            {!value.allow_all_widgets && (
                <>
                    <MultiSelect
                        options={widgets}
                        selected={value.enabled_widgets}
                        onChange={(next) => onChange({ ...value, enabled_widgets: next })}
                        emptyHint="No dashboard widgets are available for this tenant."
                    />
                    {value.enabled_widgets.length === 0 && widgets.length > 0 && (
                        <p className="text-[11px] text-amber-700">
                            Nothing selected — this user's dashboard will be empty.
                        </p>
                    )}
                </>
            )}
        </div>
    );
};

export const EMPTY_WIDGETS = {
    allow_all_widgets: true,
    enabled_widgets: [],
};

export const widgetsFromUser = (user) => ({
    allow_all_widgets: user?.allow_all_widgets !== false,
    enabled_widgets: Array.isArray(user?.enabled_widgets) ? user.enabled_widgets : [],
});

export default DashboardWidgetFields;
