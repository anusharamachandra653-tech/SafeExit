// Crime Agent: reported NYPD complaints near the exposed parts of each route.
// Data is historical (published quarterly), so this measures "recent reported incidents
// near this path at a similar time of day", not live danger.

import { bboxOf, buildGrid } from '../geo.js';
import { DATASETS, socrataBoxQuery, isoDaysAgo } from '../opendata.js';
import { hourDistance, nyParts } from '../time.js';
import { agentNarrative, clamp, exposedMinutes, exposedSamples, levelOf } from './common.js';

const RADIUS = 120; // meters around each sample point
const K = 600; // saturation constant for the 0..100 risk scale (heuristic)

// Raw incident counts mostly track how many people pass through a place. Busy daytime streets
// have many reports but low per-person risk, so counts are scaled by a footfall factor.
export const FOOTFALL_FACTOR = { day: 0.45, evening: 0.7, 'late-night': 1 };
export function crimeTimeBand(hour) {
  if (hour >= 22 || hour < 5) return 'late-night';
  if (hour >= 18) return 'evening';
  return 'day';
}

const PERSONAL = /ROBBERY|ASSAULT|RAPE|SEX CRIME|MURDER|KIDNAP|WEAPON|HOMICIDE/;
const NUISANCE = /HARRASS|HARASS|MENACING|LARCENY|THEFT/;
const PRIVATE_PREMISES = /RESIDENCE|APT|HOUSE|DWELL|HOTEL|MOTEL/;

export function incidentWeight(rec, hour) {
  const ofns = (rec.ofns_desc || '').toUpperCase();
  let w;
  if (PERSONAL.test(ofns)) w = 3;
  else if (NUISANCE.test(ofns)) w = 1.5;
  else if (rec.law_cat_cd === 'FELONY') w = 1;
  else if (rec.law_cat_cd === 'MISDEMEANOR') w = 0.6;
  else w = 0.3;
  // Incidents inside homes or hotels say little about walking past outside.
  if (PRIVATE_PREMISES.test((rec.prem_typ_desc || '').toUpperCase())) w *= 0.2;
  const recHour = parseInt(String(rec.cmplnt_fr_tm || '').slice(0, 2), 10);
  if (!Number.isNaN(recHour)) {
    const d = hourDistance(recHour, hour);
    w *= d <= 2 ? 1 : d <= 4 ? 0.6 : 0.35;
  } else {
    w *= 0.5;
  }
  return w;
}

export function scoreRouteCrime(candidate, grid, hour) {
  const samples = exposedSamples(candidate, 'crime');
  let load = 0;
  let personal = 0;
  const seen = new Set();
  for (const s of samples) {
    const near = grid.near(s.point[0], s.point[1], RADIUS);
    let density = 0;
    for (const rec of near) {
      density += rec._w;
      if (!seen.has(rec._i)) {
        seen.add(rec._i);
        if (rec._personal) personal++;
      }
    }
    load += density * s.weight * s.minutes;
  }
  load *= FOOTFALL_FACTOR[crimeTimeBand(hour)];
  const minutes = exposedMinutes(candidate, 'crime');
  const risk = clamp(100 * (1 - Math.exp(-load / K)));
  return { risk, load, uniqueIncidents: seen.size, personalIncidents: personal, exposedMinutes: minutes };
}

const titleCase = (s) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

