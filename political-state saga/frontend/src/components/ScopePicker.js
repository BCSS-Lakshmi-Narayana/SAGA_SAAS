import React, { useMemo, useState } from 'react';
import { Search, Check, X } from 'lucide-react';

/**
 * The two controls the Access Management assignment sections are built from: an
 * allow-all switch, and a searchable multi-select that only appears once the
 * switch is off.
 *
 * Shared so the data scopes (profiles / keywords / constituencies) and the
 * dashboard widget list behave identically — same defaults, same search, same
 * "N selected" affordance — rather than drifting apart as separate copies.
 */
export const MultiSelect = ({ options, selected, onChange, emptyHint }) => {
    const [search, setSearch] = useState('');

    const groups = useMemo(() => {
        const term = search.trim().toLowerCase();
        const matching = term
            ? options.filter((o) => `${o.label} ${o.sublabel || ''}`.toLowerCase().includes(term))
            : options;
        const order = [];
        const byGroup = {};
        matching.forEach((o) => {
            const key = o.group || '';
            if (!byGroup[key]) { byGroup[key] = []; order.push(key); }
            byGroup[key].push(o);
        });
        return order.map((g) => ({ group: g || null, items: byGroup[g] }));
    }, [options, search]);

    const toggle = (id) => {
        onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
    };

    if (options.length === 0) {
        return (
            <div className="rounded-lg border border-dashed border-gray-200 px-3 py-4 text-xs text-gray-500 text-center">
                {emptyHint}
            </div>
        );
    }

    return (
        <div className="border border-gray-200 rounded-lg">
            <div className="flex items-center gap-2 px-2.5 py-2 border-b border-gray-100">
                <Search size={13} className="text-gray-400 shrink-0" />
                <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search…"
                    className="w-full text-xs outline-none"
                />
                <span className="text-[11px] text-gray-400 shrink-0">{selected.length} selected</span>
            </div>
            <div className="max-h-44 overflow-y-auto p-1.5 space-y-2">
                {groups.length === 0 && (
                    <p className="text-xs text-gray-400 text-center py-3">Nothing matches “{search}”.</p>
                )}
                {groups.map(({ group, items }) => (
                    <div key={group || 'ungrouped'}>
                        {group && (
                            <p className="text-[10px] font-bold uppercase tracking-wide text-gray-400 px-1 mb-1">{group}</p>
                        )}
                        <div className="flex flex-wrap gap-1.5">
                            {items.map((o) => {
                                const on = selected.includes(o.id);
                                return (
                                    <button
                                        key={o.id}
                                        type="button"
                                        onClick={() => toggle(o.id)}
                                        title={o.sublabel || o.label}
                                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] border max-w-full ${on
                                            ? 'bg-indigo-50 border-indigo-200 text-indigo-700 font-semibold'
                                            : 'bg-white border-gray-200 text-gray-600 hover:border-gray-300'}`}
                                    >
                                        {on ? <Check size={10} className="shrink-0" /> : null}
                                        <span className="truncate">{o.label}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                ))}
            </div>
            {selected.length > 0 && (
                <div className="flex items-center justify-end px-2 py-1.5 border-t border-gray-100">
                    <button
                        type="button"
                        onClick={() => onChange([])}
                        className="inline-flex items-center gap-1 text-[11px] text-gray-500 hover:text-rose-600"
                    >
                        <X size={11} /> Clear selection
                    </button>
                </div>
            )}
        </div>
    );
};

export const Toggle = ({ checked, onChange, label, hint }) => (
    <div className="flex items-start justify-between gap-3">
        <div>
            <p className="text-sm font-medium text-gray-800">{label}</p>
            <p className="text-[11px] text-gray-500">{hint}</p>
        </div>
        <button
            type="button"
            role="switch"
            aria-checked={checked}
            onClick={() => onChange(!checked)}
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${checked ? 'bg-indigo-600' : 'bg-gray-300'}`}
        >
            <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${checked ? 'translate-x-[18px]' : 'translate-x-[3px]'}`} />
        </button>
    </div>
);
