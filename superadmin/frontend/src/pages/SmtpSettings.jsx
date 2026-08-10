import React, { useState, useEffect } from 'react';
import axios from 'axios';
import { Mail, Save, RefreshCw, Send, CheckCircle2, AlertTriangle, Eye, EyeOff, Trash2 } from 'lucide-react';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';
const DEEP_BLUE = '#033A66';
const ORANGE = '#E05F27';

const authHeaders = () => ({
  headers: {
    Authorization: `Bearer ${localStorage.getItem('super_admin_token')}`
  }
});

const SmtpSettings = () => {
  const [config, setConfig] = useState({
    mailDriver: 'SMTP',
    host: '',
    port: 587,
    encryption: 'TLS',
    username: '',
    password: '',
    senderName: '',
    senderEmail: '',
    replyToEmail: '',
    timeout: 30,
    enabled: false
  });

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [alert, setAlert] = useState(null); // { type: 'success' | 'error', message: '' }

  useEffect(() => {
    fetchSettings();
  }, []);

  const fetchSettings = async () => {
    setLoading(true);
    try {
      const res = await axios.get(`${API_URL}/api/settings/smtp`, authHeaders());
      if (res.data && res.data.config) {
        setConfig(res.data.config);
      }
    } catch (err) {
      showAlert('error', err.response?.data?.message || 'Failed to fetch SMTP settings');
    } finally {
      setLoading(false);
    }
  };

  const showAlert = (type, message) => {
    setAlert({ type, message });
    setTimeout(() => setAlert(null), 5000);
  };

  const handleInputChange = (e) => {
    const { name, value, type, checked } = e.target;
    setConfig((prev) => ({
      ...prev,
      [name]: type === 'checkbox' ? checked : value
    }));
  };

  const handleClear = () => {
    setConfig({
      mailDriver: 'SMTP',
      host: '',
      port: 587,
      encryption: 'TLS',
      username: '',
      password: '',
      senderName: '',
      senderEmail: '',
      replyToEmail: '',
      timeout: 30,
      enabled: false
    });
    showAlert('success', 'Form cleared');
  };

  const handleSave = async (e) => {
    if (e) e.preventDefault();
    setSaving(true);
    try {
      const res = await axios.post(`${API_URL}/api/settings/smtp`, config, authHeaders());
      showAlert('success', res.data.message || 'Configuration saved successfully!');
      if (res.data.config) {
        setConfig(res.data.config);
      }
    } catch (err) {
      showAlert('error', err.response?.data?.message || 'Failed to save configuration');
    } finally {
      setSaving(false);
    }
  };

  const handleTestConnection = async () => {
    setTesting(true);
    try {
      const res = await axios.post(`${API_URL}/api/settings/smtp/test`, config, authHeaders());
      showAlert('success', res.data.message || 'SMTP Connection test succeeded!');
    } catch (err) {
      showAlert('error', err.response?.data?.message || 'SMTP Connection test failed');
    } finally {
      setTesting(false);
    }
  };

  if (loading) {
    return (
      <div className="p-6 lg:p-8 space-y-6 flex flex-col items-center justify-center min-h-[300px]">
        <RefreshCw className="h-8 w-8 animate-spin" style={{ color: DEEP_BLUE }} />
        <span className="text-sm font-semibold text-gray-500">Loading SMTP Settings...</span>
      </div>
    );
  }

  return (
    <div className="p-6 lg:p-8 space-y-6 max-w-4xl mx-auto">
      {/* Top Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="h-8 w-8 flex items-center justify-center rounded-xl bg-white shadow-sm border border-gray-100">
            <Mail className="h-4 w-4" style={{ color: DEEP_BLUE }} />
          </div>
          <div>
            <h1 className="text-lg font-bold text-gray-800">SMTP Configuration</h1>
            <p className="text-[10px] text-gray-500 font-bold uppercase tracking-widest">
              Configure outgoing mail server for OTP and credentials
            </p>
          </div>
        </div>
        
        {/* Toggle Switch */}
        <div className="flex items-center gap-2 bg-white px-4 py-2 rounded-xl border border-gray-200">
          <span className="text-[11px] font-bold text-gray-700">Enable SMTP</span>
          <label className="relative inline-flex items-center cursor-pointer">
            <input 
              type="checkbox" 
              name="enabled"
              checked={config.enabled}
              onChange={(e) => {
                setConfig(prev => ({ ...prev, enabled: e.target.checked }));
              }}
              className="sr-only peer" 
            />
            <div className="w-9 h-5 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-500"></div>
          </label>
        </div>
      </div>

      {/* Alert Component */}
      {alert && (
        <div className={`p-4 rounded-xl flex items-start gap-3 border ${
          alert.type === 'success' 
            ? 'bg-emerald-50 border-emerald-200 text-emerald-800' 
            : 'bg-red-50 border-red-200 text-red-800'
        }`}>
          {alert.type === 'success' ? (
            <CheckCircle2 className="h-5 w-5 text-emerald-500 flex-shrink-0" />
          ) : (
            <AlertTriangle className="h-5 w-5 text-red-500 flex-shrink-0" />
          )}
          <div className="text-xs font-semibold">{alert.message}</div>
        </div>
      )}

      {/* Configuration Form */}
      <form onSubmit={handleSave} className="bg-white rounded-2xl border border-gray-200 shadow-sm p-6 lg:p-8 space-y-6">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          
          {/* Driver */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-bold text-gray-700 uppercase tracking-wide">Mail Driver</label>
            <select
              name="mailDriver"
              value={config.mailDriver}
              onChange={handleInputChange}
              className="w-full px-4 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-xs font-semibold text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="SMTP">SMTP</option>
            </select>
          </div>

          {/* Host */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-bold text-gray-700 uppercase tracking-wide">SMTP Host</label>
            <input
              type="text"
              name="host"
              value={config.host}
              onChange={handleInputChange}
              placeholder="smtp.example.com"
              required
              className="w-full px-4 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-xs font-semibold text-gray-800 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {/* Port */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-bold text-gray-700 uppercase tracking-wide">SMTP Port</label>
            <input
              type="number"
              name="port"
              value={config.port}
              onChange={handleInputChange}
              placeholder="587"
              required
              className="w-full px-4 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-xs font-semibold text-gray-800 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {/* Encryption */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-bold text-gray-700 uppercase tracking-wide">Encryption</label>
            <select
              name="encryption"
              value={config.encryption}
              onChange={handleInputChange}
              className="w-full px-4 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-xs font-semibold text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="None">None</option>
              <option value="SSL">SSL</option>
              <option value="TLS">TLS (Recommended)</option>
            </select>
          </div>

          {/* Username */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-bold text-gray-700 uppercase tracking-wide">Username</label>
            <input
              type="text"
              name="username"
              value={config.username}
              onChange={handleInputChange}
              placeholder="user@example.com"
              required
              className="w-full px-4 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-xs font-semibold text-gray-800 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {/* Password */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-bold text-gray-700 uppercase tracking-wide">Password</label>
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                name="password"
                value={config.password}
                onChange={handleInputChange}
                placeholder="••••••••••••"
                required
                className="w-full px-4 py-2.5 pr-10 bg-gray-50 border border-gray-200 rounded-xl text-xs font-semibold text-gray-800 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute inset-y-0 right-3 flex items-center text-gray-400 hover:text-gray-600 focus:outline-none"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {/* Sender Name */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-bold text-gray-700 uppercase tracking-wide">Sender Name</label>
            <input
              type="text"
              name="senderName"
              value={config.senderName}
              onChange={handleInputChange}
              placeholder="e.g. SAGA System"
              className="w-full px-4 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-xs font-semibold text-gray-800 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {/* Sender Email */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-bold text-gray-700 uppercase tracking-wide">Sender Email</label>
            <input
              type="email"
              name="senderEmail"
              value={config.senderEmail}
              onChange={handleInputChange}
              placeholder="no-reply@example.com"
              className="w-full px-4 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-xs font-semibold text-gray-800 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {/* Reply To */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-bold text-gray-700 uppercase tracking-wide">Reply-To Email</label>
            <input
              type="email"
              name="replyToEmail"
              value={config.replyToEmail}
              onChange={handleInputChange}
              placeholder="support@example.com"
              className="w-full px-4 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-xs font-semibold text-gray-800 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {/* Timeout */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-bold text-gray-700 uppercase tracking-wide">Connection Timeout (Seconds)</label>
            <input
              type="number"
              name="timeout"
              value={config.timeout}
              onChange={handleInputChange}
              placeholder="30"
              className="w-full px-4 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-xs font-semibold text-gray-800 placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center justify-end gap-3 pt-4 border-t border-gray-100">
          <button
            type="button"
            onClick={handleClear}
            className="flex items-center gap-2 px-5 py-2.5 text-xs font-bold text-red-600 bg-red-50 rounded-xl hover:bg-red-100 transition mr-auto"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear Form
          </button>

          <button
            type="button"
            onClick={handleTestConnection}
            disabled={testing || saving}
            className="flex items-center gap-2 px-5 py-2.5 text-xs font-bold text-gray-700 bg-gray-100 rounded-xl hover:bg-gray-200 transition disabled:opacity-50"
          >
            {testing ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
            Test SMTP Connection
          </button>
          
          <button
            type="submit"
            disabled={saving || testing}
            className="flex items-center gap-2 px-5 py-2.5 text-xs font-bold text-white rounded-xl hover:opacity-90 transition disabled:opacity-50"
            style={{ background: DEEP_BLUE }}
          >
            {saving ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            Save Configuration
          </button>
        </div>
      </form>
    </div>
  );
};

export default SmtpSettings;
