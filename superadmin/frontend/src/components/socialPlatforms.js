// The platforms an influencer can attach a handle for. Shared by the super-admin
// influencer form and the creator portal profile so the two never offer different
// spellings of the same network — a mismatch would silently rewrite the platform
// when the record is saved from the other side.
//
// `value` is what gets stored (X keeps its historical "Twitter" value so existing
// handles keep matching); `label` is what the dropdown shows.
export const SOCIAL_PLATFORMS = [
  { value: 'Instagram', label: 'Instagram' },
  { value: 'YouTube', label: 'YouTube' },
  { value: 'Twitter', label: 'X (Twitter)' },
  { value: 'Facebook', label: 'Facebook' },
];

// Case-insensitive match against the canonical value, so a handle stored as
// "instagram" selects Instagram instead of falling through as unknown.
export const canonicalPlatform = (value) => {
  const v = String(value || '').trim().toLowerCase();
  if (!v) return '';
  const hit = SOCIAL_PLATFORMS.find(
    (p) => p.value.toLowerCase() === v || p.label.toLowerCase() === v
  );
  if (hit) return hit.value;
  if (v === 'x') return 'Twitter';
  return String(value).trim();
};

/**
 * Options to render for one handle: the standard list, plus the handle's own
 * value when it is something else (a platform added by hand before this list
 * existed). Without that extra entry the select would show no match and quietly
 * overwrite it on the next save.
 */
export const platformOptionsFor = (value) => {
  const canonical = canonicalPlatform(value);
  const known = SOCIAL_PLATFORMS.some((p) => p.value === canonical);
  return canonical && !known
    ? [...SOCIAL_PLATFORMS, { value: canonical, label: `${canonical} (custom)` }]
    : SOCIAL_PLATFORMS;
};
