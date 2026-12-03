// Lighting Agent: is it dark at departure, how well-lit are the streets on each route
// (OpenStreetMap `lit` tags), and are there recent street-light outage reports (NYC 311)?

import { bboxOf, buildGrid } from '../geo.js';
import { DATASETS, socrataBoxQuery, isoDaysAgo } from '../opendata.js';
import { darknessLevel } from '../time.js';
import { agentNarrative, clamp, exposedMinutes, exposedSamples, levelOf } from './common.js';

const LIT_VALUE = { yes: 1, '24/7': 1, automatic: 1, interval: 0.7, limited: 0.5, disused: 0, no: 0 };
const DEFAULT_LIT = 0.75; // NYC streets without a tag are usually lit; treated as uncertain

export function scoreRouteLighting(candidate, { darkness, litGrid, outageGrid }) {
  const samples = exposedSamples(candidate, 'lighting', 60);
  if (!samples.length) return { risk: 0, litShare: null, tagged: 0, outages: 0, exposedMinutes: 0 };
  const legs = new Map();
  let taggedSamples = 0;
  const outageIds = new Set();
  for (const s of samples) {
    const ways = litGrid ? litGrid.near(s.point[0], s.point[1], 45) : [];
    let lit = DEFAULT_LIT;
    if (ways.length) {
      lit = ways.reduce((sum, w) => sum + (LIT_VALUE[w.lit] ?? DEFAULT_LIT), 0) / ways.length;
      taggedSamples++;
    }
    const outs = outageGrid ? outageGrid.near(s.point[0], s.point[1], 60) : [];
    outs.forEach((o) => outageIds.add(o._i));
    const entry = legs.get(s.legIndex) || { minutes: 0, weightSum: 0, litSum: 0, outages: new Set(), weight: s.weight };
    entry.minutes += s.minutes;
    entry.weightSum += 1;
    entry.litSum += lit;
    outs.forEach((o) => entry.outages.add(o._i));
    legs.set(s.legIndex, entry);
  }
  let num = 0;
  let den = 0;
  let litTotal = 0;
  for (const e of legs.values()) {
    const litFrac = e.litSum / e.weightSum;
    litTotal += litFrac * e.minutes;
    const badness = clamp((1 - litFrac) * 70 + Math.min(e.outages.size, 4) * 10);
    num += badness * e.minutes * e.weight;
    den += e.minutes * e.weight;
  }
  const minutes = exposedMinutes(candidate, 'lighting');
  const avgBad = den ? num / den : 0;
  const totalMin = [...legs.values()].reduce((s, e) => s + e.minutes, 0) || 1;
  const risk = clamp(darkness * avgBad * Math.min(1, 0.4 + minutes / 20));
  return {
    risk,
    litShare: litTotal / totalMin,
    tagged: taggedSamples / samples.length,
    outages: outageIds.size,
    exposedMinutes: minutes,
  };
}

