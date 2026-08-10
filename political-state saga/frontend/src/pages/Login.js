import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useTenant } from '../context/TenantContext';
import { Shield, Lock, Mail, Monitor, AlertTriangle, Sparkles, ArrowRight } from 'lucide-react';
import { Button } from '../components/ui/button';
import { landingPathFor } from '../lib/landing';
import { SESSION_ENDED_KEY, resolveMediaUrl } from '../lib/api';
import { buildLoginTheme, buildAppTitle } from '../lib/brandTheme';

// Tenant creation stamps this on branding.tagline for every tenant
// (backend superAdminController), so it means "nobody set one" — not a choice.
const PLACEHOLDER_TAGLINE = 'Monitor & Analyze';

// Shown before the tenant config resolves, and for anything a tenant leaves
// unset. Deliberately generic — no party is assumed.
const FALLBACK = {
  product: 'Political Watch',
  party: '',
  state: '',
  description: 'Real-time social media intelligence - mentions, sentiment, alerts and grievances, tracked as they happen.',
  panelTitle: 'Secure Command Access',
  cta: 'Enter Command Centre',
};

// Assurance pills under the submit button.
const ASSURANCES = [
  { label: 'Encrypted', dot: '#10B981', bg: 'bg-[#ECFDF5]', text: 'text-[#065F46]' },
  { label: '24×7 Watch', dot: '#F59E0B', bg: 'bg-[#FFFBEB]', text: 'text-[#92400E]' },
  { label: 'Audit-Logged', dot: '#F43F5E', bg: 'bg-[#FFF1F2]', text: 'text-[#9F1239]' },
];

// Embers drifting up through the background, bottom → top.
// Fixed (not random) so the pattern is stable between renders. Delays are spread
// across the duration range so the screen is populated at any given moment
// rather than pulsing in waves.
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
  { left: '88%', size: 6, delay: 4, duration: 24, drift: 44, opacity: 0.6 },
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

const formatWhen = (value) => {
  if (!value) return 'Unknown';
  try {
    return new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  } catch (_) {
    return 'Unknown';
  }
};

