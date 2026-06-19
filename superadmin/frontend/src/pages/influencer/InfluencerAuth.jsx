import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Mail, Lock, User, Eye, EyeOff, AlertCircle, Megaphone } from 'lucide-react';
import inf, { setInfluencerSession } from './api';

const DEEP_BLUE = '#033A66';
const DEEP_BLUE_DARK = '#022740';
const ORANGE = '#E05F27';

// Combined login / register for the self-service influencer portal. `mode` decides the
// default tab; users can toggle between the two.
const InfluencerAuth = ({ mode = 'login' }) => {
  const navigate = useNavigate();
  const [tab, setTab] = useState(mode === 'register' ? 'register' : 'login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      const path = tab === 'register' ? '/auth/register' : '/auth/login';
      const body = tab === 'register' ? { name, email, password } : { email, password };
      const res = await inf.post(path, body);
      if (res.data.ok) {
        setInfluencerSession(res.data.token, res.data.influencer);
        navigate('/influencer/dashboard');
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Something went wrong. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-6" style={{ background: DEEP_BLUE_DARK }}>
      <div className="w-full max-w-md">
        <div className="flex items-center gap-3 mb-8 justify-center">
          <div className="h-10 w-10 rounded-xl flex items-center justify-center" style={{ background: ORANGE }}>
            <Megaphone className="h-5 w-5 text-white" />
          </div>
          <div>
            <p className="text-white font-bold text-sm tracking-widest uppercase">BLURA SAGA</p>
            <p className="text-amber-300/70 text-[10px] uppercase tracking-wider">Influencer Portal</p>
          </div>
        </div>

        <div className="bg-white rounded-2xl shadow-2xl overflow-hidden">
          {/* Tabs */}
          <div className="flex border-b border-gray-100">
            {['login', 'register'].map((t) => (
              <button key={t} onClick={() => { setTab(t); setError(''); }}
                className={`flex-1 py-4 text-sm font-bold capitalize transition ${tab === t ? 'text-gray-800 border-b-2' : 'text-gray-400'}`}
                style={tab === t ? { borderColor: ORANGE } : {}}>
                {t === 'login' ? 'Sign In' : 'Register'}
              </button>
            ))}
          </div>

          <form onSubmit={submit} className="px-8 py-7 space-y-5">
            {tab === 'register' && (
              <Field label="Full name" icon={User}>
                <input type="text" value={name} onChange={(e) => setName(e.target.value)}
                  className={inputCls} placeholder="Your name" />
              </Field>
            )}
            <Field label="Email address" icon={Mail}>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required
                className={inputCls} placeholder="you@email.com" />
            </Field>
            <Field label="Password" icon={Lock}>
              <input type={showPw ? 'text' : 'password'} value={password}
                onChange={(e) => setPassword(e.target.value)} required minLength={6}
                className={inputCls} placeholder="••••••••" />
              <button type="button" onClick={() => setShowPw((s) => !s)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-300 hover:text-gray-600">
                {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </Field>

            {error && (
              <div className="flex items-start gap-3 p-3.5 bg-red-50 border border-red-100 rounded-xl text-sm text-red-600 font-medium">
                <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" />{error}
              </div>
            )}

            <button type="submit" disabled={loading}
              className="w-full h-11 rounded-xl font-bold text-xs text-white transition shadow-lg active:scale-[0.99] disabled:opacity-60 flex items-center justify-center gap-2"
              style={{ background: ORANGE }}>
              {loading
                ? <><span className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> Please wait…</>
                : (tab === 'register' ? 'Create account' : 'Sign In')}
            </button>

            <p className="text-center text-xs text-gray-400">
              {tab === 'register' ? 'After registering, complete your profile for admin approval.' : 'New here? Switch to Register above.'}
            </p>
          </form>
        </div>

        <p className="text-center text-blue-400/50 text-xs mt-6">Super-admin? <a href="/login" className="underline">Sign in here</a></p>
      </div>
    </div>
  );
};

const inputCls = 'w-full h-11 pl-10 pr-11 text-sm border border-gray-100 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#033A66]/10 focus:border-[#033A66]/30 bg-gray-50/50 transition';

const Field = ({ label, icon: Icon, children }) => (
  <div className="space-y-1.5">
    <label className="text-xs font-bold text-gray-500 uppercase tracking-widest">{label}</label>
    <div className="relative">
      <Icon className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-300" />
      {children}
    </div>
  </div>
);

export default InfluencerAuth;
