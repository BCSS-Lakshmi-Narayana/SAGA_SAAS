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

  const login = async (email, password) => {
    try {
      let response;
      try {
        response = await api.post('/auth/login', { email, password });
      } catch (err) {
        // A stale tenantSlug (pointing to a deleted tenant) makes the backend
        // reject login with 403 "Tenant not found". The response interceptor has
        // already cleared the bad slug, so retry once — this request falls back
        // to the backend's DEFAULT_TENANT_SLUG.
        if (err.response?.status === 403 && err.response?.data?.error === 'Tenant not found') {
          response = await api.post('/auth/login', { email, password });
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
    localStorage.removeItem('token');
    localStorage.removeItem(ALERTS_CACHE_KEY);
    setToken(null);
    setUser(null);

    // Dispatch custom event to notify TenantContext of token change
    window.dispatchEvent(new Event('tokenChanged'));

    toast.info('Logged out');
  };

  return (
    <AuthContext.Provider value={{ user, token, login, register, logout, loading }}>
      {children}
    </AuthContext.Provider>
  );
};

export default AuthContext;
