const URL_REGEX = /https?:\/\/[^\s]+/gi;

function extractLatLngFromString(text) {
  const str = String(text || '');

  // Pattern 1: @lat,lng (Google Maps URLs)
  const atMatch = str.match(/@(-?\d{1,2}\.\d{3,}),\s*(-?\d{1,3}\.\d{3,})/);
  if (atMatch) {
    return { lat: Number(atMatch[1]), lng: Number(atMatch[2]) };
  }

  // Pattern 2: q=lat,lng or ll=lat,lng or query=lat,lng or destination=lat,lng
  const qMatch = str.match(/(?:q|ll|query|destination|center)=(-?\d{1,2}\.\d{3,}),(?:\+|%20|\s)*(-?\d{1,3}\.\d{3,})/i);
  if (qMatch) {
    return { lat: Number(qMatch[1]), lng: Number(qMatch[2]) };
  }

  // Pattern 3: /place/lat,lng or /dir//lat,lng or !3dLAT!4dLNG
  const protoMatch = str.match(/!3d(-?\d{1,2}\.\d{3,})!4d(-?\d{1,3}\.\d{3,})/);
  if (protoMatch) {
    return { lat: Number(protoMatch[1]), lng: Number(protoMatch[2]) };
  }

  // Pattern 4: geo:lat,lng or plain "lat, lng"
  const plainMatch = str.match(/(?:geo:)?(-?\d{1,2}\.\d{3,})[,\s]+(-?\d{1,3}\.\d{3,})/);
  if (plainMatch) {
    const lat = Number(plainMatch[1]);
    const lng = Number(plainMatch[2]);
    if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      return { lat, lng };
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
    const coordsFromUrl = extractLatLngFromString(finalUrl);
    if (coordsFromUrl) {
      return { finalUrl, coords: coordsFromUrl };
    }
    const html = await res.text().catch(() => '');
    const coordsFromHtml = extractLatLngFromString(html);
    return { finalUrl, coords: coordsFromHtml };
  } catch {
    return { finalUrl: url, coords: null };
  }
}

export async function parseLocationInput(inputText) {
  const raw = String(inputText || '').trim();
  if (!raw) return null;

  const directCoords = extractLatLngFromString(raw);
  const urls = raw.match(URL_REGEX) || [];
  const firstUrl = urls[0] || '';

  if (directCoords) {
    const cleanedAddress = raw.replace(URL_REGEX, '').replace(/^location[:\s-]*/i, '').trim();
    return {
      lat: directCoords.lat,
      lng: directCoords.lng,
      locationLink: firstUrl || `https://www.google.com/maps?q=${directCoords.lat},${directCoords.lng}`,
      address: cleanedAddress || `Pinned Location (${directCoords.lat.toFixed(5)}, ${directCoords.lng.toFixed(5)})`,
    };
  }

  if (firstUrl) {
    const { finalUrl, coords } = await resolveShortMapUrl(firstUrl);
    const cleanedAddress = raw.replace(URL_REGEX, '').replace(/^location[:\s-]*/i, '').trim();
    if (coords) {
      return {
        lat: coords.lat,
        lng: coords.lng,
        locationLink: finalUrl || firstUrl,
        address: cleanedAddress || `Shared Map Location (${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)})`,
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

  let parsed = null;
  const candidateText = String(payload.rawLocation || payload.locationLink || '').trim();
  if (!hasExplicitLatLng && candidateText) {
    parsed = await parseLocationInput(candidateText);
  }

  return {
    lat: hasExplicitLatLng ? Number(payload.lat) : parsed?.lat ?? null,
    lng: hasExplicitLatLng ? Number(payload.lng) : parsed?.lng ?? null,
    address: String(payload.address || parsed?.address || '').trim(),
    landmark: String(payload.landmark || '').trim(),
    locationLink: String(payload.locationLink || parsed?.locationLink || '').trim(),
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
