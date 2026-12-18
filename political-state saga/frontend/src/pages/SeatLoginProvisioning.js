/**
 * SeatLoginProvisioning — create a constituency login from the tenant's roster.
 *
 * Why this is a screen and not a dialog: the seat list runs to dozens of rows for
 * a state party, an MP seat needs a multi-select of assembly segments, and the
 * generated password has to be shown and copied before the screen closes. That
 * does not fit in a dialog, and the existing user form already set the precedent
 * of taking the whole page.
 *
 * The admin never types a seat name. They pick a roster row; the backend derives
 * the scope from it. Typing it would mean one misspelling produces a login that
 * can see nothing, and that failure is silent — the user signs in fine and every
 * screen is just empty.
 */
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
    ArrowLeft, Search, UserPlus, Copy, Check, AlertTriangle, Landmark, MapPin,
} from 'lucide-react';
import { toast } from 'sonner';
import api from '../lib/api';
import { roleLabel } from '../lib/roles';

const SEAT_LABEL = { mla: 'MLA', mp: 'MP' };

/** A suggested address, never an imposed one — the admin can always overwrite it. */
const suggestEmail = (label) => {
    const slug = String(label || '')
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[^a-z0-9]+/g, '.')
        .replace(/^\.+|\.+$/g, '');
    return slug ? `${slug}@saga.com` : '';
};

