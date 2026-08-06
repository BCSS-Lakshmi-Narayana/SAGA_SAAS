import React, { useEffect, useMemo, useState } from 'react';
import {
  X, Award, Clock, CheckCircle2, ExternalLink, Ban, TrendingUp,
  ChevronDown, ChevronRight, IndianRupee, Flag,
} from 'lucide-react';
import { axios, auth, ADMIN_BASE } from './adminApi';
import { assignmentProgress, statusLabel, contractAmount, formatDate } from '../../components/assignmentProgress';

const CAMPAIGN_STATUS_CLS = {
  Draft: 'bg-gray-100 text-gray-500',
  Published: 'bg-blue-50 text-blue-700',
  Awarded: 'bg-green-50 text-green-700',
  Completed: 'bg-purple-50 text-purple-700',
  Cancelled: 'bg-red-50 text-red-600',
};
const WORK_STATUS_CLS = {
  Assigned: 'bg-blue-50 text-blue-700',
  'In Progress': 'bg-amber-50 text-amber-700',
  Completed: 'bg-green-50 text-green-700',
};

const dateTime = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

/**
 * Everything that has happened on one assignment, oldest first — the award, each
 * deliverable as it landed, the creator marking it delivered, the payout, and the
 * campaign closing. Built from the timestamps the records already carry rather
 * than a separate audit log, so it can never disagree with the data.
 */
const buildTimeline = (a) => {
  const events = [];
  const campaign = a.campaign || {};

  events.push({
    at: a.createdAt,
    icon: Award,
    color: '#E05F27',
    title: 'Campaign awarded',
    detail: a.bid?.amount
      ? `Bid of ₹${Number(a.bid.amount).toLocaleString('en-IN')} accepted`
      : `Assigned at ₹${contractAmount(a).toLocaleString('en-IN')}`,
  });

  (a.posts || []).forEach((p, i) => {
    events.push({
      at: p.postedAt || p.createdAt,
      icon: TrendingUp,
      color: '#0EA5E9',
      title: `Deliverable ${i + 1} submitted${p.platform ? ` · ${p.platform}` : ''}`,
      detail: `${Number(p.reach || 0).toLocaleString('en-IN')} reach · ${Number(p.likes || 0).toLocaleString('en-IN')} likes · ${Number(p.comments || 0).toLocaleString('en-IN')} comments`,
      link: p.postUrl,
    });
  });

  if (a.completedAt) {
    events.push({
      at: a.completedAt,
      icon: CheckCircle2,
      color: '#22C55E',
      title: 'Marked delivered by the creator',
      detail: 'Awaiting sign-off and payout',
    });
  }
  if (a.paidAt) {
    events.push({
      at: a.paidAt,
      icon: IndianRupee,
      color: '#16A34A',
      title: 'Payout released',
      detail: `₹${contractAmount(a).toLocaleString('en-IN')} paid`,
    });
  }
  if (campaign.closedAt) {
    events.push({
      at: campaign.closedAt,
      icon: campaign.status === 'Cancelled' ? Ban : Flag,
      color: campaign.status === 'Cancelled' ? '#EF4444' : '#8B5CF6',
      title: campaign.autoClosed ? `Campaign auto-closed (${campaign.status})` : `Campaign closed (${campaign.status})`,
      detail: campaign.closureReason || '',
    });
  }

  return events
    .filter((e) => e.at)
    .sort((a2, b2) => new Date(a2.at) - new Date(b2.at));
};

