/**
 * Login-page theming from a single brand colour.
 *
 * Super Admin configures exactly one colour per tenant (branding.primary_color).
 * Everything the login page paints — background wash, panel gradients, glows,
 * button, text tints — is derived from it here, so a tenant that picks blue gets
 * a coherent blue page rather than blue accents on an orange design.
 *
 * The derivation works in HSL: hue is nudged and lightness/saturation stepped,
 * which keeps relationships between shades intact for any input hue.
 */

// Schema default (models/Tenant.js) — used when a tenant has no colour set.
const FALLBACK_PRIMARY = '#FF6B00';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// Wraps rather than clamps: hue is a circle.
const rotate = (hue, degrees) => (((hue + degrees) % 360) + 360) % 360;

/** '#F5B71B' | 'F5B71B' | '#FB1' → { h, s, l }. Null when unparseable. */
export const hexToHsl = (hex) => {
  let value = String(hex || '').trim().replace(/^#/, '');
  if (value.length === 3) value = value.split('').map((c) => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(value)) return null;

  const r = parseInt(value.slice(0, 2), 16) / 255;
  const g = parseInt(value.slice(2, 4), 16) / 255;
  const b = parseInt(value.slice(4, 6), 16) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const l = (max + min) / 2;

  if (delta === 0) return { h: 0, s: 0, l: l * 100 };

  const s = delta / (1 - Math.abs(2 * l - 1));
  let h;
  if (max === r) h = 60 * (((g - b) / delta) % 6);
  else if (max === g) h = 60 * ((b - r) / delta + 2);
  else h = 60 * ((r - g) / delta + 4);

  return { h: rotate(h, 0), s: clamp(s * 100, 0, 100), l: clamp(l * 100, 0, 100) };
};

const css = (h, s, l, a) => (a == null
  ? `hsl(${h.toFixed(1)}, ${s.toFixed(1)}%, ${l.toFixed(1)}%)`
  : `hsla(${h.toFixed(1)}, ${s.toFixed(1)}%, ${l.toFixed(1)}%, ${a})`);

/**
 * Build every colour the login page needs from one brand hex.
 * Returned as CSS custom properties so the markup and the keyframes in
 * index.css read the same values.
 */
export const buildLoginTheme = (primaryColor) => {
  const base = hexToHsl(primaryColor) || hexToHsl(FALLBACK_PRIMARY);
  const { h } = base;

  // A very dark or very washed-out brand colour would produce an unreadable
  // page, so the working saturation/lightness are held to a sane band. The hue
  // — the part that actually reads as "their colour" — is used as given.
  const s = clamp(base.s, 45, 92);
  const l = clamp(base.l, 34, 58);

  // Background wash: brighter and hue-warmed at the start, deepening across.
  const bgGradient = `linear-gradient(120deg, ${css(rotate(h, 10), clamp(s + 4, 0, 95), clamp(l + 12, 0, 72))} 0%, ${css(h, s, l)} 30%, ${css(rotate(h, -7), clamp(s + 4, 0, 96), clamp(l - 11, 12, 100))} 62%, ${css(rotate(h, -12), clamp(s + 6, 0, 97), clamp(l - 19, 8, 100))} 100%)`;

  // Left brand panel: consistently darker than the wash so the card reads as
  // sitting on top of it.
  const leftGradient = `linear-gradient(165deg, ${css(rotate(h, -3), clamp(s + 3, 0, 96), clamp(l - 8, 12, 100))} 0%, ${css(rotate(h, -8), clamp(s + 5, 0, 97), clamp(l - 17, 9, 100))} 55%, ${css(rotate(h, -12), clamp(s + 6, 0, 97), clamp(l - 24, 6, 100))} 100%)`;

  // Button: same family, stepped light → dark across the sweep.
  const buttonGradient = `linear-gradient(95deg, ${css(rotate(h, 8), clamp(s + 2, 0, 94), clamp(l + 9, 0, 68))} 0%, ${css(h, s, clamp(l + 1, 0, 62))} 52%, ${css(rotate(h, -7), clamp(s + 4, 0, 96), clamp(l - 8, 14, 100))} 100%)`;

  return {
    // Background layers
    '--ap-bg-grad': bgGradient,
    '--ap-bg-solid': css(rotate(h, -8), s, clamp(l - 14, 10, 100)),
    '--ap-glow-warm': css(rotate(h, 14), 95, 72),
    '--ap-glow-deep': css(rotate(h, -16), clamp(s + 8, 0, 98), clamp(l - 28, 5, 100)),
    '--ap-ember': css(rotate(h, 18), 92, 82),

    // Card + left panel
    '--ap-card-ring': css(rotate(h, 16), 92, 70, 0.5),
    '--ap-left-grad': leftGradient,
    '--ap-left-glow': css(rotate(h, 8), 92, 55),

    // Portrait halo — consumed by the apPortraitGlow keyframes
    '--ap-ring': css(rotate(h, 16), 95, 70, 0.95),
    '--ap-ring-strong': css(rotate(h, 20), 96, 80, 1),
    '--ap-ring-glow': css(rotate(h, 12), 95, 57, 0.4),
    '--ap-ring-glow-strong': css(rotate(h, 14), 96, 62, 0.68),

    // Left-panel type
    '--ap-title': css(rotate(h, 22), 86, 93),
    '--ap-text': css(rotate(h, 20), 82, 90),
    '--ap-muted': css(rotate(h, 14), 80, 72),
    '--ap-accent': css(rotate(h, 16), 95, 62),
    '--ap-accent-soft': css(rotate(h, 20), 92, 70),
    '--ap-divider': css(rotate(h, 16), 88, 66),

    // Right panel
    '--ap-panel': css(rotate(h, 20), 55, 98),
    '--ap-panel-line': css(rotate(h, 14), 38, 90),
    '--ap-heading': css(h, 62, 15),
    '--ap-subtle': css(h, 46, 40),
    '--ap-label': css(h, 58, 20),
    '--ap-footer': css(h, 26, 58),

    // Inputs
    '--ap-input-bg': css(rotate(h, 6), 34, 95),
    '--ap-input-text': css(h, 60, 13),
    '--ap-input-placeholder': css(h, 18, 62),
    '--ap-input-focus': css(rotate(h, 6), 90, 52),
    '--ap-input-focus-ring': css(rotate(h, 6), 90, 52, 0.18),
    '--ap-icon': css(h, 88, 46),

    // Button
    '--ap-btn-grad': buttonGradient,
    '--ap-btn-shadow': css(rotate(h, -6), 92, 43, 0.85),
    '--ap-btn-shadow-hover': css(rotate(h, -6), 92, 43, 0.95),
  };
};

/**
 * The headline shown on the login page.
 *
 * Super Admin's onboarding field is a free-text "Application Name", so it may
 * already read like a product ("Acme Watch") or be just the party ("YSRCP").
 * Only append the suffix when the name doesn't already carry one, so we never
 * render "Acme Watch Political Watch".
 */
export const buildAppTitle = (appName, fallback = 'Political Watch') => {
  const name = String(appName || '').trim();
  if (!name) return fallback;
  return /\bwatch\b/i.test(name) ? name : `${name} Political Watch`;
};

/**
 * The tenant's Application Name for places outside React state (PDF headers,
 * print windows). TenantContext caches the loaded config, so this is the same
 * name the tab and navbar show.
 */
export const currentAppName = () => {
  try {
    const t = JSON.parse(localStorage.getItem('cachedTenantBranding') || 'null');
    return String((t && t.branding && t.branding.app_name) || (t && t.name) || 'Political Watch').trim();
  } catch (_) {
    return 'Political Watch';
  }
};

export default buildLoginTheme;
