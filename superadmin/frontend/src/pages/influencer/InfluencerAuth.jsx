import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { 
  Mail, Lock, User, Eye, EyeOff, AlertCircle, Megaphone, 
  Check, TrendingUp
} from 'lucide-react';
import inf, { setInfluencerSession } from './api';
import logoImg from '../../assets/logo.png';

const ORANGE_START = '#FF7A18';
const ORANGE_END = '#FF5E00';
const NAVY_BG = '#071D2D';

const InfluencerAuth = ({ mode = 'login' }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const [tab, setTab] = useState(mode === 'register' ? 'register' : 'login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [showPw, setShowPw] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [successMessage, setSuccessMessage] = useState(location.state?.message || '');
  const [showOtpScreen, setShowOtpScreen] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [showForgotPassword, setShowForgotPassword] = useState(false);
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotSubmitted, setForgotSubmitted] = useState(false);

  useEffect(() => {
    setError('');
  }, [tab]);

  const submitForgotPassword = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      await inf.post('/auth/forgot-password', { email: forgotEmail });
      setForgotSubmitted(true);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to submit password reset request.');
    } finally {
      setLoading(false);
    }
  };



  const submit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      const path = tab === 'register' ? '/auth/register' : '/auth/login';
      const body = tab === 'register' ? { name, email, password } : { email, password };
      const res = await inf.post(path, body);
      if (res.data.ok) {
        if (res.data.requireOtp) {
          setShowOtpScreen(true);
        } else {
          setInfluencerSession(res.data.token, res.data.influencer);
          navigate('/influencer/dashboard');
        }
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Something went wrong. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const verifyOtp = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      const res = await inf.post('/auth/verify-otp', { email, otp: otpCode });
      if (res.data.ok) {
        setInfluencerSession(res.data.token, res.data.influencer);
        navigate('/influencer/dashboard');
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Invalid or expired verification code.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <style>{`
        @keyframes floatSlow {
          0%, 100% { transform: translateY(0px) rotate(0deg); }
          50% { transform: translateY(-10px) rotate(1deg); }
        }
        @keyframes floatSlower {
          0%, 100% { transform: translateY(0px) rotate(0deg); }
          50% { transform: translateY(12px) rotate(-1deg); }
        }
        .animate-float-slow {
          animation: floatSlow 6s ease-in-out infinite;
        }
        .animate-float-slower {
          animation: floatSlower 8s ease-in-out infinite;
        }
      `}</style>

      <div className="h-screen w-screen flex flex-col md:flex-row bg-[#F8FAFC] dark:bg-[#0B1220] overflow-hidden font-sans">
        
        {/* LEFT PANEL: 58% Branded Hero Panel (h-full, overflow-hidden) */}
        <div 
          className="w-full md:w-[58%] flex flex-col justify-between p-8 md:p-14 text-white relative overflow-hidden h-full border-r border-slate-800"
          style={{ 
            backgroundColor: NAVY_BG,
            backgroundImage: 'radial-gradient(rgba(255, 255, 255, 0.02) 1px, transparent 1px)',
            backgroundSize: '28px 28px'
          }}
        >
          {/* Radial Glow Blobs */}
          <div className="absolute top-[20%] left-[10%] w-[350px] h-[350px] rounded-full bg-blue-500/10 blur-[120px] pointer-events-none" />
          <div className="absolute bottom-[20%] right-[10%] w-[350px] h-[350px] rounded-full bg-orange-500/10 blur-[120px] pointer-events-none" />

          {/* Header Brand */}
          <div className="flex items-center gap-3 relative z-10">
            <div className="h-10 w-10 rounded-xl flex items-center justify-center bg-white/10 backdrop-blur-sm border border-white/15">
              <Megaphone className="h-5 w-5 text-white" />
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight text-white leading-none">Blura Saga</h1>
              <p className="text-[10px] text-white/50 uppercase tracking-widest mt-0.5 font-bold">Influencer Portal</p>
            </div>
          </div>

          {/* Brand Presentation Section */}
          <div className="my-auto py-4 relative z-10 max-w-xl">
            <h2 className="text-4xl md:text-5xl font-extrabold tracking-tight text-white mb-5 leading-[1.1] text-left">
              Create. Collaborate.<br />Get Paid.
            </h2>

            {/* Premium Feature Grid */}
            <div className="grid grid-cols-2 gap-4 max-w-lg mb-8">
              {[
                { title: 'Government Campaigns', desc: 'Secure state collaborations' },
                { title: 'Brand Collaborations', desc: 'Direct outreach partnerships' },
                { title: 'Secure Proposal System', desc: 'Fair valuation bidding' },
                { title: 'Assignment Tracking', desc: 'Sleek deliverable pipeline' }
              ].map((f, idx) => (
                <div key={idx} className="flex gap-3 items-start p-3 bg-white/5 backdrop-blur-xs rounded-xl border border-white/10 text-left">
                  <div className="h-5 w-5 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center flex-shrink-0 mt-0.5">
                    <Check className="h-3.5 w-3.5" />
                  </div>
                  <div className="text-left">
                    <p className="text-xs font-bold text-white">{f.title}</p>
                    <p className="text-[10px] text-white/50">{f.desc}</p>
                  </div>
                </div>
              ))}
            </div>

            {/* CSS-Based Graphics Overlay */}
            <div className="relative h-44 w-full max-w-md hidden lg:block select-none">
              {/* Card 1: Active Proposals Mock */}
              <div className="absolute top-0 left-0 bg-white/10 backdrop-blur-md rounded-xl p-4 border border-white/15 w-60 shadow-xl animate-float-slow text-left z-20">
                <div className="flex justify-between items-center mb-2">
                  <span className="text-[10px] uppercase font-bold text-white/60 tracking-wider">Proposal Submitted</span>
                  <span className="text-[10px] font-bold text-orange-400 bg-orange-400/10 px-2 py-0.5 rounded-full">Active</span>
                </div>
                <p className="text-xs font-bold text-white truncate">Republic Day Campaign</p>
                <div className="flex justify-between items-center mt-3 pt-2 border-t border-white/10">
                  <span className="text-[10px] text-white/55">Proposed Bid</span>
                  <span className="text-xs font-extrabold text-white">₹45,000</span>
                </div>
              </div>

              {/* Card 2: Growth Metric Mock */}
              <div className="absolute bottom-2 right-4 bg-white/10 backdrop-blur-md rounded-xl p-4 border border-white/15 w-52 shadow-xl animate-float-slower text-left z-10">
                <div className="flex items-center gap-2 mb-2">
                  <div className="h-7 w-7 rounded-lg bg-blue-500/20 flex items-center justify-center text-blue-400">
                    <TrendingUp className="h-4 w-4" />
                  </div>
                  <div>
                    <p className="text-[9px] uppercase font-bold text-white/50 tracking-wider">Follower Growth</p>
                    <p className="text-sm font-extrabold text-white mt-0.5">+24.8%</p>
                  </div>
                </div>
                <div className="w-full h-8 flex items-end gap-1 pt-2">
                  <div className="h-3 w-full bg-white/20 rounded-xs" />
                  <div className="h-5 w-full bg-white/20 rounded-xs" />
                  <div className="h-4 w-full bg-white/20 rounded-xs" />
                  <div className="h-7 w-full bg-white/30 rounded-xs" />
                  <div className="h-6 w-full bg-white/20 rounded-xs" />
                  <div className="h-8 w-full bg-[#FF7A18] rounded-xs shadow-[0_0_8px_rgba(255,122,24,0.5)]" />
                </div>
              </div>
            </div>

          </div>

          {/* Left Footer is removed as per user instruction */}
          <div className="h-4" />
        </div>

        {/* RIGHT PANEL: 42% Auth Form container */}
        <div className="flex-1 flex flex-col justify-center items-center p-6 md:p-10 bg-white dark:bg-[#0B1220] relative h-full overflow-hidden">
          
          {/* Main Auth Card — tightened proportions */}
          <div className="w-full max-w-md bg-white dark:bg-[#162033] rounded-2xl border border-slate-100 dark:border-slate-800/80 shadow-2xl px-8 pt-6 pb-9 text-left space-y-3 transition-all duration-300">
                      {showOtpScreen ? (
              <div className="space-y-4">
                <div className="space-y-1">
                  <h3 className="text-xl font-extrabold text-gray-900 dark:text-slate-100 tracking-tight leading-none">
                    Verify Your Email
                  </h3>
                  <p className="text-xs text-gray-400 dark:text-slate-405 font-medium leading-normal">
                    We sent a 6-digit verification code to <strong className="text-slate-800 dark:text-slate-205">{email}</strong>.
                  </p>
                </div>

                <form onSubmit={verifyOtp} className="space-y-3">
                  <div className="space-y-1">
                    <label className="text-[10px] md:text-xs font-semibold text-gray-655 dark:text-slate-400 uppercase tracking-wider block">Verification Code (OTP)</label>
                    <div className="relative">
                      <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-[15px] w-[15px] text-gray-400 dark:text-slate-500 pointer-events-none" />
                      <input 
                        type="text" 
                        value={otpCode} 
                        onChange={(e) => setOtpCode(e.target.value)} 
                        required
                        placeholder="123456" 
                        maxLength={6}
                        className="w-full h-10 pl-10 pr-4 text-xs md:text-sm font-semibold bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl focus:outline-none focus:border-[#FF7A18] focus:ring-1 focus:ring-[#FF7A18] text-gray-700 dark:text-slate-200 transition-all duration-200 text-center tracking-widest"
                      />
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
                      <>
                        <span className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> 
                        <span>Verifying…</span>
                      </>
                    ) : (
                      <span>Verify & Continue</span>
                    )}
                  </button>
                </form>

                <div className="text-center text-xs text-gray-500 dark:text-slate-400 font-semibold pt-1">
                  <button 
                    type="button"
                    onClick={() => { setShowOtpScreen(false); setError(''); }}
                    className="text-[#FF7A18] hover:text-[#FF5E00] font-bold text-xs transition-colors"
                  >
                    Back to Registration
                  </button>
                </div>
              </div>
            ) : showForgotPassword ? (
              <div className="space-y-4">
                <div className="space-y-1">
                  <h3 className="text-xl font-extrabold text-gray-900 dark:text-slate-100 tracking-tight leading-none">
                    Reset Password
                  </h3>
                  <p className="text-xs text-gray-400 dark:text-slate-405 font-medium leading-normal">
                    Enter your email address and we'll send you a password recovery link.
                  </p>
                </div>

                {!forgotSubmitted ? (
                  <form onSubmit={submitForgotPassword} className="space-y-3">
                    <div className="space-y-1">
                      <label className="text-[10px] md:text-xs font-semibold text-gray-655 dark:text-slate-400 uppercase tracking-wider block">Email address</label>
                      <div className="relative">
                        <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-[15px] w-[15px] text-gray-400 dark:text-slate-500 pointer-events-none" />
                        <input 
                          type="email" 
                          value={forgotEmail} 
                          onChange={(e) => setForgotEmail(e.target.value)} 
                          required
                          placeholder="you@email.com" 
                          className="w-full h-10 pl-10 pr-4 text-xs md:text-sm font-semibold bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl focus:outline-none focus:border-[#FF7A18] focus:ring-1 focus:ring-[#FF7A18] text-gray-700 dark:text-slate-200 transition-all duration-200"
                        />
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
                        <>
                          <span className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> 
                          <span>Submitting…</span>
                        </>
                      ) : (
                        <span>Send Reset Link</span>
                      )}
                    </button>
                  </form>
                ) : (
                  <div className="text-center py-4 space-y-4">
                    <p className="text-xs text-gray-500 dark:text-slate-400 leading-relaxed font-semibold">
                      If an account exists for <strong>{forgotEmail}</strong>, a password reset link has been dispatched. Please check your inbox.
                    </p>
                  </div>
                )}

                <div className="text-center text-xs text-gray-500 dark:text-slate-400 font-semibold pt-1">
                  <button 
                    type="button"
                    onClick={() => { setShowForgotPassword(false); setForgotSubmitted(false); setError(''); }}
                    className="text-[#FF7A18] hover:text-[#FF5E00] font-bold text-xs transition-colors"
                  >
                    Back to Login
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* Header copy */}
                <div className="space-y-1">
                  <h3 className="text-xl font-extrabold text-gray-900 dark:text-slate-100 tracking-tight leading-none">
                    {tab === 'login' ? 'Welcome Back' : 'Welcome'}
                  </h3>
                  <p className="text-xs text-gray-400 dark:text-slate-400 font-medium leading-normal">
                    {tab === 'login'
                      ? 'Sign in to continue managing your campaigns and collaborations.'
                      : 'Create your creator account and start collaborating with brands.'}
                  </p>
                </div>

                {/* Segmented control for Tabs */}
                <div className="bg-slate-100 dark:bg-slate-900/60 p-1 rounded-xl flex gap-1 border border-slate-200/20 h-[34px] items-center">
                  {['login', 'register'].map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => { setTab(t); setError(''); }}
                      className={`flex-1 h-full text-[11px] md:text-xs font-bold rounded-lg transition-all duration-200 cursor-pointer flex items-center justify-center ${
                        tab === t 
                          ? 'bg-white dark:bg-slate-800 text-gray-900 dark:text-slate-100 shadow-sm'
                          : 'text-gray-400 hover:text-gray-600 dark:hover:text-slate-300'
                      }`}
                    >
                      {t === 'login' ? 'Sign In' : 'Register'}
                    </button>
                  ))}
                </div>

                <form onSubmit={submit} className="space-y-3">
                  {tab === 'register' && (
                    <div className="space-y-1">
                      <label className="text-[10px] md:text-xs font-semibold text-gray-655 dark:text-slate-400 uppercase tracking-wider block">Full name</label>
                      <div className="relative">
                        <User className="absolute left-3.5 top-1/2 -translate-y-1/2 h-[15px] w-[15px] text-gray-400 dark:text-slate-500 pointer-events-none" />
                        <input 
                          type="text" 
                          value={name} 
                          onChange={(e) => setName(e.target.value)}
                          required
                          placeholder="Enter your name" 
                          className="w-full h-10 pl-10 pr-4 text-xs md:text-sm font-semibold bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl focus:outline-none focus:border-[#FF7A18] focus:ring-1 focus:ring-[#FF7A18] text-gray-700 dark:text-slate-200 transition-all duration-200"
                        />
                      </div>
                    </div>
                  )}

                  <div className="space-y-1">
                    <label className="text-[10px] md:text-xs font-semibold text-gray-655 dark:text-slate-400 uppercase tracking-wider block">Email address</label>
                    <div className="relative">
                      <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-[15px] w-[15px] text-gray-400 dark:text-slate-500 pointer-events-none" />
                      <input 
                        type="email" 
                        value={email} 
                        onChange={(e) => setEmail(e.target.value)} 
                        required
                        placeholder="you@email.com" 
                        className="w-full h-10 pl-10 pr-4 text-xs md:text-sm font-semibold bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl focus:outline-none focus:border-[#FF7A18] focus:ring-1 focus:ring-[#FF7A18] text-gray-700 dark:text-slate-200 transition-all duration-200"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] md:text-xs font-semibold text-gray-655 dark:text-slate-400 uppercase tracking-wider block">Password</label>
                    <div className="relative">
                      <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-[15px] w-[15px] text-gray-400 dark:text-slate-500 pointer-events-none" />
                      <input 
                        type={showPw ? 'text' : 'password'} 
                        value={password}
                        onChange={(e) => setPassword(e.target.value)} 
                        required 
                        minLength={6}
                        placeholder="••••••••" 
                        className="w-full h-10 pl-10 pr-10 text-xs md:text-sm font-semibold bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl focus:outline-none focus:border-[#FF7A18] focus:ring-1 focus:ring-[#FF7A18] text-gray-700 dark:text-slate-200 transition-all duration-200"
                      />
                      <button 
                        type="button" 
                        onClick={() => setShowPw(s => !s)}
                        className="absolute right-3.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 transition-colors cursor-pointer"
                      >
                        {showPw ? <EyeOff className="h-[15px] w-[15px]" /> : <Eye className="h-[15px] w-[15px]" />}
                      </button>
                    </div>
                  </div>

                  {/* Action row: Remember me */}
                  {tab === 'login' && (
                    <div className="flex items-center justify-between py-1">
                      <label className="flex items-center gap-2.5 text-[11px] md:text-xs font-semibold text-gray-500 dark:text-slate-400 select-none cursor-pointer">
                        <input 
                          type="checkbox" 
                          checked={rememberMe} 
                          onChange={(e) => setRememberMe(e.target.checked)}
                          className="rounded border-gray-300 dark:border-slate-800 text-[#FF7A18] focus:ring-[#FF7A18] h-4 w-4" 
                        />
                        <span>Remember me</span>
                      </label>
                      <button 
                        type="button"
                        onClick={() => { setShowForgotPassword(true); setError(''); }}
                        className="text-[11px] md:text-xs font-bold hover:underline"
                        style={{ color: ORANGE_START }}
                      >
                        Forgot Password?
                      </button>
                    </div>
                  )}

                  {error && (
                    <div className="flex items-start gap-3 p-3 bg-red-50 dark:bg-red-955/20 border border-red-100 dark:border-red-900/30 rounded-xl text-xs text-red-655 dark:text-red-400 font-semibold leading-relaxed">
                      <AlertCircle className="h-4.5 w-4.5 flex-shrink-0 mt-0.5" />
                      <span>{error}</span>
                    </div>
                  )}

                  {successMessage && (
                    <div className="flex items-start gap-3 p-3 bg-emerald-50 dark:bg-emerald-955/20 border border-emerald-100 dark:border-emerald-900/30 rounded-xl text-xs text-emerald-600 dark:text-emerald-400 font-semibold leading-relaxed">
                      <Check className="h-4.5 w-4.5 flex-shrink-0 mt-0.5" style={{ color: '#10B981' }} />
                      <span>{successMessage}</span>
                    </div>
                  )}

                  {/* Sign In Button */}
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
                      <>
                        <span className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> 
                        <span>Please wait…</span>
                      </>
                    ) : (
                      <span>{tab === 'register' ? 'Create Account' : 'Sign In'}</span>
                    )}
                  </button>
                </form>

                {/* Register toggle */}
                <div className="text-center text-xs text-gray-500 dark:text-slate-400 font-semibold pt-1 space-y-0.5">
                  <div>{tab === 'login' ? "Don't have an account?" : "Already have an account?"}</div>
                  <div>
                    <button 
                      type="button"
                      onClick={() => { setTab(tab === 'login' ? 'register' : 'login'); setError(''); }}
                      className="text-orange-650 hover:text-orange-700 dark:text-[#FF7A18] dark:hover:text-[#FF5E00] font-bold text-xs transition-colors"
                    >
                      {tab === 'login' ? 'Register Now' : 'Sign In'}
                    </button>
                  </div>
                </div>
              </>
            )}

            {/* Powered By Section */}
            <div className="flex flex-col items-center justify-center pt-2.5 border-t border-slate-100 dark:border-slate-800/80">
              <span className="text-[10px] text-gray-450 dark:text-slate-500 font-bold uppercase tracking-widest opacity-60">POWERED BY</span>
              <img src={logoImg} alt="BlueCloud Soft Tech" className="h-[42px] object-contain mt-1 opacity-80" />
            </div>
          </div>

          </div>

        </div>
      </>
    );
  };

export default InfluencerAuth;