const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export async function lightingAgent({ origin, dest, candidates, when, shared }) {
  const mid = [(origin[0] + dest[0]) / 2, (origin[1] + dest[1]) / 2];
  const dark = darknessLevel(when, mid[0], mid[1]);
  const points = candidates.flatMap((c) => exposedSamples(c, 'lighting').map((s) => s.point));
  const sources = [{ name: 'Sun position (computed)', url: 'https://gml.noaa.gov/grad/solcalc/', ok: true }];

  const [osmR, outR] = await Promise.allSettled([
    shared.osm(),
    points.length
      ? socrataBoxQuery(DATASETS.nyc311.id, {
          bbox: bboxOf(points, 80),
          where: `created_date > '${isoDaysAgo(45, when)}' AND upper(complaint_type) like '%STREET LIGHT%'`,
          select: 'created_date,complaint_type,descriptor,status,latitude,longitude',
          limit: 2000,
        }, ['location'])
      : Promise.resolve([]),
  ]);

  let litGrid = null;
  let wayCount = 0;
  let litYes = 0;
  let litNo = 0;
  if (osmR.status === 'fulfilled') {
    const ways = osmR.value.ways.filter((w) => w.lit);
    wayCount = ways.length;
    litYes = ways.filter((w) => (LIT_VALUE[w.lit] ?? 0) >= 0.7).length;
    litNo = ways.filter((w) => w.lit === 'no' || w.lit === 'disused').length;
    litGrid = buildGrid(ways, 100);
    sources.push({ name: 'OpenStreetMap street lighting tags (Overpass)', url: 'https://www.openstreetmap.org/copyright', ok: true });
  } else {
    sources.push({ name: 'OpenStreetMap street lighting tags (Overpass)', url: 'https://www.openstreetmap.org/copyright', ok: false });
  }
  let outageGrid = null;
  let outageCount = 0;
  let outageOpen = 0;
  if (outR.status === 'fulfilled') {
    const items = outR.value
      .map((r, i) => ({ lat: Number(r.latitude), lon: Number(r.longitude), _i: i, open: (r.status || '').toLowerCase() !== 'closed' }))
      .filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lon));
    outageCount = items.length;
    outageOpen = items.filter((r) => r.open).length;
    outageGrid = buildGrid(items, 100);
    sources.push({ name: `${DATASETS.nyc311.name} (street light reports, 45 days)`, url: DATASETS.nyc311.portal, ok: true });
  } else {
    sources.push({ name: `${DATASETS.nyc311.name} (street light reports)`, url: DATASETS.nyc311.portal, ok: false });
  }

  const perRoute = {};
  for (const c of candidates) {
    const s = scoreRouteLighting(c, { darkness: dark.level, litGrid, outageGrid });
    const findings = [];
    if (s.exposedMinutes < 1) findings.push('Mostly inside a vehicle or station.');
    else {
      if (s.litShare != null) findings.push(`About ${Math.round(s.litShare * 100)}% of exposed segments look lit (OSM coverage ${Math.round(s.tagged * 100)}%).`);
      if (s.outages) findings.push(`${s.outages} street-light outage report(s) along the way in the last 45 days.`);
    }
    if (dark.level === 0) findings.push('Daylight at departure, so lighting barely affects the score.');
    perRoute[c.id] = { risk: Math.round(s.risk), level: levelOf(s.risk), findings };
  }

  const both = osmR.status === 'fulfilled' && outR.status === 'fulfilled';
  const evidence = {
    sky: dark.label,
    sunElevationDeg: Math.round(dark.elevation),
    taggedStreetSegmentsNearby: wayCount,
    outageReports45d: outageCount,
    perRoute: Object.fromEntries(Object.entries(perRoute).map(([k, v]) => [k, { risk: v.risk, findings: v.findings }])),
  };
  const fallback =
    dark.level === 0
      ? 'It is daylight at departure, so lighting is a minor factor.'
      : `It will be ${dark.label} at departure. ${outageCount} street-light outage report(s) near these routes in the last 45 days; poorly lit stretches are penalized.`;
  const narrative = await agentNarrative('Lighting Agent', evidence, fallback);
  const dataUsed = [
    { label: 'Sky at departure', value: `${capital(dark.label)} (sun ${Math.round(dark.elevation)}° above horizon), computed from time + location` },
    {
      label: 'Street lighting (OpenStreetMap)',
      value: osmR.status === 'fulfilled' ? `${wayCount} tagged street segments along the routes: ${litYes} lit, ${litNo} unlit` : 'Could not be loaded',
    },
    {
      label: 'Light outage reports (NYC 311)',
      value: outR.status === 'fulfilled' ? `${outageCount} in the last 45 days near the routes (${outageOpen} still open)` : 'Could not be loaded',
    },
    { label: 'Untagged streets', value: `Assumed ${Math.round(DEFAULT_LIT * 100)}% lit (most NYC streets are)` },
    { label: 'How it is used', value: 'Unlit share + nearby outages per walking/waiting stretch, multiplied by how dark it is. In daylight the score is ~0.' },
  ];
  return {
    dataUsed,
    fetchedAt: new Date().toISOString(),
    id: 'lighting',
    name: 'Lighting Agent',
    status: both ? 'live' : 'partial',
    perRoute,
    summary: narrative.text,
    summaryBy: narrative.by,
    evidence,
    sources,
    caveat: 'OpenStreetMap lighting tags are incomplete; untagged streets are assumed mostly lit.',
  };
}
