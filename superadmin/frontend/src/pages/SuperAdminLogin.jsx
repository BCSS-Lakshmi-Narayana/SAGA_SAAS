import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { Lock, Mail, Eye, EyeOff, AlertCircle } from 'lucide-react';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';
const DEEP_BLUE = '#185E93';
const DEEP_BLUE_DARK = '#0d3a5c';
const ORANGE = '#E05F27';

const SuperAdminLogin = () => {
  const navigate = useNavigate();
  const [email, setEmail] = useState('admin@saga-platform.in');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      const res = await axios.post(`${API_URL}/api/auth/login`, { email, password });
      if (res.data.ok) {
        localStorage.setItem('super_admin_token', res.data.token);
        localStorage.setItem('super_admin', JSON.stringify(res.data.super_admin));
        navigate('/dashboard');
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Invalid credentials. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex" style={{ background: DEEP_BLUE_DARK }}>
      {/* Left panel — branding */}
      <div className="hidden lg:flex flex-col justify-between w-[420px] flex-shrink-0 p-12"
        style={{ background: DEEP_BLUE }}>
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-xl flex items-center justify-center flex-shrink-0"
            style={{ background: ORANGE }}>
            <ShieldSvg className="h-5 w-5 text-slate-900" />
          </div>
          <div>
            <p className="text-white font-bold text-sm tracking-widest uppercase">BLURA SAGA</p>
            <p className="text-amber-300/70 text-[10px] uppercase tracking-wider">Super Admin</p>
          </div>
        </div>

        <div>
          <h2 className="text-3xl font-bold text-white leading-snug mb-4">
            Centralized Control for Every Tenant
          </h2>
          <p className="text-blue-200 text-sm leading-relaxed">
            Manage Political and Police Saga clients from one secure platform.
            Onboard new tenants, monitor activity, and control access — all in one place.
          </p>

          <div className="mt-10 space-y-4">
            {[
              { label: 'Multi-product management', desc: 'Political & Police Saga in one panel' },
              { label: 'Real-time health monitoring', desc: 'Know immediately when a backend is down' },
              { label: 'Secure tenant isolation', desc: "Each client's data fully isolated" },
            ].map(({ label, desc }) => (
              <div key={label} className="flex items-start gap-3">
                <div className="mt-0.5 h-5 w-5 rounded-full flex items-center justify-center flex-shrink-0"
                  style={{ background: `${ORANGE}30` }}>
                  <Check2 className="h-3 w-3" style={{ color: ORANGE }} />
                </div>
                <div>
                  <p className="text-white text-sm font-semibold">{label}</p>
                  <p className="text-blue-300/70 text-xs">{desc}</p>
                </div>
              </div>
            ))}
          </div>
        </div>

        <p className="text-blue-400/50 text-xs">© 2026 BLURA SAGA · Restricted Access</p>
      </div>

      {/* Right panel — login form */}
      <div className="flex-1 flex items-center justify-center p-6 lg:p-12">
        <div className="w-full max-w-md">
          {/* Mobile logo */}
          <div className="flex lg:hidden items-center gap-3 mb-10 justify-center">
            <div className="h-9 w-9 rounded-xl flex items-center justify-center" style={{ background: ORANGE }}>
              <ShieldSvg className="h-5 w-5 text-slate-900" />
            </div>
            <div>
              <p className="text-white font-bold text-sm tracking-widest uppercase">BLURA SAGA</p>
              <p className="text-amber-300/70 text-[10px] uppercase tracking-wider">Super Admin</p>
            </div>
          </div>

          <div className="bg-white rounded-2xl shadow-2xl overflow-hidden">
            <div className="px-8 py-6 border-b border-gray-50" style={{ background: '#f5f8fa' }}>
              <h1 className="text-xl font-black text-gray-800">Sign in to your account</h1>
              <p className="text-xs text-gray-400 mt-0.5 font-medium">Company administrators only</p>
            </div>

            <form onSubmit={handleSubmit} className="px-8 py-7 space-y-5">
              {/* Email */}
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-gray-500 uppercase tracking-widest">Email address</label>
                <div className="relative">
                  <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-300" />
                  <input
                    type="email" value={email}
                    onChange={(e) => setEmail(e.target.value)} required
                    className="w-full h-11 pl-10 pr-4 text-sm border border-gray-100 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#185E93]/10 focus:border-[#185E93]/30 bg-gray-50/50 transition"
                    placeholder="admin@email.com"
                  />
                </div>
              </div>

              {/* Password */}
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-gray-500 uppercase tracking-widest">Password</label>
                <div className="relative">
                  <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-300" />
                  <input
                    type={showPw ? 'text' : 'password'} value={password}
                    onChange={(e) => setPassword(e.target.value)} required
                    className="w-full h-11 pl-10 pr-11 text-sm border border-gray-100 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#185E93]/10 focus:border-[#185E93]/30 bg-gray-50/50 transition"
                    placeholder="••••••••"
                  />
                  <button type="button" onClick={() => setShowPw((s) => !s)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-300 hover:text-gray-600 transition">
                    {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              {/* Error */}
              {error && (
                <div className="flex items-start gap-3 p-3.5 bg-red-50 border border-red-100 rounded-xl text-sm text-red-600 font-medium">
                  <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" />
                  {error}
                </div>
              )}

              {/* Submit */}
              <button type="submit" disabled={loading}
                className="w-full h-11 rounded-xl font-bold text-xs text-white transition shadow-lg shadow-orange-500/25 hover:shadow-xl hover:shadow-orange-500/30 active:scale-[0.99] disabled:opacity-60 flex items-center justify-center gap-2"
                style={{ background: ORANGE }}>
                {loading ? (
                  <><span className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> Signing in…</>
                ) : (
                  <><ShieldSvg className="h-4 w-4" /> Sign In</>
                )}
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
};

const ShieldSvg = (props) => (
  <svg {...props} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
  </svg>
);

const Check2 = (props) => (
  <svg {...props} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

export default SuperAdminLogin;
