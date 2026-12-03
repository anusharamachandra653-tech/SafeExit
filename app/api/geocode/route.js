import { config, NYC_BOUNDS } from '../../../lib/config.js';
import { fetchJson } from '../../../lib/http.js';
import { rateLimited, clientKey } from '../../../lib/validate.js';
import { requireUser } from '../../../lib/auth.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const cache = new Map();

// Address search via Nominatim (OpenStreetMap), limited to NYC.
export async function GET(req) {
  const auth = requireUser(req);
  if (auth.response) return auth.response;
  const q = (new URL(req.url).searchParams.get('q') || '').trim().slice(0, 120);
  if (q.length < 3) return Response.json({ results: [] });
  if (cache.has(q)) return Response.json({ results: cache.get(q) });
  if (rateLimited(`geo:${clientKey(req)}`, 30)) return Response.json({ error: 'Slow down' }, { status: 429 });
  const b = NYC_BOUNDS;
  const url =
    `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&countrycodes=us&bounded=1` +
    `&viewbox=${b.west},${b.north},${b.east},${b.south}&q=${encodeURIComponent(q)}`;
  try {
    const data = await fetchJson(url, { headers: { 'User-Agent': config.userAgent, 'Accept-Language': 'en' } }, 8000);
    const results = data.map((r) => ({
      name: shorten(r.display_name),
      full: r.display_name,
      lat: Number(r.lat),
      lon: Number(r.lon),
    }));
    cache.set(q, results);
    if (cache.size > 300) cache.delete(cache.keys().next().value);
    return Response.json({ results });
  } catch (err) {
    return Response.json({ results: [], error: `Search unavailable: ${err.message}` }, { status: 502 });
  }
}

function shorten(s) {
  return s.split(',').slice(0, 3).join(',').trim();
}
