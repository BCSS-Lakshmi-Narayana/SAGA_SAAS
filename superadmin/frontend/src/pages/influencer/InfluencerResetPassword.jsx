import React, { useState, useEffect } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import axios from 'axios';
import { Lock, Eye, EyeOff, AlertCircle, Megaphone, XCircle, CheckCircle2 } from 'lucide-react';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';
const ORANGE_START = '#FF7A18';
const ORANGE_END = '#FF5E00';

const InfluencerResetPassword = () => {
  const { token } = useParams();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [showConfirmPw, setShowConfirmPw] = useState(false);
  const [loading, setLoading] = useState(false);
  const [verifying, setVerifying] = useState(true);
  const [tokenValid, setTokenValid] = useState(false);
  const [error, setError] = useState('');
  const [statusMsg, setStatusMsg] = useState('Verifying reset link...');
  // Password saved — shows the confirmation panel while the redirect runs.
  const [done, setDone] = useState(false);

  useEffect(() => {
    const verifyToken = async () => {
      try {
        const response = await axios.get(`${API_URL}/api/influencer-portal/auth/reset-password/${token}/verify`);
        if (response.data?.valid) {
          setTokenValid(true);
        } else {
          setTokenValid(false);
          setStatusMsg(response.data?.message || 'The reset link is invalid or has expired.');
        }
      } catch (err) {
        setTokenValid(false);
        setStatusMsg(err.response?.data?.message || 'Verification link is invalid or has expired.');
      } finally {
        setVerifying(false);
      }
    };
    verifyToken();
  }, [token]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (password !== confirmPassword) {
      setError('Passwords do not match');
      return;
    }
    setLoading(true);
    try {
      await axios.post(`${API_URL}/api/influencer-portal/auth/reset-password/${token}`, { password });
      // Confirmed on the page itself, then redirected. The OS alert this replaces was
      // dismissed before most people read it, and it blocked the redirect until they did.
      setDone(true);
      setTimeout(() => navigate('/influencer/login'), 2500);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to reset password');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-[#071D2D]" style={{ 
      backgroundImage: 'radial-gradient(rgba(255, 255, 255, 0.02) 1px, transparent 1px)',
      backgroundSize: '28px 28px'
    }}>
      {/* Decorative Glow */}
      <div className="absolute top-1/4 right-1/4 w-[400px] h-[400px] rounded-full pointer-events-none filter blur-[120px] bg-orange-500/10" />

      <div className="w-full max-w-md relative z-10">
        {/* Branding header */}
        <div className="flex items-center gap-3 mb-8 justify-center">
          <div className="h-10 w-10 rounded-xl flex items-center justify-center bg-white/10 border border-white/15 backdrop-blur-sm">
            <Megaphone className="h-5 w-5 text-white" />
          </div>
          <div className="text-left">
            <p className="text-white font-bold text-sm tracking-widest uppercase leading-none">BLURA SAGA</p>
            <p className="text-orange-400 text-[10px] uppercase tracking-wider font-bold mt-1">Creator Portal</p>
          </div>
        </div>

        <div className="bg-white dark:bg-[#162033] rounded-[24px] border border-slate-100 dark:border-slate-800/80 overflow-hidden shadow-2xl">
          
          <div className="px-8 py-6 border-b border-slate-100 dark:border-slate-800/80 bg-slate-50 dark:bg-slate-900/60 text-left">
            <h1 className="text-xl font-black text-gray-900 dark:text-slate-100 leading-none">Reset Password</h1>
            <p className="text-xs text-gray-400 dark:text-slate-405 mt-1.5 font-medium">Create your new account password</p>
          </div>

          <div className="p-8 text-left">
            {done ? (
              <div className="text-center py-6 space-y-4">
                <CheckCircle2 className="h-12 w-12 text-emerald-500 mx-auto" />
                <div className="space-y-1">
                  <p className="text-sm font-bold text-gray-700 dark:text-slate-300">Password updated</p>
                  <p className="text-xs text-gray-400 dark:text-slate-500">Taking you to sign in…</p>
                </div>
                <div className="pt-1">
                  <Link to="/influencer/login" className="text-xs font-bold hover:underline" style={{ color: ORANGE_START }}>
                    Sign in now
                  </Link>
                </div>
              </div>
            ) : verifying ? (
              <div className="text-center py-8 space-y-3">
                <div className="w-8 h-8 border-4 border-orange-500/30 border-t-orange-500 rounded-full animate-spin mx-auto"></div>
                <p className="text-sm text-gray-500 dark:text-slate-400 font-semibold">{statusMsg}</p>
              </div>
            ) : !tokenValid ? (
              <div className="text-center py-6 space-y-4">
                <XCircle className="h-12 w-12 text-red-500 mx-auto" />
                <p className="text-sm font-bold text-gray-700 dark:text-slate-300 leading-relaxed">{statusMsg}</p>
                <div className="pt-2">
                  <Link to="/influencer/login" className="text-xs font-bold hover:underline" style={{ color: ORANGE_START }}>
                    Back to Sign In
                  </Link>
                </div>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="space-y-1">
                  <label className="text-[10px] md:text-xs font-semibold text-gray-655 dark:text-slate-400 uppercase tracking-wider block">New Password</label>
                  <div className="relative">
                    <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-[15px] w-[15px] text-gray-400 dark:text-slate-500 pointer-events-none" />
                    <input
                      type={showPw ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      required
                      minLength={6}
                      className="w-full h-10 pl-10 pr-10 text-xs md:text-sm bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl focus:outline-none focus:border-[#FF7A18] focus:ring-1 focus:ring-[#FF7A18] text-gray-700 dark:text-slate-200 transition-all duration-200 font-semibold"
                      placeholder="••••••••"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPw(s => !s)}
                      className="absolute right-3.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-650 transition-colors"
                    >
                      {showPw ? <EyeOff className="h-[15px] w-[15px]" /> : <Eye className="h-[15px] w-[15px]" />}
                    </button>
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] md:text-xs font-semibold text-gray-655 dark:text-slate-400 uppercase tracking-wider block">Confirm Password</label>
                  <div className="relative">
                    <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-[15px] w-[15px] text-gray-400 dark:text-slate-500 pointer-events-none" />
                    <input
                      type={showConfirmPw ? 'text' : 'password'}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      required
                      minLength={6}
                      className="w-full h-10 pl-10 pr-10 text-xs md:text-sm bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl focus:outline-none focus:border-[#FF7A18] focus:ring-1 focus:ring-[#FF7A18] text-gray-700 dark:text-slate-200 transition-all duration-200 font-semibold"
                      placeholder="••••••••"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPw(s => !s)}
                      className="absolute right-3.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-655 transition-colors"
                    >
                      {showConfirmPw ? <EyeOff className="h-[15px] w-[15px]" /> : <Eye className="h-[15px] w-[15px]" />}
                    </button>
                  </div>
                </div>

                {error && (
                  <div className="flex items-start gap-3 p-3 bg-red-50 dark:bg-red-955/20 border border-red-100 dark:border-red-900/30 rounded-xl text-xs text-red-655 dark:text-red-400 font-semibold leading-relaxed">
                    <AlertCircle className="h-4.5 w-4.5 flex-shrink-0 mt-0.5" />
                    <span>{error}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full h-10 rounded-xl font-bold text-xs md:text-sm text-white transition-all shadow-lg hover:shadow-xl hover:-translate-y-0.5 active:translate-y-0 active:scale-[0.99] disabled:opacity-60 flex items-center justify-center gap-2 cursor-pointer mt-1"
                  style={{
                    background: `linear-gradient(135deg, ${ORANGE_START} 0%, ${ORANGE_END} 100%)`,
                    boxShadow: '0 8px 24px rgba(255, 102, 0, 0.22)'
                  }}
                >
                  {loading ? (
                    <><span className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> Updating…</>
                  ) : (
                    <span>Update Password</span>
                  )}
                </button>
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default InfluencerResetPassword;
