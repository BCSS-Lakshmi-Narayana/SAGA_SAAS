import axios from 'axios';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

// Super-admin auth header helper — mirrors the convention used across the existing
// super-admin pages (Bearer super_admin_token). Uses the default axios so the global
// 401 interceptor in App.jsx (→ /login) keeps working for the admin side.
export const auth = () => ({ headers: { Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` } });

export const ADMIN_BASE = `${API_URL}/api/influencer-admin`;
export { API_URL, axios };
