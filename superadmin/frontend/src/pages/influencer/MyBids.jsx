import React, { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import inf from './api';

const STATUS_CLS = {
  Active: 'bg-blue-50 text-blue-700',
  Awarded: 'bg-green-50 text-green-700',
  Lost: 'bg-gray-100 text-gray-500',
  Withdrawn: 'bg-gray-100 text-gray-400',
};

const MyBids = () => {
  const [bids, setBids] = useState([]);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    const res = await inf.get('/bids');
    setBids(res.data.bids || []);
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  const withdraw = async (id) => {
    if (!window.confirm('Withdraw this bid?')) return;
    await inf.delete(`/bids/${id}`);
    load();
  };

  if (loading) return <div className="text-gray-400 text-sm">Loading…</div>;
  if (!bids.length) return <div className="text-gray-400 text-sm">You haven’t placed any bids yet.</div>;

  return (
    <div className="bg-white rounded-xl border border-gray-100 overflow-hidden">
      <table className="w-full text-sm">
        <thead className="bg-gray-50 text-gray-400 text-xs uppercase tracking-wider">
          <tr>
            <th className="text-left px-4 py-3 font-bold">Campaign</th>
            <th className="text-right px-4 py-3 font-bold">Amount</th>
            <th className="text-center px-4 py-3 font-bold">Status</th>
            <th className="px-4 py-3" />
          </tr>
        </thead>
        <tbody>
          {bids.map((b) => (
            <tr key={b._id} className="border-t border-gray-50">
              <td className="px-4 py-3 font-medium text-gray-700">{b.campaignId?.title || '—'}</td>
              <td className="px-4 py-3 text-right font-semibold text-gray-800">₹{Number(b.amount).toLocaleString()}</td>
              <td className="px-4 py-3 text-center">
                <span className={`text-[10px] font-bold uppercase px-2 py-1 rounded-full ${STATUS_CLS[b.status] || ''}`}>{b.status}</span>
              </td>
              <td className="px-4 py-3 text-right">
                {(b.status === 'Active') && (
                  <button onClick={() => withdraw(b._id)} className="text-gray-300 hover:text-red-500"><Trash2 className="h-4 w-4" /></button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

export default MyBids;
