// Clients for NYC Open Data (Socrata SODA API) and the OpenStreetMap Overpass API.

import { config } from './config.js';
import { fetchJson, FetchError } from './http.js';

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

export async function overpass(query, timeoutMs = 20000) {
  const body = `data=${encodeURIComponent(query)}`;
  const opts = {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': config.userAgent },
    body,
  };
  try {
    return await fetchJson(config.overpassUrl, opts, timeoutMs);
  } catch (err) {
    // One retry on a public mirror (the main server is often busy).
    return fetchJson(config.overpassFallbackUrl, opts, timeoutMs);
  }
}

// "around" filter along a polyline: (around:R,lat1,lon1,lat2,lon2,...)
export function aroundLine(radius, coords) {
  return `(around:${radius},${coords.map(([la, lo]) => `${la.toFixed(5)},${lo.toFixed(5)}`).join(',')})`;
}
