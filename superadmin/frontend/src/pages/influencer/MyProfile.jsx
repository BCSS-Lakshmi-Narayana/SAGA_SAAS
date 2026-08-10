import React, { useEffect, useRef, useState } from 'react';
import { 
  Plus, Trash2, Save, Edit3, Globe, Users, MapPin, User, Phone, Tag, 
  AlertCircle, X, FileText, CheckCircle, Upload,
  ShieldCheck, Instagram, Youtube, Twitter, Facebook, 
  Landmark, Shield, Sparkles, Check, Info, Briefcase, Mail, Activity, Lock
} from 'lucide-react';
import inf, { API_URL, setInfluencerSession, getInfluencerUser } from './api';
import { useTheme } from './ThemeContext';
import LocationAutocomplete from '../../components/LocationAutocomplete';
import PhoneInput, { isValidPhone } from '../../components/PhoneInput';
import { canonicalPlatform, platformOptionsFor, SOCIAL_PLATFORMS } from '../../components/socialPlatforms';
import { useRegisterRefresh } from '../../components/PageRefresh';
import ConfirmDialog from '../../components/ConfirmDialog';

const fetchPortalLocations = () => inf.get('/locations').then((r) => r.data?.locations || []);

const ORANGE = '#F97316';
const ORANGE_HOVER = '#EA580C';

const PLATFORM_ICONS = {
  instagram: Instagram,
  youtube: Youtube,
  twitter: Twitter,
  x: Twitter,
  facebook: Facebook,
};

const DOC_ICONS = {
  'id-card': Shield,
  'file-text': FileText,
  'landmark': Landmark,
  'map-pin': MapPin,
  'default': FileText
};

// Only these keys survive a save: PUT /profile persists platform, url,
// followerCount, screenshotUrl, engagementRate and avgImpressions and drops
// everything else, so the form deliberately carries nothing more.
const emptyHandle = () => ({ platform: 'Instagram', url: '', username: '', displayName: '', bio: '',
  postsCount: 0, followerCount: 0, followingCount: 0, screenshotUrl: '', engagementRate: 0, avgImpressions: 0 });

// "@BhaskarL91870", "bhaskarl91870" and " @BhaskarL91870 " are one account.
const handleKey = (value) => String(value || '').trim().replace(/^@+/, '').toLowerCase();
const atHandle = (value) => `@${String(value || '').trim().replace(/^@+/, '')}`;

const platformLabel = (value) => {
  const canonical = canonicalPlatform(value);
  return SOCIAL_PLATFORMS.find((p) => p.value === canonical)?.label || canonical;
};

// Does a fresh OCR read say this channel now holds a DIFFERENT account?
//
// Only a value the reader actually returned can answer that. A blank platform or
// a blank username means the reader could not tell, never that the account
// changed — absence of evidence is not evidence of a different account.
const accountIdentityChanged = (prev, platform, username) => ({
  platform: !!platform && canonicalPlatform(platform) !== canonicalPlatform(prev.platform),
  username: !!handleKey(username) && handleKey(username) !== handleKey(prev.username),
});

// Names what moved, so the creator can see why their figures were cleared.
const accountSwitchNote = (prev, platform, username, changed) => {
  const platformPart = changed.platform
    ? `${platformLabel(prev.platform) || 'its previous platform'} to ${platformLabel(platform)}`
    : '';
  // Only phrase the handle as a switch when there was one to switch from.
  const usernamePart = changed.username && handleKey(prev.username)
    ? `${atHandle(prev.username)} to ${atHandle(username)}`
    : '';
  const from = platformPart && usernamePart
    ? `from ${platformPart}, and from ${usernamePart}`
    : (platformPart && `from ${platformPart}`) || (usernamePart && `from ${usernamePart}`)
      || `to ${atHandle(username)}`;
  return `⚠️ Channel switched ${from} — re-enter your engagement rate and average impressions for this account.`;
};

// Once onboarding is approved the submitted credentials are the record the
// approval rests on, so the creator can no longer remove them (enforced on the
// API too — this text just explains the disabled button).
const DOCUMENTS_LOCKED_HINT =
  'Your account is verified — documents can no longer be deleted. Contact the platform team if one needs to change.';

// The only place the edit form is built from a server payload, so a seeded form
// and a re-seeded one are byte-identical and can be compared as JSON.
const formFromProfile = (p) => ({
  name: p.name || '', phone: p.phone || '', niche: p.niche || '',
  location: p.location || '', bio: p.bio || '',
  socialHandles: (p.socialHandles || []).length ? p.socialHandles : [emptyHandle()],
});

// A form is "dirty" when its live values no longer match the snapshot it was
// last seeded with. JSON comparison is enough because every seed comes out of
// formFromProfile above, so key order is stable.
const snapshot = (value) => JSON.stringify(value);

// Applies a freshly fetched server copy to a form.
//   pristine             -> re-seed; the form is level with the server again
//   dirty during refresh -> keep every field the creator typed, and if the
//                           server copy has moved past what those edits were
//                           based on, raise a flag so a quiet inline note can
//                           say so. Re-seeding here is exactly the silent
//                           keystroke loss this guards against.
// `sync` is a mutable { live, seeded, server } record: `live` mirrors the
// current form state, `seeded` is the snapshot the form was last filled from,
// `server` the newest copy the creator has actually been shown.
const applyServerCopy = (sync, next, setValue, setBehindServer, { preserveDirty }) => {
  const nextSnap = snapshot(next);
  const dirty = sync.seeded !== null && snapshot(sync.live) !== sync.seeded;

  if (preserveDirty && dirty) {
    if (nextSnap !== sync.server) {
      sync.server = nextSnap;
      setBehindServer(true);
    }
    return;
  }

  sync.seeded = nextSnap;
  sync.server = nextSnap;
  sync.live = next;
  setValue(next);
  setBehindServer(false);
};

