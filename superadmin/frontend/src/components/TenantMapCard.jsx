import React, { useState, useMemo } from 'react';
import axios from 'axios';
import { Map as MapIcon, Save, Loader2, Check, Landmark, User2 } from 'lucide-react';
import MapPicker from './MapPicker';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';
const authHeaders = () => ({ Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` });

/**
 * TenantMapCard — view / change an existing tenant's constituency map.
 * Shown in TenantDetail → Configuration (political tenants only).
 *
 * Props: tenant, type ('political'), onSaved, showToast
 */
export default function TenantMapCard({ tenant, type, onSaved, showToast }) {
  const lc = tenant?.location_config || {};
  const current = useMemo(() => ({
    state_slug: lc.state_slug || '',
    level: lc.constituency_level || 'pc',
    constituency: lc.selected_constituency || lc.region_name || '',
  }), [lc.state_slug, lc.constituency_level, lc.selected_constituency, lc.region_name]);

  const [sel, setSel] = useState(null);      // new selection (null until user picks)
  const [saving, setSaving] = useState(false);

  if (type !== 'political') return null;

  const hasCurrent = !!current.state_slug && !!current.constituency;
  const dirty = sel && (sel.state_slug !== current.state_slug || sel.constituency !== current.constituency || sel.level !== current.level);

  const save = async () => {
    if (!sel) return;
    setSaving(true);
    try {
      await axios.put(`${API_URL}/api/tenants/${tenant.id}/${type}/location`, {
        state_slug: sel.state_slug,
        level: sel.level,
        constituency: sel.constituency,
      }, { headers: authHeaders() });
      showToast && showToast('Constituency map updated');
      onSaved && onSaved();
    } catch (err) {
      showToast && showToast(err.response?.data?.message || 'Failed to update map', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-2xl border border-gray-200 bg-white overflow-hidden">
      <div className="flex items-center justify-between flex-wrap gap-3 px-5 py-4 border-b border-gray-100">
        <div className="flex items-center gap-2.5">
          <div className="h-10 w-10 rounded-xl bg-[#033A66]/10 flex items-center justify-center">
            <MapIcon className="h-5 w-5 text-[#033A66]" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-gray-800">Constituency Map</h3>
            <p className="text-xs text-gray-500">View or change the state map &amp; seat assigned to this tenant. Changes re-tag future grievances.</p>
          </div>
        </div>
        <button onClick={save} disabled={!dirty || saving}
          className="flex items-center gap-1.5 px-5 py-2 rounded-xl text-sm font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition disabled:opacity-50">
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} {saving ? 'Saving…' : 'Save Map'}
        </button>
      </div>

      {/* Current assignment banner */}
      <div className="px-5 py-3 bg-gray-50 border-b border-gray-100 text-sm flex items-center gap-2 flex-wrap">
        <span className="text-gray-400 font-bold text-xs uppercase tracking-wider">Currently:</span>
        {hasCurrent ? (
          <span className="flex items-center gap-1.5 font-semibold text-gray-700">
            {current.level === 'pc' ? <Landmark className="h-4 w-4 text-[#033A66]" /> : <User2 className="h-4 w-4 text-[#033A66]" />}
            {current.constituency}
            <span className="text-gray-400 font-normal">· {lc.state_name || lc.state_slug} · {current.level === 'pc' ? 'MP (Lok Sabha)' : 'MLA (Assembly)'} · {(lc.assembly_segments?.length || 0)} AC(s)</span>
          </span>
        ) : (
          <span className="text-amber-600 font-semibold">No map assigned yet — pick one below.</span>
        )}
        {dirty && (
          <span className="ml-auto flex items-center gap-1 text-emerald-600 text-xs font-bold">
            <Check className="h-3.5 w-3.5" /> New: {sel.label} ({sel.assembly_segments?.length || 0} AC) — unsaved
          </span>
        )}
      </div>

      <div className="p-4">
        <MapPicker
          key={tenant.id}
          value={hasCurrent ? current : undefined}
          product={type}
          onSelect={(s) => setSel(s)}
        />
      </div>
    </div>
  );
}
