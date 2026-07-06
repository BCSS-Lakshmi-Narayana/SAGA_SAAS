import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import api from '../lib/api';

const CandidateContext = createContext();

// Persisted selection. Consumers read `selectedCandidate` directly (the Overview
// dashboard and the Constituency Map follow it — location-based, no per-request tag).
// Pages that want a candidate-scoped fetch pass ?candidate_id explicitly to endpoints
// that support it (e.g. /grievances), and refetch on the `candidateChanged` event.
const SELECTED_KEY = 'selectedCandidateId';

export const CandidateProvider = ({ children }) => {
  const [candidates, setCandidates] = useState([]);
  const [selectedId, setSelectedId] = useState(localStorage.getItem(SELECTED_KEY) || '');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    const token = localStorage.getItem('token');
    if (!token) { setCandidates([]); setLoading(false); return; }
    setLoading(true);
    try {
      const res = await api.get('/candidates');
      const list = Array.isArray(res.data) ? res.data : [];
      setCandidates(list);
      // Drop a stale selection if the candidate no longer exists.
      if (selectedId && !list.some((c) => c.id === selectedId)) {
        setSelectedId('');
        localStorage.removeItem(SELECTED_KEY);
      }
    } catch (_) {
      setCandidates([]);
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  useEffect(() => { load(); /* eslint-disable-next-line */ }, []);
  useEffect(() => {
    const onTokenChange = () => load();
    window.addEventListener('tokenChanged', onTokenChange);
    return () => window.removeEventListener('tokenChanged', onTokenChange);
  }, [load]);

  const selectCandidate = useCallback((id) => {
    setSelectedId(id || '');
    if (id) localStorage.setItem(SELECTED_KEY, id);
    else localStorage.removeItem(SELECTED_KEY);
    // Let pages know the filter changed so they can refetch.
    window.dispatchEvent(new Event('candidateChanged'));
  }, []);

  const selectedCandidate = candidates.find((c) => c.id === selectedId) || null;

  const value = {
    candidates,
    loading,
    selectedId,
    selectedCandidate,
    selectCandidate,
    refreshCandidates: load,
  };

  return <CandidateContext.Provider value={value}>{children}</CandidateContext.Provider>;
};

export const useCandidate = () => {
  // Optional context. Most consumers (Layout, Candidates) always render inside the
  // CandidateProvider, but ConstituencyMap can be used in an `embedded` mode outside
  // it. Return an empty object instead of throwing so callers can call this hook
  // unconditionally (satisfying react-hooks/rules-of-hooks) and safely destructure.
  return useContext(CandidateContext) || {};
};
