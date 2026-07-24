import React, { useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import CandidateProfileView from '../components/dashboard/CandidateProfileView';

const titleCase = (value) =>
  String(value || '')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();

const MlaProfile = () => {
  const { constituency } = useParams();
  const navigate = useNavigate();
  const decoded = decodeURIComponent(constituency || '');
  const { isScoped, isSuperAdmin, assignedConstituency, canAccessConstituency } = useAuth();

  // RBAC guard: scoped users (MLA / MP / Nara Lokesh) can't view other seats —
  // bounce them back to their own constituency on URL manipulation.
  useEffect(() => {
    if (isScoped && !isSuperAdmin && !canAccessConstituency(decoded)) {
      if (assignedConstituency) {
        navigate(`/mla/${encodeURIComponent(titleCase(assignedConstituency))}`, { replace: true });
      } else {
        navigate('/constituency-map', { replace: true });
      }
    }
  }, [decoded, isScoped, isSuperAdmin, assignedConstituency, canAccessConstituency, navigate]);

  return <CandidateProfileView constituencyName={decoded} showBackLink />;
};

export default MlaProfile;
