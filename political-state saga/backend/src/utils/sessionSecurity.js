// Single-active-session enforcement for ALL tenant users.
//
// Login mints a session id: stored on user.active_session.session_id and embedded
// in the JWT as `sid`. Every request compares the two — a mismatch means the
// session was superseded (login elsewhere) or ended (logout) → SESSION_REVOKED.
//
// Applies to every role. Roles here are tenant-defined (models/Role.js), so a
// fixed role allow-list would miss custom roles. The platform Super Admin is
// unaffected: /api/super-admin uses a service key, above tenant resolution.
//
// Kill-switch: ENFORCE_SINGLE_SESSION=false disables it (needs a restart).

const ENFORCE_SINGLE_SESSION = String(process.env.ENFORCE_SINGLE_SESSION || '').toLowerCase() !== 'false';

// Mirrors the 24h access-token lifetime. No refresh flow here, so never extended.
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Pure predicate — no I/O. Is this request's session still the active one?
 * `reason` is for server logs; the client only sees `code` + `message`.
 *
 * @param {string=} sid           token's `sid` claim (absent on pre-feature tokens)
 * @param {object=} activeSession user's stored active_session
 * @returns {{ok: true} | {ok: false, code: string, reason: string, message: string}}
 */
const validateSingleSession = (sid, activeSession) => {
  if (!ENFORCE_SINGLE_SESSION) return { ok: true };

  // Token issued before this feature shipped — forces one re-login.
  if (!sid) {
    return { ok: false, code: 'SESSION_REVOKED', reason: 'legacy_token', message: 'Your session is no longer valid. Please sign in again.' };
  }

  // Logged out, or the account no longer exists.
  if (!activeSession || !activeSession.session_id) {
    return { ok: false, code: 'SESSION_REVOKED', reason: 'no_active_session', message: 'Your session has ended. Please sign in again.' };
  }

  // A different session took over.
  if (activeSession.session_id !== sid) {
    return { ok: false, code: 'SESSION_REVOKED', reason: 'superseded', message: 'You were signed out because your account was used to sign in on another device.' };
  }

  if (activeSession.expires_at && new Date(activeSession.expires_at).getTime() < Date.now()) {
    return { ok: false, code: 'SESSION_REVOKED', reason: 'expired', message: 'Your session has expired. Please sign in again.' };
  }

  return { ok: true };
};

// Still-live session → login prompts before taking over instead of silently kicking.
const isSessionLive = (activeSession) => Boolean(
  activeSession
  && activeSession.session_id
  && (!activeSession.expires_at || new Date(activeSession.expires_at).getTime() > Date.now())
);

// Query-side mirror of isSessionLive(): matches a user with NO live session.
// Lets login claim the slot atomically. Kept next to the predicate it mirrors so
// the two cannot drift. Note `{ field: null }` also matches a missing field, and
// `$lte: Date` never matches a null expires_at — both match isSessionLive().
const noLiveSessionFilter = (now = new Date()) => ({
  $or: [
    { active_session: null },
    { 'active_session.session_id': null },
    { 'active_session.expires_at': { $lte: now } }
  ]
});

/**
 * UA string → "Chrome on Windows", for the takeover dialog. Never throws.
 * Order matters: Edge/Opera contain "Chrome", Chrome contains "Safari".
 */
const parseUserAgent = (uaRaw = '') => {
  const ua = String(uaRaw || '');
  if (!ua.trim()) return 'Unknown device';

  let browser = 'Unknown browser';
  if (/\bEdg(e|A|iOS)?\//i.test(ua)) browser = 'Edge';
  else if (/\b(OPR|Opera)\//i.test(ua)) browser = 'Opera';
  else if (/\bSamsungBrowser\//i.test(ua)) browser = 'Samsung Internet';
  else if (/\b(Chrome|CriOS)\//i.test(ua)) browser = 'Chrome';
  else if (/\b(Firefox|FxiOS)\//i.test(ua)) browser = 'Firefox';
  else if (/\bSafari\//i.test(ua) && /\bVersion\//i.test(ua)) browser = 'Safari';

  let os = 'Unknown OS';
  if (/Windows NT/i.test(ua)) os = 'Windows';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/CrOS/i.test(ua)) os = 'ChromeOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  if (browser === 'Unknown browser' && os === 'Unknown OS') return 'Unknown device';
  return `${browser} on ${os}`;
};

// Client IP, honouring the reverse proxy in front of this app.
const requestIp = (req) => (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip || '';

// active_session record for a fresh login — shape defined next to its validator.
const buildSessionRecord = (req, sessionId, now = new Date()) => ({
  session_id: sessionId,
  device: parseUserAgent(req.headers['user-agent']),
  user_agent: String(req.headers['user-agent'] || '').slice(0, 512),
  ip: requestIp(req),
  login_at: now,
  last_active_at: now,
  expires_at: new Date(now.getTime() + SESSION_TTL_MS),
});

module.exports = {
  ENFORCE_SINGLE_SESSION,
  SESSION_TTL_MS,
  validateSingleSession,
  isSessionLive,
  noLiveSessionFilter,
  parseUserAgent,
  requestIp,
  buildSessionRecord,
};
