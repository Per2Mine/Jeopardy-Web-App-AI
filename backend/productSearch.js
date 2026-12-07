/**
 * Product suggestions for the "Was letzte Preis?" quiz editor.
 *
 * Providers:
 *  - eBay Browse API (official, needs free developer keys: EBAY_CLIENT_ID / EBAY_CLIENT_SECRET)
 *  - Demo catalogue (ONLY outside production and only when no eBay keys are configured)
 *
 * Amazon is intentionally not scraped: it violates their ToS, is actively blocked and breaks constantly.
 * (Their official Product Advertising API needs an approved Associates account - can be added as a provider.)
 */

// Keep in sync with PRODUCT_CATEGORIES in src/app/core/services/quiz.service.ts
const PRODUCT_CATEGORIES = [
  'Elektronik',
  'Handy & Tablet',
  'Computer & Konsolen',
  'Haushalt & Garten',
  'Möbel & Wohnen',
  'Mode & Accessoires',
  'Sport & Freizeit',
  'Auto & Fahrrad',
  'Spielzeug & Games',
  'Bücher, Filme & Musik',
  'Sammeln & Antiquitäten',
  'Baby & Kind',
  'Sonstiges'
];

const PRODUCT_CONDITIONS = ['Neu', 'Neuwertig', 'Sehr gut', 'Gut', 'Gebraucht', 'Defekt', 'Eigenbau'];

const CATEGORY_RULES = [
  ['Handy & Tablet', ['handy', 'smartphone', 'tablet', 'mobiltelefon', 'ipad', 'iphone']],
  ['Spielzeug & Games', ['spielzeug', 'lego', 'videospiel', 'brettspiel', 'modellbau', 'puppen', 'playmobil', 'spiele']],
  ['Computer & Konsolen', ['computer', 'laptop', 'notebook', 'konsole', 'drucker', 'monitor', 'netzwerk', 'tastatur', 'festplatte', 'prozessor', 'grafikkarte']],
  ['Auto & Fahrrad', ['auto', 'kfz', 'fahrrad', 'motorrad', 'fahrzeug', 'reifen', 'e-bike', 'roller']],
  ['Baby & Kind', ['baby', 'kinder', 'kinderwagen']],
  ['Bücher, Filme & Musik', ['bücher', 'buch', 'film', 'dvd', 'blu-ray', 'musik', 'schallplatte', 'comic', 'cd']],
  ['Sammeln & Antiquitäten', ['sammeln', 'antik', 'münze', 'briefmarke', 'kunst', 'sammelkarte', 'trading']],
  ['Mode & Accessoires', ['kleidung', 'schuh', 'mode', 'uhr', 'schmuck', 'tasche', 'sonnenbrille', 'handtasche']],
  ['Sport & Freizeit', ['sport', 'fitness', 'camping', 'outdoor', 'angeln', 'golf', 'ski', 'wandern']],
  ['Möbel & Wohnen', ['möbel', 'wohnen', 'dekoration', 'lampe', 'sofa', 'bett', 'regal', 'teppich']],
  ['Haushalt & Garten', ['haushalt', 'garten', 'küche', 'heimwerk', 'werkzeug', 'grill', 'staubsauger', 'kaffee']],
  ['Elektronik', ['elektronik', 'audio', 'tv', 'video', 'kamera', 'foto', 'hifi', 'lautsprecher', 'kopfhörer', 'smart home', 'drohne']]
];

function mapCategory(...names) {
  const hay = names.filter(Boolean).join(' ').toLowerCase();
  for (const [category, keywords] of CATEGORY_RULES) {
    if (keywords.some(k => hay.includes(k))) return category;
  }
  return 'Sonstiges';
}

function mapCondition(raw) {
  const c = String(raw || '').toLowerCase();
  if (!c) return 'Gebraucht';
  if (c.includes('defekt') || c.includes('ersatzteil')) return 'Defekt';
  if (c.includes('neuwertig') || c.includes('wie neu') || c.includes('open box') || c.includes('b-ware')) return 'Neuwertig';
  if (c.includes('neu')) return 'Neu';
  if (c.includes('sehr gut')) return 'Sehr gut';
  if (c.includes('gut') && !c.includes('nicht')) return 'Gut';
  return 'Gebraucht';
}

