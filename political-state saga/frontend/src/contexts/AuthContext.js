import { useState, useEffect, createContext, useContext } from 'react';
import api from '../lib/api';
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
      // Only hit /auth/me for a returning session (stored token, no in-memory
      // user yet — e.g. a page refresh). login() below already sets `user`
      // directly from its own response, so skip the redundant round trip.
      if (token && !user) {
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // login() resolves to:
  //   • the user object                            → success (unchanged contract)
  //   • { sessionConflict: true, existingSession }  → already signed in elsewhere;
  //       the caller prompts and re-calls with { force: true } to take over.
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

      localStorage.setItem('token', access_token);
      setToken(access_token);
      setUser(userData);

      // Dispatch custom event to notify TenantContext of token change
      window.dispatchEvent(new Event('tokenChanged'));

      toast.success('Logged in successfully');
      return userData;
    } catch (error) {
      // Single active session: surface the conflict to the caller WITHOUT an
      // error toast, so it can present the takeover dialog instead.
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
    // never gated behind backend latency. Capture the token before clearing it —
    // the server-side revoke needs it to identify the session.
    const currentToken = localStorage.getItem('token');

    localStorage.removeItem('token');
    setToken(null);
    setUser(null);

    // Dispatch custom event to notify TenantContext of token change
    window.dispatchEvent(new Event('tokenChanged'));

    toast.info('Logged out');

    // Best-effort server-side session teardown (clears active_session so the
    // token is immediately dead). Fire-and-forget with an explicit Authorization
    // header — the localStorage token is already gone, so the request
    // interceptor won't add it — and a short timeout so a stalled backend can
    // never delay the already-completed local sign-out.
    if (currentToken) {
      api.post('/auth/logout', null, {
        headers: { Authorization: `Bearer ${currentToken}` },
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