export async function crimeAgent({ candidates, when }) {
  const { hour } = nyParts(when);
  const points = candidates.flatMap((c) => exposedSamples(c, 'crime').map((s) => s.point));
  const unavailable = (msg) => ({
    id: 'crime', name: 'Crime Agent', status: 'unavailable', error: msg,
    perRoute: Object.fromEntries(candidates.map((c) => [c.id, { risk: null, level: 'unknown', findings: [] }])),
    summary: 'NYPD complaint data could not be loaded, so reported incidents are not part of this recommendation.',
    sources: [{ name: DATASETS.nypdComplaintsYTD.name, url: DATASETS.nypdComplaintsYTD.portal, ok: false }], evidence: {},
  });
  if (!points.length) return unavailable('No exposed route segments to check.');

  const bbox = bboxOf(points, RADIUS + 30);
  let rows;
  try {
    rows = await socrataBoxQuery(DATASETS.nypdComplaintsYTD.id, {
      bbox,
      where: `cmplnt_fr_dt > '${isoDaysAgo(365, when)}'`,
      select: 'cmplnt_fr_dt,cmplnt_fr_tm,ofns_desc,law_cat_cd,prem_typ_desc,latitude,longitude',
      limit: 20000,
      order: 'cmplnt_fr_dt DESC',
    });
  } catch (err) {
    return unavailable(err.message);
  }

  const items = [];
  let latest = null;
  rows.forEach((r, i) => {
    const lat = Number(r.latitude);
    const lon = Number(r.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    if (!latest || r.cmplnt_fr_dt > latest) latest = r.cmplnt_fr_dt;
    items.push({
      lat, lon, _i: i, _w: incidentWeight(r, hour), _personal: PERSONAL.test((r.ofns_desc || '').toUpperCase()),
    });
  });
  const grid = buildGrid(items, 150);

  const perRoute = {};
  for (const c of candidates) {
    const s = scoreRouteCrime(c, grid, hour);
    const findings = [];
    if (s.exposedMinutes < 1) findings.push('Almost no time on the street.');
    else
      findings.push(
        `${s.uniqueIncidents} reported incidents within ${RADIUS} m of the ${Math.round(s.exposedMinutes)} exposed minutes` +
          (s.personalIncidents ? ` (${s.personalIncidents} robbery/assault-type).` : '.'),
      );
    perRoute[c.id] = { risk: Math.round(s.risk), level: levelOf(s.risk), findings, raw: { load: Math.round(s.load), ...s } };
  }

  const evidence = {
    recordsInArea: items.length,
    windowDays: 365,
    mostRecentRecord: latest ? latest.slice(0, 10) : null,
    departureHour: hour,
    method: `Complaints within ${RADIUS} m of walking/waiting segments, weighted by offense type and similarity to departure hour.`,
    perRoute: Object.fromEntries(Object.entries(perRoute).map(([k, v]) => [k, { risk: v.risk, finding: v.findings[0] }])),
  };
  const ranked = [...candidates].sort((a, b) => perRoute[a.id].risk - perRoute[b.id].risk);
  const fallback =
    `Checked ${items.length} NYPD complaints near these routes (data through ${evidence.mostRecentRecord || 'the latest quarter'}). ` +
    `Lowest street exposure: ${ranked[0].label}; highest: ${ranked[ranked.length - 1].label}.`;
  const narrative = await agentNarrative('Crime Agent', evidence, fallback);
  const offenseCounts = {};
  let personalTotal = 0;
  let similarHour = 0;
  for (const r of rows) {
    const o = (r.ofns_desc || 'UNKNOWN').toUpperCase();
    offenseCounts[o] = (offenseCounts[o] || 0) + 1;
    if (PERSONAL.test(o)) personalTotal++;
    const rh = parseInt(String(r.cmplnt_fr_tm || '').slice(0, 2), 10);
    if (!Number.isNaN(rh) && hourDistance(rh, hour) <= 2) similarHour++;
  }
  const topOffenses = Object.entries(offenseCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([k, v]) => `${titleCase(k)} (${v})`)
    .join(', ');
  const areaKm2 = ((bbox.north - bbox.south) * 111.32) * ((bbox.east - bbox.west) * 111.32 * Math.cos((bbox.north * Math.PI) / 180));
  const dataUsed = [
    { label: 'Source', value: `${DATASETS.nypdComplaintsYTD.name} (NYC Open Data, updated quarterly)` },
    { label: 'Records pulled', value: `${items.length.toLocaleString()} complaints in a ${areaKm2.toFixed(1)} km² box around the routes${rows.length >= 20000 ? ' (capped)' : ''}` },
    { label: 'Time window', value: `Last 365 days · newest record ${evidence.mostRecentRecord || 'unknown'}` },
    { label: 'Robbery / assault-type', value: `${personalTotal.toLocaleString()} of ${items.length.toLocaleString()}` },
    { label: `Near ${String(hour).padStart(2, '0')}:00 (±2 h)`, value: `${similarHour.toLocaleString()} records, these count fully; others are down-weighted` },
    { label: 'Most common offenses', value: topOffenses || 'n/a' },
    { label: 'How it is used', value: `Counts complaints within ${RADIUS} m of each walking/waiting stretch, weighted by type, time of day and minutes spent there. In-vehicle time is not counted.` },
    { label: 'Footfall adjustment', value: `×${FOOTFALL_FACTOR[crimeTimeBand(hour)]} (${crimeTimeBand(hour)}): busy streets have more reports but lower per-person risk` },
    { label: 'Not requested', value: 'Suspect and victim demographics are never downloaded' },
  ];
  return {
    dataUsed,
    fetchedAt: new Date().toISOString(),
    id: 'crime',
    name: 'Crime Agent',
    status: 'live',
    perRoute,
    summary: narrative.text,
    summaryBy: narrative.by,
    evidence,
    sources: [{ name: DATASETS.nypdComplaintsYTD.name, url: DATASETS.nypdComplaintsYTD.portal, ok: true, fetchedAt: new Date().toISOString() }],
    caveat: 'Historical reported complaints (updated quarterly). Reporting varies by area; this is not a prediction of danger.',
  };
}
