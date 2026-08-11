import React, { useState, useEffect, useRef, useMemo } from 'react';
import axios from 'axios';
import { Palette, Upload, Save, Loader2, AlertTriangle, Image as ImageIcon, UserSquare2 } from 'lucide-react';
import ColorPicker from './ColorPicker';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

const QUICK_COLORS = [
  '#033A66', '#0052CC', '#1E40AF', '#7C0000', '#B91C1C', '#9333EA',
  '#0F766E', '#047857', '#B45309', '#1F2937', '#0EA5E9', '#DB2777'
];

const readAsDataURL = (file) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = reject;
  r.readAsDataURL(file);
});

/**
 * Preview src for a stored branding image.
 *
 * Uploads return a RELATIVE url ("/uploads/branding/x.png") because that is what
 * the tenant app needs — it is served from the same origin as its own backend.
 * This dashboard is a different origin, so that url would resolve against the
 * dashboard and 404. Fetch it through the Super Admin proxy instead and hand
 * back an object url, since an <img> cannot send the auth header itself.
 */
const useBrandingAsset = (url, apiBase, authHeaders) => {
  const [src, setSrc] = useState('');

  useEffect(() => {
    if (!url) { setSrc(''); return undefined; }
    // Absolute or inline images are already displayable as-is.
    if (/^(https?:|data:|blob:)/i.test(url)) { setSrc(url); return undefined; }

    let cancelled = false;
    let objectUrl = '';

    axios
      .get(`${apiBase}/branding-asset`, { params: { path: url }, headers: authHeaders, responseType: 'blob' })
      .then((res) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(res.data);
        setSrc(objectUrl);
      })
      .catch(() => { if (!cancelled) setSrc(''); });

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url, apiBase]);

  return src;
};

