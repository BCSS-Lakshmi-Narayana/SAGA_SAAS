const axios = require('axios');

function extractUrls(text) {
  const source = String(text || '');
  const matches = source.match(/https?:\/\/[^\s)]+/gi) || [];
  return Array.from(new Set(matches)).slice(0, 2);
}

function extractMetaTag(html, key) {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]+content=["']([^"']+)["']`, 'i');
  return html.match(re)?.[1] || null;
}

async function scrapeOpenGraph(url) {
  try {
    const response = await axios.get(url, {
      timeout: 5000,
      maxRedirects: 5,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      }
    });

    const html = String(response.data || '');
    if (!html) return null;

    const title = extractMetaTag(html, 'og:title') || extractMetaTag(html, 'twitter:title');
    const description = extractMetaTag(html, 'og:description') || extractMetaTag(html, 'twitter:description');
    const image = extractMetaTag(html, 'og:image') || extractMetaTag(html, 'twitter:image');

    if (!title && !image) return null;
    return {
      url,
      title: title || null,
      description: description || null,
      image: image || null
    };
  } catch (_) {
    return null;
  }
}

async function enrichTextWithUrlCards(text) {
  const urls = extractUrls(text);
  if (urls.length === 0) return [];

  const cards = [];
  for (const url of urls) {
    if (/twitter\.com|x\.com|facebook\.com|instagram\.com|youtube\.com/i.test(url)) continue;
    const og = await scrapeOpenGraph(url);
    if (!og) continue;
    cards.push({
      url,
      expanded_url: og.url || url,
      display_url: (() => {
        try {
          return new URL(og.url || url).hostname.replace(/^www\./, '');
        } catch {
          return url;
        }
      })(),
      title: og.title,
      description: og.description,
      image: og.image
    });
  }

  return cards;
}

module.exports = {
  enrichTextWithUrlCards
};