const Login = () => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [photoFailed, setPhotoFailed] = useState(false);
  // Single-active-session UI state.
  const [conflict, setConflict] = useState(null);   // existing_session details, or null
  const [takingOver, setTakingOver] = useState(false);
  const [sessionEndedMsg, setSessionEndedMsg] = useState('');
  const { login } = useAuth();
  const { tenant } = useTenant();
  const navigate = useNavigate();

  // Everything below is Super Admin configuration. TenantContext serves it from
  // /api/tenant/public-config (no auth) and caches it, so this page is themed on
  // first paint. A state tenant records its party + state in state_config; the
  // political type uses political_config, so both are read.
  const branding = tenant?.branding || {};
  const stateCfg = tenant?.state_config || {};
  const politicalCfg = tenant?.political_config || {};

  const partyName = stateCfg.party_name || politicalCfg.party_name || FALLBACK.party;
  const regionName = stateCfg.state || politicalCfg.state || FALLBACK.state;
  const appTitle = buildAppTitle(branding.app_name || tenant?.name, FALLBACK.product);
  // Super Admin > Branding > "Navbar Logo" — the same image the app navbar uses,
  // so the login screen and the signed-in header show one identity. Falls back to
  // the map-page portrait if only that is configured.
  const portraitUrl = resolveMediaUrl(branding.logo_url || branding.politician_photo_url || '');
  // "Real-time social media intelligence for the TDP-led in Andhra Pradesh —
  // mentions, sentiment, alerts & grievances of the people of Andhra Pradesh."
  // Party and state come from Super Admin; each clause is dropped rather than
  // left dangling when its value is missing.
  //
  // A tagline only wins if someone actually chose one. Tenant creation stamps
  // every tenant with PLACEHOLDER_TAGLINE, so treating any tagline as an
  // override would show that placeholder on every login page instead of this.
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

  // The whole page palette is derived from the single colour Super Admin sets.
  const theme = useMemo(() => buildLoginTheme(branding.primary_color), [branding.primary_color]);

  // "TDP · Andhra Pradesh" — collapses cleanly when a tenant has only one set.
  const partyLine = [partyName, regionName].filter(Boolean).join(' · ');

  // If we arrived here because the server ended this session (signed in
  // elsewhere), show the one-shot message the interceptor stashed, then clear it.
  useEffect(() => {
    try {
      const msg = localStorage.getItem(SESSION_ENDED_KEY);
      if (msg) {
        setSessionEndedMsg(msg);
        localStorage.removeItem(SESSION_ENDED_KEY);
      }
    } catch (_) { /* ignore */ }
  }, []);

  // The login response carries allowed_pages, so send the user to a page their
  // role actually grants instead of always /dashboard — a role without it would
  // otherwise land on Access Denied.
  const routeAfterLogin = (userData) => {
    navigate(landingPathFor(userData?.allowed_pages, userData?.role));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setSessionEndedMsg('');
    try {
      const result = await login(email, password);
      if (result?.sessionConflict) {
        // Already signed in elsewhere — ask before taking the session over.
        setConflict(result.existingSession || {});
      } else if (result) {
        routeAfterLogin(result);
      }
    } catch (err) {
      // Error is handled by AuthContext
    } finally {
      setLoading(false);
    }
  };

  // User confirmed taking over the other session: force login.
  const handleTakeover = async () => {
    setTakingOver(true);
    try {
      const result = await login(email, password, { force: true });
      if (result && !result.sessionConflict) {
        setConflict(null);
        routeAfterLogin(result);
      }
    } catch (err) {
      // Error is handled by AuthContext
    } finally {
      setTakingOver(false);
    }
  };

  return (
    // The derived palette is spread here as CSS variables, so every child —
    // including the keyframes in index.css — paints in the tenant's colour.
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
            // top-0, not bottom-0: apEmberRise travels 110vh → -12vh, which is
            // measured from the top edge. Anchored at the bottom the ember would
            // only ever surface in the last sliver of the screen.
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

          {/* ── Left: brand panel ─────────────────────────────────────── */}
          <div
            className="relative flex flex-col items-center overflow-hidden px-8 py-10 text-center sm:px-10 lg:py-14"
            style={{ backgroundImage: 'var(--ap-left-grad)' }}
          >
            {/* Warm highlight behind the portrait */}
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

            {/* Leader portrait — Super Admin > Branding > politician photo */}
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

          {/* ── Right: sign-in panel ──────────────────────────────────── */}
          <div className="relative px-7 py-10 sm:px-10 lg:px-12 lg:py-14" style={{ backgroundColor: 'var(--ap-panel)' }}>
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
                  <p className="mt-0.5 text-xs" style={{ color: 'var(--ap-subtle)' }}>
                    {partyLine ? `${partyLine} · Authorised personnel only` : 'Authorised personnel only'}
                  </p>
                </div>
              </div>
              <Sparkles className="ap-twinkle mt-1 h-5 w-5 shrink-0" style={{ color: 'var(--ap-icon)' }} />
            </div>

            <div className="my-7 h-px w-full" style={{ backgroundColor: 'var(--ap-panel-line)' }} />

            {/* Session-ended notice */}
            {sessionEndedMsg && (
              <div className="mb-6 flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-sm text-amber-800">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <span>{sessionEndedMsg}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-5">
              {/* Email */}
              <div className="ap-rise space-y-2" style={{ '--rise-delay': '0.18s' }}>
                <label htmlFor="email" className="block text-[11px] font-bold uppercase tracking-[0.16em]" style={{ color: 'var(--ap-label)' }}>
                  Email
                </label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-4 top-1/2 h-[18px] w-[18px] -translate-y-1/2" style={{ color: 'var(--ap-icon)' }} />
                  <input
                    id="email"
                    type="email"
                    autoComplete="email"
                    placeholder="you@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                    className="ap-field h-[52px] w-full rounded-xl border-2 border-transparent pl-12 pr-4 text-[15px] outline-none transition-all duration-200"
                  />
                </div>
              </div>

              {/* Password */}
              <div className="ap-rise space-y-2" style={{ '--rise-delay': '0.24s' }}>
                <div className="flex items-center justify-between">
                  <label htmlFor="password" className="block text-[11px] font-bold uppercase tracking-[0.16em]" style={{ color: 'var(--ap-label)' }}>
                    Password
                  </label>
                  <Link to="/forgot-password" className="text-[11px] font-semibold transition-opacity hover:opacity-70" style={{ color: 'var(--ap-icon)' }}>
                    Forgot password?
                  </Link>
                </div>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-4 top-1/2 h-[18px] w-[18px] -translate-y-1/2" style={{ color: 'var(--ap-icon)' }} />
                  <input
                    id="password"
                    type="password"
                    autoComplete="current-password"
                    placeholder="••••••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    className="ap-field h-[52px] w-full rounded-xl border-2 border-transparent pl-12 pr-4 text-[15px] outline-none transition-all duration-200"
                  />
                </div>
              </div>

              {/* Submit */}
              <button
                type="submit"
                disabled={loading}
                style={{
                  '--rise-delay': '0.3s',
                  backgroundImage: 'var(--ap-btn-grad)',
                  boxShadow: '0 14px 30px -10px var(--ap-btn-shadow)',
                }}
                className="ap-rise ap-shimmer ap-cta group relative mt-2 flex h-[54px] w-full items-center justify-center gap-2.5 overflow-hidden rounded-xl text-sm font-bold uppercase tracking-[0.16em] text-white transition-all duration-200 hover:-translate-y-0.5 active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-70"
              >
                {loading ? (
                  <>
                    <span className="h-[18px] w-[18px] animate-spin rounded-full border-2 border-white/35 border-t-white" />
                    <span className="relative z-10">Authenticating…</span>
                  </>
                ) : (
                  <>
                    <Shield className="relative z-10 h-[18px] w-[18px]" />
                    <span className="relative z-10">{FALLBACK.cta}</span>
                    <ArrowRight className="relative z-10 h-[18px] w-[18px] transition-transform duration-200 group-hover:translate-x-1" />
                  </>
                )}
              </button>
            </form>

            {/* Assurance pills */}
            <div className="ap-rise mt-6 grid grid-cols-3 gap-2.5" style={{ '--rise-delay': '0.36s' }}>
              {ASSURANCES.map((item, i) => (
                <div
                  key={item.label}
                  className={`flex items-center justify-center gap-1.5 rounded-lg py-2.5 text-[10px] font-bold uppercase tracking-[0.08em] ${item.bg} ${item.text}`}
                >
                  <span
                    className="ap-dot-pulse h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: item.dot, '--dot-delay': `${i * 0.4}s` }}
                  />
                  {item.label}
                </div>
              ))}
            </div>

            <p className="ap-rise mt-6 text-center text-[11px]" style={{ '--rise-delay': '0.42s', color: 'var(--ap-footer)' }}>
              © {new Date().getFullYear()} {appTitle} · Secure intelligence platform
            </p>
          </div>
        </div>
      </div>

      {/* Single-active-session takeover dialog */}
      {conflict && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => !takingOver && setConflict(null)} />
          <div className="relative w-full max-w-md rounded-xl border border-gray-200 bg-white p-6 shadow-2xl">
            <div className="mb-4 flex items-center gap-3">
              <div className="rounded-full bg-amber-100 p-2.5">
                <Monitor className="h-5 w-5 text-amber-600" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-slate-900">You're already signed in</h3>
                <p className="text-xs text-slate-500">This account has an active session on another device.</p>
              </div>
            </div>

            <div className="mb-5 space-y-1.5 rounded-lg border border-gray-200 bg-gray-50 p-4 text-sm">
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Device</span>
                <span className="font-medium text-slate-800">{conflict.device || 'Unknown device'}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Signed in</span>
                <span className="font-medium text-slate-800">{formatWhen(conflict.login_at)}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Last active</span>
                <span className="font-medium text-slate-800">{formatWhen(conflict.last_active_at)}</span>
              </div>
            </div>

            <p className="mb-5 text-sm text-slate-600">
              Continuing will sign out that session and log you in here. Only one active session is allowed per user.
            </p>

            <div className="flex gap-3">
              <Button
                type="button"
                variant="outline"
                className="flex-1"
                onClick={() => setConflict(null)}
                disabled={takingOver}
              >
                Cancel
              </Button>
              <Button
                type="button"
                className="flex-1 bg-amber-500 text-slate-900 hover:bg-amber-600"
                onClick={handleTakeover}
                disabled={takingOver}
              >
                {takingOver ? 'Signing in…' : 'Log out other & continue'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Login;