// ---------- eBay Browse API ----------
const EBAY_ENV = process.env.EBAY_ENV === 'sandbox' ? 'sandbox' : 'production';
const EBAY_HOST = EBAY_ENV === 'sandbox' ? 'https://api.sandbox.ebay.com' : 'https://api.ebay.com';
const EBAY_MARKETPLACE = process.env.EBAY_MARKETPLACE || 'EBAY_DE';
const EBAY_ENABLED = Boolean(process.env.EBAY_CLIENT_ID && process.env.EBAY_CLIENT_SECRET);

let ebayToken = null; // { value, expiresAt }

async function getEbayToken() {
  if (ebayToken && ebayToken.expiresAt > Date.now() + 30000) return ebayToken.value;
  const basic = Buffer.from(`${process.env.EBAY_CLIENT_ID}:${process.env.EBAY_CLIENT_SECRET}`).toString('base64');
  const res = await fetch(`${EBAY_HOST}/identity/v1/oauth2/token`, {
    method: 'POST',
    headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials&scope=' + encodeURIComponent('https://api.ebay.com/oauth/api_scope'),
    signal: AbortSignal.timeout(8000)
  });
  if (!res.ok) throw new Error(`eBay OAuth failed (${res.status})`);
  const data = await res.json();
  ebayToken = { value: data.access_token, expiresAt: Date.now() + (Number(data.expires_in) || 7200) * 1000 };
  return ebayToken.value;
}

async function searchEbay(query, limit) {
  const token = await getEbayToken();
  const url = `${EBAY_HOST}/buy/browse/v1/item_summary/search?q=${encodeURIComponent(query)}&limit=${limit}&filter=${encodeURIComponent('buyingOptions:{FIXED_PRICE}')}`;
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      'X-EBAY-C-MARKETPLACE-ID': EBAY_MARKETPLACE,
      'Accept-Language': 'de-DE'
    },
    signal: AbortSignal.timeout(8000)
  });
  if (!res.ok) throw new Error(`eBay search failed (${res.status})`);
  const data = await res.json();
  return (Array.isArray(data.itemSummaries) ? data.itemSummaries : []).map(it => {
    const price = Number.parseFloat(it.price && it.price.value);
    const categoryNames = Array.isArray(it.categories) ? it.categories.map(c => c.categoryName) : [];
    const loc = it.itemLocation || {};
    return {
      title: String(it.title || '').slice(0, 160),
      price: Number.isFinite(price) && it.price.currency === 'EUR' ? Math.round(price * 100) / 100 : null,
      currency: it.price ? it.price.currency : null,
      imageUrl: (it.image && it.image.imageUrl) || (it.thumbnailImages && it.thumbnailImages[0] && it.thumbnailImages[0].imageUrl) || null,
      condition: mapCondition(it.condition),
      category: mapCategory(...categoryNames, it.title),
      location: loc.city || (loc.country ? String(loc.country) : ''),
      platform: 'eBay',
      source: 'ebay',
      url: it.itemWebUrl || null
    };
  }).filter(r => r.title);
}

