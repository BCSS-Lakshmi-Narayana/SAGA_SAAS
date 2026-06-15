import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { KeyRound, Save, Loader2, Eye, EyeOff } from 'lucide-react';

// Manage a tenant's PRIMARY ACCOUNT from the super admin: the app name shown in
// the tenant's navbar, and the tenant admin's login email + password (reset).
// Saving PUTs to the orchestrator's updateTenantPrimaryAccount proxy, which updates
// the tenant + its admin user in the Saga DB and syncs the Super Admin mirror.
//
// Props: tenant, apiBase (`${API_URL}/api/tenants/${tenantId}/${type}`), onSaved(), showToast()

const inputCls = 'w-full px-3 py-2 text-sm border border-gray-200 rounded-lg outline-none focus:border-[#2E6893]';
const Field = ({ label, children }) => (
  <div className="space-y-1.5">
    <label className="text-[11px] font-bold text-gray-600 uppercase tracking-wider">{label}</label>
    {children}
  </div>
);

const TenantAccountCard = ({ tenant, apiBase, onSaved, showToast }) => {
  const authHeaders = { Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` };
  const currentAppName = tenant?.branding?.app_name || tenant?.name || '';
  const currentEmail = tenant?.admin_users?.[0]?.email || tenant?.client_email || '';

  const [appName, setAppName] = useState(currentAppName);
  const [email, setEmail] = useState(currentEmail);
  const [password, setPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setAppName(currentAppName);
    setEmail(currentEmail);
    setPassword('');
  }, [tenant?.id, currentAppName, currentEmail]);

  const save = async () => {
    if (!appName.trim()) { showToast && showToast('App name is required', 'error'); return; }
    if (!email.trim()) { showToast && showToast('Admin email is required', 'error'); return; }
    setSaving(true);
    try {
      const payload = { app_name: appName.trim(), email: email.trim() };
      if (password.trim()) payload.password = password;
      await axios.put(`${apiBase}/account`, payload, { headers: authHeaders });
      showToast && showToast('Primary account updated');
      setPassword('');
      onSaved && onSaved();
    } catch (err) {
      showToast && showToast(err.response?.data?.message || 'Failed to update account', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-[#FFFAFA] rounded-2xl border border-gray-100 p-6">
      <div className="flex items-center gap-2 mb-4 pb-3 border-b border-gray-100">
        <KeyRound className="h-4 w-4 text-[#033A66]" />
        <h2 className="font-bold text-gray-800 text-sm">Primary Account &amp; Credentials</h2>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Field label="App Name">
          <input value={appName} onChange={(e) => setAppName(e.target.value)} className={inputCls} placeholder="Shown in the tenant navbar" />
        </Field>
        <Field label="Admin Email (login)">
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className={inputCls} autoComplete="off" />
        </Field>
        <Field label="Reset Password">
          <div className="relative">
            <input type={showPwd ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)}
              className={`${inputCls} pr-9`} placeholder="Leave blank to keep current" autoComplete="new-password" />
            <button type="button" onClick={() => setShowPwd((s) => !s)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600">
              {showPwd ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </Field>
      </div>

      <div className="flex items-center justify-between mt-4">
        <p className="text-[11px] text-gray-400">App name shows in the tenant's app navbar. Email &amp; password are the tenant admin's login credentials.</p>
        <button onClick={save} disabled={saving}
          className="flex items-center gap-1.5 px-5 py-2 rounded-xl text-sm font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition disabled:opacity-60 flex-shrink-0">
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  );
};

export default TenantAccountCard;
