import { useState, useEffect, createContext, useContext } from 'react';
import api, { ALERTS_CACHE_KEY } from '../lib/api';
import { toast } from 'sonner';

const AuthContext = createContext(null);

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return context;
};

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(localStorage.getItem('token'));
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const initAuth = async () => {
      if (token) {
        try {
          const response = await api.get('/auth/me');
          setUser(response.data);
        } catch (error) {
          console.error('Failed to fetch user:', error);
          logout();
        }
      }
      setLoading(false);
    };

    initAuth();
  }, [token]);

  // login() resolves to:
  //   • the user object                         → success (unchanged contract)
  //   • { sessionConflict: true, existingSession } → District Officer already has
  //       a live session elsewhere; the caller shows a "sign out other session?"
  //       prompt and re-calls with { force: true } to take over.
  // and throws on any other failure (bad credentials, inactive, etc.).
  const login = async (email, password, { force = false } = {}) => {
    const body = force ? { email, password, force: true } : { email, password };
    try {
      let response;
      try {
        response = await api.post('/auth/login', body);
      } catch (err) {
        // A stale tenantSlug (pointing to a deleted tenant) makes the backend
        // reject login with 403 "Tenant not found". The response interceptor has
        // already cleared the bad slug, so retry once — this request falls back
        // to the backend's DEFAULT_TENANT_SLUG.
        if (err.response?.status === 403 && err.response?.data?.error === 'Tenant not found') {
          response = await api.post('/auth/login', body);
        } else {
          throw err;
        }
      }
      const { access_token, user: userData } = response.data;

      // This browser may have a previous session's cached alerts (Alerts.js's
      // localStorage cache has no user/tenant/district scoping of its own) —
      // clear it so the new session never renders another user's stale data
      // before its first API call lands.
      localStorage.removeItem(ALERTS_CACHE_KEY);

      localStorage.setItem('token', access_token);
      setToken(access_token);
      setUser(userData);

      // Dispatch custom event to notify TenantContext of token change
      window.dispatchEvent(new Event('tokenChanged'));

      toast.success('Logged in successfully');
      return userData;
    } catch (error) {
      // Single active session: surface the conflict to the caller WITHOUT a
      // scary error toast, so it can present the takeover dialog instead.
      if (error.response?.status === 409 && error.response?.data?.code === 'SESSION_CONFLICT') {
        return { sessionConflict: true, existingSession: error.response.data.existing_session || null };
      }
      const message = error.response?.data?.message || 'Login failed';
      toast.error(message);
      throw error;
    }
  };

  const register = async (email, password, full_name, role = 'level-1') => {
    try {
      await api.post('/auth/register', { email, password, full_name, role });
      return login(email, password);
    } catch (error) {
      const message = error.response?.data?.message || 'Registration failed';
      toast.error(message);
      throw error;
    }
  };

  const logout = () => {
    // Local teardown runs FIRST and synchronously, so signing out is instant and
    // never gated behind backend latency (callers navigate away immediately and
    // don't await this). Capture the token before clearing it — the server-side
    // revoke needs it to identify the session.
    const token = localStorage.getItem('token');

    localStorage.removeItem('token');
    localStorage.removeItem(ALERTS_CACHE_KEY);
    setToken(null);
    setUser(null);

    // Dispatch custom event to notify TenantContext of token change
    window.dispatchEvent(new Event('tokenChanged'));

    toast.info('Logged out');

    // Best-effort server-side session teardown (clears active_session + refresh
    // token so the token is immediately dead). Fire-and-forget with an explicit
    // Authorization header (localStorage token is already gone, so the request
    // interceptor won't add it) and a short timeout so a stalled backend can
    // never delay the already-completed local sign-out.
    if (token) {
      api.post('/auth/logout', null, {
        headers: { Authorization: `Bearer ${token}` },
        timeout: 3000,
      }).catch(() => { /* ignore — local logout already done */ });
    }
  };

  return (
    <AuthContext.Provider value={{ user, token, login, register, logout, loading }}>
      {children}
    </AuthContext.Provider>
  );
};

export default AuthContext;
