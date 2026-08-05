import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import axios from 'axios';
import { Mail, ArrowLeft, AlertCircle, Shield } from 'lucide-react';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';
const ORANGE = '#E05F27';

const ForgotPassword = () => {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      await axios.post(`${API_URL}/api/auth/forgot-password`, { email });
      setSubmitted(true);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to submit password reset request');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-6" style={{ background: 'linear-gradient(135deg, #12373B 0%, #173F43 100%)' }}>
      {/* Decorative Glow */}
      <div className="absolute top-1/4 right-1/4 w-[400px] h-[400px] rounded-full pointer-events-none filter blur-[90px]" 
        style={{ background: 'radial-gradient(circle, rgba(34,144,138,0.08) 0%, rgba(34,144,138,0) 70%)' }} />

      <div className="w-full max-w-md relative z-10">
        {/* Branding header */}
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
            <h1 className="text-xl font-black text-[#1F2937]">Forgot Password</h1>
            <p className="text-xs text-[#6B7280] mt-0.5 font-medium">Request a recovery link</p>
          </div>

          <div className="p-8">
            {!submitted ? (
              <form onSubmit={handleSubmit} className="space-y-5">
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-[#6B7280] uppercase tracking-widest">Email address</label>
                  <div className="relative">
                    <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-300" />
                    <input
                      type="email" value={email}
                      onChange={(e) => setEmail(e.target.value)} required
                      className="w-full h-11 pl-10 pr-4 text-sm text-[#1F2937] border border-[#D8E3E5] rounded-xl focus:outline-none focus:ring-2 focus:ring-[#5B677A]/15 focus:border-[#5B677A] bg-[#F8F9FB] transition"
                      placeholder="admin@saga-platform.in"
                    />
                  </div>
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
                    <><span className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> Submitting…</>
                  ) : (
                    <>Send Reset Link</>
                  )}
                </button>
              </form>
            ) : (
              <div className="text-center space-y-4 py-4">
                <p className="text-sm text-slate-600 leading-relaxed">
                  If an account exists for <strong>{email}</strong>, a password reset link has been dispatched. Please check your inbox.
                </p>
                <div className="pt-2">
                  <Link to="/login" style={{ color: ORANGE }} className="inline-flex items-center gap-2 text-xs font-bold hover:underline">
                    <ArrowLeft className="h-4 w-4" />
                    Back to login
                  </Link>
                </div>
              </div>
            )}

            {!submitted && (
              <div className="mt-6 text-center">
                <Link to="/login" className="inline-flex items-center gap-2 text-xs font-bold text-gray-500 hover:text-gray-700 transition hover:underline">
                  <ArrowLeft className="h-4 w-4" />
                  Back to login
                </Link>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default ForgotPassword;
