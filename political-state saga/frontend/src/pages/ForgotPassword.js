import React, { useState, useMemo } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useTenant } from '../context/TenantContext';
import { Shield, Mail, ArrowLeft, Sparkles } from 'lucide-react';
import { buildLoginTheme, buildAppTitle } from '../lib/brandTheme';
import { resolveMediaUrl } from '../lib/api';
import api from '../lib/api';

const PLACEHOLDER_TAGLINE = 'Monitor & Analyze';

const FALLBACK = {
  product: 'Political Watch',
  party: '',
  state: '',
  description: 'Real-time social media intelligence - mentions, sentiment, alerts and grievances, tracked as they happen.',
  panelTitle: 'Recover Access',
  cta: 'Send Reset Link',
};

const EMBERS = [
  { left: '3%', size: 7, delay: 0, duration: 17, drift: 46, opacity: 0.65 },
  { left: '8%', size: 4, delay: 8, duration: 22, drift: -30, opacity: 0.45 },
  { left: '13%', size: 9, delay: 3, duration: 15, drift: 62, opacity: 0.7 },
  { left: '18%', size: 3, delay: 13, duration: 25, drift: -20, opacity: 0.4 },
  { left: '24%', size: 6, delay: 6, duration: 19, drift: 38, opacity: 0.6 },
  { left: '29%', size: 5, delay: 17, duration: 21, drift: -44, opacity: 0.5 },
  { left: '35%', size: 8, delay: 2, duration: 16, drift: 28, opacity: 0.68 },
  { left: '40%', size: 3, delay: 11, duration: 24, drift: -34, opacity: 0.4 },
  { left: '46%', size: 6, delay: 20, duration: 18, drift: 54, opacity: 0.58 },
  { left: '51%', size: 4, delay: 5, duration: 23, drift: -26, opacity: 0.48 },
  { left: '57%', size: 9, delay: 15, duration: 15, drift: 40, opacity: 0.7 },
  { left: '62%', size: 3, delay: 9, duration: 26, drift: -50, opacity: 0.38 },
  { left: '68%', size: 7, delay: 1, duration: 20, drift: 32, opacity: 0.62 },
  { left: '73%', size: 5, delay: 18, duration: 17, drift: -38, opacity: 0.52 },
  { left: '78%', size: 8, delay: 7, duration: 22, drift: 58, opacity: 0.66 },
  { left: '83%', size: 4, delay: 12, duration: 19, drift: -24, opacity: 0.45 },
  { left: '98%', size: 6, delay: 4, duration: 24, drift: 44, opacity: 0.6 },
  { left: '92%', size: 3, delay: 21, duration: 16, drift: -32, opacity: 0.4 },
  { left: '96%', size: 7, delay: 10, duration: 21, drift: 36, opacity: 0.64 },
  { left: '99%', size: 5, delay: 14, duration: 18, drift: -42, opacity: 0.5 },
];

const initialsOf = (name) => String(name || '')
  .split(' ')
  .filter(Boolean)
  .slice(0, 2)
  .map((part) => part[0])
  .join('')
  .toUpperCase();

