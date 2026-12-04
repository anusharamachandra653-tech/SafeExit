// Live public-transit itineraries from Transitous (https://transitous.org), a free,
// community-run MOTIS 2 routing service built on official timetables (MTA subway, NYC Ferry, …),
// their real-time feeds where available, and OpenStreetMap for walking.
// Usage policy: non-commercial, light use, and every request must identify the app + a contact.

import { config } from './config.js';
import { fetchWithTimeout } from './http.js';

const BASE = 'https://api.transitous.org';
const VERSIONS = ['v5', 'v6', 'v4']; // tried in order until one answers
const cache = new Map();
const TTL = 5 * 60 * 1000;
export function clearTransitousCache() {
  cache.clear();
}

export const TRANSIT_MODE_GROUPS = {
  subway: ['SUBWAY', 'RAIL', 'SUBURBAN', 'REGIONAL_RAIL'],
  tram: ['AERIAL_LIFT', 'CABLE_CAR', 'TRAM', 'FUNICULAR'],
  ferry: ['FERRY'],
};

// MOTIS leg modes → SafeExit leg types.
export function legType(mode) {
  if (mode === 'WALK') return 'walk';
  if (mode === 'BIKE' || mode === 'RENTAL') return 'bike';
  if (mode === 'CAR') return 'car';
  if (mode === 'FERRY') return 'ferry';
  if (['AERIAL_LIFT', 'AREAL_LIFT', 'CABLE_CAR', 'FUNICULAR', 'TRAM'].includes(mode)) return 'tram';
  if (mode === 'BUS' || mode === 'COACH') return 'bus';
  return 'subway'; // SUBWAY, RAIL, SUBURBAN, METRO, …
}

// Google encoded polyline with configurable precision (MOTIS uses 6 or 7).
export function decodePolyline(str, precision = 6) {
  const factor = 10 ** precision;
  const out = [];
  let index = 0;
  let lat = 0;
  let lon = 0;
  while (index < str.length) {
    for (const which of [0, 1]) {
      let result = 0;
      let shift = 0;
      let b;
      do {
        b = str.charCodeAt(index++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += delta;
      else lon += delta;
    }
    out.push([lat / factor, lon / factor]);
  }
  return out;
}

let workingVersion = null;

export async function transitousPlan({ from, to, when, transitModes, directModes = [], maxDirectTime, numItineraries = 3, timeoutMs = 12000 }) {
  const params = new URLSearchParams({
    fromPlace: `${from[0].toFixed(6)},${from[1].toFixed(6)}`,
    toPlace: `${to[0].toFixed(6)},${to[1].toFixed(6)}`,
    time: when.toISOString(),
    transitModes: transitModes.join(','),
    directModes: directModes.join(','),
    numItineraries: String(numItineraries),
    detailedTransfers: 'false',
  });
  if (maxDirectTime) params.set('maxDirectTime', String(maxDirectTime));
  const key = `${params.toString()}`.replace(/time=[^&]+/, `time=${Math.floor(when.getTime() / 300000)}`);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < TTL) return hit.v;

  const versions = workingVersion ? [workingVersion, ...VERSIONS.filter((v) => v !== workingVersion)] : VERSIONS;
  let lastErr;
  for (const v of versions) {
    try {
      const res = await fetchWithTimeout(
        `${BASE}/api/${v}/plan?${params}`,
        { headers: { 'User-Agent': `SafeExit/3.0 (${config.userAgent})`, Accept: 'application/json' } },
        timeoutMs,
      );
      if (res.status === 404) {
        lastErr = new Error(`Transitous ${v} not available`);
        continue;
      }
      const text = await res.text();
      if (!res.ok) throw new Error(`Transitous HTTP ${res.status}`);
      const data = JSON.parse(text);
      workingVersion = v;
      cache.set(key, { t: Date.now(), v: data });
      if (cache.size > 200) cache.delete(cache.keys().next().value);
      return data;
    } catch (err) {
      lastErr = err;
      if (!/not available/.test(err.message)) break;
    }
  }
  throw lastErr || new Error('Transitous unavailable');
}

// Turn one MOTIS itinerary into SafeExit legs (walk / wait / ride), with real geometry and times.
export function itineraryToLegs(it) {
  const legs = [];
  let prevEnd = null;
  for (const leg of it.legs || []) {
    const type = legType(leg.mode);
    const coords = leg.legGeometry?.points
      ? decodePolyline(leg.legGeometry.points, leg.legGeometry.precision || 6)
      : [[leg.from.lat, leg.from.lon], [leg.to.lat, leg.to.lon]];
    const start = new Date(leg.startTime);
    const end = new Date(leg.endTime);
    const isRide = !['walk', 'bike', 'car'].includes(type);
    if (isRide && prevEnd && start - prevEnd > 30000) {
      legs.push({
        type: 'wait',
        coords: [[leg.from.lat, leg.from.lon]],
        durationMin: (start - prevEnd) / 60000,
        distanceM: 0,
        label: `Wait at ${leg.from.name}`,
      });
    }
    const route = leg.routeShortName || leg.displayName || '';
    legs.push({
      type,
      coords,
      durationMin: (leg.duration ?? (end - start) / 1000) / 60,
      distanceM: leg.distance ?? 0,
      label:
        type === 'walk'
          ? `Walk to ${leg.to.name === 'END' || !leg.to.name ? 'your destination' : leg.to.name}`
          : `${rideWord(type)}${route ? ` ${route}` : ''}${leg.headsign ? ` toward ${leg.headsign}` : ''}: ${leg.from.name} → ${leg.to.name}`,
      departs: isRide ? leg.startTime : undefined,
      realTime: Boolean(leg.realTime),
      route,
    });
    prevEnd = end;
  }
  return legs;
}

function rideWord(type) {
  return { subway: 'Subway', tram: 'Tram', ferry: 'Ferry', bus: 'Bus' }[type] || 'Ride';
}
