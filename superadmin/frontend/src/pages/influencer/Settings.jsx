import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Lock, Eye, EyeOff, Save, Shield, Bell, Globe, Sparkles, AlertCircle, X, ShieldAlert } from 'lucide-react';
import inf from './api';
import PhoneInput, { isValidPhone } from '../../components/PhoneInput';

const ORANGE = '#F97316';
const ORANGE_HOVER = '#EA580C';

const Settings = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [savingGeneral, setSavingGeneral] = useState(false);
  const [msgGeneral, setMsgGeneral] = useState('');

  // Form states
  const [generalForm, setGeneralForm] = useState({ name: '', phone: '' });
  const [preferences, setPreferences] = useState({
    language: 'English',
    emailNotifications: true,
    smsNotifications: false,
    marketingEmails: true,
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

  // Load profile details
  const loadProfile = async () => {
    try {
      const res = await inf.get('/me');
      const p = res.data.influencer;
      setProfile(p);
      setGeneralForm({
        name: p.name || '',
        phone: p.phone || '',
      });
    } catch (err) {
      console.error('Failed to load settings profile', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadProfile();
  }, []);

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
      setMsgGeneral('Enter a valid phone number for the selected country, or leave it blank.');
      return;
    }
    setSavingGeneral(true);
    setMsgGeneral('');
    try {
      const res = await inf.put('/profile', {
        name: generalForm.name,
        phone: generalForm.phone,
      });
      if (res.data.ok) {
        setProfile(res.data.influencer);
        setMsgGeneral('General settings updated successfully.');
      }
    } catch (err) {
      setMsgGeneral(err.response?.data?.message || 'Failed to update settings.');
    } finally {
      setSavingGeneral(false);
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

  return (
    <div className="space-y-6 max-w-5xl mx-auto text-slate-800 animate-fade-in pb-12">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {/* General & Profile Settings Card */}
        <div className="md:col-span-2 space-y-6">
          <form onSubmit={handleSaveGeneral} className="bg-white rounded-2xl border border-gray-150 p-6 md:p-8 shadow-xs space-y-5">
            <h3 className="text-xs font-bold text-gray-450 uppercase tracking-widest flex items-center gap-1.5 border-b border-gray-100 pb-3">
              <Globe className="h-4 w-4 text-[#F97316]" /> General Settings
            </h3>
            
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
              {msgGeneral && <span className="text-xs font-semibold text-[#F97316]">{msgGeneral}</span>}
            </div>
          </form>

          {/* Preferences Card */}
          <div className="bg-white rounded-2xl border border-gray-150 p-6 md:p-8 shadow-xs space-y-5">
            <h3 className="text-xs font-bold text-gray-450 uppercase tracking-widest flex items-center gap-1.5 border-b border-gray-100 pb-3">
              <Bell className="h-4 w-4 text-[#F97316]" /> Notification Preferences
            </h3>
            
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs font-bold text-gray-700">Email Notifications</p>
                  <p className="text-[10px] text-gray-400">Receive campaign updates and auction awards via email.</p>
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
                  <p className="text-[10px] text-gray-400">Receive instant mobile text updates on bid activity.</p>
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
                  <p className="text-[10px] text-gray-400">Receive emails about new features, surveys, and brand recommendations.</p>
                </div>
                <input 
                  type="checkbox" 
                  checked={preferences.marketingEmails}
                  onChange={(e) => setPreferences({ ...preferences, marketingEmails: e.target.checked })}
                  className="w-4 h-4 rounded text-[#F97316] border-gray-300 focus:ring-[#F97316]"
                />
              </div>
            </div>
          </div>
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

          {/* Preferences Settings */}
          <div className="bg-white rounded-2xl border border-gray-150 p-6 shadow-xs space-y-4">
            <h3 className="text-xs font-bold text-gray-450 uppercase tracking-widest flex items-center gap-1.5">
              <Sparkles className="h-4 w-4 text-[#F97316]" /> System Preferences
            </h3>
            
            <div className="space-y-3.5">
              <div className="space-y-1.5 text-left">
                <label className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">Portal Language</label>
                <select 
                  value={preferences.language}
                  onChange={(e) => setPreferences({ ...preferences, language: e.target.value })}
                  className="w-full h-10 px-3 text-xs border border-gray-200 rounded-lg bg-gray-50/50 focus:outline-none"
                >
                  <option value="English">English (United States)</option>
                  <option value="Spanish">Español</option>
                  <option value="French">Français</option>
                  <option value="Hindi">हिन्दी</option>
                </select>
              </div>

              <div className="space-y-1.5 text-left">
                <label className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">Preferred Theme</label>
                <select 
                  disabled
                  className="w-full h-10 px-3 text-xs border border-gray-250 rounded-lg bg-gray-100 text-gray-450 cursor-not-allowed focus:outline-none"
                >
                  <option value="light">Light Mode (System Default)</option>
                  <option value="dark">Dark Mode (Coming Soon)</option>
                </select>
              </div>
            </div>
          </div>

          {/* Session Management Placeholder */}
          <div className="bg-white rounded-2xl border border-gray-150 p-6 shadow-xs space-y-4">
            <h3 className="text-xs font-bold text-gray-450 uppercase tracking-widest flex items-center gap-1.5">
              <ShieldAlert className="h-4 w-4 text-[#F97316]" /> Active Sessions
            </h3>
            <div className="space-y-2 text-left">
              <div className="p-3 bg-gray-50/60 border border-gray-100 rounded-xl space-y-1">
                <p className="text-[11px] font-bold text-gray-700">Windows · Chrome browser</p>
                <p className="text-[9px] text-[#F97316] font-semibold flex items-center gap-1">
                  <span className="h-1.5 w-1.5 rounded-full bg-green-500 inline-block animate-ping" /> Current active session
                </p>
                <p className="text-[9px] text-gray-400">Logged in from: Delhi, IN</p>
              </div>
            </div>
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
