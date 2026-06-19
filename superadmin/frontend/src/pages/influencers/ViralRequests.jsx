import React, { useEffect, useState } from 'react';
import { Megaphone, Check, X, MapPin, Target, IndianRupee, Rocket } from 'lucide-react';
import { axios, auth, ADMIN_BASE } from './adminApi';

const ORANGE = '#E05F27';
const STATUS_CLS = {
  pending: 'bg-amber-50 text-amber-700',
  open: 'bg-green-50 text-green-700',
  rejected: 'bg-red-50 text-red-600',
  cancelled: 'bg-gray-100 text-gray-400',
  assigned: 'bg-indigo-50 text-indigo-700',
  in_progress: 'bg-indigo-50 text-indigo-700',
  completed: 'bg-purple-50 text-purple-700',
};
const FILTERS = ['pending', 'open', 'rejected', 'all'];

const ViralRequests = () => {
  const [requests, setRequests] = useState([]);
  const [filter, setFilter] = useState('pending');
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const res = await axios.get(`${ADMIN_BASE}/viral-requests`, { ...auth(), params: { status: filter === 'all' ? undefined : filter } });
      setRequests(res.data.requests || []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); /* eslint-disable-next-line */ }, [filter]);

  const reject = async (r) => {
    const reason = window.prompt('Rejection reason (optional):') || '';
    await axios.post(`${ADMIN_BASE}/viral-requests/${r.type}/${r.id}/reject`, { reason }, auth());
    load();
  };

  return (
    <div className="p-6 space-y-5">
      <div className="flex items-center gap-2 flex-wrap">
        {FILTERS.map((f) => (
          <button key={f} onClick={() => setFilter(f)}
            className={`px-3 py-1.5 rounded-full text-xs font-bold capitalize transition ${filter === f ? 'text-white' : 'bg-gray-100 text-gray-500 hover:bg-gray-200'}`}
            style={filter === f ? { background: ORANGE } : {}}>{f === 'open' ? 'In auction' : f}</button>
        ))}
      </div>

      {loading ? <div className="text-gray-400 text-sm">Loading…</div>
        : !requests.length ? (
          <div className="flex flex-col items-center justify-center py-16 text-gray-300">
            <Megaphone className="h-10 w-10 mb-2" /><p className="text-sm">No requests in “{filter}”.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {requests.map((r) => (
              <RequestCard key={`${r.type}:${r.id}`} r={r} onReject={() => reject(r)} onApproved={load} />
            ))}
          </div>
        )}
    </div>
  );
};

const RequestCard = ({ r, onReject, onApproved }) => {
  const [budget, setBudget] = useState(r.approved_budget ?? r.budget ?? '');
  const [offerType, setOfferType] = useState(r.offer_type || 'auction');
  const [fixedAmount, setFixedAmount] = useState(r.fixed_amount ?? '');
  const [busy, setBusy] = useState(false);
  const isPending = r.status === 'pending';

  const approve = async () => {
    if (!window.confirm('Approve and publish this as an influencer auction?')) return;
    setBusy(true);
    try {
      await axios.post(`${ADMIN_BASE}/viral-requests/${r.type}/${r.id}/approve`, {
        tenant_id: r.tenant_id, tenant_name: r.tenant_name, title: r.title, description: r.description,
        content_type: r.content_type, target_platforms: r.target_platforms, target_reach: r.target_reach,
        deadline: r.deadline, budgetMax: budget, offerType, fixedAmount,
      }, auth());
      onApproved();
    } finally { setBusy(false); }
  };

  return (
    <div className="bg-white rounded-xl border border-gray-100 p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-bold text-gray-800">{r.title}</h3>
          <p className="text-xs text-gray-400 mt-0.5">{r.tenant_name || r.tenant_id} · <span className="capitalize">{r.type}</span> · {r.content_type || 'topic'}</p>
        </div>
        <span className={`text-[10px] font-bold uppercase px-2 py-1 rounded-full ${STATUS_CLS[r.status] || ''}`}>{r.status === 'open' ? 'In auction' : r.status}</span>
      </div>
      {r.description && <p className="text-sm text-gray-600 mt-2">{r.description}</p>}

      <div className="flex flex-wrap gap-2 mt-2">
        {(r.target_platforms || []).map((p) => (
          <span key={p} className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">{p}</span>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-2 mt-3 text-xs text-gray-500">
        {r.budget != null && <span className="flex items-center gap-1"><IndianRupee className="h-3 w-3" /> Requested ₹{Number(r.budget).toLocaleString()}</span>}
        {r.target_reach != null && <span className="flex items-center gap-1"><Target className="h-3 w-3" /> {Number(r.target_reach).toLocaleString()} reach</span>}
        {r.location && <span className="flex items-center gap-1"><MapPin className="h-3 w-3" /> {r.location}</span>}
      </div>

      {isPending ? (
        <div className="mt-4 pt-4 border-t border-gray-50 space-y-3">
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1">
              <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Offer type</span>
              <select value={offerType} onChange={(e) => setOfferType(e.target.value)} className={inp}>
                <option value="auction">Auction (bids)</option>
                <option value="fixed">Fixed price</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">{offerType === 'fixed' ? 'Fixed payout (₹)' : 'Budget max (₹)'}</span>
              {offerType === 'fixed'
                ? <input type="number" min={0} value={fixedAmount} onChange={(e) => setFixedAmount(e.target.value)} className={inp} />
                : <input type="number" min={0} value={budget} onChange={(e) => setBudget(e.target.value)} className={inp} />}
            </label>
          </div>
          <div className="flex gap-2">
            <button onClick={approve} disabled={busy}
              className="flex items-center gap-1 h-9 px-4 rounded-lg text-xs font-bold text-white disabled:opacity-60" style={{ background: ORANGE }}>
              <Rocket className="h-4 w-4" /> {busy ? 'Publishing…' : 'Approve → auction'}
            </button>
            <button onClick={onReject} disabled={busy}
              className="flex items-center gap-1 h-9 px-4 rounded-lg text-xs font-bold text-red-600 border border-red-200 hover:bg-red-50">
              <X className="h-4 w-4" /> Reject
            </button>
          </div>
        </div>
      ) : r.status === 'open' ? (
        <p className="mt-3 pt-3 border-t border-gray-50 text-xs text-green-600 flex items-center gap-1">
          <Check className="h-3.5 w-3.5" /> Approved · running as an auction{r.approved_budget ? ` (₹${Number(r.approved_budget).toLocaleString()}, ${r.offer_type})` : ''}
        </p>
      ) : r.status === 'rejected' && r.rejection_reason ? (
        <p className="mt-3 pt-3 border-t border-gray-50 text-xs text-red-500">Reason: {r.rejection_reason}</p>
      ) : null}
    </div>
  );
};

const inp = 'w-full h-9 px-2 text-sm border border-gray-100 rounded-lg bg-gray-50/50 focus:outline-none focus:ring-2 focus:ring-[#033A66]/10';

export default ViralRequests;
