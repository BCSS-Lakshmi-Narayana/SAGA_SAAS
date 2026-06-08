import React, { useState, useEffect } from 'react';
import { Copy, Check } from 'lucide-react';

const ColorPicker = ({ color, onColorChange }) => {
  const [hex, setHex] = useState(color);
  const [copied, setCopied] = useState(false);
  const [hsl, setHsl] = useState({ h: 0, s: 100, l: 50 });

  useEffect(() => {
    setHex(color);
    const hslValue = hexToHsl(color);
    setHsl(hslValue);
  }, [color]);

  const hexToHsl = (hex) => {
    let r = parseInt(hex.slice(1, 3), 16) / 255;
    let g = parseInt(hex.slice(3, 5), 16) / 255;
    let b = parseInt(hex.slice(5, 7), 16) / 255;

    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    let h = 0, s = 0;
    const l = (max + min) / 2;

    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      switch (max) {
        case r: h = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
        case g: h = ((b - r) / d + 2) / 6; break;
        case b: h = ((r - g) / d + 4) / 6; break;
        default: break;
      }
    }

    return { h: Math.round(h * 360), s: Math.round(s * 100), l: Math.round(l * 100) };
  };

  const hslToHex = (h, s, l) => {
    s /= 100;
    l /= 100;
    const a = s * Math.min(l, 1 - l);
    const f = n => {
      const k = (n + h / 30) % 12;
      const color = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
      return Math.round(255 * color).toString(16).padStart(2, '0');
    };
    return `#${f(0)}${f(8)}${f(4)}`.toUpperCase();
  };

  const handleHueChange = (e) => {
    const h = parseInt(e.target.value);
    const newHsl = { ...hsl, h };
    setHsl(newHsl);
    const newHex = hslToHex(newHsl.h, newHsl.s, newHsl.l);
    setHex(newHex);
    onColorChange(newHex);
  };

  const handleSaturationLightnessChange = (e) => {
    updateColorFromPosition(e);
  };

  const updateColorFromPosition = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;

    const s = Math.max(0, Math.min(100, Math.round(x * 100)));
    const l = Math.max(0, Math.min(100, Math.round(100 - y * 100)));

    const newHsl = { ...hsl, s, l };
    setHsl(newHsl);
    const newHex = hslToHex(newHsl.h, newHsl.s, newHsl.l);
    setHex(newHex);
    onColorChange(newHex);
  };

  const handleMouseMove = (e) => {
    if (e.buttons === 1) {
      updateColorFromPosition(e);
    }
  };

  const handleHexChange = (e) => {
    let value = e.target.value;
    if (!value.startsWith('#')) value = '#' + value;
    if (/^#[0-9A-F]{6}$/i.test(value)) {
      setHex(value);
      setHsl(hexToHsl(value));
      onColorChange(value);
    }
  };

  const copyToClipboard = () => {
    navigator.clipboard.writeText(hex);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const presetColors = [
    '#0EA5E9', '#0097A7', '#0288D1', '#0277BD', '#0064B0', '#00509E', '#003D82', '#002B5C',
    '#FF6B00', '#FF5500', '#FF3300', '#FF0000', '#FF0055', '#FF00AA', '#DD00FF', '#8800FF',
    '#FFAA00', '#FFDD00', '#AAFF00', '#00FF00', '#00FF55', '#00FFAA', '#00DDFF', '#0066FF',
    '#FF1744', '#FF6E40', '#FFAB91', '#FFCCBC', '#FFE0B2', '#FFF9C4', '#C6FF00', '#76FF03'
  ];

  return (
    <div className="grid grid-cols-2 gap-6">
      {/* Left: Color Gradient Picker */}
      <div>
        <label htmlFor="color-picker-gradient" className="text-xs font-semibold text-gray-700 block mb-2">
          Select Color
        </label>
        <div
          id="color-picker-gradient"
          className="w-full h-56 rounded-lg border-2 border-gray-300 cursor-crosshair shadow-md relative overflow-hidden"
          style={{
            background: `linear-gradient(to right, hsl(${hsl.h}, 0%, 50%), hsl(${hsl.h}, 100%, 50%)), linear-gradient(to top, #ffffff, transparent, #000000)`,
          }}
          onClick={handleSaturationLightnessChange}
          onMouseMove={handleMouseMove}
          onMouseDown={handleSaturationLightnessChange}
          role="slider"
          aria-label="Color saturation and lightness"
          aria-valuetext={`Saturation: ${hsl.s}%, Lightness: ${hsl.l}%`}
          tabIndex={0}
        >
          {/* Selection Crosshair */}
          <div
            className="absolute pointer-events-none"
            style={{
              left: `${hsl.s}%`,
              top: `${100 - hsl.l}%`,
              transform: 'translate(-50%, -50%)',
            }}
          >
            <div className="absolute w-8 h-8 border-3 border-white rounded-full shadow-lg" style={{ left: '-16px', top: '-16px' }} />
            <div className="absolute w-6 h-6 border-3 border-gray-900 rounded-full" style={{ left: '-12px', top: '-12px' }} />
            <div className="absolute w-2 h-2 bg-white rounded-full" style={{ left: '-4px', top: '-4px' }} />
          </div>
        </div>
      </div>

      {/* Right: Controls */}
      <div className="space-y-3 flex flex-col">
        {/* Hue Slider */}
        <div>
          <label htmlFor="hue-slider" className="text-xs font-semibold text-gray-700 block mb-2">
            Hue ({hsl.h}°)
          </label>
          <input
            id="hue-slider"
            type="range"
            min="0"
            max="360"
            value={hsl.h}
            onChange={handleHueChange}
            className="w-full h-3 rounded-lg appearance-none cursor-pointer"
            style={{
              background: `linear-gradient(to right,
                hsl(0, 100%, 50%),
                hsl(60, 100%, 50%),
                hsl(120, 100%, 50%),
                hsl(180, 100%, 50%),
                hsl(240, 100%, 50%),
                hsl(300, 100%, 50%),
                hsl(360, 100%, 50%))`
            }}
            aria-label="Hue selection slider"
          />
        </div>

        {/* Color Preview & HEX Input */}
        <div className="flex gap-3 items-center p-2 bg-gray-50 rounded-lg border border-gray-200">
          <div
            className="w-10 h-10 rounded-lg border-2 border-gray-300 shadow-md flex-shrink-0"
            style={{ backgroundColor: hex }}
            role="img"
            aria-label={`Color preview: ${hex}`}
          />
          <div className="flex-1 min-w-0">
            <label htmlFor="hex-input" className="text-xs font-semibold text-gray-700 block mb-1">
              HEX
            </label>
            <input
              id="hex-input"
              type="text"
              value={hex}
              onChange={handleHexChange}
              className="w-full px-2 py-1 border border-gray-300 rounded font-mono text-sm focus:outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
              placeholder="#000000"
              aria-label="Hex color value"
            />
          </div>
          <button
            onClick={copyToClipboard}
            className="px-2 py-2 bg-gray-200 hover:bg-gray-300 rounded-lg transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500 flex-shrink-0"
            aria-label={copied ? 'Copied!' : 'Copy hex value'}
            title="Copy hex color code"
          >
            {copied ? (
              <Check className="w-4 h-4 text-green-600" />
            ) : (
              <Copy className="w-4 h-4 text-gray-600" />
            )}
          </button>
        </div>

        {/* Color Info */}
        <div className="text-xs text-gray-600 font-mono px-1">
          <span className="font-semibold">HSL:</span> {hsl.h}°, {hsl.s}%, {hsl.l}%
        </div>

        {/* Preset Colors */}
        <div>
          <label className="text-xs font-semibold text-gray-700 block mb-2">Quick Colors</label>
          <div className="grid grid-cols-8 gap-1">
            {presetColors.map((presetColor) => (
              <button
                key={presetColor}
                className="w-6 h-6 rounded border border-gray-300 hover:border-gray-500 hover:shadow transition-all cursor-pointer focus:outline-none focus:ring-2 focus:ring-blue-400 focus:ring-offset-1"
                style={{ backgroundColor: presetColor }}
                onClick={() => {
                  setHex(presetColor);
                  setHsl(hexToHsl(presetColor));
                  onColorChange(presetColor);
                }}
                aria-label={`Select color ${presetColor}`}
                title={presetColor}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

export default ColorPicker;
