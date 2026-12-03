// Shared helpers for the specialist agents.

import { samplePolyline, thin } from '../geo.js';
import { claude, claudeAvailable } from '../claude.js';
import { config } from '../config.js';
import { overpass, aroundLine } from '../opendata.js';

export const clamp = (n, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, n));

export function levelOf(risk) {
  if (risk == null) return 'unknown';
  if (risk < 25) return 'low';
  if (risk < 55) return 'moderate';
  return 'high';
}

// How much each kind of leg exposes the rider to street conditions, per agent.
export const EXPOSURE = {
  crime: { walk: 1, bike: 0.6, wait: 1, car: 0, subway: 0, tram: 0, ferry: 0, bus: 0 },
  lighting: { walk: 1, bike: 0.8, wait: 1, car: 0, subway: 0, tram: 0, ferry: 0, bus: 0 },
  crowd: { walk: 1, bike: 0.5, wait: 1, car: 0, subway: 0, tram: 0, ferry: 0, bus: 0 },
};

export function legWeight(agent, leg) {
  const w = EXPOSURE[agent][leg.type] ?? 0;
  return leg.sheltered ? w * 0.2 : w;
}

// Samples along every exposed leg, each carrying its share of the leg's minutes.
export function exposedSamples(candidate, agent, step = 75) {
  const out = [];
  candidate.legs.forEach((leg, legIndex) => {
    const w = legWeight(agent, leg);
    if (w <= 0) return;
    const pts = leg.coords.length > 1 ? samplePolyline(leg.coords, step) : leg.coords;
    const minutes = leg.durationMin / Math.max(1, pts.length);
    for (const p of pts) out.push({ point: p, legIndex, legType: leg.type, weight: w, minutes });
  });
  return out;
}

export function exposedMinutes(candidate, agent) {
  return candidate.legs.reduce((s, l) => s + l.durationMin * legWeight(agent, l), 0);
}

// One Overpass request shared by the lighting and crowd agents (avoids rate limits).
export function createSharedContext(candidates) {
  let osmPromise = null;
  return {
    osm() {
      if (!osmPromise) osmPromise = fetchOsmContext(candidates);
      return osmPromise;
    },
  };
}

async function fetchOsmContext(candidates) {
  const lines = [];
  for (const c of candidates) {
    for (const leg of c.legs) {
      if (leg.type !== 'walk' && leg.type !== 'bike') continue;
      if (leg.coords.length < 2) continue;
      lines.push(thin(samplePolyline(leg.coords, 60), 40));
    }
    for (const leg of c.legs) if (leg.type === 'wait' && !leg.sheltered) lines.push([leg.coords[0]]);
  }
  if (!lines.length) return { ways: [], pois: [] };
  const lit = lines.map((l) => `way["highway"]["lit"]${aroundLine(25, l)};`).join('\n');
  const poiRe = '^(bar|pub|restaurant|cafe|fast_food|nightclub|pharmacy|fuel|police|hospital)$';
  const shopRe = '^(convenience|supermarket|kiosk|alcohol|deli)$';
  const pois = lines
    .map((l) => `node["amenity"~"${poiRe}"]${aroundLine(80, l)};\nnode["shop"~"${shopRe}"]${aroundLine(80, l)};`)
    .join('\n');
  const q = `[out:json][timeout:25];\n(\n${lit}\n);\nout tags center;\n(\n${pois}\n);\nout body;`;
  const data = await overpass(q, 25000);
  const ways = [];
  const poisOut = [];
  for (const el of data.elements || []) {
    if (el.type === 'way' && el.center) {
      ways.push({ lat: el.center.lat, lon: el.center.lon, lit: el.tags?.lit, highway: el.tags?.highway });
    } else if (el.type === 'node') {
      const t = el.tags || {};
      poisOut.push({ lat: el.lat, lon: el.lon, kind: t.amenity || t.shop, hours: t.opening_hours || '', name: t.name || '' });
    }
  }
  return { ways, pois: poisOut };
}

// Optional short natural-language write-up from a small Claude model.
export async function agentNarrative(agentName, facts, fallback) {
  if (!config.agentSummaries || !claudeAvailable()) return { text: fallback, by: 'template' };
  try {
    const { text } = await claude({
      model: config.agentModel,
      maxTokens: 160,
      timeoutMs: 12000,
      system:
        `You are the ${agentName} inside SafeExit, a NYC trip-safety assistant. ` +
        'Write at most two short sentences for a rider about to travel. Use ONLY the facts given. ' +
        'Never invent numbers, never call a neighborhood dangerous, and say plainly when data is missing or estimated.',
      messages: [{ role: 'user', content: JSON.stringify(facts) }],
    });
    return { text: text || fallback, by: 'claude' };
  } catch {
    return { text: fallback, by: 'template' };
  }
}

export function timed(fn) {
  return async (...args) => {
    const t0 = Date.now();
    const result = await fn(...args);
    return { ...result, ms: Date.now() - t0 };
  };
}
