import React, { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Lock, Eye, EyeOff, Shield, Bell, Globe, AlertCircle, Info, X } from 'lucide-react';
import inf from './api';
import PhoneInput, { isValidPhone } from '../../components/PhoneInput';
import { useRegisterRefresh } from '../../components/PageRefresh';

const ORANGE = '#F97316';
const ORANGE_HOVER = '#EA580C';

// Mirrors the defaults on the backend preferences schema, so an account saved
// before that field existed still reads back a complete set of switches.
const seedPreferences = (p) => {
  const prefs = (p && p.preferences) || {};
  return {
    emailNotifications: prefs.emailNotifications ?? true,
    smsNotifications: prefs.smsNotifications ?? false,
    marketingEmails: prefs.marketingEmails ?? true,
  };
};

// The only place the General form is built from a server payload, so a seeded
// form and a re-seeded one are byte-identical and can be compared as JSON.
const generalFromProfile = (p) => ({
  name: (p && p.name) || '',
  phone: (p && p.phone) || '',
});

// A form is "dirty" when its live values no longer match the snapshot it was
// last seeded with. JSON comparison is enough because every seed comes out of
// generalFromProfile / seedPreferences above, so key order is stable.
const snapshot = (value) => JSON.stringify(value);

// Applies a freshly fetched server copy to one form.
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

