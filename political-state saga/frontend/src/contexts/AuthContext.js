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

      if (response.data?.requireOtp) {
        return response.data;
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
      const message = error.response?.data?.message || 'Login failed';
      toast.error(message);
      throw error;
    }
  };

  const verifyOtp = async (email, otp) => {
    try {
      const response = await api.post('/auth/verify-otp', { email, otp });
      const { access_token, user: userData } = response.data;

      localStorage.setItem('token', access_token);
      setToken(access_token);
      setUser(userData);

      // Dispatch custom event to notify TenantContext of token change
      window.dispatchEvent(new Event('tokenChanged'));

      toast.success('Logged in successfully');
      return userData;
    } catch (error) {
      const message = error.response?.data?.message || 'OTP verification failed';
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
    setToken(null);
    setUser(null);

    // Dispatch custom event to notify TenantContext of token change
    window.dispatchEvent(new Event('tokenChanged'));

    toast.info('Logged out');
  };

  return (
    <AuthContext.Provider value={{ user, token, login, verifyOtp, register, logout, loading }}>
      {children}
    </AuthContext.Provider>
  );
};

export default AuthContext;
