// Live Citi Bike availability from the official GBFS feeds (no key needed).

import { fetchJson } from './http.js';
import { haversine } from './geo.js';
import { config } from './config.js';

const FEEDS = [
  { info: 'https://gbfs.citibikenyc.com/gbfs/en/station_information.json', status: 'https://gbfs.citibikenyc.com/gbfs/en/station_status.json' },
  { info: 'https://gbfs.lyft.com/gbfs/1.1/bkn/en/station_information.json', status: 'https://gbfs.lyft.com/gbfs/1.1/bkn/en/station_status.json' },
];

let infoCache = null; // { t, stations }
let statusCache = null; // { t, byId, updated }

async function fromFeeds(kind) {
  let lastErr;
  for (const f of FEEDS) {
    try {
      return await fetchJson(f[kind], { headers: { 'User-Agent': config.userAgent } }, 10000);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

export async function citibikeStations() {
  if (!infoCache || Date.now() - infoCache.t > 3600e3) {
    const info = await fromFeeds('info');
    infoCache = { t: Date.now(), stations: info.data.stations };
  }
  if (!statusCache || Date.now() - statusCache.t > 60e3) {
    const st = await fromFeeds('status');
    statusCache = {
      t: Date.now(),
      updated: st.last_updated ? new Date(st.last_updated * 1000).toISOString() : null,
      byId: Object.fromEntries(st.data.stations.map((s) => [String(s.station_id), s])),
    };
  }
  return {
    updated: statusCache.updated,
    stations: infoCache.stations.map((s) => {
      const live = statusCache.byId[String(s.station_id)] || {};
      return {
        id: String(s.station_id),
        name: s.name,
        lat: s.lat,
        lon: s.lon,
        bikes: Number(live.num_bikes_available ?? 0),
        ebikes: Number(live.num_ebikes_available ?? 0),
        docks: Number(live.num_docks_available ?? 0),
        renting: live.is_renting === undefined ? true : Boolean(Number(live.is_renting)),
        returning: live.is_returning === undefined ? true : Boolean(Number(live.is_returning)),
      };
    }),
  };
}

// Nearest station to `point` that satisfies `ok`, within `maxM` meters.
export function nearestStation(stations, point, ok, maxM = 600) {
  let best = null;
  for (const s of stations) {
    if (!ok(s)) continue;
    const d = haversine(point, [s.lat, s.lon]);
    if (d <= maxM && (!best || d < best.distance)) best = { ...s, distance: d };
  }
  return best;
}
