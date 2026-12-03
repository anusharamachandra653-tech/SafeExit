// Clients for NYC Open Data (Socrata SODA API) and the OpenStreetMap Overpass API.

import { config } from './config.js';
import { fetchJson, fetchWithTimeout, FetchError } from './http.js';

const SOCRATA = 'https://data.cityofnewyork.us/resource';

export const DATASETS = {
  nypdComplaintsYTD: { id: '5uac-w243', name: 'NYPD Complaint Data, Current Year To Date', portal: 'https://data.cityofnewyork.us/d/5uac-w243' },
  nyc311: { id: 'erm2-nwe9', name: 'NYC 311 Service Requests', portal: 'https://data.cityofnewyork.us/d/erm2-nwe9' },
};

function socrataHeaders() {
  const h = { Accept: 'application/json' };
  if (config.openDataToken) h['X-App-Token'] = config.openDataToken;
  return h;
}

export async function socrataQuery(datasetId, params, timeoutMs = 12000) {
  const qs = new URLSearchParams(params).toString();
  return fetchJson(`${SOCRATA}/${datasetId}.json?${qs}`, { headers: socrataHeaders() }, timeoutMs);
}

const f6 = (n) => Number(n).toFixed(6);

// Socrata bbox filter. Tries numeric latitude/longitude columns first, then a point column.
export async function socrataBoxQuery(datasetId, { bbox, where = '', select, limit = 5000, order }, pointColumns = ['lat_lon', 'location']) {
  const extra = where ? ` AND ${where}` : '';
  const attempts = [
    `latitude > ${f6(bbox.south)} AND latitude < ${f6(bbox.north)} AND longitude > ${f6(bbox.west)} AND longitude < ${f6(bbox.east)}${extra}`,
    ...pointColumns.map(
      (col) => `within_box(${col}, ${f6(bbox.north)}, ${f6(bbox.west)}, ${f6(bbox.south)}, ${f6(bbox.east)})${extra}`,
    ),
  ];
  let lastErr;
  for (const w of attempts) {
    try {
      const params = { $where: w, $limit: String(limit) };
      if (select) params.$select = select;
      if (order) params.$order = order;
      return await socrataQuery(datasetId, params);
    } catch (err) {
      lastErr = err;
      // Only a query-shape error (400) is worth retrying with another filter form.
      if (!(err instanceof FetchError) || err.status !== 400) throw err;
    }
  }
  throw lastErr;
}

export function isoDaysAgo(days, now = new Date()) {
  const d = new Date(now.getTime() - days * 86400000);
  return d.toISOString().slice(0, 19);
}

// ---- Overpass -----------------------------------------------------------

const OVERPASS_MIRRORS = () =>
  [...new Set([config.overpassUrl, 'https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'])];
const overpassCache = new Map();
const OVERPASS_TTL = 30 * 60 * 1000;
export function clearOverpassCache() {
  overpassCache.clear();
}

// Overpass is a free community service that is often busy. When overloaded it can answer
// with an XML/HTML error page instead of JSON, so every response is checked, several mirrors
// are tried, and successful answers are cached for 30 minutes.
export async function overpass(query, timeoutMs = 20000) {
  const hit = overpassCache.get(query);
  if (hit && Date.now() - hit.t < OVERPASS_TTL) return hit.v;
  const started = Date.now();
  const perTry = Math.max(7000, Math.round(timeoutMs / 2));
  const errors = [];
  for (const url of OVERPASS_MIRRORS()) {
    if (Date.now() - started > timeoutMs * 1.5) break;
    try {
      const res = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': config.userAgent },
          body: `data=${encodeURIComponent(query)}`,
        },
        perTry,
      );
      const text = await res.text();
      if (!res.ok) {
        errors.push(`${new URL(url).host} HTTP ${res.status}`);
        continue;
      }
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        const remark = text.match(/<remark>([\s\S]*?)<\/remark>/i)?.[1]?.trim();
        errors.push(`${new URL(url).host} busy${remark ? ` (${remark.slice(0, 80)})` : ''}`);
        continue;
      }
      if (data.remark && /error|timeout|out of memory/i.test(data.remark) && !(data.elements || []).length) {
        errors.push(`${new URL(url).host}: ${data.remark.slice(0, 80)}`);
        continue;
      }
      overpassCache.set(query, { t: Date.now(), v: data });
      if (overpassCache.size > 60) overpassCache.delete(overpassCache.keys().next().value);
      return data;
    } catch (err) {
      errors.push(`${new URL(url).host}: ${err.message}`);
    }
  }
  throw new Error(`OpenStreetMap map service busy (${errors.join('; ') || 'no response'})`);
}

// "around" filter along a polyline: (around:R,lat1,lon1,lat2,lon2,...)
export function aroundLine(radius, coords) {
  return `(around:${radius},${coords.map(([la, lo]) => `${la.toFixed(5)},${lo.toFixed(5)}`).join(',')})`;
}