// ---------- Demo catalogue (dev only) ----------
const DEMO = [
  ['Apple iPhone 13 128GB Mitternacht', 429, 'Handy & Tablet', 'Sehr gut', 'Berlin'],
  ['Samsung Galaxy S21 5G 256GB', 289, 'Handy & Tablet', 'Gut', 'Hamburg'],
  ['Apple iPad Air 4. Gen 64GB WLAN', 379, 'Handy & Tablet', 'Sehr gut', 'München'],
  ['Sony PlayStation 5 Disc Edition', 399, 'Computer & Konsolen', 'Gut', 'Köln'],
  ['Nintendo Switch OLED Weiß', 249, 'Computer & Konsolen', 'Neuwertig', 'Leipzig'],
  ['Lenovo ThinkPad T480 14" i5 16GB', 259, 'Computer & Konsolen', 'Gebraucht', 'Dresden'],
  ['Sony WH-1000XM4 Kopfhörer Noise Cancelling', 169, 'Elektronik', 'Sehr gut', 'Frankfurt'],
  ['Bose SoundLink Mini II Bluetooth Lautsprecher', 89, 'Elektronik', 'Gut', 'Bremen'],
  ['Canon EOS 800D Kamera mit 18-55mm Objektiv', 349, 'Elektronik', 'Gut', 'Stuttgart'],
  ['DeLonghi Magnifica S Kaffeevollautomat', 199, 'Haushalt & Garten', 'Gebraucht', 'Essen'],
  ['Dyson V8 Absolute Akku-Staubsauger', 179, 'Haushalt & Garten', 'Gut', 'Hannover'],
  ['IKEA Billy Bücherregal Weiß 80x202 cm', 35, 'Möbel & Wohnen', 'Gebraucht', 'Nürnberg'],
  ['Leder Sofa 3-Sitzer Braun', 220, 'Möbel & Wohnen', 'Gebraucht', 'Düsseldorf'],
  ['Nike Air Max 90 Herren Gr. 43', 74.9, 'Mode & Accessoires', 'Neuwertig', 'Dortmund'],
  ['Seiko 5 Automatik Herrenuhr', 119, 'Mode & Accessoires', 'Sehr gut', 'Mainz'],
  ['Rennrad Cube Attain 28" Rahmen 56', 520, 'Auto & Fahrrad', 'Gut', 'Freiburg'],
  ['Michelin Winterreifen 205/55 R16 4 Stück', 240, 'Auto & Fahrrad', 'Gebraucht', 'Kassel'],
  ['LEGO Star Wars Millennium Falcon 75257', 109, 'Spielzeug & Games', 'Neu', 'Rostock'],
  ['Playmobil Piratenschiff Set', 45, 'Spielzeug & Games', 'Gut', 'Bonn'],
  ['Harry Potter Gesamtausgabe Bücher Band 1-7', 55, 'Bücher, Filme & Musik', 'Gut', 'Augsburg'],
  ['Pokémon Sammelkarten Glurak Holo', 85, 'Sammeln & Antiquitäten', 'Gut', 'Bielefeld'],
  ['Kettler Laufband mit Neigungsverstellung', 190, 'Sport & Freizeit', 'Gebraucht', 'Kiel'],
  ['Bugaboo Cameleon Kinderwagen', 260, 'Baby & Kind', 'Gut', 'Münster']
].map(([title, price, category, condition, location]) => ({
  title, price, currency: 'EUR', imageUrl: null, condition, category, location, platform: 'Kleinanzeigen', source: 'demo', url: null
}));

function searchDemo(query, limit) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return DEMO.filter(d => words.every(w => d.title.toLowerCase().includes(w))).slice(0, limit);
}

// ---------- Public API ----------
const cache = new Map(); // key -> { at, value }
const CACHE_TTL_MS = 15 * 60 * 1000;
const CACHE_MAX = 500;

function getProviderInfo() {
  if (EBAY_ENABLED) return { provider: 'ebay', enabled: true };
  if (process.env.NODE_ENV !== 'production') return { provider: 'demo', enabled: true };
  return { provider: null, enabled: false };
}

async function searchProducts(rawQuery, limit = 8) {
  const query = String(rawQuery || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const info = getProviderInfo();
  if (query.length < 2) return { ...info, items: [] };
  if (!info.enabled) return { ...info, items: [] };

  const key = `${info.provider}:${limit}:${query.toLowerCase()}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return { ...info, items: hit.value };

  const items = info.provider === 'ebay' ? await searchEbay(query, limit) : searchDemo(query, limit);
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, { at: Date.now(), value: items });
  return { ...info, items };
}

// Only these hosts may be fetched server-side (SSRF protection)
const IMAGE_HOSTS = new Set(['i.ebayimg.com', 'thumbs.ebaystatic.com', 'i.ebayimg.sandbox.ebay.com']);
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

async function fetchProductImageAsDataUrl(rawUrl) {
  let u;
  try { u = new URL(String(rawUrl)); } catch { throw new Error('invalid_url'); }
  if (u.protocol !== 'https:' || !IMAGE_HOSTS.has(u.hostname)) throw new Error('host_not_allowed');
  // ask eBay's CDN for a larger rendition than the thumbnail
  u.pathname = u.pathname.replace(/s-l\d+\./, 's-l500.');
  const res = await fetch(u, { redirect: 'error', signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error('image_fetch_failed');
  const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!/^image\/(jpeg|png|webp|gif)$/.test(type)) throw new Error('bad_content_type');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_IMAGE_BYTES) throw new Error('image_too_large');
  return `data:${type};base64,${buf.toString('base64')}`;
}

module.exports = {
  PRODUCT_CATEGORIES,
  PRODUCT_CONDITIONS,
  searchProducts,
  fetchProductImageAsDataUrl,
  getProviderInfo
};