const Settings = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [savingGeneral, setSavingGeneral] = useState(false);
  const [msgGeneral, setMsgGeneral] = useState({ text: '', isError: false });
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [msgPrefs, setMsgPrefs] = useState({ text: '', isError: false });

  // Form states
  const [generalForm, setGeneralForm] = useState({ name: '', phone: '' });
  const [preferences, setPreferences] = useState(seedPreferences(null));

  // Dirty tracking for the header refresh button. Both forms are always on
  // screen and are saved independently, so each keeps its own record. The loader
  // runs with no arguments from the shell and therefore cannot read the form
  // state out of a render closure — these carry the live values instead.
  const generalSyncRef = useRef({ live: null, seeded: null, server: null });
  const prefsSyncRef = useRef({ live: null, seeded: null, server: null });
  const [generalBehindServer, setGeneralBehindServer] = useState(false);
  const [prefsBehindServer, setPrefsBehindServer] = useState(false);

  useEffect(() => {
    generalSyncRef.current.live = generalForm;
    prefsSyncRef.current.live = preferences;
  });

  // Change Password Modal state
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [passwordForm, setPasswordForm] = useState({
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
  });
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordMsg, setPasswordMsg] = useState({ text: '', isError: false });

  // Load profile details.
  // preserveDirtyForms is set by the header refresh only: the read-only profile
  // always takes the new payload, but a form the creator has typed into keeps its
  // values — nothing on this page hints that a refresh could discard them.
  const loadProfile = async ({ preserveDirtyForms = false } = {}) => {
    try {
      const res = await inf.get('/me');
      const p = res.data.influencer;
      setProfile(p);
      applyServerCopy(generalSyncRef.current, generalFromProfile(p), setGeneralForm, setGeneralBehindServer, {
        preserveDirty: preserveDirtyForms,
      });
      applyServerCopy(prefsSyncRef.current, seedPreferences(p), setPreferences, setPrefsBehindServer, {
        preserveDirty: preserveDirtyForms,
      });
    } catch (err) {
      console.error('Failed to load settings profile', err);
    } finally {
      setLoading(false);
    }
  };

  // Discard handlers for the inline "your copy is behind" notes — each drops only
  // its own form's unsaved edits, back to the copy the last refresh brought down.
  const discardGeneralEdits = () => {
    if (!profile) return;
    applyServerCopy(generalSyncRef.current, generalFromProfile(profile), setGeneralForm, setGeneralBehindServer, {
      preserveDirty: false,
    });
  };

  const discardPreferenceEdits = () => {
    if (!profile) return;
    applyServerCopy(prefsSyncRef.current, seedPreferences(profile), setPreferences, setPrefsBehindServer, {
      preserveDirty: false,
    });
  };

  useEffect(() => {
    loadProfile();
  }, []);

  // The header refresh always updates the read-only profile, but re-seeds the
  // General and Notification forms only while they are untouched. It reads those
  // forms through their sync refs, never through a render closure, hence the
  // empty deps.
  useRegisterRefresh(() => loadProfile({ preserveDirtyForms: true }), []);

  // Listen to search params to open change password modal
  useEffect(() => {
    if (searchParams.get('openPasswordModal') === 'true') {
      setShowPasswordModal(true);
      setSearchParams({});
    }
  }, [searchParams, setSearchParams]);

  // Handle general settings update
  const handleSaveGeneral = async (e) => {
    e.preventDefault();
    if (!isValidPhone(generalForm.phone)) {
      setMsgGeneral({ text: 'Enter a valid phone number for the selected country, or leave it blank.', isError: true });
      return;
    }
    setSavingGeneral(true);
    setMsgGeneral({ text: '', isError: false });
    try {
      const res = await inf.put('/profile', {
        name: generalForm.name,
        phone: generalForm.phone,
      });
      if (res.data.ok) {
        const p = res.data.influencer;
        setProfile(p);
        // Re-seed from the response so the fields show what was actually stored,
        // which also makes this form pristine again for the refresh button.
        applyServerCopy(generalSyncRef.current, generalFromProfile(p), setGeneralForm, setGeneralBehindServer, {
          preserveDirty: false,
        });
        setMsgGeneral({ text: 'General settings updated successfully.', isError: false });
      }
    } catch (err) {
      setMsgGeneral({ text: err.response?.data?.message || 'Failed to update settings.', isError: true });
    } finally {
      setSavingGeneral(false);
    }
  };

  // Saved separately from the General form so neither section discards the
  // other's unsaved edits when it re-seeds from the response.
  const handleSavePreferences = async (e) => {
    e.preventDefault();
    setSavingPrefs(true);
    setMsgPrefs({ text: '', isError: false });
    try {
      const res = await inf.put('/profile', { preferences });
      if (res.data.ok) {
        setProfile(res.data.influencer);
        applyServerCopy(prefsSyncRef.current, seedPreferences(res.data.influencer), setPreferences, setPrefsBehindServer, {
          preserveDirty: false,
        });
        setMsgPrefs({ text: 'Notification preferences saved.', isError: false });
      }
    } catch (err) {
      setMsgPrefs({ text: err.response?.data?.message || 'Failed to save preferences.', isError: true });
    } finally {
      setSavingPrefs(false);
    }
  };

  // Password strength checker
  const getPasswordStrength = (pwd) => {
    if (!pwd) return { label: '', color: 'bg-gray-200', pct: 0 };
    let score = 0;
    if (pwd.length >= 8) score += 1;
    if (/[A-Z]/.test(pwd)) score += 1;
    if (/[0-9]/.test(pwd)) score += 1;
    if (/[^A-Za-z0-9]/.test(pwd)) score += 1;

    if (score <= 1) return { label: 'Weak', color: 'bg-red-500', pct: 25 };
    if (score === 2) return { label: 'Medium', color: 'bg-yellow-500', pct: 50 };
    if (score === 3) return { label: 'Strong', color: 'bg-green-500', pct: 75 };
    return { label: 'Very Strong', color: 'bg-emerald-500', pct: 100 };
  };

  const strength = getPasswordStrength(passwordForm.newPassword);

  // Handle change password submission
  const handleChangePasswordSubmit = async (e) => {
    e.preventDefault();
    if (passwordForm.newPassword !== passwordForm.confirmPassword) {
      setPasswordMsg({ text: 'New passwords do not match.', isError: true });
      return;
    }
    if (passwordForm.newPassword.length < 6) {
      setPasswordMsg({ text: 'New password must be at least 6 characters.', isError: true });
      return;
    }

    setSavingPassword(true);
    setPasswordMsg({ text: '', isError: false });

    try {
      const res = await inf.put('/profile/password', {
        currentPassword: passwordForm.currentPassword,
        newPassword: passwordForm.newPassword,
      });
      if (res.data.ok) {
        setPasswordMsg({ text: 'Password changed successfully!', isError: false });
        setPasswordForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
        setTimeout(() => {
          setShowPasswordModal(false);
          setPasswordMsg({ text: '', isError: false });
        }, 1500);
      }
    } catch (err) {
      setPasswordMsg({ text: err.response?.data?.message || 'Failed to update password.', isError: true });
    } finally {
      setSavingPassword(false);
    }
  };

  if (loading) return <div className="text-gray-400 text-sm">Loading settings…</div>;
  // The load can fail; without this the read-only email field below dereferences null.
  if (!profile) return <div className="text-gray-400 text-sm">We couldn’t load your settings. Please refresh the page to try again.</div>;

  return (
    <div className="space-y-6 max-w-5xl mx-auto text-slate-800 animate-fade-in pb-12">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {/* General & Profile Settings Card */}
        <div className="md:col-span-2 space-y-6">
          <form onSubmit={handleSaveGeneral} className="bg-white rounded-2xl border border-gray-150 p-6 md:p-8 shadow-xs space-y-5">
            <h3 className="text-xs font-bold text-gray-450 uppercase tracking-widest flex items-center gap-1.5 border-b border-gray-100 pb-3">
              <Globe className="h-4 w-4 text-[#F97316]" /> General Settings
            </h3>

            {/* A refresh landed while these fields were being edited. Nothing was
                overwritten — this only says the copy on screen is behind. */}
            {generalBehindServer && (
              <div className="flex items-start gap-2 p-3 rounded-xl border border-amber-200 bg-amber-50">
                <Info className="h-3.5 w-3.5 text-amber-600 flex-shrink-0 mt-0.5" />
                <p className="text-[10px] font-semibold text-amber-800 leading-snug">
                  These details changed on the server since you started editing. Your unsaved changes were kept —
                  saving will overwrite the newer copy.{' '}
                  <button type="button" onClick={discardGeneralEdits} className="underline font-bold hover:text-amber-900">
                    Discard my edits and load the latest
                  </button>
                </p>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="text-xs font-bold text-gray-500 uppercase tracking-wide">Display Name</label>
                <input 
                  type="text" 
                  value={generalForm.name} 
                  onChange={(e) => setGeneralForm({ ...generalForm, name: e.target.value })} 
                  className="w-full h-11 px-3.5 text-sm border border-gray-200 rounded-xl bg-gray-50/50 focus:outline-none focus:border-[#F97316] transition"
                />
              </div>

              <div className="space-y-2">
                <label className="text-xs font-bold text-gray-500 uppercase tracking-wide">Phone Number</label>
                <PhoneInput
                  className="w-full h-11 px-3.5 text-sm border border-gray-200 dark:border-slate-700 rounded-xl bg-gray-50/50 dark:bg-slate-800 focus:outline-none focus:border-[#F97316] transition"
                  value={generalForm.phone}
                  onChange={(v) => setGeneralForm((f) => ({ ...f, phone: v }))}
                  invalid={!!generalForm.phone && !isValidPhone(generalForm.phone)}
                />
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-xs font-bold text-gray-500 uppercase tracking-wide">Email Address (Read-only)</label>
              <input 
                type="email" 
                value={profile.email} 
                disabled 
                className="w-full h-11 px-3.5 text-sm border border-gray-250 rounded-xl bg-gray-100/50 text-gray-450 cursor-not-allowed focus:outline-none"
              />
              <p className="text-[10px] text-gray-400">Your email address is managed globally and cannot be modified.</p>
            </div>

            <div className="flex items-center gap-4 pt-3 border-t border-gray-100">
              <button 
                type="submit" 
                disabled={savingGeneral}
                className="h-11 px-6 rounded-xl font-bold text-xs text-white disabled:opacity-60 transition active:scale-[0.98]" 
                style={{ backgroundColor: ORANGE }}
                onMouseEnter={(e) => e.currentTarget.style.backgroundColor = ORANGE_HOVER}
                onMouseLeave={(e) => e.currentTarget.style.backgroundColor = ORANGE}
              >
                {savingGeneral ? 'Saving General Settings…' : 'Save General Settings'}
              </button>
              {msgGeneral.text && (
                <span className={`text-xs font-semibold ${msgGeneral.isError ? 'text-red-500' : 'text-[#F97316]'}`}>{msgGeneral.text}</span>
              )}
            </div>
          </form>

          {/* Preferences Card */}
          <form onSubmit={handleSavePreferences} className="bg-white rounded-2xl border border-gray-150 p-6 md:p-8 shadow-xs space-y-5">
            <h3 className="text-xs font-bold text-gray-450 uppercase tracking-widest flex items-center gap-1.5 border-b border-gray-100 pb-3">
              <Bell className="h-4 w-4 text-[#F97316]" /> Notification Preferences
            </h3>

            <p className="text-[11px] text-gray-400 leading-normal">
              Campaign, auction and award alerts are delivered to the notification bell in this portal today.
              These switches record which extra channels you want to be contacted on as we roll them out.
            </p>

            {prefsBehindServer && (
              <div className="flex items-start gap-2 p-3 rounded-xl border border-amber-200 bg-amber-50">
                <Info className="h-3.5 w-3.5 text-amber-600 flex-shrink-0 mt-0.5" />
                <p className="text-[10px] font-semibold text-amber-800 leading-snug">
                  Your saved preferences changed on the server since you started editing. The switches you set were
                  kept — saving will overwrite the newer copy.{' '}
                  <button type="button" onClick={discardPreferenceEdits} className="underline font-bold hover:text-amber-900">
                    Discard my changes and load the latest
                  </button>
                </p>
              </div>
            )}

            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs font-bold text-gray-700">Email Notifications</p>
                  <p className="text-[10px] text-gray-400">Campaign updates and auction awards.</p>
                </div>
                <input
                  type="checkbox"
                  checked={preferences.emailNotifications}
                  onChange={(e) => setPreferences({ ...preferences, emailNotifications: e.target.checked })}
                  className="w-4 h-4 rounded text-[#F97316] border-gray-300 focus:ring-[#F97316]"
                />
              </div>

              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs font-bold text-gray-700">SMS Notifications</p>
                  <p className="text-[10px] text-gray-400">Bid activity on your phone.</p>
                </div>
                <input
                  type="checkbox"
                  checked={preferences.smsNotifications}
                  onChange={(e) => setPreferences({ ...preferences, smsNotifications: e.target.checked })}
                  className="w-4 h-4 rounded text-[#F97316] border-gray-300 focus:ring-[#F97316]"
                />
              </div>

              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs font-bold text-gray-700">Marketing & Partner Alerts</p>
                  <p className="text-[10px] text-gray-400">New features, surveys, and brand recommendations.</p>
                </div>
                <input
                  type="checkbox"
                  checked={preferences.marketingEmails}
                  onChange={(e) => setPreferences({ ...preferences, marketingEmails: e.target.checked })}
                  className="w-4 h-4 rounded text-[#F97316] border-gray-300 focus:ring-[#F97316]"
                />
              </div>
            </div>

            <div className="flex items-center gap-4 pt-3 border-t border-gray-100">
              <button
                type="submit"
                disabled={savingPrefs}
                className="h-11 px-6 rounded-xl font-bold text-xs text-white disabled:opacity-60 transition active:scale-[0.98]"
                style={{ backgroundColor: ORANGE }}
                onMouseEnter={(e) => e.currentTarget.style.backgroundColor = ORANGE_HOVER}
                onMouseLeave={(e) => e.currentTarget.style.backgroundColor = ORANGE}
              >
                {savingPrefs ? 'Saving Preferences…' : 'Save Preferences'}
              </button>
              {msgPrefs.text && (
                <span className={`text-xs font-semibold ${msgPrefs.isError ? 'text-red-500' : 'text-[#F97316]'}`}>{msgPrefs.text}</span>
              )}
            </div>
          </form>
        </div>

        {/* Sidebar settings columns */}
        <div className="space-y-6">
          {/* Security / Password Card */}
          <div className="bg-white rounded-2xl border border-gray-150 p-6 shadow-xs space-y-4">
            <h3 className="text-xs font-bold text-gray-450 uppercase tracking-widest flex items-center gap-1.5">
              <Shield className="h-4 w-4 text-[#F97316]" /> Password & Security
            </h3>
            <p className="text-xs text-gray-400 leading-normal">
              Manage your login credentials. We recommend updating your password every 6 months to secure your account.
            </p>
            <button 
              onClick={() => setShowPasswordModal(true)}
              className="w-full flex items-center justify-center gap-2 h-10 px-4 rounded-xl border border-gray-200 text-xs font-bold text-gray-700 hover:bg-gray-50 transition active:scale-[0.98]"
            >
              <Lock className="h-3.5 w-3.5 text-gray-500" /> Change Password
            </button>
          </div>
        </div>
      </div>

      {/* Centered Password Modal */}
      {showPasswordModal && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={() => setShowPasswordModal(false)}>
          <form 
            onClick={(e) => e.stopPropagation()} 
            onSubmit={handleChangePasswordSubmit}
            className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-6 space-y-4 animate-scale-up"
          >
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <h3 className="font-extrabold text-gray-800 text-base flex items-center gap-2">
                <Lock className="h-4 w-4 text-[#F97316]" /> Change Password
              </h3>
              <button 
                type="button" 
                onClick={() => setShowPasswordModal(false)} 
                className="text-gray-300 hover:text-gray-600 transition"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Current Password */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-gray-500 uppercase tracking-wide">Current Password</label>
              <div className="relative flex items-center">
                <input 
                  type={showCurrent ? 'text' : 'password'}
                  required
                  value={passwordForm.currentPassword}
                  onChange={(e) => setPasswordForm({ ...passwordForm, currentPassword: e.target.value })}
                  className="w-full h-11 pl-4 pr-10 text-sm border border-gray-200 rounded-xl bg-gray-50/50 focus:outline-none focus:border-[#F97316] transition"
                  placeholder="Enter current password"
                />
                <button 
                  type="button" 
                  onClick={() => setShowCurrent(!showCurrent)}
                  className="absolute right-3.5 text-gray-400 hover:text-gray-600"
                >
                  {showCurrent ? <EyeOff className="h-4.5 w-4.5" /> : <Eye className="h-4.5 w-4.5" />}
                </button>
              </div>
            </div>

            {/* New Password */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-gray-500 uppercase tracking-wide">New Password</label>
              <div className="relative flex items-center">
                <input 
                  type={showNew ? 'text' : 'password'}
                  required
                  value={passwordForm.newPassword}
                  onChange={(e) => setPasswordForm({ ...passwordForm, newPassword: e.target.value })}
                  className="w-full h-11 pl-4 pr-10 text-sm border border-gray-200 rounded-xl bg-gray-50/50 focus:outline-none focus:border-[#F97316] transition"
                  placeholder="Enter new password"
                />
                <button 
                  type="button" 
                  onClick={() => setShowNew(!showNew)}
                  className="absolute right-3.5 text-gray-400 hover:text-gray-600"
                >
                  {showNew ? <EyeOff className="h-4.5 w-4.5" /> : <Eye className="h-4.5 w-4.5" />}
                </button>
              </div>

              {/* Password Strength Indicator */}
              {passwordForm.newPassword && (
                <div className="space-y-1 pt-1">
                  <div className="flex items-center justify-between text-[9px] font-bold text-gray-500 uppercase tracking-wider">
                    <span>Password Strength</span>
                    <span className="font-black" style={{ color: strength.pct === 100 ? '#10B981' : undefined }}>{strength.label}</span>
                  </div>
                  <div className="h-1.5 w-full bg-gray-150 rounded-full overflow-hidden">
                    <div 
                      className={`h-full transition-all duration-350 ${strength.color}`} 
                      style={{ width: `${strength.pct}%` }} 
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Confirm Password */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-gray-500 uppercase tracking-wide">Confirm New Password</label>
              <div className="relative flex items-center">
                <input 
                  type={showConfirm ? 'text' : 'password'}
                  required
                  value={passwordForm.confirmPassword}
                  onChange={(e) => setPasswordForm({ ...passwordForm, confirmPassword: e.target.value })}
                  className="w-full h-11 pl-4 pr-10 text-sm border border-gray-200 rounded-xl bg-gray-50/50 focus:outline-none focus:border-[#F97316] transition"
                  placeholder="Re-enter new password"
                />
                <button 
                  type="button" 
                  onClick={() => setShowConfirm(!showConfirm)}
                  className="absolute right-3.5 text-gray-400 hover:text-gray-600"
                >
                  {showConfirm ? <EyeOff className="h-4.5 w-4.5" /> : <Eye className="h-4.5 w-4.5" />}
                </button>
              </div>
            </div>

            {passwordMsg.text && (
              <p className={`text-xs font-semibold flex items-center gap-1.5 ${passwordMsg.isError ? 'text-red-500' : 'text-green-600'}`}>
                <AlertCircle className="h-4 w-4 flex-shrink-0" /> {passwordMsg.text}
              </p>
            )}

            <button 
              type="submit" 
              disabled={savingPassword}
              className="w-full h-11 rounded-xl font-bold text-xs text-white disabled:opacity-60 transition active:scale-[0.98]" 
              style={{ backgroundColor: ORANGE }}
              onMouseEnter={(e) => e.currentTarget.style.backgroundColor = ORANGE_HOVER}
              onMouseLeave={(e) => e.currentTarget.style.backgroundColor = ORANGE}
            >
              {savingPassword ? 'Updating Password…' : 'Save Password'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};

export default Settings;
