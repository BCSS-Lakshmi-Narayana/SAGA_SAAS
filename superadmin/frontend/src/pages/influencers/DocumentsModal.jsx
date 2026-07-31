import React, { useEffect, useState } from 'react';
import {
  X, Shield, FileText, Landmark, MapPin, ExternalLink, CheckCircle,
  XCircle, Clock, Download, AlertCircle, Loader2,
} from 'lucide-react';
import { axios, auth, ADMIN_BASE, API_URL } from './adminApi';

const ORANGE = '#E05F27';

const DOC_ICONS = {
  'id-card': Shield,
  'file-text': FileText,
  landmark: Landmark,
  'map-pin': MapPin,
};

const STATUS_CLS = {
  Verified: 'bg-green-50 text-green-700 border-green-200/60',
  'Pending Review': 'bg-amber-50 text-amber-700 border-amber-200/60',
  Rejected: 'bg-red-50 text-red-650 border-red-200/60',
};

const STATUS_ICONS = {
  Verified: CheckCircle,
  'Pending Review': Clock,
  Rejected: XCircle,
};

const fileUrl = (url) => (url?.startsWith('/uploads') ? `${API_URL}${url}` : url);
const isImage = (doc) => /^image\//.test(doc.mimeType || '') || /\.(png|jpe?g|gif|webp)$/i.test(doc.url || '');
const prettySize = (bytes) => {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

/**
 * Verification documents an influencer uploaded from their portal: preview the
 * file and set the review outcome. The status written here is the one the
 * influencer sees on their own profile, so a rejection carries a reason.
 */
const DocumentsModal = ({ influencer, onClose, onReviewed }) => {
  const [documents, setDocuments] = useState(influencer.verificationDocuments || []);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [savingId, setSavingId] = useState(null);
  const [rejectingId, setRejectingId] = useState(null); // doc awaiting a rejection reason
  const [rejectNote, setRejectNote] = useState('');
  const [preview, setPreview] = useState(null);

  const load = async () => {
    setLoading(true);
    setErr('');
    try {
      const res = await axios.get(`${ADMIN_BASE}/influencers/${influencer._id}/documents`, auth());
      setDocuments(res.data.documents || []);
    } catch (e) {
      setErr(e.response?.data?.message || 'Failed to load documents.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); /* eslint-disable-next-line */ }, [influencer._id]);

  const review = async (doc, status, note = '') => {
    setSavingId(doc.id);
    setErr('');
    try {
      const res = await axios.put(
        `${ADMIN_BASE}/influencers/${influencer._id}/documents/${doc.id}`,
        { status, reviewNote: note },
        auth()
      );
      setDocuments(res.data.documents || []);
      setRejectingId(null);
      setRejectNote('');
      onReviewed?.();
    } catch (e) {
      setErr(e.response?.data?.message || 'Failed to update the document status.');
    } finally {
      setSavingId(null);
    }
  };

  const counts = documents.reduce((acc, d) => ({ ...acc, [d.status]: (acc[d.status] || 0) + 1 }), {});

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()}
        className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl flex flex-col max-h-[85vh] overflow-hidden">

        {/* Header */}
        <div className="p-6 border-b border-gray-100 flex-shrink-0 bg-[#F8FAFC] flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h3 className="font-bold text-gray-900 text-sm flex items-center gap-2">
              <Shield className="h-4 w-4 text-gray-400" />
              Verification documents
            </h3>
            <p className="text-[11px] text-gray-500 truncate mt-0.5">
              {influencer.name || '(no name)'} · {influencer.email}
            </p>
            {documents.length > 0 && (
              <div className="flex items-center gap-3 mt-2 text-[10px] font-bold uppercase tracking-wider">
                {['Pending Review', 'Verified', 'Rejected'].map((s) => counts[s] ? (
                  <span key={s} className={`inline-flex items-center px-2 py-0.5 rounded-full border ${STATUS_CLS[s]}`}>
                    {counts[s]} {s}
                  </span>
                ) : null)}
              </div>
            )}
          </div>
          <button type="button" onClick={onClose}
            className="text-gray-400 hover:text-gray-650 hover:bg-slate-200/50 p-2 rounded-full transition flex-shrink-0">
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-3">
          {err && (
            <div className="text-xs font-semibold text-red-600 bg-red-50 border border-red-100 p-3 rounded-xl flex items-center gap-2">
              <AlertCircle className="h-4 w-4 flex-shrink-0" /> {err}
            </div>
          )}

          {loading ? (
            <div className="flex items-center justify-center py-12 text-gray-400">
              <Loader2 className="h-6 w-6 animate-spin" />
            </div>
          ) : !documents.length ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <FileText className="h-10 w-10 text-gray-250 mb-3" />
              <h4 className="font-bold text-gray-700 text-sm">No documents uploaded</h4>
              <p className="text-xs text-gray-500 mt-1 max-w-xs">
                This creator has not submitted any verification documents from their portal yet.
              </p>
            </div>
          ) : (
            documents.map((doc) => {
              const DocIcon = DOC_ICONS[doc.type] || FileText;
              const StatusIcon = STATUS_ICONS[doc.status] || Clock;
              const src = fileUrl(doc.url);
              const busy = savingId === doc.id;

              return (
                <div key={doc.id} className="border border-gray-100 rounded-xl p-4 bg-gray-50/20 space-y-3">
                  <div className="flex items-start gap-3.5">
                    {/* Thumbnail / file chip */}
                    {isImage(doc) ? (
                      <button type="button" onClick={() => setPreview(doc)}
                        className="h-14 w-14 rounded-lg overflow-hidden border border-gray-150 bg-white flex-shrink-0 hover:border-gray-300 transition"
                        title="Preview document">
                        <img src={src} alt={doc.name} className="h-full w-full object-cover" />
                      </button>
                    ) : (
                      <a href={src} target="_blank" rel="noreferrer"
                        className="h-14 w-14 rounded-lg border border-gray-150 bg-white flex items-center justify-center text-gray-400 flex-shrink-0 hover:border-gray-300 transition"
                        title="Open document">
                        <DocIcon className="h-6 w-6" />
                      </a>
                    )}

                    <div className="flex-1 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h4 className="font-bold text-gray-900 text-sm truncate">{doc.name}</h4>
                          <p className="text-[11px] text-gray-500 truncate mt-0.5">
                            {doc.originalName || 'file'}
                            {prettySize(doc.size) ? ` · ${prettySize(doc.size)}` : ''}
                            {doc.uploadedAt ? ` · uploaded ${new Date(doc.uploadedAt).toLocaleDateString()}` : ''}
                          </p>
                        </div>
                        <span className={`inline-flex items-center gap-1 text-[9px] font-bold uppercase tracking-wider px-2 py-1 rounded-full border flex-shrink-0 ${STATUS_CLS[doc.status] || ''}`}>
                          <StatusIcon className="h-3 w-3" />
                          {doc.status}
                        </span>
                      </div>

                      <div className="flex items-center gap-3 mt-2">
                        <a href={src} target="_blank" rel="noreferrer"
                          className="text-[11px] font-bold text-[#033A66] hover:underline inline-flex items-center gap-1">
                          <ExternalLink className="h-3 w-3" /> View
                        </a>
                        <a href={src} download={doc.originalName || doc.name}
                          className="text-[11px] font-bold text-gray-500 hover:text-gray-700 inline-flex items-center gap-1">
                          <Download className="h-3 w-3" /> Download
                        </a>
                        {doc.reviewedAt && (
                          <span className="text-[10px] text-gray-400">
                            Reviewed {new Date(doc.reviewedAt).toLocaleDateString()}
                          </span>
                        )}
                      </div>

                      {doc.status === 'Rejected' && doc.reviewNote && (
                        <p className="text-[11px] text-red-600 font-medium mt-2">Reason: {doc.reviewNote}</p>
                      )}
                    </div>
                  </div>

                  {/* Review actions */}
                  {rejectingId === doc.id ? (
                    <div className="space-y-2 border-t border-gray-100 pt-3">
                      <label className="text-[10px] font-bold text-slate-400/90 uppercase tracking-widest">
                        Reason for rejection (shown to the creator)
                      </label>
                      <input
                        autoFocus
                        value={rejectNote}
                        onChange={(e) => setRejectNote(e.target.value)}
                        placeholder="e.g. Photo is blurred — please re-upload"
                        className="w-full h-10 px-3 text-sm border border-gray-200 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-[#033A66]/10"
                      />
                      <div className="flex items-center gap-2">
                        <button type="button" disabled={busy} onClick={() => review(doc, 'Rejected', rejectNote)}
                          className="h-8 px-3 rounded-lg text-[11px] font-bold text-white bg-red-600 hover:bg-red-700 transition disabled:opacity-60">
                          {busy ? 'Saving…' : 'Confirm rejection'}
                        </button>
                        <button type="button" onClick={() => { setRejectingId(null); setRejectNote(''); }}
                          className="h-8 px-3 rounded-lg text-[11px] font-bold text-gray-500 hover:bg-gray-100 transition">
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2 border-t border-gray-100 pt-3">
                      <button type="button" disabled={busy || doc.status === 'Verified'}
                        onClick={() => review(doc, 'Verified')}
                        className="flex items-center gap-1.5 h-8 px-3 rounded-lg text-[11px] font-bold text-white bg-green-600 hover:bg-green-700 transition disabled:opacity-40 disabled:cursor-not-allowed">
                        <CheckCircle className="h-3.5 w-3.5" /> Verify
                      </button>
                      <button type="button" disabled={busy || doc.status === 'Rejected'}
                        onClick={() => { setRejectingId(doc.id); setRejectNote(doc.reviewNote || ''); }}
                        className="flex items-center gap-1.5 h-8 px-3 rounded-lg text-[11px] font-bold text-red-650 border border-red-200 hover:bg-red-50 transition disabled:opacity-40 disabled:cursor-not-allowed">
                        <XCircle className="h-3.5 w-3.5" /> Reject
                      </button>
                      {doc.status !== 'Pending Review' && (
                        <button type="button" disabled={busy} onClick={() => review(doc, 'Pending Review')}
                          className="flex items-center gap-1.5 h-8 px-3 rounded-lg text-[11px] font-bold text-gray-500 hover:bg-gray-100 transition disabled:opacity-60">
                          <Clock className="h-3.5 w-3.5" /> Reset to pending
                        </button>
                      )}
                      {busy && <Loader2 className="h-3.5 w-3.5 animate-spin text-gray-400" />}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="p-6 border-t border-gray-100 flex-shrink-0 bg-white flex items-center justify-between gap-3">
          <p className="text-[11px] text-gray-400">
            Statuses set here are what the creator sees on their profile.
          </p>
          <button type="button" onClick={onClose}
            className="h-[42px] px-6 rounded-xl font-bold text-xs text-white transition-all shadow-sm hover:shadow"
            style={{ background: ORANGE }}>
            Done
          </button>
        </div>
      </div>

      {/* Full-size image preview */}
      {preview && (
        <div className="fixed inset-0 z-[60] bg-black/70 flex items-center justify-center p-6"
          onClick={(e) => { e.stopPropagation(); setPreview(null); }}>
          <div className="max-w-3xl max-h-full overflow-auto rounded-xl bg-white p-2" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-2 py-1.5">
              <span className="text-xs font-bold text-gray-700 truncate">{preview.name}</span>
              <button type="button" onClick={() => setPreview(null)} className="text-gray-400 hover:text-gray-700 p-1">
                <X className="h-4 w-4" />
              </button>
            </div>
            <img src={fileUrl(preview.url)} alt={preview.name} className="max-w-full rounded-lg" />
          </div>
        </div>
      )}
    </div>
  );
};

export default DocumentsModal;
