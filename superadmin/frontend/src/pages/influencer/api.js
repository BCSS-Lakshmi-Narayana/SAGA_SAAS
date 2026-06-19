import axios from 'axios';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

export const INF_TOKEN_KEY = 'influencer_token';
export const INF_USER_KEY = 'influencer_user';

// Dedicated axios instance for the influencer portal. It carries the influencer token
// (NOT the super-admin one) and handles its own 401 → /influencer/login redirect, so it
// never interferes with the global super-admin axios interceptor in App.jsx.
const inf = axios.create({ baseURL: `${API_URL}/api/influencer-portal` });

inf.interceptors.request.use((config) => {
  const token = localStorage.getItem(INF_TOKEN_KEY);
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

inf.interceptors.response.use(
  (res) => res,
  (err) => {
    if (err?.response?.status === 401) {
      localStorage.removeItem(INF_TOKEN_KEY);
      localStorage.removeItem(INF_USER_KEY);
      if (!window.location.pathname.startsWith('/influencer/login')) {
        window.location.replace('/influencer/login');
      }
    }
    return Promise.reject(err);
  }
);

export const setInfluencerSession = (token, user) => {
  localStorage.setItem(INF_TOKEN_KEY, token);
  localStorage.setItem(INF_USER_KEY, JSON.stringify(user || {}));
};

export const getInfluencerUser = () => {
  try { return JSON.parse(localStorage.getItem(INF_USER_KEY) || '{}'); }
  catch { return {}; }
};

export const clearInfluencerSession = () => {
  localStorage.removeItem(INF_TOKEN_KEY);
  localStorage.removeItem(INF_USER_KEY);
};

export { API_URL };
export default inf;
