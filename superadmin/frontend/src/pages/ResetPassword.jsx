import React, { useState, useEffect } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import axios from 'axios';
import { Lock, Eye, EyeOff, AlertCircle, Shield, XCircle } from 'lucide-react';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';
const ORANGE = '#E05F27';

const ResetPassword = () => {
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
  const [statusMsg, setStatusMsg] = useState('Verifying password reset link...');

  useEffect(() => {
    const verifyToken = async () => {
      try {
        const response = await axios.get(`${API_URL}/api/auth/reset-password/${token}/verify`);
        if (response.data?.valid || response.status === 200) {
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
      await axios.post(`${API_URL}/api/auth/reset-password/${token}`, { password });
      alert('Password updated successfully. Please log in.');
      navigate('/login');
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to reset password');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-6" style={{ background: 'linear-gradient(135deg, #12373B 0%, #173F43 100%)' }}>
      <div className="absolute top-1/4 right-1/4 w-[400px] h-[400px] rounded-full pointer-events-none filter blur-[90px]" 
        style={{ background: 'radial-gradient(circle, rgba(34,144,138,0.08) 0%, rgba(34,144,138,0) 70%)' }} />

      <div className="w-full max-w-md relative z-10">
        <div className="flex items-center gap-3 mb-8 justify-center">
          <div className="h-9 w-9 rounded-xl flex items-center justify-center" style={{ background: ORANGE }}>
            <Shield className="h-5 w-5 text-slate-900" />
          </div>
          <div>
            <p className="text-white font-bold text-sm tracking-widest uppercase">BLURA SAGA</p>
            <p className="text-amber-300/70 text-[10px] uppercase tracking-wider">Super Admin</p>
          </div>
        </div>

        <div className="bg-white rounded-[24px] border border-[#D8E3E5] overflow-hidden" 
          style={{ boxShadow: '0 25px 70px rgba(0,0,0,0.12), inset 0 1px 0 rgba(255,255,255,0.6)' }}>
          
          <div className="px-8 py-6 border-b border-[#D8E3E5]" style={{ background: '#F7F8FA' }}>
            <h1 className="text-xl font-black text-[#1F2937]">Reset Password</h1>
            <p className="text-xs text-[#6B7280] mt-0.5 font-medium">Create your new password</p>
          </div>

          <div className="p-8">
            {verifying ? (
              <div className="text-center py-8 space-y-3">
                <div className="w-8 h-8 border-4 border-amber-500/30 border-t-amber-500 rounded-full animate-spin mx-auto"></div>
                <p className="text-sm text-slate-600 font-semibold">{statusMsg}</p>
              </div>
            ) : !tokenValid ? (
              <div className="text-center py-6 space-y-4">
                <XCircle className="h-12 w-12 text-red-500 mx-auto" />
                <p className="text-sm font-bold text-slate-700 leading-relaxed">{statusMsg}</p>
                <div className="pt-2">
                  <Link to="/forgot-password" style={{ color: ORANGE }} className="text-xs font-bold hover:underline">
                    Request New Link
                  </Link>
                </div>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-5">
                {/* New Password */}
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-[#6B7280] uppercase tracking-widest">New Password</label>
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

                {/* Confirm Password */}
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-[#6B7280] uppercase tracking-widest">Confirm Password</label>
                  <div className="relative">
                    <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-300" />
                    <input
                      type={showConfirmPw ? 'text' : 'password'} value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)} required
                      className="w-full h-11 pl-10 pr-11 text-sm text-[#1F2937] border border-[#D8E3E5] rounded-xl focus:outline-none focus:ring-2 focus:ring-[#5B677A]/15 focus:border-[#5B677A] bg-[#F8F9FB] transition"
                      placeholder="••••••••"
                    />
                    <button type="button" onClick={() => setShowConfirmPw((s) => !s)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-300 hover:text-gray-600 transition bg-transparent border-0 cursor-pointer">
                      {showConfirmPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                {/* Requirements list */}
                <div className="text-[10px] text-slate-500 space-y-1 bg-slate-50 p-3.5 rounded-xl border border-slate-100">
                  <p className="font-bold text-slate-700">Password requirements:</p>
                  <ul className="list-disc pl-4 space-y-0.5 font-medium">
                    <li>Minimum 8 characters</li>
                    <li>At least one uppercase letter (A-Z)</li>
                    <li>At least one lowercase letter (a-z)</li>
                    <li>At least one numeric digit (0-9)</li>
                    <li>At least one special symbol (e.g. !@#$%^&*)</li>
                  </ul>
                </div>

                {error && (
                  <div className="flex items-start gap-3 p-3.5 bg-red-50 border border-red-100 rounded-xl text-sm text-red-600 font-medium">
                    <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" />
                    {error}
                  </div>
                )}

                <button type="submit" disabled={loading}
                  className="w-full h-11 rounded-xl font-bold text-xs text-white transition active:scale-[0.99] disabled:opacity-60 flex items-center justify-center gap-2 cursor-pointer"
                  style={{ background: ORANGE, boxShadow: '0 8px 20px rgba(230,98,39,0.20)' }}>
                  {loading ? (
                    <><span className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> Updating…</>
                  ) : (
                    <>Update Password</>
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

export default ResetPassword;