const MyProfile = () => {
  const { theme } = useTheme();
  const [profile, setProfile] = useState(null);
  const [isEditMode, setIsEditMode] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '', niche: '', location: '', bio: '', socialHandles: [] });
  const [saving, setSaving] = useState(false);

  // Dirty tracking for the header refresh button. The loader runs with no
  // arguments from the shell, so it cannot read `form` out of a render closure —
  // this record carries the live values and the seeded/served snapshots instead.
  const formSyncRef = useRef({ live: null, seeded: null, server: null });
  const [formBehindServer, setFormBehindServer] = useState(false);

  useEffect(() => {
    formSyncRef.current.live = form;
  });

  // Alert Notifications
  const [msg, setMsg] = useState('');
  const [showToast, setShowToast] = useState(false);
  const [toastIsError, setToastIsError] = useState(false);

  const showMessage = (text, isError = false) => {
    setMsg(text);
    setToastIsError(isError);
    setShowToast(true);
    setTimeout(() => setShowToast(false), 5000);
  };
  
  // OCR states
  const [uploadingIndex, setUploadingIndex] = useState(null);
  const [ocrResultMsg, setOcrResultMsg] = useState('');
  // 'success' | 'error' — the banner is the only channel for both outcomes now.
  const [ocrResultTone, setOcrResultTone] = useState('success');

  const uploadScreenshot = async (index, file) => {
    if (!file) return;
    setUploadingIndex(index);
    setOcrResultMsg('');
    try {
      const fd = new FormData();
      fd.append('file', file);
      
      const res = await inf.post('/profile/upload-screenshot', fd, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      
      if (res.data.ok) {
        // Everything the reader returns is taken, and PUT /profile now persists all of
        // it (see influencerAuthController.updateProfile). A value the OCR could not
        // read comes back falsy and leaves whatever the creator already had.
        // engagementRate and avgImpressions are deliberately NOT read off the
        // response: a profile screenshot cannot evidence either, so ocrService
        // returns 0 for both. Taking them would wipe a real number the creator
        // typed. They only ever change here by being cleared — see below.
        const {
          screenshotUrl, platform, username, displayName, bio,
          postsCount, followerCount, followingCount,
        } = res.data;

        // Set inside the updater, where the channel's pre-scan values live.
        let switchNote = '';

        setForm((f) => {
          const h = [...f.socialHandles];
          const prev = h[index] || emptyHandle();
          const changed = accountIdentityChanged(prev, platform, username);

          // A different account makes the self-declared figures stale: they were
          // typed about the old one. Clear them so the creator re-enters them
          // rather than a payout resting on another account's numbers. Nothing
          // declared yet means nothing to clear, and nothing to announce.
          const declared = Number(prev.engagementRate) > 0 || Number(prev.avgImpressions) > 0;
          const clearDeclared = (changed.platform || changed.username) && declared;
          if (clearDeclared) switchNote = accountSwitchNote(prev, platform, username, changed);

          h[index] = {
            ...prev,
            screenshotUrl,
            platform: platform || prev.platform,
            username: username || prev.username,
            displayName: displayName || prev.displayName,
            bio: bio || prev.bio,
            postsCount: postsCount || prev.postsCount,
            followerCount: followerCount || prev.followerCount,
            followingCount: followingCount || prev.followingCount,
            ...(clearDeclared ? { engagementRate: 0, avgImpressions: 0 } : {}),
          };
          return { ...f, socialHandles: h };
        });

        const readMsg = Number(followerCount) > 0
          ? `✨ Auto-filled: ${platform || 'account'} — ${Number(followerCount).toLocaleString()} followers. Please verify.`
          : '📷 Screenshot saved, but the follower count couldn’t be read — please enter it manually.';
        setOcrResultTone('success');
        setOcrResultMsg(switchNote ? `${readMsg} ${switchNote}` : readMsg);
        // The switch notice is longer and matters more, so it stays up longer.
        setTimeout(() => setOcrResultMsg(''), switchNote ? 12000 : 6000);
      }
    } catch (err) {
      console.error(err);
      // Reported in the same banner the successful read uses, so a failure lands where
      // the creator is already looking instead of in an OS alert they dismiss blind.
      setOcrResultTone('error');
      setOcrResultMsg(`Couldn’t read that screenshot: ${err.response?.data?.message || err.message}. Enter the numbers manually.`);
      setTimeout(() => setOcrResultMsg(''), 10000);
    } finally {
      setUploadingIndex(null);
    }
  };
  
  // Document verification states
  const [documents, setDocuments] = useState([]);
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [uploadDocType, setUploadDocType] = useState('Government ID');
  const [uploadDocCustomName, setUploadDocCustomName] = useState('');
  const [selectedFile, setSelectedFile] = useState(null);
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [docError, setDocError] = useState('');
  const [deletingDocId, setDeletingDocId] = useState(null);
  // Document-delete confirmation (see deleteDocument / confirmDeleteDocument).
  const [deleteDocTarget, setDeleteDocTarget] = useState(null);

  // An approved account's documents are the evidence behind that approval.
  const documentsLocked = profile?.status === 'approved';

  // preserveDirtyForm is set by the header refresh only: the read-only profile and
  // documents always take the new payload, but a form the creator has typed into
  // keeps its values.
  const load = async ({ preserveDirtyForm = false } = {}) => {
    try {
      const res = await inf.get('/me');
      const p = res.data.influencer;
      setProfile(p);
      applyServerCopy(formSyncRef.current, formFromProfile(p), setForm, setFormBehindServer, {
        preserveDirty: preserveDirtyForm,
      });
      setDocuments(p.verificationDocuments || []);
      if (p.status === 'incomplete' || !p.name) {
        setIsEditMode(true);
      }
    } catch (err) {
      console.error('Failed to load profile', err);
    }
  };

  // Discards the creator's unsaved edits in favour of the copy the last refresh
  // brought down, without leaving edit mode.
  const discardUnsavedEdits = () => {
    if (!profile) return;
    applyServerCopy(formSyncRef.current, formFromProfile(profile), setForm, setFormBehindServer, {
      preserveDirty: false,
    });
  };

  useEffect(() => {
    load();
  }, []);

  // GET /me carries the verification documents too, so one loader covers both the
  // profile and the documents list. It reads the form only through formSyncRef,
  // never through a render closure, hence the empty deps.
  useRegisterRefresh(() => load({ preserveDirtyForm: true }), []);

  const updateHandle = (i, key, val) => {
    setForm((f) => {
      const h = [...f.socialHandles];
      const isNum = ['followerCount', 'followingCount', 'postsCount', 'engagementRate', 'avgImpressions'].includes(key);
      h[i] = { ...h[i], [key]: isNum ? Number(val) || 0 : val };
      return { ...f, socialHandles: h };
    });
  };

  const cancelEdit = () => {
    if (profile) {
      discardUnsavedEdits();
    }
    setIsEditMode(false);
    setMsg('');
  };

  const save = async (e) => {
    if (e) e.preventDefault();
    if (!isValidPhone(form.phone)) {
      showMessage('Enter a valid phone number for the selected country, or leave it blank.', true);
      return;
    }
    setSaving(true);
    setMsg('');
    try {
      const handles = form.socialHandles.filter((h) => h.platform && h.url);
      const res = await inf.put('/profile', { ...form, socialHandles: handles });
      const p = res.data.influencer;
      setProfile(p);
      
      const u = getInfluencerUser();
      setInfluencerSession(localStorage.getItem('influencer_token'), { ...u, status: p.status, name: p.name });

      // The form is now persisted, so it counts as pristine again and the copy it
      // is based on is the one PUT /profile just returned. Without this the next
      // header refresh would still read the form as unsaved and refuse to re-seed
      // it. The form values themselves are deliberately left untouched.
      formSyncRef.current.seeded = snapshot(form);
      formSyncRef.current.server = snapshot(formFromProfile(p));
      setFormBehindServer(false);

      // Trigger temporary success notification
      showMessage('Profile updated successfully.');

      setIsEditMode(false);
    } catch (err) {
      showMessage(err.response?.data?.message || 'Failed to save profile.', true);
    } finally {
      setSaving(false);
    }
  };

  const closeUploadModal = () => {
    setShowUploadModal(false);
    setUploadDocCustomName('');
    setSelectedFile(null);
    setDocError('');
  };

  const handleDocumentUpload = async (e) => {
    e.preventDefault();
    const docName = uploadDocType === 'Other' ? uploadDocCustomName.trim() : uploadDocType;
    if (!docName) {
      setDocError('Please enter a name for this document.');
      return;
    }
    if (!selectedFile) {
      setDocError('Please choose a file to upload.');
      return;
    }
    if (!/^image\//.test(selectedFile.type) && selectedFile.type !== 'application/pdf') {
      setDocError('Only PDF, PNG or JPG files are accepted.');
      return;
    }
    if (selectedFile.size > 10 * 1024 * 1024) {
      setDocError('File must be 10 MB or smaller.');
      return;
    }

    setUploadingDoc(true);
    setDocError('');
    try {
      const fd = new FormData();
      fd.append('file', selectedFile);
      fd.append('name', docName);
      const res = await inf.post('/profile/documents', fd, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      setDocuments(res.data.documents || []);
      closeUploadModal();
      showMessage(`“${docName}” uploaded — awaiting review.`);
    } catch (err) {
      setDocError(err.response?.data?.message || 'Failed to upload document.');
    } finally {
      setUploadingDoc(false);
    }
  };

  // Opens the confirmation; the delete itself runs in confirmDeleteDocument. The lock
  // check stays on this side so a locked account is told why nothing happened instead
  // of being shown a dialog that would only fail on confirm.
  const deleteDocument = (doc) => {
    if (!doc?.id) return;
    if (documentsLocked) {
      setDocError(DOCUMENTS_LOCKED_HINT);
      return;
    }
    setDocError('');
    setDeleteDocTarget(doc);
  };

  const confirmDeleteDocument = async () => {
    const doc = deleteDocTarget;
    if (!doc) return;
    setDeletingDocId(doc.id);
    setDocError('');
    try {
      const res = await inf.delete(`/profile/documents/${doc.id}`);
      setDocuments(res.data.documents || []);
      showMessage(`“${doc.name}” deleted.`);
    } catch (err) {
      const message = err.response?.status === 404
        ? 'That document no longer exists — refreshing your list.'
        : (err.response?.data?.message || 'Failed to delete document.');
      setDocError(message);
      // Re-reads the documents list the creator was told is stale. It is not a
      // request to reset the edit form, so a dirty form keeps its values here too.
      if (err.response?.status === 404) load({ preserveDirtyForm: true });
    } finally {
      // Closed either way: the docError banner sits on the documents card the creator
      // is already looking at, so a failure does not need the dialog to stay up.
      setDeleteDocTarget(null);
      setDeletingDocId(null);
    }
  };

  // Completion calculation matched with Dashboard.jsx
  const calculateCompletion = (p) => {
    if (!p) return 0;
    let pct = 0;
    if (p.name) pct += 20;
    if (p.phone) pct += 15;
    if (p.niche) pct += 15;
    if (p.location) pct += 15;
    if (p.bio) pct += 15;
    if (p.socialHandles && p.socialHandles.length > 0) pct += 20;
    return Math.min(pct, 100);
  };
  const completionPct = calculateCompletion(profile);

  const getNicheTags = (nicheStr) => {
    if (!nicheStr) return [];
    return nicheStr.split(',').map(tag => tag.trim()).filter(Boolean);
  };

  // Checklist items based on real profile values
  const checklist = profile ? [
    { label: 'Basic Information', completed: !!profile.name },
    { label: 'Contact Information', completed: !!profile.phone },
    // Ticks once the platform team has actually verified a document, not merely
    // when one has been uploaded — the admin sets that status.
    { label: 'Verification', completed: (documents || []).some((d) => d.status === 'Verified') },
    { label: 'Biography', completed: !!profile.bio },
    { label: 'Social Accounts', completed: profile.socialHandles && profile.socialHandles.length > 0 },
  ] : [];

  const completedChecklistCount = checklist.filter(c => c.completed).length;

  if (!profile) return <div className="text-gray-400 text-sm">Loading workspace…</div>;


  const initials = profile.name ? profile.name.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase() : 'IP';

  return (
    <div className="space-y-8 max-w-6xl mx-auto text-slate-800 dark:text-slate-100 pb-16 text-left">
      
      {/* Toast alert — success or error */}
      {showToast && msg && (
        <div className={`p-4 rounded-xl flex items-center gap-3 animate-fade-in shadow-xs border ${
          toastIsError
            ? 'bg-red-50 dark:bg-red-950/20 border-red-200 dark:border-red-800/30'
            : 'bg-emerald-50 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-800/30'
        }`}>
          {toastIsError
            ? <AlertCircle className="h-5 w-5 text-red-600 dark:text-red-400 flex-shrink-0" />
            : <CheckCircle className="h-5 w-5 text-emerald-600 dark:text-emerald-400 flex-shrink-0" />}
          <span className={`text-xs font-semibold ${toastIsError ? 'text-red-800 dark:text-red-300' : 'text-emerald-800 dark:text-emerald-300'}`}>{msg}</span>
          <button onClick={() => setShowToast(false)} className={`ml-auto ${toastIsError ? 'text-red-500 hover:text-red-700' : 'text-emerald-500 hover:text-emerald-700'}`}>
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* 1. Low-Intensity Refined Hero Section */}
      <div 
        className="rounded-[20px] p-8 shadow-xs relative overflow-hidden flex flex-col lg:flex-row justify-between items-start lg:items-center gap-6 border border-[#E8ECF2] dark:border-slate-800"
        style={{
          boxShadow: '0 4px 16px rgba(15, 23, 42, 0.01)',
          background: theme === 'dark' 
            ? 'radial-gradient(circle at 10% 20%, #172033 0%, transparent 40%), radial-gradient(circle at 50% 50%, #0F172A 0%, #0B1220 100%)'
            : 'radial-gradient(circle at 10% 20%, #F8FAFC 0%, transparent 50%), radial-gradient(circle at 90% 80%, #FFFDFB 0%, transparent 50%), radial-gradient(circle at 50% 50%, #FAFCFF 0%, #FFFFFF 100%)'
        }}
      >
        {/* Left Side: Avatar & Details */}
        <div className="flex flex-col sm:flex-row items-center sm:items-start gap-6 text-center sm:text-left z-10">
          <div className="relative">
            {/* Reduced avatar size to 80px (h-20 w-20) and removed heavy shadows */}
            <div className="h-20 w-20 rounded-full bg-orange-100 dark:bg-orange-950/20 text-[#F97316] flex items-center justify-center text-2xl font-bold border border-[#F97316]/10 select-none">
              {initials}
            </div>
            {profile.status === 'approved' && (
              <span className="absolute -bottom-0.5 -right-0.5 h-5 w-5 rounded-full bg-blue-500/10 text-blue-600 border border-blue-500/20 flex items-center justify-center" title="Verified Creator">
                <ShieldCheck className="h-3 w-3" />
              </span>
            )}
          </div>
          
          <div className="space-y-1.5 mt-0.5">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <h2 className="font-extrabold text-2xl text-gray-900 dark:text-slate-100 tracking-tight leading-none">{profile.name || 'Name not set'}</h2>
              <span className="inline-flex px-2 py-0.5 rounded-full text-[9px] font-bold uppercase bg-orange-500/10 text-[#F97316] border border-[#F97316]/10 align-middle">
                {profile.status === 'approved' ? 'Verified Creator' : 'Creator'}
              </span>
            </div>
            <p className="text-xs text-gray-500 dark:text-slate-400 font-medium">{profile.email}</p>
            <div className="flex flex-wrap items-center justify-center sm:justify-start gap-3.5 text-xs text-gray-400 dark:text-slate-450 mt-1 font-medium">
              <span className="flex items-center gap-1"><MapPin className="h-3.5 w-3.5" /> {profile.location || 'Location not added'}</span>
            </div>
          </div>
        </div>

        {/* Right Side: Onboarding Strength Card Widget */}
        <div className="w-full lg:w-72 flex flex-col gap-4.5 z-10 bg-white/40 dark:bg-[#162033]/40 p-4.5 rounded-xl">
          <div className="w-full space-y-1.5 text-left">
            <div className="flex items-center justify-between text-[10px] font-bold text-gray-400 uppercase tracking-wide">
              <span>Profile Strength</span>
              <span className="text-gray-900 dark:text-slate-100">{completionPct}%</span>
            </div>
            <div className="h-1.5 w-full bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
              <div 
                className="h-full bg-[#F97316] rounded-full transition-all duration-300" 
                style={{ width: `${completionPct}%` }} 
              />
            </div>
          </div>

          <div className="flex items-center mt-3">
            {isEditMode ? (
              <div className="flex gap-2 w-full">
                <button 
                  onClick={cancelEdit}
                  className="flex-1 h-8 rounded-lg border border-gray-200 text-xs font-bold text-gray-550 bg-white hover:bg-gray-50 dark:hover:bg-slate-800 transition cursor-pointer"
                >
                  Cancel
                </button>
                <button 
                  onClick={save}
                  disabled={saving}
                  className="flex-1 h-8 rounded-lg font-bold text-xs text-white bg-[#F97316] hover:bg-[#EA580C] transition shadow-xs disabled:opacity-60 cursor-pointer flex items-center justify-center gap-1"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>Save</span>
                </button>
              </div>
            ) : (
              <button 
                onClick={() => setIsEditMode(true)}
                className="w-full flex items-center justify-center gap-1.5 h-8 rounded-lg border border-gray-205 text-xs font-semibold text-gray-700 dark:text-slate-200 bg-white dark:bg-slate-800 hover:bg-gray-50 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                <Edit3 className="h-3.5 w-3.5 text-gray-400" />
                <span>Edit Profile</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Grid Content Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 items-start">
        
        {/* Left Column (2/3) - Basic Info & Social Handles */}
        <div className="lg:col-span-2 space-y-8">
          
          {/* Basic Information Card */}
          <div className="bg-white dark:bg-[#162033] rounded-[20px] border border-[#E8ECF2] dark:border-slate-800 p-8 shadow-xs text-left space-y-6 transition-all duration-300 hover:-translate-y-0.5">
            {/* Typography Header without colored backgrounds */}
            <div className="flex items-center gap-2 pb-4 border-b border-[#E8ECF2] dark:border-slate-800">
              <span className="text-[#64748B] dark:text-[#94A3B8]"><User className="h-4.5 w-4.5" /></span>
              <div>
                <h3 className="font-extrabold text-sm text-gray-900 dark:text-slate-100 uppercase tracking-wider">Basic Information</h3>
                <p className="text-[10px] text-gray-400 font-semibold mt-0.5">Manage your personal identification coordinates</p>
              </div>
            </div>

            {/* A refresh landed while these fields were being edited. Nothing was
                overwritten — this only tells the creator their copy is behind. */}
            {isEditMode && formBehindServer && (
              <div className="flex items-start gap-2 p-3 rounded-xl border border-amber-200 dark:border-amber-800/30 bg-amber-50 dark:bg-amber-950/20 text-left">
                <Info className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
                <p className="text-[10px] font-semibold text-amber-800 dark:text-amber-300 leading-snug">
                  Your profile changed on the server since you started editing. Your unsaved changes were kept —
                  saving will overwrite the newer copy.{' '}
                  <button
                    type="button"
                    onClick={discardUnsavedEdits}
                    className="underline font-bold hover:text-amber-900 dark:hover:text-amber-200 cursor-pointer"
                  >
                    Discard my edits and load the latest
                  </button>
                </p>
              </div>
            )}

            {isEditMode ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 pt-2">
                <Input label="Full Name" value={form.name} onChange={(v) => setForm({ ...form, name: v })} />
                <Field label="Phone Number">
                  <PhoneInput
                    className={portalInputCls}
                    value={form.phone}
                    onChange={(v) => setForm((f) => ({ ...f, phone: v }))}
                    invalid={!!form.phone && !isValidPhone(form.phone)}
                  />
                  {!!form.phone && !isValidPhone(form.phone) && (
                    <p className="text-[10px] font-semibold text-red-500">Enter a valid phone number for the selected country.</p>
                  )}
                </Field>
                <Input label="Niche" value={form.niche} onChange={(v) => setForm({ ...form, niche: v })} placeholder="e.g. Politics, Lifestyle, Travel" />
                <Field label="Location">
                  <LocationAutocomplete
                    className={portalInputCls}
                    value={form.location}
                    onChange={(v) => setForm((f) => ({ ...f, location: v }))}
                    fetchLocations={fetchPortalLocations}
                    cacheKey="portal"
                    placeholder="e.g. Mumbai, Maharashtra"
                  />
                </Field>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-y-6 gap-x-8 pt-2">
                <DetailRow label="Full Name" value={profile.name || 'Not set'} icon={User} />
                <DetailRow label="Email Address" value={profile.email} icon={Globe} />
                <DetailRow label="Phone Number" value={profile.phone || 'Not set'} icon={Phone} />
                <DetailRow label="Location" value={profile.location || 'Not set'} icon={MapPin} />
                <DetailRow label="Niche / Focus" value={profile.niche || 'Not set'} icon={Tag} />
              </div>
            )}
          </div>

          {/* Social Accounts Card */}
          <div className="bg-white dark:bg-[#162033] rounded-[20px] border border-[#E8ECF2] dark:border-slate-800 p-8 shadow-xs text-left space-y-6 transition-all duration-300 hover:-translate-y-0.5">
            {/* Typography Header without colored backgrounds */}
            <div className="flex items-center justify-between pb-4 border-b border-[#E8ECF2] dark:border-slate-800">
              <div className="flex items-center gap-2">
                <span className="text-[#64748B] dark:text-[#94A3B8]"><Instagram className="h-4.5 w-4.5" /></span>
                <div>
                  <h3 className="font-extrabold text-sm text-gray-900 dark:text-slate-100 uppercase tracking-wider">Social Accounts</h3>
                  <p className="text-[10px] text-gray-400 font-semibold mt-0.5">Connect your social network reach channels</p>
                </div>
              </div>
              {isEditMode && (
                <button 
                  type="button" 
                  onClick={() => setForm((f) => ({ ...f, socialHandles: [...f.socialHandles, emptyHandle()] }))}
                  className="flex items-center gap-1 h-8 px-3 rounded-lg border border-gray-200 text-xs font-semibold text-gray-700 dark:text-slate-200 bg-white dark:bg-slate-800 hover:bg-gray-50 transition cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add Channel</span>
                </button>
              )}
            </div>

            {isEditMode ? (
              <div className="space-y-4 pt-2">
                {ocrResultMsg && (
                  <div className={`p-3 rounded-xl text-xs font-semibold animate-pulse border ${
                    ocrResultTone === 'error'
                      ? 'bg-red-50 dark:bg-red-950/20 border-red-200 dark:border-red-800/30 text-red-700 dark:text-red-300'
                      : 'bg-emerald-50 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-850/30 text-emerald-800 dark:text-emerald-300'
                  }`}>
                    {ocrResultMsg}
                  </div>
                )}
                {form.socialHandles.map((h, i) => (
                  <div key={i} className="p-4 rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/30 dark:bg-slate-900/10 space-y-3 text-left">
                    <div className="flex justify-between items-center pb-2 border-b border-dashed border-slate-100 dark:border-slate-800">
                      <span className="text-xs font-bold text-slate-450 uppercase tracking-wider">Channel #{i + 1}</span>
                      <button 
                        type="button" 
                        onClick={() => setForm((f) => ({ ...f, socialHandles: f.socialHandles.filter((_, j) => j !== i) }))}
                        className="text-gray-400 hover:text-red-500 p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-slate-800 transition cursor-pointer"
                        title="Remove channel"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                      <div className="sm:col-span-3">
                        <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider block mb-1">Platform</label>
                        <select
                          className="w-full h-10 px-3 text-xs border border-gray-200 rounded-lg bg-white dark:bg-slate-800 focus:outline-none focus:border-[#F97316] text-slate-700 dark:text-slate-205"
                          value={canonicalPlatform(h.platform)}
                          onChange={(e) => updateHandle(i, 'platform', e.target.value)}
                        >
                          {platformOptionsFor(h.platform).map((p) => (
                            <option key={p.value} value={p.value}>{p.label}</option>
                          ))}
                        </select>
                      </div>

                      <div className="sm:col-span-5">
                        <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider block mb-1">Handle URL</label>
                        <input 
                          className="w-full h-10 px-3 text-xs border border-gray-200 rounded-lg bg-white dark:bg-slate-800 focus:outline-none focus:border-[#F97316] text-slate-700 dark:text-slate-205" 
                          placeholder="Profile URL"
                          value={h.url} 
                          onChange={(e) => updateHandle(i, 'url', e.target.value)} 
                        />
                      </div>

                      <div className="sm:col-span-4">
                        <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider block mb-1">Proof Screenshot URL</label>
                        <div className="flex gap-1 items-center">
                          <input 
                            className="flex-1 min-w-0 h-10 px-3 text-xs border border-gray-205 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800 focus:outline-none focus:border-[#F97316] text-slate-700 dark:text-slate-205" 
                            placeholder="Screenshot Link"
                            value={h.screenshotUrl} 
                            onChange={(e) => updateHandle(i, 'screenshotUrl', e.target.value)} 
                          />
                          <label className={`flex-shrink-0 cursor-pointer h-10 w-10 flex items-center justify-center border border-dashed border-gray-300 dark:border-slate-700 rounded-lg hover:bg-gray-50 dark:hover:bg-slate-700 text-gray-400 hover:text-gray-655 transition-colors ${uploadingIndex === i ? 'pointer-events-none opacity-50' : ''}`} title="Upload screenshot for OCR">
                            {uploadingIndex === i ? (
                              <span className="text-[10px] font-bold text-orange-500 animate-pulse">OCR</span>
                            ) : (
                              <Upload className="h-4 w-4" />
                            )}
                            <input type="file" accept="image/*" className="hidden" onChange={(e) => uploadScreenshot(i, e.target.files?.[0])} />
                          </label>
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="text-[10px] font-bold text-gray-450 uppercase tracking-wider block mb-1">Username / Handle</label>
                        <input
                          type="text"
                          className="w-full h-10 px-3 text-xs border border-gray-200 rounded-lg bg-white dark:bg-slate-800 focus:outline-none focus:border-[#F97316] text-slate-700 dark:text-slate-205"
                          placeholder="e.g. srinu_as_singh"
                          value={h.username || ''}
                          onChange={(e) => updateHandle(i, 'username', e.target.value)}
                        />
                      </div>

                      <div>
                        <label className="text-[10px] font-bold text-gray-450 uppercase tracking-wider block mb-1">Posts</label>
                        <input
                          type="number"
                          className="w-full h-10 px-3 text-xs border border-gray-200 rounded-lg bg-white dark:bg-slate-800 focus:outline-none focus:border-[#F97316] text-slate-700 dark:text-slate-205"
                          placeholder="e.g. 120"
                          value={h.postsCount || ''}
                          onChange={(e) => updateHandle(i, 'postsCount', e.target.value)}
                        />
                      </div>

                      <div>
                        <label className="text-[10px] font-bold text-gray-450 uppercase tracking-wider block mb-1">Followers</label>
                        <input
                          type="number"
                          className="w-full h-10 px-3 text-xs border border-gray-200 rounded-lg bg-white dark:bg-slate-800 focus:outline-none focus:border-[#F97316] text-slate-700 dark:text-slate-205"
                          placeholder="e.g. 50000"
                          value={h.followerCount || ''}
                          onChange={(e) => updateHandle(i, 'followerCount', e.target.value)}
                        />
                      </div>

                      <div>
                        <label className="text-[10px] font-bold text-gray-450 uppercase tracking-wider block mb-1">Following</label>
                        <input
                          type="number"
                          className="w-full h-10 px-3 text-xs border border-gray-200 rounded-lg bg-white dark:bg-slate-800 focus:outline-none focus:border-[#F97316] text-slate-700 dark:text-slate-205"
                          placeholder="e.g. 300"
                          value={h.followingCount || ''}
                          onChange={(e) => updateHandle(i, 'followingCount', e.target.value)}
                        />
                      </div>

                      <div>
                        <label className="text-[10px] font-bold text-gray-450 uppercase tracking-wider block mb-1">Engagement Rate (%)</label>
                        <input
                          type="number"
                          step="0.01"
                          className="w-full h-10 px-3 text-xs border border-gray-200 rounded-lg bg-white dark:bg-slate-800 focus:outline-none focus:border-[#F97316] text-slate-700 dark:text-slate-205"
                          placeholder="e.g. 3.45"
                          value={h.engagementRate || ''}
                          onChange={(e) => updateHandle(i, 'engagementRate', e.target.value)}
                        />
                      </div>

                      <div>
                        <label className="text-[10px] font-bold text-gray-450 uppercase tracking-wider block mb-1">Avg Impressions/Views</label>
                        <input
                          type="number"
                          className="w-full h-10 px-3 text-xs border border-gray-200 rounded-lg bg-white dark:bg-slate-800 focus:outline-none focus:border-[#F97316] text-slate-700 dark:text-slate-205"
                          placeholder="e.g. 15000"
                          value={h.avgImpressions || ''}
                          onChange={(e) => updateHandle(i, 'avgImpressions', e.target.value)}
                        />
                      </div>
                    </div>
                    
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="text-[10px] font-bold text-gray-450 uppercase tracking-wider block mb-1">Profile Name <span className="font-medium text-gray-400 normal-case">(as read — emojis excluded)</span></label>
                        <input
                          type="text"
                          className="w-full h-10 px-3 text-xs border border-gray-200 rounded-lg bg-white dark:bg-slate-800 focus:outline-none focus:border-[#F97316] text-slate-700 dark:text-slate-205"
                          placeholder="Auto-filled from screenshot"
                          value={h.displayName || ''}
                          onChange={(e) => updateHandle(i, 'displayName', e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-bold text-gray-450 uppercase tracking-wider block mb-1">Bio <span className="font-medium text-gray-400 normal-case">(as read — emojis excluded)</span></label>
                        <input
                          type="text"
                          className="w-full h-10 px-3 text-xs border border-gray-200 rounded-lg bg-white dark:bg-slate-800 focus:outline-none focus:border-[#F97316] text-slate-700 dark:text-slate-205"
                          placeholder="Auto-filled from screenshot"
                          value={h.bio || ''}
                          onChange={(e) => updateHandle(i, 'bio', e.target.value)}
                        />
                      </div>
                    </div>

                    {h.lastSyncDate && (
                      <div className="text-[10px] text-gray-400 font-semibold text-left pt-1">
                        Last sync: {new Date(h.lastSyncDate).toLocaleString()}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-4 pt-2">
                {(!profile.socialHandles || profile.socialHandles.length === 0) ? (
                  <p className="text-xs text-gray-400 py-2">No social channels connected yet. Click Edit Profile to add handles.</p>
                ) : (
                  profile.socialHandles.map((h, i) => {
                    const IconComp = PLATFORM_ICONS[h.platform?.toLowerCase()] || Globe;

                    return (
                      <div key={i} className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-slate-50/10 dark:bg-slate-900/10 rounded-xl border border-slate-100 dark:border-slate-800 gap-4">
                        <div className="flex items-center gap-3 min-w-0">
                          {/* Replaced bulky container with clean aligned icon */}
                          <IconComp className="h-4.5 w-4.5 text-[#F97316] flex-shrink-0" />
                          <div className="min-w-0 text-left">
                            <div className="flex items-center gap-2">
                              <span className="font-extrabold text-xs text-gray-800 dark:text-slate-200 uppercase tracking-wider">{h.platform}</span>
                            </div>
                            <a 
                              href={h.url} 
                              target="_blank" 
                              rel="noreferrer" 
                              className="text-[11px] text-blue-600 dark:text-blue-400 hover:underline block truncate mt-0.5 font-medium"
                            >
                              {h.url}
                            </a>
                          </div>
                        </div>
                        
                        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 justify-between sm:justify-end border-t sm:border-t-0 pt-2 sm:pt-0 border-slate-100 dark:border-slate-800">
                          <div className="text-left sm:text-right">
                            <p className="text-[9px] font-bold text-gray-400 uppercase tracking-wider">Followers</p>
                            <p className="text-sm font-extrabold text-gray-800 dark:text-slate-150 mt-0.5 flex items-center gap-1.5 sm:justify-end">
                              <Users className="h-3.5 w-3.5 text-gray-450" />
                              <span>{h.followerCount ? h.followerCount.toLocaleString() : 'Not stated'}</span>
                            </p>
                          </div>

                          {/* Engagement and impressions are typed in by the creator — nothing
                              measures them — so an unset value stays blank rather than reading 0. */}
                          {h.engagementRate > 0 && (
                            <div className="text-left sm:text-right">
                              <p className="text-[9px] font-bold text-gray-400 uppercase tracking-wider">Engagement Rate <span className="normal-case font-semibold">(self-declared)</span></p>
                              <p className="text-sm font-extrabold text-gray-800 dark:text-slate-150 mt-0.5 flex items-center gap-1.5 sm:justify-end">
                                <Sparkles className="h-3.5 w-3.5 text-gray-450" />
                                <span>{h.engagementRate}%</span>
                              </p>
                            </div>
                          )}

                          {h.avgImpressions > 0 && (
                            <div className="text-left sm:text-right">
                              <p className="text-[9px] font-bold text-gray-400 uppercase tracking-wider">Avg Impressions/Views <span className="normal-case font-semibold">(self-declared)</span></p>
                              <p className="text-sm font-extrabold text-gray-800 dark:text-slate-150 mt-0.5 flex items-center gap-1.5 sm:justify-end">
                                <Activity className="h-3.5 w-3.5 text-gray-450" />
                                <span>{h.avgImpressions.toLocaleString()}</span>
                              </p>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>

        </div>

        {/* Right Column (1/3) - Bio, Completion & Documents */}
        <div className="space-y-8">
          
          {/* Biography Card */}
          <div className="bg-white dark:bg-[#162033] rounded-[20px] border border-[#E8ECF2] dark:border-slate-800 p-8 shadow-xs text-left space-y-5 transition-all duration-300 hover:-translate-y-0.5">
            {/* Typography Header without colored backgrounds */}
            <div className="flex items-center gap-2 pb-4 border-b border-[#E8ECF2] dark:border-slate-800">
              <span className="text-[#64748B] dark:text-[#94A3B8]"><Edit3 className="h-4.5 w-4.5" /></span>
              <div>
                <h3 className="font-extrabold text-sm text-gray-900 dark:text-slate-100 uppercase tracking-wider">Biography</h3>
                <p className="text-[10px] text-gray-400 font-semibold mt-0.5">Creator bio pitch coordinates</p>
              </div>
            </div>

            {isEditMode ? (
              <textarea 
                value={form.bio} 
                onChange={(e) => setForm({ ...form, bio: e.target.value })} 
                rows={5}
                placeholder="Write a brief biography introducing yourself to brands..."
                className="w-full text-xs border border-gray-200 dark:border-slate-700 rounded-xl p-3 bg-white dark:bg-slate-800 focus:outline-none focus:border-[#F97316] placeholder-gray-400" 
              />
            ) : (
              <div className="space-y-4 pt-2">
                <p className="text-xs text-gray-600 dark:text-slate-350 leading-relaxed font-normal whitespace-pre-line">
                  {profile.bio || 'No biography written yet.'}
                </p>
                
                {profile.niche && (
                  <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
                    <p className="text-[9px] font-bold text-gray-400 uppercase tracking-wider mb-2">Creator Focus</p>
                    <div className="flex flex-wrap gap-1.5">
                      {getNicheTags(profile.niche).map((tag, i) => (
                        <span key={i} className="text-[10px] font-bold px-2 py-0.5 rounded bg-orange-500/10 text-[#F97316] border border-[#F97316]/10">
                          {tag}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Profile Setup Checklist Widget */}
          <div className="bg-white dark:bg-[#162033] rounded-[20px] border border-[#E8ECF2] dark:border-slate-800 p-8 shadow-xs text-left space-y-4 transition-all duration-300 hover:-translate-y-0.5">
            <h3 className="font-extrabold text-sm text-gray-900 dark:text-slate-100 uppercase tracking-wider pb-2 border-b border-[#E8ECF2] dark:border-slate-800">Profile Setup</h3>
            <div className="space-y-3.5">
              <div className="space-y-1">
                <div className="h-1.5 w-full bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                  <div className="h-full bg-[#F97316] rounded-full" style={{ width: `${(completedChecklistCount / checklist.length) * 100}%` }} />
                </div>
                <span className="text-[9px] font-bold text-gray-400 block mt-1 uppercase">
                  {completedChecklistCount} of {checklist.length} completed
                </span>
              </div>

              <div className="space-y-2 pt-1">
                {checklist.map((item, idx) => (
                  <div key={idx} className="flex items-center gap-2.5 text-xs font-semibold text-gray-650 dark:text-slate-350">
                    {item.completed ? (
                      <Check className="h-3.5 w-3.5 text-green-500 flex-shrink-0" />
                    ) : (
                      <span className="h-3.5 w-3.5 rounded-full border border-gray-300 dark:border-slate-700 flex-shrink-0" />
                    )}
                    <span className={item.completed ? 'text-gray-800 dark:text-slate-305' : 'text-gray-400 dark:text-slate-500'}>{item.label}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Verification Documents Card */}
          <div className="bg-white dark:bg-[#162033] rounded-[20px] border border-[#E8ECF2] dark:border-slate-800 p-8 shadow-xs text-left space-y-5 transition-all duration-300 hover:-translate-y-0.5">
            {/* Typography Header without colored backgrounds */}
            <div className="flex items-center justify-between pb-4 border-b border-[#E8ECF2] dark:border-slate-800">
              <div className="flex items-center gap-2">
                <span className="text-[#64748B] dark:text-[#94A3B8]"><Shield className="h-4.5 w-4.5" /></span>
                <div>
                  <h3 className="font-extrabold text-sm text-gray-900 dark:text-slate-100 uppercase tracking-wider">Verification</h3>
                  <p className="text-[10px] text-gray-400 font-semibold mt-0.5">ID and payout documents reviewed by the platform team</p>
                </div>
              </div>
              <button 
                type="button"
                onClick={() => setShowUploadModal(true)}
                className="p-1 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg text-gray-400 hover:text-gray-700 transition cursor-pointer"
                title="Upload Verification Document"
              >
                <Upload className="h-4 w-4" />
              </button>
            </div>

            {docError && (
              <div className="text-[11px] font-semibold text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/20 border border-red-100 dark:border-red-800/30 p-2.5 rounded-lg flex items-center gap-1.5">
                <AlertCircle className="h-3.5 w-3.5 flex-shrink-0" /> <span>{docError}</span>
              </div>
            )}

            <div className="space-y-3 pt-2">
              {!documents.length ? (
                <p className="text-xs text-gray-400 py-2">
                  No documents uploaded yet. Use the upload button to submit your ID, PAN, bank or address proof.
                </p>
              ) : (
                documents.map((doc) => {
                  const DocIcon = DOC_ICONS[doc.type] || DOC_ICONS.default;
                  let badgeClass = 'bg-slate-50 text-slate-500 border-slate-200 dark:bg-slate-900 dark:text-slate-400 dark:border-slate-800';
                  if (doc.status === 'Verified') badgeClass = 'bg-green-500/10 text-green-700 dark:text-green-400 border-green-500/20';
                  else if (doc.status === 'Pending Review') badgeClass = 'bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/20';
                  else if (doc.status === 'Rejected') badgeClass = 'bg-red-500/10 text-red-700 dark:text-red-400 border-red-500/20';

                  const uploadedOn = doc.uploadedAt ? new Date(doc.uploadedAt).toLocaleDateString() : '—';
                  const isDeleting = deletingDocId === doc.id;

                  return (
                    <div key={doc.id} className="flex items-center justify-between p-3.5 bg-slate-50/10 dark:bg-slate-900/10 border border-slate-100 dark:border-slate-800 rounded-xl gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <DocIcon className="h-4 w-4 text-slate-400 flex-shrink-0" />
                        <div className="min-w-0 text-left">
                          <a
                            href={`${API_URL}${doc.url}`}
                            target="_blank"
                            rel="noreferrer"
                            className="text-xs font-bold text-gray-800 dark:text-slate-205 truncate leading-none hover:text-[#F97316] transition block"
                            title={doc.originalName || doc.name}
                          >
                            {doc.name}
                          </a>
                          <p className="text-[9px] text-gray-400 mt-1 font-semibold">Uploaded {uploadedOn}</p>
                          {doc.status === 'Rejected' && (
                            <p className="text-[9px] text-red-500 dark:text-red-400 mt-1 font-semibold whitespace-normal">
                              {doc.reviewNote
                                ? `Rejected: ${doc.reviewNote}`
                                : 'Rejected — no reason was recorded. Contact the platform team before re-uploading.'}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        <span className={`inline-flex px-1.5 py-0.5 rounded text-[8px] font-bold uppercase border ${badgeClass}`}>
                          {doc.status}
                        </span>

                        {/* A verified account's credentials are locked. The tooltip sits on
                            the wrapper, not the button — browsers swallow hover events on a
                            disabled button, so it would never show. */}
                        <span className="relative group">
                          <button
                            type="button"
                            onClick={() => deleteDocument(doc)}
                            disabled={isDeleting || documentsLocked}
                            aria-label={documentsLocked ? DOCUMENTS_LOCKED_HINT : `Delete ${doc.name}`}
                            title={documentsLocked ? '' : `Delete ${doc.name}`}
                            className="text-gray-400 hover:text-red-500 p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-slate-800 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:text-gray-400 disabled:hover:bg-transparent"
                          >
                            {documentsLocked
                              ? <Lock className="h-3.5 w-3.5" />
                              : <Trash2 className={`h-3.5 w-3.5 ${isDeleting ? 'animate-pulse' : ''}`} />}
                          </button>

                          {documentsLocked && (
                            <span
                              role="tooltip"
                              className="pointer-events-none absolute bottom-full right-0 mb-1.5 hidden group-hover:block w-52 z-20
                                         rounded-lg bg-slate-900 dark:bg-slate-700 px-2.5 py-1.5 text-[10px] font-semibold leading-snug
                                         text-white shadow-lg text-left"
                            >
                              {DOCUMENTS_LOCKED_HINT}
                            </span>
                          )}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

        </div>

      </div>

      {/* Upload Document Modal Dialog */}
      {showUploadModal && (
        <div className="fixed inset-0 bg-slate-900/60 z-50 flex items-center justify-center p-4 overflow-y-auto backdrop-blur-xs">
          <div className="absolute inset-0 cursor-default" onClick={closeUploadModal} />

          <form
            onSubmit={handleDocumentUpload}
            className="relative bg-white dark:bg-[#162033] rounded-[24px] shadow-2xl border border-gray-100 dark:border-slate-800 w-full max-w-md overflow-hidden flex flex-col z-10 text-left animate-fade-in"
          >
            <div className="px-6 py-5 border-b border-gray-100 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-base font-extrabold text-gray-900 dark:text-slate-100">Upload Document</h3>
                <p className="text-[10px] text-gray-450 mt-0.5">Submit credentials for platform audit</p>
              </div>
              <button
                type="button"
                onClick={closeUploadModal}
                className="text-gray-400 hover:text-gray-600 p-2 rounded-xl hover:bg-gray-100 dark:hover:bg-slate-800 transition cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="space-y-2">
                <label className="text-xs font-bold text-gray-600 dark:text-slate-400 uppercase tracking-wide">Document Type</label>
                <select 
                  value={uploadDocType}
                  onChange={(e) => setUploadDocType(e.target.value)}
                  className="w-full h-11 px-3.5 text-sm border border-gray-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 focus:outline-none"
                >
                  <option value="Government ID">Government ID</option>
                  <option value="PAN Card">PAN Card</option>
                  <option value="Bank Account Proof">Bank Account Proof</option>
                  <option value="Address Proof">Address Proof</option>
                  <option value="Other">Other Document</option>
                </select>
              </div>

              {uploadDocType === 'Other' && (
                <div className="space-y-2">
                  <label className="text-xs font-bold text-gray-600 dark:text-slate-400 uppercase tracking-wide">Document Name</label>
                  <input 
                    type="text"
                    value={uploadDocCustomName}
                    onChange={(e) => setUploadDocCustomName(e.target.value)}
                    placeholder="Enter document title"
                    className="w-full h-11 px-3.5 text-sm border border-gray-205 dark:border-slate-800 rounded-xl focus:outline-none"
                    required
                  />
                </div>
              )}

              <div className="space-y-2">
                <label className="text-xs font-bold text-gray-600 dark:text-slate-400 uppercase tracking-wide">Choose File</label>
                <div className="border border-dashed border-gray-300 dark:border-slate-800 hover:border-gray-450 dark:hover:border-slate-700 rounded-xl p-6 text-center transition cursor-pointer relative bg-slate-50/20">
                  <input
                    type="file"
                    accept="image/*,application/pdf"
                    onChange={(e) => { setSelectedFile(e.target.files[0]); setDocError(''); }}
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                    required
                  />
                  <Upload className="h-8 w-8 text-gray-400 mx-auto mb-2" />
                  <p className="text-xs text-gray-500 font-semibold">
                    {selectedFile ? selectedFile.name : 'Click to select or drag document files here'}
                  </p>
                  <p className="text-[10px] text-gray-400 mt-1">PDF, PNG, JPG up to 10MB</p>
                </div>
              </div>

              {docError && (
                <div className="text-xs font-semibold text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/20 border border-red-100 dark:border-red-800/30 p-2.5 rounded-lg flex items-center gap-1.5">
                  <AlertCircle className="h-4 w-4 flex-shrink-0" /> <span>{docError}</span>
                </div>
              )}

              {documents.some((d) => d.name === (uploadDocType === 'Other' ? uploadDocCustomName.trim() : uploadDocType)) && (
                <p className="text-[10px] font-semibold text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
                  <Info className="h-3.5 w-3.5 flex-shrink-0" />
                  <span>A document with this name already exists — uploading will replace it.</span>
                </p>
              )}
            </div>

            <div className="px-6 py-4 border-t border-gray-100 dark:border-slate-800 flex justify-end gap-3 bg-slate-50 dark:bg-slate-900/10">
              <button
                type="button"
                onClick={closeUploadModal}
                className="h-10 px-4 rounded-xl border border-gray-200 dark:border-slate-800 text-xs font-bold text-gray-500 bg-white dark:bg-slate-800 hover:bg-gray-50 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={uploadingDoc}
                className="h-10 px-5 rounded-xl font-bold text-xs text-white bg-[#F97316] hover:bg-[#EA580C] dark:bg-[#2563EB] dark:hover:bg-[#3b82f6] transition shadow-xs cursor-pointer disabled:opacity-60"
              >
                {uploadingDoc ? 'Uploading…' : 'Upload'}
              </button>
            </div>
          </form>
        </div>
      )}
      
      {/* Floating Save/Cancel bar in edit mode */}
      {isEditMode && (
        <div className="fixed bottom-6 right-6 z-40 bg-white dark:bg-[#162033] border border-gray-150 dark:border-slate-800 px-6 py-3.5 rounded-2xl shadow-xl flex items-center gap-3 animate-fade-in">
          <span className="text-xs font-bold text-gray-405 uppercase tracking-wide mr-2">Unsaved changes</span>
          <button 
            onClick={cancelEdit}
            className="h-9 px-4 rounded-xl border border-gray-200 dark:border-slate-700 text-xs font-bold text-gray-500 bg-white dark:bg-slate-800 hover:bg-gray-50 dark:hover:bg-slate-750 transition active:scale-[0.98] cursor-pointer"
          >
            Cancel
          </button>
          <button 
            onClick={save}
            disabled={saving}
            className="h-9 px-5 rounded-xl font-bold text-xs text-white bg-[#F97316] hover:bg-[#EA580C] dark:bg-[#2563EB] dark:hover:bg-[#3b82f6] transition shadow-sm disabled:opacity-60 active:scale-[0.98] cursor-pointer flex items-center gap-1.5"
          >
            <Save className="h-3.5 w-3.5" />
            <span>{saving ? 'Saving...' : 'Save'}</span>
          </button>
        </div>
      )}

      <ConfirmDialog
        open={!!deleteDocTarget}
        tone="danger"
        icon={Trash2}
        title="Delete this document?"
        description={deleteDocTarget && (
          <span className="block">
            <b className="text-gray-700 dark:text-slate-200">“{deleteDocTarget.name}”</b> will be removed from your
            account. You will need to upload it again before your profile can be verified.
          </span>
        )}
        confirmLabel="Delete document"
        busy={!!deletingDocId}
        onCancel={() => setDeleteDocTarget(null)}
        onConfirm={confirmDeleteDocument}
      />
    </div>
  );
};

const portalInputCls = 'w-full h-10 px-3 text-xs border border-gray-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 focus:outline-none transition';

// Label + control wrapper, so a plain input and a richer control (the location
// autocomplete) sit identically in the form grid.
const Field = ({ label, children }) => (
  <div className="space-y-2 text-left">
    <label className="text-[10px] font-bold text-gray-450 dark:text-slate-400 uppercase tracking-wide">{label}</label>
    {children}
  </div>
);

const Input = ({ label, value, onChange, placeholder }) => (
  <Field label={label}>
    <input
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className={portalInputCls}
    />
  </Field>
);

const DetailRow = ({ label, value, icon: Icon }) => (
  <div className="flex gap-3 items-center text-left">
    <Icon className="h-4.5 w-4.5 text-[#F97316] flex-shrink-0" />
    <div className="min-w-0 space-y-0.5">
      <p className="text-[9px] font-bold text-gray-400 dark:text-slate-400 uppercase tracking-wider leading-none">{label}</p>
      <p className="text-xs font-bold text-gray-800 dark:text-slate-100 truncate leading-none mt-1">{value}</p>
    </div>
  </div>
);

export default MyProfile;