const CampaignHistoryModal = ({ influencer, onClose }) => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [openId, setOpenId] = useState(null);

  useEffect(() => {
    (async () => {
      setLoading(true); setErr('');
      try {
        const res = await axios.get(`${ADMIN_BASE}/influencers/${influencer._id}/campaigns`, auth());
        setData(res.data);
        // A single campaign has nothing to scan past — open its history straight away.
        if ((res.data.assignments || []).length === 1) setOpenId(res.data.assignments[0]._id);
      } catch (e) {
        setErr(e.response?.data?.message || 'Unable to load this creator’s campaigns.');
      } finally { setLoading(false); }
    })();
  }, [influencer._id]);

  const assignments = data?.assignments || [];

  const summary = useMemo(() => assignments.reduce((t, a) => ({
    completed: t.completed + (statusLabel(a.status) === 'Completed' ? 1 : 0),
    earned: t.earned + (a.paymentStatus === 'paid' ? contractAmount(a) : 0),
    contracted: t.contracted + contractAmount(a),
    reach: t.reach + (a.totals?.reach || 0),
    posts: t.posts + (a.posts?.length || 0),
  }), { completed: 0, earned: 0, contracted: 0, reach: 0, posts: 0 }), [assignments]);

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()}
        className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[92vh] flex flex-col">

        <div className="flex items-start justify-between gap-4 p-6 pb-4 border-b border-gray-100">
          <div className="min-w-0">
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">Campaign history</p>
            <h3 className="font-bold text-gray-800 text-lg mt-1 truncate">{influencer.name || influencer.email}</h3>
            {!loading && !err && (
              <p className="text-xs text-gray-400 mt-0.5">
                {assignments.length} campaign{assignments.length === 1 ? '' : 's'} awarded
                {summary.completed > 0 && ` · ${summary.completed} completed`}
                {data?.unawardedBids > 0 && ` · ${data.unawardedBids} bid${data.unawardedBids === 1 ? '' : 's'} not won`}
              </p>
            )}
          </div>
          <button onClick={onClose} className="text-gray-300 hover:text-gray-600 flex-shrink-0"><X className="h-5 w-5" /></button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {loading ? <p className="text-sm text-gray-400">Loading…</p>
            : err ? <p className="text-sm text-red-500 font-semibold">{err}</p>
            : !assignments.length ? (
              <div className="py-10 text-center text-gray-400 text-sm">
                No campaigns have been awarded to this creator yet.
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <Tile label="Posts delivered" value={summary.posts.toLocaleString('en-IN')} />
                  <Tile label="Total reach" value={summary.reach.toLocaleString('en-IN')} />
                  <Tile label="Contracted" value={`₹${summary.contracted.toLocaleString('en-IN')}`} />
                  <Tile label="Paid out" value={`₹${summary.earned.toLocaleString('en-IN')}`} />
                </div>

                {assignments.map((a) => {
                  const c = a.campaign;
                  const label = statusLabel(a.status);
                  const { expected, pct, stage, barColor } = assignmentProgress(a, (a.posts || []).length);
                  const open = openId === a._id;
                  const timeline = open ? buildTimeline(a) : [];

                  return (
                    <div key={a._id} className="rounded-xl border border-gray-100">
                      <div className="p-4 space-y-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="font-bold text-gray-800 truncate">{c?.title || '(campaign deleted)'}</p>
                            <p className="text-xs text-gray-400 mt-0.5">
                              {c ? `${c.tenantName || c.tenantId} · ` : ''}Awarded {formatDate(a.createdAt)}
                              {c?.deadline ? ` · Deadline ${formatDate(c.deadline)}` : ''}
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5 flex-shrink-0">
                            <span className={`text-[10px] font-bold uppercase px-2 py-1 rounded-full ${WORK_STATUS_CLS[label] || 'bg-gray-100 text-gray-500'}`}>
                              {label}
                            </span>
                            {c && (
                              <span className={`text-[10px] font-bold uppercase px-2 py-1 rounded-full ${CAMPAIGN_STATUS_CLS[c.status] || 'bg-gray-100 text-gray-500'}`}
                                title="Campaign status">
                                {c.status}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">{stage}</p>
                            <span className="text-[11px] font-bold tabular-nums" style={{ color: barColor }}>{pct}%</span>
                          </div>
                          <div className="h-2 w-full bg-gray-100 rounded-full overflow-hidden">
                            <div className="h-full rounded-full transition-all duration-500" style={{ width: `${pct}%`, background: barColor }} />
                          </div>
                          <div className="flex items-center justify-between text-[10px] text-gray-400 font-medium">
                            <span>{(a.posts || []).length} of {expected} deliverable{expected !== 1 ? 's' : ''} · {(a.totals?.reach || 0).toLocaleString('en-IN')} reach</span>
                            <span className={a.paymentStatus === 'paid' ? 'text-green-600 font-bold' : 'text-amber-600 font-bold'}>
                              ₹{contractAmount(a).toLocaleString('en-IN')} · {a.paymentStatus === 'paid' ? 'Paid' : 'Payout pending'}
                            </span>
                          </div>
                        </div>

                        <button onClick={() => setOpenId(open ? null : a._id)}
                          className="flex items-center gap-1 text-[11px] font-bold text-[#033A66] hover:underline">
                          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                          {open ? 'Hide progress history' : 'Progress history'}
                        </button>
                      </div>

                      {open && (
                        <div className="border-t border-gray-100 bg-gray-50/50 p-4">
                          <ol className="space-y-3">
                            {timeline.map((e, i) => {
                              const Icon = e.icon;
                              return (
                                <li key={i} className="flex gap-3">
                                  <div className="flex flex-col items-center flex-shrink-0">
                                    <span className="h-6 w-6 rounded-full bg-white border border-gray-200 flex items-center justify-center">
                                      <Icon className="h-3 w-3" style={{ color: e.color }} />
                                    </span>
                                    {i < timeline.length - 1 && <span className="flex-1 w-px bg-gray-200 mt-1" />}
                                  </div>
                                  <div className="min-w-0 pb-1">
                                    <p className="text-xs font-bold text-gray-700">{e.title}</p>
                                    {e.detail && <p className="text-[11px] text-gray-500">{e.detail}</p>}
                                    {e.link && (
                                      <a href={e.link} target="_blank" rel="noreferrer"
                                        className="text-[11px] text-blue-700 hover:underline flex items-center gap-1 truncate">
                                        <ExternalLink className="h-3 w-3 flex-shrink-0" /> <span className="truncate">{e.link}</span>
                                      </a>
                                    )}
                                    <p className="text-[10px] text-gray-400 font-medium flex items-center gap-1 mt-0.5">
                                      <Clock className="h-2.5 w-2.5" /> {dateTime(e.at)}
                                    </p>
                                  </div>
                                </li>
                              );
                            })}
                          </ol>
                        </div>
                      )}
                    </div>
                  );
                })}
              </>
            )}
        </div>
      </div>
    </div>
  );
};

const Tile = ({ label, value }) => (
  <div className="p-3 rounded-xl border border-gray-100">
    <p className="text-[9px] font-bold text-gray-400 uppercase tracking-wider">{label}</p>
    <p className="text-base font-bold text-gray-800 mt-0.5 tabular-nums">{value}</p>
  </div>
);

export default CampaignHistoryModal;
