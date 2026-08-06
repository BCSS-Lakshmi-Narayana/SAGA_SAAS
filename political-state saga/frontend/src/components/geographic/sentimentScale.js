/**
 * Shared 5-bucket sentiment_index (-100..100) → color scale, used by both
 * the State Overview heatmap and the Historical Playback heatmap so the
 * same district always reads the same color regardless of which tab it's
 * viewed from.
 */
export const MOOD_LEGEND = [
  { color: '#16a34a', label: 'Very Positive (60 to 100)' },
  { color: '#84cc16', label: 'Positive (20 to 59)' },
  { color: '#eab308', label: 'Neutral (-19 to 19)' },
  { color: '#f97316', label: 'Negative (-59 to -20)' },
  { color: '#dc2626', label: 'Very Negative (-100 to -60)' },
  { color: '#e2e8f0', label: 'No Data' },
];

export const bucketColorForIndex = (entry) => {
  // A district the tenant monitors but with no mentions this window still has
  // sentiment_index 0, which would otherwise paint it "Neutral" yellow and read
  // as a measured result rather than an absence of data.
  if (!entry || !entry.total_mentions) return '#e2e8f0';
  const idx = entry.sentiment_index;
  if (idx >= 60) return '#16a34a';
  if (idx >= 20) return '#84cc16';
  if (idx >= -19) return '#eab308';
  if (idx >= -59) return '#f97316';
  return '#dc2626';
};

export const DISTRICT_GEOJSON_SOURCES = ['/andhra_pradesh_districts.geojson', '/andhra_pradesh.geojson'];

/**
 * Resolves the tenant-aware map API path for GeoChoropleth's `apiPath` prop —
 * `/map-reference/states/:slug/geojson` works for ANY Indian state (it's the
 * same bundled-map source ConstituencyMap.js/APMap.jsx already use), unlike
 * DISTRICT_GEOJSON_SOURCES above which is Andhra Pradesh-only and only kept
 * as the fallback for tenants with no configured state_slug.
 */
export const mapApiPathForTenant = (tenant) => {
  const slug = tenant?.location_config?.state_slug || tenant?.state_config?.state_slug;
  return slug ? `/map-reference/states/${slug}/geojson` : null;
};