const BrandingManager = ({ tenant, type, apiBase, onSaved, showToast }) => {
  const authHeaders = useMemo(
    () => ({ Authorization: `Bearer ${localStorage.getItem('super_admin_token')}` }),
    []
  );
  const b = tenant?.branding || {};

  const [logoUrl, setLogoUrl] = useState(b.logo_url || '');
  const [photoUrl, setPhotoUrl] = useState(b.politician_photo_url || '');
  const [primary, setPrimary] = useState(b.primary_color || '#033A66');
  const [uploading, setUploading] = useState(null); // 'logo' | 'photo'
  const [saving, setSaving] = useState(false);

  const logoInput = useRef(null);
  const photoInput = useRef(null);

  const logoPreview = useBrandingAsset(logoUrl, apiBase, authHeaders);
  const photoPreview = useBrandingAsset(photoUrl, apiBase, authHeaders);

  useEffect(() => {
    setLogoUrl(b.logo_url || '');
    setPhotoUrl(b.politician_photo_url || '');
    setPrimary(b.primary_color || '#033A66');
  }, [tenant?.id, b.logo_url, b.politician_photo_url, b.primary_color]);

  const handleUpload = async (file, kind) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) { showToast && showToast('Please select an image file', 'error'); return; }
    if (file.size > 5 * 1024 * 1024) { showToast && showToast('Image too large (max 5MB)', 'error'); return; }
    setUploading(kind);
    try {
      const dataUrl = await readAsDataURL(file);
      const res = await axios.post(`${apiBase}/branding-upload`, { image: dataUrl, kind }, { headers: authHeaders });
      const url = res.data?.url;
      if (kind === 'logo') setLogoUrl(url); else setPhotoUrl(url);
      showToast && showToast('Image uploaded — remember to Save');
    } catch (err) {
      showToast && showToast(err.response?.data?.message || 'Upload failed', 'error');
    } finally {
      setUploading(null);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      await axios.put(`${apiBase}/branding`, {
        logo_url: logoUrl,
        politician_photo_url: photoUrl,
        primary_color: primary
      }, { headers: authHeaders });
      showToast && showToast('Branding saved');
      onSaved && onSaved();
    } catch (err) {
      showToast && showToast(err.response?.data?.message || 'Failed to save branding', 'error');
    } finally {
      setSaving(false);
    }
  };

  const hexValid = /^#([0-9a-fA-F]{6})$/.test(primary);

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-2.5">
          <div className="h-10 w-10 rounded-xl bg-[#033A66]/10 flex items-center justify-center">
            <Palette className="h-5 w-5 text-[#033A66]" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-gray-800">Branding</h3>
            <p className="text-xs text-gray-500">Configure the tenant's navbar logo, map-page photo and the navbar / sidebar colour.</p>
          </div>
        </div>
        <button onClick={save} disabled={saving || !hexValid}
          className="flex items-center gap-1.5 px-5 py-2 rounded-xl text-sm font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition disabled:opacity-60">
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} {saving ? 'Saving…' : 'Save All Changes'}
        </button>
      </div>

      {/* Images */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Navbar logo */}
        <div className="rounded-xl border border-gray-200 bg-white p-5">
          <div className="flex items-center gap-2 mb-3">
            <ImageIcon className="h-4 w-4 text-[#033A66]" />
            <h4 className="text-sm font-bold text-gray-800">Navbar Logo</h4>
          </div>
          <div className="flex items-center gap-4">
            <div className="h-20 w-20 rounded-full ring-2 ring-gray-200 overflow-hidden bg-gray-50 flex items-center justify-center flex-shrink-0">
              {logoPreview ? <img src={logoPreview} alt="Logo" referrerPolicy="no-referrer" className="h-full w-full object-cover" /> : <ImageIcon className="h-7 w-7 text-gray-300" />}
            </div>
            <div className="min-w-0">
              <input ref={logoInput} type="file" accept="image/*" className="hidden" onChange={(e) => handleUpload(e.target.files?.[0], 'logo')} />
              <button onClick={() => logoInput.current?.click()} disabled={uploading === 'logo'}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold text-[#033A66] border border-gray-200 hover:bg-gray-50 transition disabled:opacity-60">
                {uploading === 'logo' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />} Upload Logo
              </button>
              <p className="text-[11px] text-gray-400 mt-1.5">Shown as the round logo in the app navbar. Square image recommended.</p>
            </div>
          </div>
        </div>

        {/* Map page photo */}
        <div className="rounded-xl border border-gray-200 bg-white p-5">
          <div className="flex items-center gap-2 mb-3">
            <UserSquare2 className="h-4 w-4 text-[#033A66]" />
            <h4 className="text-sm font-bold text-gray-800">Map Page Photo</h4>
          </div>
          <div className="flex items-center gap-4">
            <div className="h-20 w-16 rounded-lg ring-2 ring-gray-200 overflow-hidden bg-gray-50 flex items-center justify-center flex-shrink-0">
              {photoPreview ? <img src={photoPreview} alt="Photo" referrerPolicy="no-referrer" className="h-full w-full object-cover" /> : <UserSquare2 className="h-7 w-7 text-gray-300" />}
            </div>
            <div className="min-w-0">
              <input ref={photoInput} type="file" accept="image/*" className="hidden" onChange={(e) => handleUpload(e.target.files?.[0], 'photo')} />
              <button onClick={() => photoInput.current?.click()} disabled={uploading === 'photo'}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold text-[#033A66] border border-gray-200 hover:bg-gray-50 transition disabled:opacity-60">
                {uploading === 'photo' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />} Upload Photo
              </button>
              <p className="text-[11px] text-gray-400 mt-1.5">Portrait shown in the Constituency / Map page photo area.</p>
            </div>
          </div>
        </div>
      </div>

      {/* Colour palette */}
      <div className="rounded-xl border border-gray-200 bg-white p-5">
        <div className="flex items-center gap-2 mb-4">
          <Palette className="h-4 w-4 text-[#033A66]" />
          <h4 className="text-sm font-bold text-gray-800">Navbar &amp; Sidebar Colour</h4>
        </div>
        <div className="flex items-start gap-6 flex-wrap">
          {/* Full spectrum picker */}
          <ColorPicker value={hexValid ? primary : '#033A66'} onChange={(hex) => setPrimary(hex)} />

          <div className="space-y-3">
            <div className="h-16 w-28 rounded-xl shadow-inner border border-gray-200" style={{ backgroundColor: hexValid ? primary : '#e5e7eb' }} />
            <div className="flex items-center gap-2">
              <input value={primary} onChange={(e) => setPrimary(e.target.value)} placeholder="#033A66"
                className={`w-32 px-3 py-2 text-sm border rounded-lg outline-none focus:border-[#2E6893] uppercase ${hexValid ? 'border-gray-200' : 'border-red-300'}`} />
              {!hexValid && <span className="text-[11px] text-red-500 flex items-center gap-1"><AlertTriangle className="h-3 w-3" /> #RRGGBB</span>}
            </div>
            <div>
              <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-1.5">Presets</p>
              <div className="flex items-center gap-1.5 flex-wrap max-w-[200px]">
                {QUICK_COLORS.map((c) => (
                  <button key={c} onClick={() => setPrimary(c)} title={c}
                    className={`h-7 w-7 rounded-lg border-2 transition ${primary.toLowerCase() === c.toLowerCase() ? 'border-gray-800 scale-110' : 'border-white ring-1 ring-gray-200'}`}
                    style={{ backgroundColor: c }} />
                ))}
              </div>
            </div>
          </div>
        </div>
        <p className="text-[11px] text-gray-400 mt-3">This colour is applied to the application navbar and the sidebar.</p>
      </div>

      <div className="flex justify-end">
        <button onClick={save} disabled={saving || !hexValid}
          className="flex items-center gap-1.5 px-6 py-2.5 rounded-xl text-sm font-bold text-white bg-[#033A66] hover:bg-[#022a4b] transition disabled:opacity-60">
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} {saving ? 'Saving…' : 'Save All Changes'}
        </button>
      </div>
    </div>
  );
};

export default BrandingManager;