const SeatLoginProvisioning = ({ roles = [], onBack, onProvisioned }) => {
    const [loading, setLoading] = useState(true);
    const [seats, setSeats] = useState([]);
    const [constituencies, setConstituencies] = useState([]);
    const [geography, setGeography] = useState(null);
    const [search, setSearch] = useState('');
    const [kindFilter, setKindFilter] = useState('all');

    const [selected, setSelected] = useState(null);
    const [email, setEmail] = useState('');
    const [fullName, setFullName] = useState('');
    const [role, setRole] = useState('');
    const [pickedACs, setPickedACs] = useState([]);
    const [acSearch, setAcSearch] = useState('');
    const [submitting, setSubmitting] = useState(false);

    // Shown once, after a successful provision. Never re-fetchable.
    const [result, setResult] = useState(null);
    const [copied, setCopied] = useState(false);

    // Only non-admin roles are offered: the backend refuses an admin role for a
    // seat login (an admin sees the whole tenant, so the seat scope is discarded),
    // and offering a choice that will be rejected is worse than not offering it.
    const assignableRoles = useMemo(
        () => roles.filter((r) => r.base_role !== 'admin'),
        [roles],
    );

    useEffect(() => {
        if (!role && assignableRoles.length) {
            const seatRole = assignableRoles.find((r) => r.slug === 'constituency');
            setRole((seatRole || assignableRoles[0]).slug);
        }
    }, [assignableRoles, role]);

    const load = useCallback(async () => {
        try {
            setLoading(true);
            const res = await api.get('/rbac/provisionable-seats');
            setSeats(res.data?.seats || []);
            setConstituencies(res.data?.constituencies || []);
            setGeography(res.data?.geography || null);
        } catch (error) {
            toast.error(error.response?.data?.message || 'Could not load the roster.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { load(); }, [load]);

    const filteredSeats = useMemo(() => {
        const term = search.trim().toLowerCase();
        return seats.filter((s) => {
            if (kindFilter !== 'all' && s.seat_kind !== kindFilter) return false;
            if (!term) return true;
            return [s.label, s.constituency, s.district, s.party, s.role]
                .filter(Boolean)
                .some((v) => String(v).toLowerCase().includes(term));
        });
    }, [seats, search, kindFilter]);

    const filteredACs = useMemo(() => {
        const term = acSearch.trim().toLowerCase();
        if (!term) return constituencies;
        return constituencies.filter((c) => (
            String(c.label).toLowerCase().includes(term)
            || String(c.sublabel || '').toLowerCase().includes(term)
        ));
    }, [constituencies, acSearch]);

    const pickSeat = (seat) => {
        if (seat.existing_login) return;
        setSelected(seat);
        setFullName(seat.label || '');
        setEmail(suggestEmail(seat.label));
        setPickedACs([]);
        setAcSearch('');
    };

    const toggleAC = (name) => {
        setPickedACs((prev) => (
            prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]
        ));
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        if (!selected) return;
        if (!email.trim()) {
            toast.error('An email address is required — it is the login.');
            return;
        }
        if (selected.seat_kind === 'mp' && pickedACs.length === 0) {
            toast.error('Pick the assembly segments this MP login should cover.');
            return;
        }

        try {
            setSubmitting(true);
            const res = await api.post('/rbac/users/provision', {
                entity_key: selected.entity_key,
                email: email.trim(),
                full_name: fullName.trim() || undefined,
                role: role || undefined,
                allowed_constituencies: selected.seat_kind === 'mp' ? pickedACs : undefined,
            });
            setResult(res.data);
            toast.success(`${res.data.full_name} can now sign in.`);
            if (onProvisioned) await onProvisioned();
            await load();
        } catch (error) {
            toast.error(error.response?.data?.message || 'Could not provision the login.');
        } finally {
            setSubmitting(false);
        }
    };

    const copyPassword = async () => {
        try {
            await navigator.clipboard.writeText(result.temporary_password);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch (_) {
            toast.error('Could not copy — select the password and copy it manually.');
        }
    };

    const startAnother = () => {
        setResult(null);
        setSelected(null);
        setCopied(false);
    };

    /* ── The one-time password hand-off ─────────────────────────────────────── */
    if (result) {
        return (
            <div className="p-6 max-w-3xl mx-auto">
                <button onClick={onBack} className="flex items-center gap-2 text-sm text-gray-600 hover:text-gray-900 mb-6">
                    <ArrowLeft size={16} /> Back to Access Management
                </button>

                <div className="bg-white border border-gray-200 rounded-xl p-6 shadow-sm">
                    <div className="flex items-start gap-3 mb-5">
                        <div className="p-2 bg-green-50 rounded-lg"><Check size={20} className="text-green-600" /></div>
                        <div>
                            <h2 className="text-lg font-semibold text-gray-900">{result.full_name} can now sign in</h2>
                            <p className="text-sm text-gray-500 mt-0.5">
                                {SEAT_LABEL[result.seat_kind] || 'Seat'} login · {result.allowed_constituencies?.length || 0} constituenc
                                {(result.allowed_constituencies?.length || 0) === 1 ? 'y' : 'ies'} · {roleLabel(result.role)}
                            </p>
                        </div>
                    </div>

                    <dl className="text-sm divide-y divide-gray-100 mb-5">
                        <div className="flex justify-between py-2">
                            <dt className="text-gray-500">Email (this is the login)</dt>
                            <dd className="font-medium text-gray-900">{result.email}</dd>
                        </div>
                        <div className="flex justify-between py-2">
                            <dt className="text-gray-500">Can see records from</dt>
                            <dd className="font-medium text-gray-900 text-right max-w-sm">
                                {(result.allowed_constituencies || []).join(', ') || '—'}
                            </dd>
                        </div>
                    </dl>

                    {/* The password is not stored in readable form and is not in the
                        history log. Once this screen is left it cannot be shown again. */}
                    <div className="border border-amber-200 bg-amber-50 rounded-lg p-4">
                        <div className="flex items-start gap-2 mb-3">
                            <AlertTriangle size={16} className="text-amber-600 mt-0.5 shrink-0" />
                            <p className="text-sm text-amber-900">
                                <span className="font-semibold">Copy this password now.</span> It is shown once and is not
                                stored anywhere readable. If it is lost, the account needs a password reset.
                            </p>
                        </div>
                        <div className="flex items-center gap-2">
                            <code className="flex-1 px-3 py-2 bg-white border border-amber-300 rounded font-mono text-sm break-all">
                                {result.temporary_password}
                            </code>
                            <button
                                type="button"
                                onClick={copyPassword}
                                className="flex items-center gap-1.5 px-3 py-2 bg-amber-600 text-white rounded text-sm font-medium hover:bg-amber-700 shrink-0"
                            >
                                {copied ? <Check size={14} /> : <Copy size={14} />}
                                {copied ? 'Copied' : 'Copy'}
                            </button>
                        </div>
                    </div>

                    <div className="flex gap-3 mt-6">
                        <button onClick={startAnother} className="px-4 py-2.5 border border-gray-300 text-gray-700 rounded-lg text-sm font-medium hover:bg-gray-50">
                            Provision another
                        </button>
                        <button onClick={onBack} className="px-4 py-2.5 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700">
                            Done
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="p-6 max-w-7xl mx-auto">
            <button onClick={onBack} className="flex items-center gap-2 text-sm text-gray-600 hover:text-gray-900 mb-6">
                <ArrowLeft size={16} /> Back to Access Management
            </button>

            <div className="mb-6">
                <h1 className="text-2xl font-bold text-gray-900">Provision a constituency login</h1>
                <p className="text-sm text-gray-500 mt-1">
                    Pick a seat from this tenant&apos;s roster. The login is scoped to that seat automatically, using the
                    constituency spelling the location tagger actually writes.
                </p>
            </div>

            {loading ? (
                <div className="text-sm text-gray-500">Loading the roster…</div>
            ) : seats.length === 0 ? (
                <div className="bg-white border border-gray-200 rounded-xl p-8 text-center">
                    <Landmark size={28} className="mx-auto text-gray-300 mb-3" />
                    <p className="text-sm font-medium text-gray-900">No seats on the roster yet</p>
                    <p className="text-sm text-gray-500 mt-1 max-w-md mx-auto">
                        A login can only be provisioned for a roster entry that is a person, is active, and records an
                        MLA or MP role (or a constituency). The roster is managed by the super admin.
                    </p>
                </div>
            ) : (
                <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
                    {/* ── Seat picker ─────────────────────────────────────────── */}
                    <div className="lg:col-span-3">
                        <div className="flex flex-col sm:flex-row gap-3 mb-4">
                            <div className="relative flex-1">
                                <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                                <input
                                    value={search}
                                    onChange={(e) => setSearch(e.target.value)}
                                    placeholder="Search by name, seat, district or party"
                                    className="w-full pl-9 pr-3 py-2.5 border border-gray-300 rounded-lg text-sm"
                                />
                            </div>
                            <select
                                value={kindFilter}
                                onChange={(e) => setKindFilter(e.target.value)}
                                className="px-3 py-2.5 border border-gray-300 rounded-lg text-sm"
                            >
                                <option value="all">All seats</option>
                                <option value="mla">MLA only</option>
                                <option value="mp">MP only</option>
                            </select>
                        </div>

                        <div className="bg-white border border-gray-200 rounded-xl divide-y divide-gray-100 max-h-[32rem] overflow-y-auto">
                            {filteredSeats.length === 0 ? (
                                <p className="p-6 text-sm text-gray-500 text-center">No seat matches that search.</p>
                            ) : filteredSeats.map((seat) => {
                                const taken = !!seat.existing_login;
                                const isSelected = selected?.entity_key === seat.entity_key;
                                return (
                                    <button
                                        key={seat.entity_key}
                                        type="button"
                                        onClick={() => pickSeat(seat)}
                                        disabled={taken}
                                        className={`w-full text-left px-4 py-3 flex items-start justify-between gap-3 transition-colors ${
                                            isSelected ? 'bg-indigo-50' : taken ? 'bg-gray-50 cursor-not-allowed' : 'hover:bg-gray-50'
                                        }`}
                                    >
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-2">
                                                <span className={`text-sm font-medium ${taken ? 'text-gray-400' : 'text-gray-900'}`}>
                                                    {seat.label}
                                                </span>
                                                <span className="px-1.5 py-0.5 bg-gray-100 text-gray-600 rounded text-[11px] font-semibold">
                                                    {SEAT_LABEL[seat.seat_kind]}
                                                </span>
                                                {/* A row generated from election results has not been
                                                    checked by a human — say so rather than implying it has. */}
                                                {seat.derived && (
                                                    <span className="px-1.5 py-0.5 bg-amber-100 text-amber-700 rounded text-[11px] font-medium">
                                                        unverified
                                                    </span>
                                                )}
                                            </div>
                                            <p className="text-xs text-gray-500 mt-0.5 truncate">
                                                {[seat.constituency, seat.district, seat.party?.toUpperCase()].filter(Boolean).join(' · ') || seat.role || '—'}
                                            </p>
                                            {taken && (
                                                <p className="text-xs text-gray-400 mt-1">
                                                    Already has a login: {seat.existing_login.email}
                                                </p>
                                            )}
                                        </div>
                                        {isSelected && <Check size={16} className="text-indigo-600 shrink-0 mt-0.5" />}
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    {/* ── Account fields ─────────────────────────────────────── */}
                    <div className="lg:col-span-2">
                        {!selected ? (
                            <div className="bg-white border border-gray-200 rounded-xl p-6 text-sm text-gray-500">
                                Pick a seat to set up its login.
                            </div>
                        ) : (
                            <form onSubmit={handleSubmit} className="bg-white border border-gray-200 rounded-xl p-5 space-y-4">
                                <div>
                                    <p className="text-sm font-semibold text-gray-900">{selected.label}</p>
                                    <p className="text-xs text-gray-500 mt-0.5">
                                        {SEAT_LABEL[selected.seat_kind]}
                                        {selected.constituency ? ` · ${selected.constituency}` : ''}
                                    </p>
                                </div>

                                <div>
                                    <label className="block text-xs font-medium text-gray-700 mb-1">Full name</label>
                                    <input
                                        value={fullName}
                                        onChange={(e) => setFullName(e.target.value)}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                                    />
                                    <p className="text-[11px] text-gray-400 mt-1">
                                        Defaults to the roster name. Change it if a staffer holds the login.
                                    </p>
                                </div>

                                <div>
                                    <label className="block text-xs font-medium text-gray-700 mb-1">
                                        Email <span className="text-red-500">*</span>
                                    </label>
                                    <input
                                        type="email"
                                        value={email}
                                        onChange={(e) => setEmail(e.target.value)}
                                        required
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                                    />
                                    <p className="text-[11px] text-gray-400 mt-1">This is the login. The suggestion is only a suggestion.</p>
                                </div>

                                <div>
                                    <label className="block text-xs font-medium text-gray-700 mb-1">Role</label>
                                    <select
                                        value={role}
                                        onChange={(e) => setRole(e.target.value)}
                                        className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                                    >
                                        {assignableRoles.map((r) => (
                                            <option key={r.slug} value={r.slug}>{r.name || roleLabel(r.slug)}</option>
                                        ))}
                                    </select>
                                    <p className="text-[11px] text-gray-400 mt-1">
                                        Administrator roles are not offered: an administrator sees the whole tenant, so the
                                        seat scope would be discarded.
                                    </p>
                                </div>

                                {selected.seat_kind === 'mla' ? (
                                    <div className="bg-gray-50 border border-gray-200 rounded-lg p-3">
                                        <p className="text-xs font-medium text-gray-700 flex items-center gap-1.5">
                                            <MapPin size={13} /> Scoped to {selected.constituency || '—'}
                                        </p>
                                        <p className="text-[11px] text-gray-500 mt-1">
                                            Taken from the roster, so it matches the spelling the location tagger writes.
                                        </p>
                                    </div>
                                ) : (
                                    <div>
                                        <label className="block text-xs font-medium text-gray-700 mb-1">
                                            Assembly segments this MP covers <span className="text-red-500">*</span>
                                        </label>
                                        {/* No parliamentary-to-assembly mapping exists in this product
                                            (decision D4), so the admin picks the segments rather than
                                            the product guessing them. */}
                                        <p className="text-[11px] text-gray-500 mb-2">
                                            A parliamentary seat covers several assembly segments and this product does not hold
                                            that mapping, so pick them here.
                                        </p>
                                        <input
                                            value={acSearch}
                                            onChange={(e) => setAcSearch(e.target.value)}
                                            placeholder="Filter segments"
                                            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm mb-2"
                                        />
                                        <div className="border border-gray-200 rounded-lg max-h-48 overflow-y-auto divide-y divide-gray-100">
                                            {filteredACs.length === 0 ? (
                                                <p className="p-3 text-xs text-gray-500">
                                                    This tenant has no configured geography, so there are no segments to pick.
                                                </p>
                                            ) : filteredACs.map((c) => (
                                                <label key={c.id} className="flex items-center gap-2 px-3 py-2 text-sm cursor-pointer hover:bg-gray-50">
                                                    <input
                                                        type="checkbox"
                                                        checked={pickedACs.includes(c.id)}
                                                        onChange={() => toggleAC(c.id)}
                                                        className="rounded border-gray-300"
                                                    />
                                                    <span className="text-gray-900">{c.label}</span>
                                                    {c.sublabel && <span className="text-xs text-gray-400">{c.sublabel}</span>}
                                                </label>
                                            ))}
                                        </div>
                                        <p className="text-[11px] text-gray-500 mt-1.5">{pickedACs.length} selected</p>
                                    </div>
                                )}

                                <button
                                    type="submit"
                                    disabled={submitting}
                                    className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700 disabled:opacity-50"
                                >
                                    <UserPlus size={15} />
                                    {submitting ? 'Creating…' : 'Create login'}
                                </button>
                            </form>
                        )}

                        {geography && !geography.total_constituencies && (
                            <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-3 mt-3">
                                This tenant has no geography configured, so a seat scope cannot be checked against it. The
                                login will still be created, but verify the seat spelling before relying on it.
                            </p>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
};

/**
 * Exported for tests/settingsDiagnosticsPanels.test.js. There is no jsdom suite here, so
 * the pure helpers are asserted directly rather than through a rendered screen.
 */
export const helpers = { suggestEmail, SEAT_LABEL };

export default SeatLoginProvisioning;
