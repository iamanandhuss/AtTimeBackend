const MARKDOWN_LINK_REGEX = /\[([^\]]+)\]\((https?:\/\/[^\s<>"]+)\)/gi;
const URL_REGEX = /https?:\/\/[^\s<>"]+/gi;
const SHORT_MAP_URL_REGEX = /(?:maps\.app\.goo\.gl|goo\.gl\/maps|share\.google|wa\.me|bit\.ly|t\.co)/i;

function cleanExtractedUrl(url) {
  let cleaned = String(url || '').trim();
  // Remove trailing punctuation/closing wrappers commonly added in chat messages (keep internal quotes like 30'50")
  cleaned = cleaned.replace(/[),.;\]>"]+$/g, '');
  return cleaned;
}

export function extractUrlsFromText(text) {
  const raw = String(text || '');
  const urls = [];

  for (const match of raw.matchAll(MARKDOWN_LINK_REGEX)) {
    const cleaned = cleanExtractedUrl(match[2]);
    if (cleaned) urls.push(cleaned);
  }

  if (urls.length === 0) {
    for (const match of raw.matchAll(URL_REGEX)) {
      const cleaned = cleanExtractedUrl(match[0]);
      if (cleaned) urls.push(cleaned);
    }
  }

  return urls;
}

function stripUrlsAndMarkdown(text) {
  return String(text || '')
    .replace(MARKDOWN_LINK_REGEX, (_, label) => {
      const trimmed = String(label || '').trim();
      if (/google maps/i.test(trimmed) || parseDmsFromText(trimmed)) {
        return '';
      }
      return trimmed;
    })
    .replace(URL_REGEX, '')
    .replace(/^location[:\s-]*/i, '')
    .trim();
}

function isValidCoordPair(lat, lng) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180 &&
    !(lat === 0 && lng === 0)
  );
}

function parseDmsFromText(text) {
  const str = String(text || '')
    .replace(/%C2%B0/gi, '°')
    .replace(/%22/gi, '"')
    .replace(/%27/gi, "'")
    .replace(/\+/g, ' ');

  const dmsRegex =
    /(\d{1,2})\s*°\s*(\d{1,2})(?:\s*['′’]\s*(\d{1,2}(?:\.\d+)?))?\s*["″”']?\s*([NS])\s*[,+\s]+\s*(\d{1,3})\s*°\s*(\d{1,2})(?:\s*['′’]\s*(\d{1,2}(?:\.\d+)?))?\s*["″”']?\s*([EW])/i;

  const m = str.match(dmsRegex);
  if (!m) return null;

  const latDeg = Number(m[1]);
  const latMin = Number(m[2] || 0);
  const latSec = Number(m[3] || 0);
  const latDir = m[4].toUpperCase();

  const lngDeg = Number(m[5]);
  const lngMin = Number(m[6] || 0);
  const lngSec = Number(m[7] || 0);
  const lngDir = m[8].toUpperCase();

  let lat = latDeg + latMin / 60 + latSec / 3600;
  let lng = lngDeg + lngMin / 60 + lngSec / 3600;
  if (latDir === 'S') lat = -lat;
  if (lngDir === 'W') lng = -lng;

  lat = Number(lat.toFixed(6));
  lng = Number(lng.toFixed(6));
  return isValidCoordPair(lat, lng) ? { lat, lng } : null;
}

function findLastValidMatch(str, regex) {
  let result = null;
  for (const m of str.matchAll(regex)) {
    const lat = Number(m[1]);
    const lng = Number(m[2]);
    if (isValidCoordPair(lat, lng)) {
      result = { lat, lng };
    }
  }
  return result;
}

function normalizeTextVariants(text) {
  const normalized = String(text || '')
    .replace(/\\u003d/gi, '=')
    .replace(/\\u0026/gi, '&')
    .replace(/\\u002F/gi, '/')
    .replace(/&amp;/gi, '&');

  let decoded = normalized;
  try {
    decoded = decodeURIComponent(normalized.replace(/\+/g, ' '));
  } catch {
    decoded = normalized;
  }

  return decoded === normalized ? [normalized] : [normalized, decoded];
}

export function extractLatLngFromString(text, { allowBarePair = true } = {}) {
  const variants = normalizeTextVariants(text);

  // Priority 1: Exact selected place pin in Google Maps data= payload (!8m2!3dLAT!4dLNG)
  for (const str of variants) {
    const exactPlacePin = findLastValidMatch(
      str,
      /!8m\d+!3d(-?\d{1,2}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/g
    );
    if (exactPlacePin) return exactPlacePin;
  }

  // Priority 2: General data= pin coordinates (!3dLAT!4dLNG)
  for (const str of variants) {
    const dataPin = findLastValidMatch(str, /!3d(-?\d{1,2}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/g);
    if (dataPin) return dataPin;
  }

  // Priority 3: Explicit query parameters (q=, ll=, query=, destination=, daddr=, sll=)
  for (const str of variants) {
    const qMatch = str.match(
      /(?:[?&#]|^)(?:q|ll|query|destination|daddr|sll)=(-?\d{1,2}(?:\.\d+)?)\s*(?:,|%2C)\s*(?:\+|%20)?(-?\d{1,3}(?:\.\d+)?)/i
    );
    if (qMatch) {
      const lat = Number(qMatch[1]);
      const lng = Number(qMatch[2]);
      if (isValidCoordPair(lat, lng)) return { lat, lng };
    }
  }

  // Priority 4: URL path coordinates (/place/lat,lng or /search/lat,lng or /dir/.../lat,lng)
  for (const str of variants) {
    const pathMatch = str.match(
      /\/(?:place|search|dir\/[^/@?]*)\/(?:[^/@?]*\/)?(-?\d{1,2}\.\d{3,}),\s*(-?\d{1,3}\.\d{3,})/i
    );
    if (pathMatch) {
      const lat = Number(pathMatch[1]);
      const lng = Number(pathMatch[2]);
      if (isValidCoordPair(lat, lng)) return { lat, lng };
    }
  }

  // Priority 5: OpenStreetMap parameters (mlat=&mlon= or #map=zoom/lat/lng)
  for (const str of variants) {
    const osmQuery = str.match(/mlat=(-?\d{1,2}(?:\.\d+)?)[^#]*mlon=(-?\d{1,3}(?:\.\d+)?)/i);
    if (osmQuery) {
      const lat = Number(osmQuery[1]);
      const lng = Number(osmQuery[2]);
      if (isValidCoordPair(lat, lng)) return { lat, lng };
    }
    const osmHash = str.match(/#map=\d+\/(-?\d{1,2}(?:\.\d+)?)\/(-?\d{1,3}(?:\.\d+)?)/i);
    if (osmHash) {
      const lat = Number(osmHash[1]);
      const lng = Number(osmHash[2]);
      if (isValidCoordPair(lat, lng)) return { lat, lng };
    }
  }

  // Priority 6: Degrees-Minutes-Seconds e.g. 8°30'50.1"N 77°01'23.8"E
  for (const str of variants) {
    const dms = parseDmsFromText(str);
    if (dms) return dms;
  }

  // Priority 7: Static map center= or geo: / plain "lat, lng"
  for (const str of variants) {
    const centerMatch = str.match(
      /(?:[?&#]|^)center=(-?\d{1,2}(?:\.\d+)?)\s*(?:,|%2C)\s*(-?\d{1,3}(?:\.\d+)?)/i
    );
    if (centerMatch) {
      const lat = Number(centerMatch[1]);
      const lng = Number(centerMatch[2]);
      if (isValidCoordPair(lat, lng)) return { lat, lng };
    }
  }

  if (allowBarePair) {
    for (const str of variants) {
      const plainMatch = str.match(/(?:^|[\s:(])(?:geo:)?(-?\d{1,2}\.\d{3,})[,\s]+(-?\d{1,3}\.\d{3,})/m);
      if (plainMatch) {
        const lat = Number(plainMatch[1]);
        const lng = Number(plainMatch[2]);
        if (isValidCoordPair(lat, lng)) return { lat, lng };
      }
    }
  }

  // Priority 8 (LAST resort): Google Maps viewport center (@lat,lng,zoom)
  // Always checked after exact pin formats above so desktop camera offsets never override the actual pin.
  for (const str of variants) {
    const atMatch = str.match(/@(-?\d{1,2}\.\d{3,}),\s*(-?\d{1,3}\.\d{3,})/);
    if (atMatch) {
      const lat = Number(atMatch[1]);
      const lng = Number(atMatch[2]);
      if (isValidCoordPair(lat, lng)) return { lat, lng };
    }
  }

  return null;
}

async function resolveShortMapUrl(url) {
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; SwiftDropBot/1.0)',
      },
      signal: AbortSignal.timeout(7000),
    });
    const finalUrl = res.url || url;
    const coordsFromUrl = extractLatLngFromString(finalUrl, { allowBarePair: false });
    if (coordsFromUrl) {
      return { finalUrl, coords: coordsFromUrl };
    }
    const html = await res.text().catch(() => '');
    const coordsFromHtml = extractLatLngFromString(html, { allowBarePair: false });
    return { finalUrl, coords: coordsFromHtml };
  } catch {
    return { finalUrl: url, coords: null };
  }
}

export async function parseLocationInput(inputText) {
  const raw = String(inputText || '').trim();
  if (!raw) return null;

  const urls = extractUrlsFromText(raw);
  const firstUrl = urls[0] || '';
  const directCoords =
    extractLatLngFromString(firstUrl || raw, { allowBarePair: !firstUrl }) ||
    (firstUrl ? extractLatLngFromString(raw, { allowBarePair: false }) : null);

  if (directCoords && !(firstUrl && SHORT_MAP_URL_REGEX.test(firstUrl) && !directCoords)) {
    const cleanedAddress = stripUrlsAndMarkdown(raw);
    return {
      lat: directCoords.lat,
      lng: directCoords.lng,
      locationLink: `https://www.google.com/maps?q=${directCoords.lat},${directCoords.lng}`,
      rawSourceUrl: firstUrl,
      address:
        cleanedAddress || `Pinned Location (${directCoords.lat.toFixed(5)}, ${directCoords.lng.toFixed(5)})`,
    };
  }

  if (firstUrl) {
    const { finalUrl, coords } = await resolveShortMapUrl(firstUrl);
    const cleanedAddress = stripUrlsAndMarkdown(raw);
    if (coords) {
      return {
        lat: coords.lat,
        lng: coords.lng,
        locationLink: `https://www.google.com/maps?q=${coords.lat},${coords.lng}`,
        rawSourceUrl: finalUrl || firstUrl,
        address:
          cleanedAddress || `Shared Map Location (${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)})`,
      };
    }
    return {
      lat: null,
      lng: null,
      locationLink: firstUrl,
      address: cleanedAddress || firstUrl,
    };
  }

  return {
    lat: null,
    lng: null,
    locationLink: '',
    address: raw,
  };
}

export async function resolveIncomingLocation(payload) {
  if (!payload || typeof payload !== 'object') return null;

  const hasExplicitLatLng =
    payload.lat !== undefined &&
    payload.lat !== null &&
    payload.lat !== '' &&
    payload.lng !== undefined &&
    payload.lng !== null &&
    payload.lng !== '' &&
    Number.isFinite(Number(payload.lat)) &&
    Number.isFinite(Number(payload.lng));

  const rawInput = String(payload.rawLocation || '').trim();
  const linkInput = String(payload.locationLink || '').trim();

  let parsed = null;
  if (rawInput) {
    // Always re-parse newly entered rawLocation links/coords so stale lat/lng never override a new link.
    parsed = await parseLocationInput(rawInput);
  } else if (!hasExplicitLatLng && linkInput) {
    parsed = await parseLocationInput(linkInput);
  }

  const finalLat = parsed?.lat ?? (hasExplicitLatLng ? Number(payload.lat) : null);
  const finalLng = parsed?.lng ?? (hasExplicitLatLng ? Number(payload.lng) : null);
  const manualAddress = String(payload.address || '').trim();

  return {
    lat: finalLat,
    lng: finalLng,
    address: manualAddress || parsed?.address || '',
    landmark: String(payload.landmark || '').trim(),
    locationLink:
      parsed?.locationLink ||
      (finalLat != null && finalLng != null
        ? `https://www.google.com/maps?q=${finalLat},${finalLng}`
        : linkInput),
  };
}

export function haversineDistanceKm(a, b) {
  if (!a?.lat || !a?.lng || !b?.lat || !b?.lng) return 3.2;
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h =
    sinDLat * sinDLat +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * sinDLng * sinDLng;
  return Number((2 * R * Math.asin(Math.sqrt(h))).toFixed(1));
}