const ForgotPassword = () => {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [photoFailed, setPhotoFailed] = useState(false);
  const { tenant } = useTenant();

  const branding = tenant?.branding || {};
  const stateCfg = tenant?.state_config || {};
  const politicalCfg = tenant?.political_config || {};

  const partyName = stateCfg.party_name || politicalCfg.party_name || FALLBACK.party;
  const regionName = stateCfg.state || politicalCfg.state || FALLBACK.state;
  const appTitle = buildAppTitle(branding.app_name || tenant?.name, FALLBACK.product);
  const portraitUrl = resolveMediaUrl(branding.logo_url || branding.politician_photo_url || '');

  const chosenTagline = String(branding.tagline || '').trim();
  const description = (chosenTagline && chosenTagline !== PLACEHOLDER_TAGLINE ? chosenTagline : '') || (() => {
    if (!partyName && !regionName) return FALLBACK.description;
    const lead = [
      'Real-time social media intelligence',
      partyName ? `for the ${partyName}-led` : null,
      regionName ? `in ${regionName}` : null,
    ].filter(Boolean).join(' ');
    const people = regionName ? `the people of ${regionName}` : 'the people';
    return `${lead} — mentions, sentiment, alerts & grievances of ${people}.`;
  })();

  const theme = useMemo(() => buildLoginTheme(branding.primary_color), [branding.primary_color]);
  const partyLine = [partyName, regionName].filter(Boolean).join(' · ');

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      await api.post('/auth/forgot-password', { email });
      setSent(true);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to send password recovery link.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="relative flex min-h-screen w-full items-center justify-center overflow-hidden p-4 sm:p-6"
      style={{ ...theme, backgroundColor: 'var(--ap-bg-solid)' }}
    >
      {/* Animated gradient wash */}
      <div className="ap-bg-shift absolute inset-0" style={{ backgroundImage: 'var(--ap-bg-grad)' }} />

      {/* Corner light + shadow pools */}
      <div className="pointer-events-none absolute -left-40 -top-48 h-[540px] w-[540px] rounded-full opacity-40 blur-[140px]" style={{ backgroundColor: 'var(--ap-glow-warm)' }} />
      <div className="pointer-events-none absolute -bottom-56 -right-40 h-[560px] w-[560px] rounded-full opacity-50 blur-[150px]" style={{ backgroundColor: 'var(--ap-glow-deep)' }} />

      {/* Fine diagonal weave */}
      <div
        className="pointer-events-none absolute inset-0 opacity-[0.06]"
        style={{ backgroundImage: 'repeating-linear-gradient(115deg, transparent 0 58px, #fff 58px 59px)' }}
      />

      {/* Rising embers */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {EMBERS.map((ember, i) => (
          <span
            key={i}
            className="ap-ember absolute top-0 rounded-full"
            style={{
              left: ember.left,
              width: `${ember.size}px`,
              height: `${ember.size}px`,
              backgroundColor: 'var(--ap-ember)',
              boxShadow: `0 0 ${ember.size * 2}px ${ember.size / 2}px var(--ap-ember)`,
              '--ember-delay': `${ember.delay}s`,
              '--ember-duration': `${ember.duration}s`,
              '--ember-drift': `${ember.drift}px`,
              '--ember-opacity': ember.opacity,
            }}
          />
        ))}
      </div>

      {/* ── Card ────────────────────────────────────────────────────────── */}
      <div
        className="ap-rise relative z-10 w-full max-w-6xl overflow-hidden rounded-[28px]"
        style={{ boxShadow: '0 40px 90px -20px rgba(0,0,0,0.55), 0 0 0 1px var(--ap-card-ring)' }}
      >
        <div className="grid lg:grid-cols-2">

          {/* ── Left: brand panel (exactly same as login) ───────────────── */}
          <div
            className="relative flex flex-col items-center overflow-hidden px-8 py-10 text-center sm:px-10 lg:py-14"
            style={{ backgroundImage: 'var(--ap-left-grad)' }}
          >
            <div className="pointer-events-none absolute left-1/2 top-24 h-72 w-72 -translate-x-1/2 rounded-full opacity-25 blur-[90px]" style={{ backgroundColor: 'var(--ap-left-glow)' }} />

            {/* Party mark + tag */}
            <div className="ap-rise relative z-10 mb-8 flex w-full items-center gap-4" style={{ '--rise-delay': '0.05s' }}>
              <div
                className="ap-flag-wave relative h-[7px] w-[135px] shrink-0 overflow-hidden rounded-full"
                style={{
                  backgroundImage: 'linear-gradient(90deg, var(--ap-accent-soft) 0%, var(--ap-accent) 55%, var(--ap-divider) 100%)',
                  boxShadow: '0 0 18px var(--ap-ring-glow)',
                }}
              >
                <span className="absolute left-[34%] top-0 h-full w-[14%]" style={{ backgroundColor: 'var(--ap-glow-deep)' }} />
                <span className="absolute left-[43%] top-1/2 h-[3px] w-[3px] -translate-y-1/2 rounded-full bg-white" />
              </div>
              {partyLine && (
                <span className="text-[10px] font-bold uppercase tracking-[0.28em] sm:text-[11px]" style={{ color: 'var(--ap-text)' }}>
                  {partyLine}
                </span>
              )}
            </div>

            {/* Leader portrait */}
            <div
              className="ap-rise ap-portrait-glow relative z-10 mb-7 h-44 w-44 overflow-hidden rounded-full sm:h-52 sm:w-52"
              style={{ '--rise-delay': '0.12s', backgroundColor: 'var(--ap-glow-deep)' }}
            >
              {portraitUrl && !photoFailed ? (
                <img
                  src={portraitUrl}
                  alt={partyName || appTitle}
                  onError={() => setPhotoFailed(true)}
                  className="h-full w-full object-cover object-top"
                />
              ) : (
                <div
                  className="flex h-full w-full items-center justify-center font-heading text-5xl font-bold"
                  style={{ backgroundImage: 'var(--ap-left-grad)', color: 'var(--ap-title)' }}
                >
                  {initialsOf(partyName || appTitle)}
                </div>
              )}
            </div>

            {/* Application name */}
            <h1
              className="ap-rise relative z-10 font-heading text-4xl font-bold uppercase leading-none tracking-[0.01em] sm:text-5xl lg:text-[3.35rem]"
              style={{ '--rise-delay': '0.19s', color: 'var(--ap-title)', textShadow: '0 3px 14px rgba(0,0,0,0.35)' }}
            >
              {appTitle}
            </h1>

            {/* Party + region */}
            {partyName && (
              <p
                className="ap-rise relative z-10 mt-4 font-heading text-lg font-medium uppercase tracking-[0.16em] sm:text-xl"
                style={{ '--rise-delay': '0.25s', color: 'var(--ap-text)' }}
              >
                {partyName}
              </p>
            )}
            {regionName && (
              <p
                className="ap-rise relative z-10 mt-2 text-[10px] font-semibold uppercase tracking-[0.26em] sm:text-[11px]"
                style={{ '--rise-delay': '0.3s', color: 'var(--ap-muted)' }}
              >
                {regionName}
              </p>
            )}

            {/* Divider */}
            <div
              className="ap-rise relative z-10 my-7 h-px w-56"
              style={{ '--rise-delay': '0.35s', backgroundImage: 'linear-gradient(90deg, transparent, var(--ap-divider), transparent)' }}
            />

            {/* Description */}
            <p
              className="ap-rise relative z-10 max-w-md text-sm leading-relaxed"
              style={{ '--rise-delay': '0.4s', color: 'var(--ap-text)', opacity: 0.9 }}
            >
              {description}
            </p>

            {/* Party footer */}
            {partyLine && (
              <div
                className="ap-rise relative z-10 mt-auto flex items-center gap-3 pt-10 text-[10px] font-bold uppercase tracking-[0.22em]"
                style={{ '--rise-delay': '0.46s', color: 'var(--ap-muted)' }}
              >
                <span>{partyName}</span>
                {partyName && regionName && <span className="h-1 w-1 rounded-full" style={{ backgroundColor: 'var(--ap-accent)' }} />}
                <span>{regionName}</span>
              </div>
            )}
          </div>

          {/* ── Right: recovery panel (replaces the login panel) ───────── */}
          <div className="relative px-7 py-10 sm:px-10 lg:px-12 lg:py-14 flex flex-col justify-center" style={{ backgroundColor: 'var(--ap-panel)' }}>
            <div className="w-full">
              {/* Header */}
              <div className="ap-rise flex items-start justify-between gap-4" style={{ '--rise-delay': '0.1s' }}>
                <div className="flex items-center gap-3.5">
                  <div
                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl"
                    style={{ backgroundImage: 'var(--ap-btn-grad)', boxShadow: '0 8px 20px -6px var(--ap-btn-shadow)' }}
                  >
                    <Shield className="h-6 w-6 text-white" />
                  </div>
                  <div>
                    <h2 className="font-heading text-xl font-bold tracking-tight sm:text-2xl" style={{ color: 'var(--ap-heading)' }}>
                      {FALLBACK.panelTitle}
                    </h2>
                    <p className="mt-0.5 text-xs font-semibold" style={{ color: 'var(--ap-subtle)' }}>
                      {partyLine ? `${partyLine} · Recovery Mode` : 'Recovery Mode'}
                    </p>
                  </div>
                </div>
                <Sparkles className="ap-twinkle mt-1 h-5 w-5 shrink-0" style={{ color: 'var(--ap-icon)' }} />
              </div>

              <div className="my-6 h-px w-full" style={{ backgroundColor: 'var(--ap-panel-line)' }} />

              {sent ? (
                <div className="text-center py-6 space-y-4">
                  <div className="w-14 h-14 bg-emerald-50 rounded-full flex items-center justify-center mx-auto mb-2 border border-emerald-100">
                    <Mail className="h-7 w-7 text-emerald-600" />
                  </div>
                  <h3 className="text-lg font-bold text-slate-800">Check Your Email</h3>
                  <p className="text-xs text-slate-500 leading-relaxed font-semibold">
                    If an account with that email exists, we've sent a password reset link. The link expires in 30 minutes.
                  </p>
                  <div className="pt-4">
                    <Link
                      to="/login"
                      className="inline-flex items-center gap-2 text-xs font-bold transition-all hover:opacity-85"
                      style={{ color: 'var(--ap-icon)' }}
                    >
                      <ArrowLeft className="h-4 w-4" />
                      Back to Login
                    </Link>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleSubmit} className="space-y-5">
                  <p className="text-xs text-slate-500 font-semibold leading-normal">
                    Enter your registered email address below, and we will send you a secure link to reset your account password.
                  </p>

                  {/* Email Input */}
                  <div className="space-y-2">
                    <label htmlFor="email" className="block text-[11px] font-bold uppercase tracking-[0.16em]" style={{ color: 'var(--ap-label)' }}>
                      Email Address
                    </label>
                    <div className="relative">
                      <Mail className="pointer-events-none absolute left-4 top-1/2 h-[18px] w-[18px] -translate-y-1/2" style={{ color: 'var(--ap-icon)' }} />
                      <input
                        id="email"
                        type="email"
                        placeholder="you@example.com"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        required
                        className="ap-field h-[52px] w-full rounded-xl border-2 border-transparent pl-12 pr-4 text-[15px] outline-none transition-all duration-200"
                        style={{ backgroundColor: 'var(--ap-field-bg)', color: 'var(--ap-field-text)' }}
                      />
                    </div>
                  </div>

                  {error && (
                    <div className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs font-semibold text-red-800 leading-relaxed">
                      <span>{error}</span>
                    </div>
                  )}

                  {/* Submit Button */}
                  <button
                    type="submit"
                    disabled={loading}
                    style={{
                      backgroundImage: 'var(--ap-btn-grad)',
                      boxShadow: '0 14px 30px -10px var(--ap-btn-shadow)',
                    }}
                    className="ap-cta group relative flex h-[54px] w-full items-center justify-center gap-2.5 overflow-hidden rounded-xl text-sm font-bold uppercase tracking-[0.16em] text-white transition-all duration-200 hover:-translate-y-0.5 active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-70"
                  >
                    {loading ? (
                      <>
                        <span className="h-[18px] w-[18px] animate-spin rounded-full border-2 border-white/35 border-t-white" />
                        <span className="relative z-10">Sending Link…</span>
                      </>
                    ) : (
                      <>
                        <span className="relative z-10">{FALLBACK.cta}</span>
                      </>
                    )}
                  </button>

                  <div className="text-center pt-2">
                    <Link
                      to="/login"
                      className="inline-flex items-center gap-1.5 text-xs font-bold hover:underline"
                      style={{ color: 'var(--ap-icon)' }}
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                      Back to Login
                    </Link>
                  </div>
                </form>
              )}

              <div className="my-6 h-px w-full" style={{ backgroundColor: 'var(--ap-panel-line)' }} />

              <p className="text-center text-[10px] uppercase font-bold tracking-[0.16em]" style={{ color: 'var(--ap-footer)' }}>
                © {new Date().getFullYear()} {appTitle}
              </p>
            </div>
          </div>

        </div>
      </div>
    </div>
  );
};

export default ForgotPassword;
