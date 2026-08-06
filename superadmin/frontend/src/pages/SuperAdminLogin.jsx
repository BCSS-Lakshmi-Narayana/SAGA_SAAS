import React, { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import axios from 'axios';
import { Lock, Mail, Eye, EyeOff, AlertCircle, Shield } from 'lucide-react';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';
const DEEP_BLUE = '#556474';
const DEEP_BLUE_DARK = '#1A1D21';
const ORANGE = '#E05F27';

const SuperAdminLogin = () => {
  const navigate = useNavigate();
  const [email, setEmail] = useState('admin@saga-platform.in');
  const [password, setPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [showOtp, setShowOtp] = useState(false);
  const [showPw, setShowPw] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      if (showOtp) {
        const res = await axios.post(`${API_URL}/api/auth/verify-otp`, { email, otp });
        if (res.data.ok) {
          localStorage.setItem('super_admin_token', res.data.token);
          localStorage.setItem('super_admin', JSON.stringify(res.data.super_admin));
          navigate('/dashboard');
        }
      } else {
        const res = await axios.post(`${API_URL}/api/auth/login`, { email, password });
        if (res.data.ok) {
          if (res.data.requireOtp) {
            setShowOtp(true);
          } else {
            localStorage.setItem('super_admin_token', res.data.token);
            localStorage.setItem('super_admin', JSON.stringify(res.data.super_admin));
            navigate('/dashboard');
          }
        }
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Authentication failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex" style={{ background: 'linear-gradient(135deg, #12373B 0%, #173F43 100%)' }}>
      {/* Left panel — branding */}
      <div className="hidden lg:flex flex-col justify-between w-[420px] flex-shrink-0 p-12 relative z-0"
        style={{ 
          backgroundImage: 'radial-gradient(circle at top left, rgba(255,255,255,0.08), transparent 60%), radial-gradient(rgba(255, 255, 255, 0.04) 1px, transparent 1px), linear-gradient(135deg, #22908A 0%, #18716D 55%, #145C59 100%)',
          backgroundSize: '100% 100%, 24px 24px, 100% 100%'
        }}>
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
          <p className="text-slate-100 text-sm leading-relaxed mb-8">
            Manage Political and Police Saga clients from one secure platform.
            Onboard new tenants, monitor activity, and control access — all in one place.
          </p>

          <div className="space-y-4">
            {[
              { label: 'Multi-product management', desc: 'Political & Police Saga in one panel' },
              { label: 'Real-time health monitoring', desc: 'Know immediately when a backend is down' },
              { label: 'Secure tenant isolation', desc: "Each client's data fully isolated" },
            ].map(({ label, desc }) => (
              <div key={label} className="flex items-start gap-4 p-4 rounded-2xl bg-white/[0.04] border border-white/[0.08] shadow-sm backdrop-blur-xs transition hover:bg-white/[0.07] duration-200">
                <div className="mt-0.5 h-5.5 w-5.5 rounded-full flex items-center justify-center flex-shrink-0"
                  style={{ background: `${ORANGE}20` }}>
                  <Check2 className="h-3 w-3" style={{ color: ORANGE }} />
                </div>
                <div>
                  <p className="text-white text-sm font-bold tracking-tight">{label}</p>
                  <p className="text-white/60 text-xs mt-0.5">{desc}</p>
                </div>
              </div>
            ))}
          </div>
        </div>

        <p className="text-slate-400/50 text-xs">© 2026 BLURA SAGA · Restricted Access</p>
      </div>

      {/* Right panel — login form */}
      <div className="flex-1 flex items-center justify-center p-6 lg:p-12 relative overflow-hidden z-10">
        {/* Subtle blurred teal background glow circles */}
        <div className="absolute top-1/4 right-1/4 w-[400px] h-[400px] rounded-full pointer-events-none filter blur-[90px]" 
          style={{ background: 'radial-gradient(circle, rgba(34,144,138,0.08) 0%, rgba(34,144,138,0) 70%)' }} />
        <div className="absolute bottom-1/4 left-1/3 w-[350px] h-[350px] rounded-full pointer-events-none filter blur-[80px]" 
          style={{ background: 'radial-gradient(circle, rgba(20,92,89,0.06) 0%, rgba(20,92,89,0) 70%)' }} />

        <div className="w-full max-w-md lg:-translate-x-10 transition-all duration-300 relative">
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

          <div className="bg-white rounded-[24px] border border-[#D8E3E5] overflow-hidden" 
            style={{ boxShadow: '0 25px 70px rgba(0,0,0,0.12), inset 0 1px 0 rgba(255,255,255,0.6)' }}>
            <div className="px-8 py-6 border-b border-[#D8E3E5]" style={{ background: '#F7F8FA' }}>
              <h1 className="text-xl font-black text-[#1F2937]">{showOtp ? 'Two-Factor Verification' : 'Sign in to your account'}</h1>
              <p className="text-xs text-[#6B7280] mt-0.5 font-medium">{showOtp ? 'Enter verification code' : 'Company administrators only'}</p>
            </div>

            <form onSubmit={handleSubmit} className="px-8 py-7 space-y-5">
              {/* Email */}
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-[#6B7280] uppercase tracking-widest">Email address</label>
                <div className="relative">
                  <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-300" />
                  <input
                    type="email" value={email}
                    onChange={(e) => setEmail(e.target.value)} required
                    disabled={showOtp}
                    className="w-full h-11 pl-10 pr-4 text-sm text-[#1F2937] border border-[#D8E3E5] rounded-xl focus:outline-none focus:ring-2 focus:ring-[#5B677A]/15 focus:border-[#5B677A] bg-[#F8F9FB] transition disabled:opacity-75"
                    placeholder="admin@email.com"
                  />
                </div>
              </div>

              {/* Password or OTP */}
              {!showOtp ? (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-[#6B7280] uppercase tracking-widest">Password</label>
                    <Link to="/forgot-password" style={{ color: ORANGE }} className="text-xs font-bold hover:underline">
                      Forgot Password?
                    </Link>
                  </div>
                  <div className="relative">
                    <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-300" />
                    <input
                      type={showPw ? 'text' : 'password'} value={password}
                      onChange={(e) => setPassword(e.target.value)} required
                      className="w-full h-11 pl-10 pr-11 text-sm text-[#1F2937] border border-[#D8E3E5] rounded-xl focus:outline-none focus:ring-2 focus:ring-[#5B677A]/15 focus:border-[#5B677A] bg-[#F8F9FB] transition"
                      placeholder="••••••••"
                    />
                    <button type="button" onClick={() => setShowPw((s) => !s)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-300 hover:text-gray-600 transition bg-transparent border-0 cursor-pointer">
                      {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-[#6B7280] uppercase tracking-widest">Verification Code (OTP)</label>
                    <button type="button" onClick={() => { setShowOtp(false); setOtp(''); }}
                      style={{ color: ORANGE }} className="text-xs font-bold hover:underline bg-transparent border-0 cursor-pointer">
                      Back to Password
                    </button>
                  </div>
                  <div className="relative">
                    <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-300" />
                    <input
                      type="text" value={otp}
                      onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))} required
                      maxLength={6}
                      className="w-full h-11 pl-10 pr-4 text-sm text-center font-bold tracking-widest text-[#1F2937] border border-[#D8E3E5] rounded-xl focus:outline-none focus:ring-2 focus:ring-[#5B677A]/15 focus:border-[#5B677A] bg-[#F8F9FB] transition"
                      placeholder="Enter 6-digit OTP"
                    />
                  </div>
                </div>
              )}

              {/* Error */}
              {error && (
                <div className="flex items-start gap-3 p-3.5 bg-red-50 border border-red-100 rounded-xl text-sm text-red-600 font-medium">
                  <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" />
                  {error}
                </div>
              )}

              {/* Submit */}
              <button type="submit" disabled={loading}
                className="w-full h-11 rounded-xl font-bold text-xs text-white transition active:scale-[0.99] disabled:opacity-60 flex items-center justify-center gap-2 cursor-pointer"
                style={{ background: ORANGE, boxShadow: '0 8px 20px rgba(230,98,39,0.20)' }}>
                {loading ? (
                  <><span className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> {showOtp ? 'Verifying…' : 'Signing in…'}</>
                ) : (
                  <><Shield className="h-4 w-4" /> {showOtp ? 'Verify OTP' : 'Sign In'}</>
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
