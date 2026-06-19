import React, { useEffect, useState } from 'react';
import { Gavel, Image, Video, Hash, X } from 'lucide-react';
import inf, { API_URL } from './api';

const ORANGE = '#E05F27';
const MEDIA_ICON = { topic: Hash, image: Image, video: Video };

const Auctions = () => {
  const [campaigns, setCampaigns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [bidFor, setBidFor] = useState(null);
  const [err, setErr] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const res = await inf.get('/campaigns');
      setCampaigns(res.data.campaigns || []);
      setErr('');
    } catch (e) {
      setErr(e.response?.data?.message || 'Could not load auctions.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const accept = async (c) => {
    if (!window.confirm(`Accept this fixed-price offer of ₹${Number(c.fixedAmount || 0).toLocaleString()}?`)) return;
    await inf.post(`/campaigns/${c._id}/accept`, {});
    load();
  };

  if (loading) return <div className="text-gray-400 text-sm">Loading auctions…</div>;
  if (err) return <div className="text-red-500 text-sm">{err}</div>;
  if (!campaigns.length) return <div className="text-gray-400 text-sm">No open auctions right now.</div>;

  return (
    <div className="space-y-4">
      {campaigns.map((c) => {
        const Icon = MEDIA_ICON[c.mediaType] || Hash;
        return (
          <div key={c._id} className="bg-white rounded-xl border border-gray-100 p-5">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 rounded-lg flex items-center justify-center bg-gray-50">
                  <Icon className="h-5 w-5 text-gray-500" />
                </div>
                <div>
                  <h3 className="font-bold text-gray-800">{c.title}</h3>
                  <p className="text-sm text-gray-500 mt-0.5">{c.description}</p>
                  <div className="flex flex-wrap gap-2 mt-2">
                    {(c.platforms || []).map((p) => (
                      <span key={p} className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">{p}</span>
                    ))}
                  </div>
                </div>
              </div>
              <div className="text-right flex-shrink-0">
                {c.offerType === 'fixed' ? (
                  <>
                    <p className="text-xs text-gray-400">Fixed payout</p>
                    <p className="font-bold text-gray-800">₹{Number(c.fixedAmount || 0).toLocaleString()}</p>
                  </>
                ) : (
                  c.budgetMax > 0 && <>
                    <p className="text-xs text-gray-400">Budget up to</p>
                    <p className="font-bold text-gray-800">₹{c.budgetMax.toLocaleString()}</p>
                  </>
                )}
                {c.targetReach > 0 && <p className="text-[11px] text-gray-400 mt-1">Target {Number(c.targetReach).toLocaleString()} reach</p>}
                {c.deadline && <p className="text-[11px] text-gray-400 mt-1">Due {new Date(c.deadline).toLocaleDateString()}</p>}
              </div>
            </div>

            {(c.assets || []).length > 0 && (
              <div className="flex flex-wrap gap-2 mt-3">
                {c.assets.map((a, i) => (
                  <a key={i} href={`${API_URL}${a.url}`} target="_blank" rel="noreferrer"
                    className="text-xs font-medium px-2 py-1 rounded bg-blue-50 text-blue-700 hover:underline">
                    {a.type === 'video' ? '🎬' : '🖼️'} {a.originalName || 'content'}
                  </a>
                ))}
              </div>
            )}

            <div className="flex items-center justify-between mt-4 pt-4 border-t border-gray-50">
              {c.offerType === 'fixed' ? (
                <>
                  {c.myBid ? (
                    <p className="text-sm text-green-600 font-semibold">Offer accepted · {c.myBid.status}</p>
                  ) : <span className="text-xs text-gray-400">Fixed-price offer</span>}
                  {!c.myBid && (
                    <button onClick={() => accept(c)}
                      className="h-9 px-4 rounded-lg font-bold text-xs text-white flex items-center gap-2" style={{ background: ORANGE }}>
                      <Gavel className="h-4 w-4" /> Accept offer
                    </button>
                  )}
                </>
              ) : (
                <>
                  {c.myBid ? (
                    <p className="text-sm text-green-600 font-semibold">
                      Your bid: ₹{Number(c.myBid.amount).toLocaleString()} · {c.myBid.status}
                    </p>
                  ) : <span className="text-xs text-gray-400">No bid placed yet</span>}
                  <button onClick={() => setBidFor(c)}
                    className="h-9 px-4 rounded-lg font-bold text-xs text-white flex items-center gap-2" style={{ background: ORANGE }}>
                    <Gavel className="h-4 w-4" /> {c.myBid ? 'Update bid' : 'Place bid'}
                  </button>
                </>
              )}
            </div>
          </div>
        );
      })}

      {bidFor && <BidModal campaign={bidFor} onClose={() => setBidFor(null)} onDone={() => { setBidFor(null); load(); }} />}
    </div>
  );
};

const BidModal = ({ campaign, onClose, onDone }) => {
  const existing = campaign.myBid || {};
  const [amount, setAmount] = useState(existing.amount || '');
  const [note, setNote] = useState(existing.note || '');
  const [declaredFollowers, setF] = useState(existing.declaredFollowers || '');
  const [declaredLikes, setL] = useState(existing.declaredLikes || '');
  const [declaredComments, setC] = useState(existing.declaredComments || '');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setErr('');
    try {
      await inf.post(`/campaigns/${campaign._id}/bid`, {
        amount, note, declaredFollowers, declaredLikes, declaredComments,
      });
      onDone();
    } catch (e2) {
      setErr(e2.response?.data?.message || 'Failed to place bid.');
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <form onClick={(e) => e.stopPropagation()} onSubmit={submit}
        className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-gray-800">Bid on “{campaign.title}”</h3>
          <button type="button" onClick={onClose} className="text-gray-300 hover:text-gray-600"><X className="h-5 w-5" /></button>
        </div>
        <p className="text-xs text-gray-400">Your bid and declared reach are visible only to the admin.</p>

        <Num label="Bid amount (₹)" value={amount} onChange={setAmount} required />
        <div className="grid grid-cols-3 gap-2">
          <Num label="Followers" value={declaredFollowers} onChange={setF} />
          <Num label="Avg likes" value={declaredLikes} onChange={setL} />
          <Num label="Avg comments" value={declaredComments} onChange={setC} />
        </div>
        <div className="space-y-1.5">
          <label className="text-xs font-bold text-gray-500 uppercase tracking-widest">Note (optional)</label>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2}
            className="w-full text-sm border border-gray-100 rounded-xl p-3 bg-gray-50/50" />
        </div>
        {err && <p className="text-sm text-red-500">{err}</p>}
        <button type="submit" disabled={saving}
          className="w-full h-10 rounded-xl font-bold text-xs text-white disabled:opacity-60" style={{ background: ORANGE }}>
          {saving ? 'Submitting…' : 'Submit bid'}
        </button>
      </form>
    </div>
  );
};

const Num = ({ label, value, onChange, required }) => (
  <div className="space-y-1.5">
    <label className="text-xs font-bold text-gray-500 uppercase tracking-widest">{label}</label>
    <input type="number" min={0} value={value} required={required} onChange={(e) => onChange(e.target.value)}
      className="w-full h-10 px-3 text-sm border border-gray-100 rounded-xl bg-gray-50/50 focus:outline-none focus:ring-2 focus:ring-[#033A66]/10" />
  </div>
);

export default Auctions;
