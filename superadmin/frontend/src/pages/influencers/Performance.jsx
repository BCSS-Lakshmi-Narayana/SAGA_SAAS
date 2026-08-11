import React, { useEffect, useMemo, useState } from 'react';
import { BarChart3, TrendingUp, Heart, MessageCircle, FileStack, Eye } from 'lucide-react';
import { axios, auth, ADMIN_BASE, API_URL } from './adminApi';
import { useRegisterRefresh } from '../../components/PageRefresh';

const TENANT_TYPES = ['political', 'state', 'police'];

const Performance = () => {
  const [analytics, setAnalytics] = useState(null);
  const [posts, setPosts] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [tenants, setTenants] = useState([]);
  const [tenantFilter, setTenantFilter] = useState(''); // "type:id"
  const [loading, setLoading] = useState(true);

  const tenantParams = useMemo(() => {
    if (!tenantFilter) return {};
    const [tenantType, tenantId] = tenantFilter.split(':');
    return { tenantId, tenantType };
  }, [tenantFilter]);

  const tenantNameById = useMemo(() => {
    const m = new Map();
    tenants.forEach((t) => m.set(t.id, t.name || t.slug || t.id));
    return m;
  }, [tenants]);

  const load = async (isRefresh = false) => {
    // A background refresh must leave `loading` alone: flipping it swaps the
    // analytics the operator is reading for the full-page placeholder below.
    if (!isRefresh) setLoading(true);
    try {
      const qs = new URLSearchParams(tenantParams).toString();
      const [a, p, asg] = await Promise.all([
        axios.get(`${ADMIN_BASE}/analytics${qs ? `?${qs}` : ''}`, auth()),
        axios.get(`${ADMIN_BASE}/posts${qs ? `?${qs}` : ''}`, auth()),
        axios.get(`${ADMIN_BASE}/assignments${tenantParams.tenantId ? `?tenantId=${tenantParams.tenantId}` : ''}`, auth()),
      ]);
      setAnalytics(a.data);
      setPosts(p.data.posts || []);
      setAssignments(asg.data.assignments || []);
    } finally { setLoading(false); }
  };

  const markPaid = async (id) => {
    await axios.put(`${ADMIN_BASE}/assignments/${id}`, { paymentStatus: 'paid' }, auth());
    load();
  };
  const setAssignmentStatus = async (id, status) => {
    await axios.put(`${ADMIN_BASE}/assignments/${id}`, { status }, auth());
    load();
  };

  const loadTenants = async () => {
    const res = await axios.get(`${API_URL}/api/tenants`, auth());
    const t = res.data.tenants || {};
    setTenants(TENANT_TYPES.flatMap((type) => (t[type] || []).map((x) => ({ ...x, type }))));
  };

  useEffect(() => { loadTenants(); }, []);
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [tenantFilter]);

  // Both loaders: the client <select> is fed by loadTenants, so refreshing only the
  // analytics would leave a newly onboarded tenant missing from the filter.
  // isRefresh=true keeps the tables on screen — a full `loading` pass would drop
  // the page back to "Loading analytics…" (see the early return below).
  useRegisterRefresh(() => Promise.all([load(true), loadTenants()]), [tenantFilter]);

  if (loading || !analytics) return <div className="p-6 text-gray-400 text-sm">Loading analytics…</div>;
  const t = analytics.totals;

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <h2 className="font-bold text-gray-800 flex items-center gap-2"><BarChart3 className="h-5 w-5" /> Influencer performance</h2>
        <select value={tenantFilter} onChange={(e) => setTenantFilter(e.target.value)}
          className="h-9 px-3 text-sm border border-gray-200 rounded-lg bg-white">
          <option value="">All clients</option>
          {tenants.map((tn) => <option key={`${tn.type}:${tn.id}`} value={`${tn.type}:${tn.id}`}>{(tn.name || tn.slug)} — {tn.type}</option>)}
        </select>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Stat icon={FileStack} label="Posts" value={t.posts} color="#2E6893" />
        <Stat icon={TrendingUp} label="Total reach" value={t.reach} color="#E05F27" />
        <Stat icon={Heart} label="Likes" value={t.likes} color="#d6336c" />
        <Stat icon={MessageCircle} label="Comments" value={t.comments} color="#0d9488" />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Table title="By client" rows={analytics.byTenant.map((r) => ({
          label: `${tenantNameById.get(r.tenantId) || r.tenantId} · ${r.tenantType}`, ...r,
        }))} />
        <Table title="By platform" rows={analytics.byPlatform.map((r) => ({ label: r.platform, ...r }))} />
      </div>

      <Table title="By campaign" rows={analytics.byCampaign.map((r) => ({
        label: `${r.title}${r.tenantName ? ` · ${r.tenantName}` : ''}`, ...r,
      }))} />

      <div className="bg-white rounded-xl border border-gray-100 overflow-hidden">
        <p className="px-4 py-3 font-bold text-gray-700 text-sm border-b border-gray-50">Assignments & payouts ({assignments.length})</p>
        {!assignments.length ? <p className="p-4 text-sm text-gray-400">No awarded assignments yet.</p> : (
          /* Scrolls inside its own card rather than forcing the page sideways — the
             same wrapper the campaign and roster tables use. */
          <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="bg-gray-50 text-gray-400 text-xs uppercase tracking-wider">
              <tr>
                <th className="text-left px-4 py-2 font-bold">Campaign</th>
                <th className="text-left px-4 py-2 font-bold">Influencer</th>
                <th className="text-right px-4 py-2 font-bold">Amount</th>
                <th className="text-center px-4 py-2 font-bold">Status</th>
                <th className="text-center px-4 py-2 font-bold">Payment</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {assignments.map((a) => (
                <tr key={a._id} className="border-t border-gray-50">
                  <td className="px-4 py-2 text-gray-700">{a.campaignId?.title || '—'}</td>
                  <td className="px-4 py-2 text-gray-500">{a.influencerId?.name || a.influencerId?.email || '—'}</td>
                  <td className="px-4 py-2 text-right font-semibold">₹{Number(a.finalAmount).toLocaleString()}</td>
                  <td className="px-4 py-2 text-center">
                    <select value={a.status} onChange={(e) => setAssignmentStatus(a._id, e.target.value)}
                      className="text-xs border border-gray-200 rounded px-1 py-0.5">
                      {['Assigned', 'InProgress', 'Completed'].map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </td>
                  <td className="px-4 py-2 text-center">
                    <span className={`text-[10px] font-bold uppercase px-2 py-1 rounded-full ${a.paymentStatus === 'paid' ? 'bg-green-50 text-green-700' : 'bg-amber-50 text-amber-700'}`}>
                      {a.paymentStatus || 'pending'}
                    </span>
                  </td>
                  <td className="px-4 py-2 text-right">
                    {a.paymentStatus !== 'paid' && (
                      <button onClick={() => markPaid(a._id)} className="text-xs font-bold text-green-700 hover:underline">Mark paid</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </div>

      <div className="bg-white rounded-xl border border-gray-100 overflow-hidden">
        <p className="px-4 py-3 font-bold text-gray-700 text-sm border-b border-gray-50">Recent posts ({posts.length})</p>
        {!posts.length ? <p className="p-4 text-sm text-gray-400">No posts logged yet.</p> : (
          <div className="overflow-x-auto">
          <table className="w-full min-w-[980px] text-sm">
            <thead className="bg-gray-50 text-gray-400 text-xs uppercase tracking-wider">
              <tr>
                <th className="text-left px-4 py-2 font-bold">Campaign</th>
                <th className="text-left px-4 py-2 font-bold">Influencer</th>
                <th className="text-left px-4 py-2 font-bold">Platform</th>
                <th className="text-left px-4 py-2 font-bold">Proof</th>
                <th className="text-right px-4 py-2 font-bold">Reach</th>
                <th className="text-right px-4 py-2 font-bold">Views</th>
                <th className="text-right px-4 py-2 font-bold">Likes</th>
                <th className="text-right px-4 py-2 font-bold">Comments</th>
              </tr>
            </thead>
            <tbody>
              {posts.map((p) => (
                <tr key={p._id} className="border-t border-gray-50">
                  <td className="px-4 py-2 text-gray-700">
                    <a href={p.postUrl} target="_blank" rel="noreferrer" className="hover:underline text-blue-600">{p.campaignId?.title || '—'}</a>
                  </td>
                  <td className="px-4 py-2 text-gray-500">{p.influencerId?.name || p.influencerId?.email || '—'}</td>
                  <td className="px-4 py-2 text-gray-500">{p.platform}</td>
                  <td className="px-4 py-2">
                    <div className="flex items-center gap-1.5">
                      {p.screenshotUrl ? (
                        <a href={`${API_URL}${p.screenshotUrl}`} target="_blank" rel="noreferrer" title="View proof screenshot">
                          <img src={`${API_URL}${p.screenshotUrl}`} alt="proof" className="w-8 h-8 rounded border border-gray-200 object-cover" />
                        </a>
                      ) : <span className="text-gray-300 text-xs">—</span>}
                      {p.metricsSource && p.metricsSource !== 'manual' && (
                        <span title={p.metricsSource === 'ocr' ? 'Numbers auto-read from screenshot (PaddleOCR)' : 'Screenshot-assisted, then edited'}
                          className="inline-flex items-center gap-0.5 text-[9px] font-bold px-1 py-0.5 rounded bg-emerald-50 text-emerald-600 border border-emerald-100">
                          <Eye className="h-2.5 w-2.5" /> {p.metricsSource === 'ocr' ? 'OCR' : 'edited'}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-2 text-right font-semibold">{Number(p.reach).toLocaleString()}</td>
                  <td className="px-4 py-2 text-right">{Number(p.views || 0).toLocaleString()}</td>
                  <td className="px-4 py-2 text-right">{Number(p.likes).toLocaleString()}</td>
                  <td className="px-4 py-2 text-right">{Number(p.comments).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </div>
    </div>
  );
};

const Stat = ({ icon: Icon, label, value, color }) => (
  <div className="bg-white rounded-xl border border-gray-100 p-4">
    <div className="flex items-center gap-2 text-gray-400 text-xs font-bold uppercase tracking-wider">
      <Icon className="h-4 w-4" style={{ color }} /> {label}
    </div>
    <p className="text-2xl font-black text-gray-800 mt-1">{Number(value || 0).toLocaleString()}</p>
  </div>
);

const Table = ({ title, rows }) => (
  <div className="bg-white rounded-xl border border-gray-100 overflow-hidden">
    <p className="px-4 py-3 font-bold text-gray-700 text-sm border-b border-gray-50">{title}</p>
    {!rows.length ? <p className="p-4 text-sm text-gray-400">No data yet.</p> : (
      <div className="overflow-x-auto">
      <table className="w-full min-w-[620px] text-sm">
        <thead className="bg-gray-50 text-gray-400 text-xs uppercase tracking-wider">
          <tr>
            <th className="text-left px-4 py-2 font-bold">Name</th>
            <th className="text-right px-4 py-2 font-bold">Posts</th>
            <th className="text-right px-4 py-2 font-bold">Reach</th>
            <th className="text-right px-4 py-2 font-bold">Likes</th>
            <th className="text-right px-4 py-2 font-bold">Comments</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-gray-50">
              <td className="px-4 py-2 text-gray-700 font-medium">{r.label}</td>
              <td className="px-4 py-2 text-right">{Number(r.posts).toLocaleString()}</td>
              <td className="px-4 py-2 text-right font-semibold">{Number(r.reach).toLocaleString()}</td>
              <td className="px-4 py-2 text-right">{Number(r.likes).toLocaleString()}</td>
              <td className="px-4 py-2 text-right">{Number(r.comments).toLocaleString()}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    )}
  </div>
);

export default Performance;
