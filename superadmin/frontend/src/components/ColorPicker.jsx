import React, { useEffect, useRef, useState, useCallback } from 'react';

// Self-contained full-spectrum colour picker: a saturation/brightness (SV) box +
// a hue slider, synced to a hex value. No external dependency.

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

const hexToRgb = (hex) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
};
const rgbToHex = (r, g, b) => {
  const h = (x) => clamp(Math.round(x), 0, 255).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`.toUpperCase();
};
const rgbToHsv = (r, g, b) => {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60; if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
};
const hsvToRgb = (h, s, v) => {
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; } else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; } else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; } else { r = c; b = x; }
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
};
const hsvToHex = (h, s, v) => { const { r, g, b } = hsvToRgb(h, s, v); return rgbToHex(r, g, b); };

const ColorPicker = ({ value, onChange }) => {
  const [hsv, setHsv] = useState({ h: 210, s: 0.8, v: 0.5 });
  const svRef = useRef(null);
  const draggingSV = useRef(false);
  const draggingHue = useRef(false);

  // Sync internal HSV when the external value changes to a different colour
  // (e.g. a swatch click or a typed hex), without clobbering live dragging.
  useEffect(() => {
    if (draggingSV.current || draggingHue.current) return;
    const rgb = hexToRgb(value);
    if (!rgb) return;
    const next = rgbToHsv(rgb.r, rgb.g, rgb.b);
    if (hsvToHex(next.h, next.s, next.v) !== hsvToHex(hsv.h, hsv.s, hsv.v)) {
      setHsv(next);
    }
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps

  const emit = useCallback((next) => {
    setHsv(next);
    onChange && onChange(hsvToHex(next.h, next.s, next.v));
  }, [onChange]);

  const updateSVFromEvent = useCallback((clientX, clientY) => {
    const el = svRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const s = clamp((clientX - rect.left) / rect.width, 0, 1);
    const v = 1 - clamp((clientY - rect.top) / rect.height, 0, 1);
    emit({ ...hsvRef.current, s, v });
  }, [emit]);

  // Keep a ref of the latest hsv for use inside window listeners.
  const hsvRef = useRef(hsv);
  useEffect(() => { hsvRef.current = hsv; }, [hsv]);

  useEffect(() => {
    const onMove = (e) => {
      const cx = e.touches ? e.touches[0].clientX : e.clientX;
      const cy = e.touches ? e.touches[0].clientY : e.clientY;
      if (draggingSV.current) { e.preventDefault(); updateSVFromEvent(cx, cy); }
    };
    const onUp = () => { draggingSV.current = false; draggingHue.current = false; };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('touchend', onUp);
    };
  }, [updateSVFromEvent]);

  const hueColor = hsvToHex(hsv.h, 1, 1);

  return (
    <div className="w-full max-w-[260px] space-y-2 select-none">
      {/* Saturation / Brightness box */}
      <div
        ref={svRef}
        onMouseDown={(e) => { draggingSV.current = true; updateSVFromEvent(e.clientX, e.clientY); }}
        onTouchStart={(e) => { draggingSV.current = true; const t = e.touches[0]; updateSVFromEvent(t.clientX, t.clientY); }}
        className="relative h-36 w-full rounded-lg cursor-crosshair"
        style={{
          backgroundColor: hueColor,
          backgroundImage: 'linear-gradient(to top, #000, rgba(0,0,0,0)), linear-gradient(to right, #fff, rgba(255,255,255,0))'
        }}
      >
        <span
          className="absolute h-3.5 w-3.5 rounded-full border-2 border-white shadow -translate-x-1/2 -translate-y-1/2 pointer-events-none"
          style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, boxShadow: '0 0 0 1px rgba(0,0,0,0.3)' }}
        />
      </div>

      {/* Hue slider */}
      <input
        type="range" min="0" max="360" value={Math.round(hsv.h)}
        onMouseDown={() => { draggingHue.current = true; }}
        onChange={(e) => emit({ ...hsv, h: Number(e.target.value) })}
        className="w-full h-3 rounded-full cursor-pointer"
        style={{ background: 'linear-gradient(to right, #f00 0%, #ff0 17%, #0f0 33%, #0ff 50%, #00f 67%, #f0f 83%, #f00 100%)' }}
      />
    </div>
  );
};

export default ColorPicker;
