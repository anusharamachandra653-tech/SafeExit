// Crowd Agent: estimates "eyes on the street" along each route.
// Uses open businesses from OpenStreetMap, weighted by time of day, plus a typical
// subway ridership curve for station waits. These are ESTIMATES (no live crowd feed exists for free).

import { buildGrid } from '../geo.js';
import { nyParts } from '../time.js';
import { agentNarrative, clamp, exposedMinutes, exposedSamples, levelOf } from './common.js';

// Relative station activity by hour (typical weekday shape, 1 = rush peak).
export const STATION_PROFILE = [
  0.15, 0.08, 0.05, 0.04, 0.06, 0.2, 0.5, 0.9, 1.0, 0.7, 0.5, 0.5,
  0.55, 0.55, 0.55, 0.65, 0.85, 1.0, 0.85, 0.6, 0.45, 0.35, 0.3, 0.22,
];

export function timeBand(hour) {
  if (hour >= 22 || hour < 5) return 'late-night';
  if (hour >= 18) return 'evening';
  return 'day';
}

const POI_WEIGHTS = {
  'late-night': { bar: 1, pub: 1, nightclub: 1, fast_food: 0.8, convenience: 0.8, deli: 0.8, kiosk: 0.5, fuel: 0.6, pharmacy: 0.3, restaurant: 0.4, cafe: 0.1, supermarket: 0.2, alcohol: 0.2, police: 1, hospital: 1 },
  evening: { bar: 1, pub: 1, nightclub: 0.7, fast_food: 1, convenience: 0.9, deli: 0.9, kiosk: 0.7, fuel: 0.7, pharmacy: 0.8, restaurant: 1, cafe: 0.6, supermarket: 0.9, alcohol: 0.8, police: 1, hospital: 1 },
  day: {},
};

export function poiWeight(poi, band) {
  if (band === 'day') return 1;
  let w = POI_WEIGHTS[band][poi.kind] ?? 0.5;
  if (/24\/7/.test(poi.hours)) w = Math.max(w, 1);
  return w;
}

const NIGHT_FACTOR = { 'late-night': 1, evening: 0.6, day: 0.3 };

export function scoreRouteCrowd(candidate, { poiGrid, hour }) {
  const band = timeBand(hour);
  const samples = exposedSamples(candidate, 'crowd', 75);
  if (!samples.length) return { risk: 0, avgActivity: null, isolatedShare: 0, exposedMinutes: 0 };
  let num = 0;
  let den = 0;
  let activitySum = 0;
  let isolated = 0;
  for (const s of samples) {
    let isolation;
    if (s.legType === 'wait' && candidate.mode !== 'rideshare' && candidate.mode !== 'bike') {
      // Waiting on a platform: use the station ridership curve.
      isolation = 1 - STATION_PROFILE[hour];
      activitySum += STATION_PROFILE[hour] * 5;
    } else {
      const pois = poiGrid ? poiGrid.near(s.point[0], s.point[1], 80) : [];
      const activity = pois.reduce((a, p) => a + poiWeight(p, band), 0);
      activitySum += activity;
      isolation = Math.exp(-activity / 2.5);
    }
    if (isolation > 0.7) isolated++;
    num += isolation * s.weight * s.minutes;
    den += s.weight * s.minutes;
  }
  const minutes = exposedMinutes(candidate, 'crowd');
  const avgIsolation = den ? num / den : 0;
  const risk = clamp(100 * NIGHT_FACTOR[band] * avgIsolation * Math.min(1, 0.4 + minutes / 20));
  return { risk, avgActivity: activitySum / samples.length, isolatedShare: isolated / samples.length, exposedMinutes: minutes };
}

export async function crowdAgent({ candidates, when, shared }) {
  const { hour } = nyParts(when);
  const band = timeBand(hour);
  let poiGrid = null;
  let poiCount = 0;
  let osmOk = false;
  let kinds = {};
  try {
    const { pois } = await shared.osm();
    poiCount = pois.length;
    for (const p of pois) kinds[p.kind] = (kinds[p.kind] || 0) + 1;
    poiGrid = buildGrid(pois, 100);
    osmOk = true;
  } catch {
    /* fall back to time-of-day only */
  }

  const perRoute = {};
  for (const c of candidates) {
    const s = scoreRouteCrowd(c, { poiGrid, hour });
    const findings = [];
    if (s.exposedMinutes < 1) findings.push('Little time alone on the street.');
    else if (osmOk) findings.push(`${Math.round(s.isolatedShare * 100)}% of exposed stretches have little open activity nearby at this hour.`);
    else findings.push('Street activity unknown (map data unavailable); time of day only.');
    perRoute[c.id] = { risk: Math.round(s.risk), level: levelOf(s.risk), findings };
  }
  const evidence = {
    timeBand: band,
    hour,
    businessesNearRoutes: poiCount,
    stationActivityIndex: STATION_PROFILE[hour],
    perRoute: Object.fromEntries(Object.entries(perRoute).map(([k, v]) => [k, { risk: v.risk, finding: v.findings[0] }])),
  };
  const fallback =
    band === 'day'
      ? 'Daytime: streets and stations are generally active, so isolation is a small factor.'
      : `It is ${band}; routes past open businesses score better than empty stretches (like bridges or parks).`;
  const narrative = await agentNarrative('Crowd Agent', evidence, fallback);
  const topKinds = Object.entries(kinds)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([k, v]) => `${k.replace('_', ' ')} ${v}`)
    .join(', ');
  const dataUsed = [
    { label: 'Time of day', value: `${band} (${String(hour).padStart(2, '0')}:00)` },
    { label: 'Businesses near routes (OSM)', value: osmOk ? `${poiCount} within 80 m${topKinds ? `: ${topKinds}` : ''}` : 'Could not be loaded' },
    { label: 'Station activity', value: `${Math.round(STATION_PROFILE[hour] * 100)}% of rush-hour peak (typical weekday curve)` },
    { label: 'Live crowd counts', value: 'Not available from any free source, so this is an estimate' },
    { label: 'How it is used', value: 'Fewer open places nearby = more isolated. Isolation counts most late at night, less in the evening, little by day.' },
  ];
  return {
    dataUsed,
    fetchedAt: new Date().toISOString(),
    id: 'crowd',
    name: 'Crowd Agent',
    status: osmOk ? 'estimated' : 'partial',
    perRoute,
    summary: narrative.text,
    summaryBy: narrative.by,
    evidence,
    sources: [
      { name: 'OpenStreetMap businesses (Overpass)', url: 'https://www.openstreetmap.org/copyright', ok: osmOk },
      { name: 'Typical subway hourly activity curve (built-in estimate)', url: 'https://data.ny.gov', ok: true },
    ],
    caveat: 'Crowd levels are estimated from open businesses and typical ridership, not live counts.',
  };
}
