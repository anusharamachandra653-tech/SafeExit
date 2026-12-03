// Builds candidate trip options for an origin/destination pair.
//
// Real road/footpath geometry comes from the FOSSGIS OSRM servers (OpenStreetMap data).
// Subway and Roosevelt Island Tram options are ESTIMATES: stations come from OpenStreetMap,
// walking legs are real OSRM routes, and ride/wait times are modeled (no live MTA schedule).

import { config } from './config.js';
import { fetchJson } from './http.js';
import { haversine, lineLength } from './geo.js';
import { overpass } from './opendata.js';
import { nyParts } from './time.js';

const PROFILES = {
  walk: 'routed-foot/route/v1/foot',
  bike: 'routed-bike/route/v1/bike',
  car: 'routed-car/route/v1/driving',
};

const osrmCache = new Map();

export async function osrmRoute(kind, from, to, { alternatives = false } = {}) {
  const key = `${kind}|${from.join(',')}|${to.join(',')}|${alternatives}`;
  if (osrmCache.has(key)) return osrmCache.get(key);
  const coords = `${from[1].toFixed(6)},${from[0].toFixed(6)};${to[1].toFixed(6)},${to[0].toFixed(6)}`;
  const url =
    `${config.osrmBase}/${PROFILES[kind]}/${coords}` +
    `?overview=full&geometries=geojson&steps=true&alternatives=${alternatives ? 'true' : 'false'}`;
  const promise = fetchJson(url, { headers: { 'User-Agent': config.userAgent } }, 12000).then((data) => {
    if (data.code !== 'Ok' || !data.routes?.length) throw new Error(`OSRM ${kind}: ${data.code || 'no route'}`);
    return data.routes.map((r) => ({
      coords: r.geometry.coordinates.map(([lon, lat]) => [lat, lon]),
      distanceM: r.distance,
      durationMin: r.duration / 60,
      steps: (r.legs?.[0]?.steps || []).map(stepToInstruction).filter(Boolean),
    }));
  });
  osrmCache.set(key, promise);
  promise.catch(() => osrmCache.delete(key));
  if (osrmCache.size > 200) osrmCache.delete(osrmCache.keys().next().value);
  return promise;
}

function stepToInstruction(step) {
  const m = step.maneuver || {};
  const name = step.name || 'the path';
  const mod = m.modifier ? ` ${m.modifier}` : '';
  let text;
  switch (m.type) {
    case 'depart':
      text = `Head ${bearingWord(m.bearing_after)} on ${name}`;
      break;
    case 'arrive':
      text = 'Arrive at your destination';
      break;
    case 'turn':
    case 'end of road':
    case 'fork':
      text = `Turn${mod} onto ${name}`;
      break;
    case 'continue':
    case 'new name':
      text = `Continue on ${name}`;
      break;
    case 'roundabout':
    case 'rotary':
      text = `Take the roundabout onto ${name}`;
      break;
    default:
      text = `${capitalize(m.type || 'Continue')}${mod} on ${name}`;
  }
  const loc = m.location ? [m.location[1], m.location[0]] : null;
  return { text, distanceM: Math.round(step.distance || 0), location: loc };
}

const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function bearingWord(b = 0) {
  const dirs = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
  return dirs[Math.round(((b % 360) + 360) % 360 / 45) % 8];
}

// ---- Stations from OpenStreetMap ----------------------------------------

export async function findStations(origin, dest, radius = 900) {
  const around = (p, r = radius) => `(around:${r},${p[0].toFixed(5)},${p[1].toFixed(5)})`;
  const both = (filter, r) => `${filter}${around(origin, r)};\n  ${filter}${around(dest, r)};`;
  // nwr = nodes, ways and relations: some stations are mapped as buildings, not points.
  const q = `[out:json][timeout:15];
(
  ${both('nwr["railway"="station"]["station"="subway"]')}
  ${both('nwr["public_transport"="station"]["subway"="yes"]')}
  ${both('nwr["aerialway"="station"]')}
  ${both('nwr["amenity"="ferry_terminal"]', 1100)}
);
out center tags;`;
  const data = await overpass(q, 15000);
  const stations = [];
  for (const el of data.elements || []) {
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const t = el.tags || {};
    const kind = t.aerialway === 'station' ? 'tram' : t.amenity === 'ferry_terminal' ? 'ferry' : 'subway';
    const name = t.name || { tram: 'Tram station', ferry: 'Ferry landing', subway: 'Subway station' }[kind];
    // De-duplicate by kind + location (two different stations can share a name, e.g. both tram ends).
    if (stations.some((s) => s.kind === kind && haversine([s.lat, s.lon], [lat, lon]) < 120)) continue;
    stations.push({ id: el.id, kind, name, lat, lon, lines: parseLines(t.route_ref || t['subway:lines'] || t.line || ''), source: 'osm' });
  }
  return stations;
}

function parseLines(s) {
  return String(s)
    .split(/[;,/ ]+/)
    .map((x) => x.trim().toUpperCase())
    .filter(Boolean);
}

// Built-in backup for when the Overpass service is down or slow (approximate locations).
// Covers the demo corridor plus a few major hubs; Overpass results are preferred when available.
export const BUILTIN_STATIONS = [
  { kind: 'tram', name: 'Roosevelt Island Tram (island)', lat: 40.7570, lon: -73.9538, lines: [] },
  { kind: 'tram', name: 'Roosevelt Island Tram (2 Av & 60 St)', lat: 40.7613, lon: -73.9643, lines: [] },
  { kind: 'subway', name: 'Roosevelt Island', lat: 40.7592, lon: -73.9530, lines: ['F'] },
  { kind: 'subway', name: 'Lexington Av/63 St', lat: 40.7646, lon: -73.9663, lines: ['F', 'Q'] },
  { kind: 'subway', name: 'Lexington Av/59 St', lat: 40.7626, lon: -73.9676, lines: ['N', 'R', 'W', '4', '5', '6'] },
  { kind: 'subway', name: '21 St-Queensbridge', lat: 40.7541, lon: -73.9425, lines: ['F'] },
  { kind: 'subway', name: 'Queensboro Plaza', lat: 40.7509, lon: -73.9402, lines: ['N', 'W', '7'] },
  { kind: 'subway', name: 'Grand Central-42 St', lat: 40.7527, lon: -73.9772, lines: ['4', '5', '6', '7', 'S'] },
  { kind: 'subway', name: 'Times Sq-42 St', lat: 40.7559, lon: -73.9871, lines: ['N', 'Q', 'R', 'W', '1', '2', '3', '7', 'S'] },
  { kind: 'subway', name: '14 St-Union Sq', lat: 40.7356, lon: -73.9906, lines: ['N', 'Q', 'R', 'W', '4', '5', '6', 'L'] },
  // NYC Ferry landings (approximate). Lines: AST = Astoria route, ER = East River, SV = Soundview.
  { kind: 'ferry', name: 'Roosevelt Island ferry landing', lat: 40.7578, lon: -73.9502, lines: ['AST'] },
  { kind: 'ferry', name: 'Astoria ferry landing', lat: 40.7721, lon: -73.9372, lines: ['AST'] },
  { kind: 'ferry', name: 'Long Island City ferry landing', lat: 40.7447, lon: -73.9585, lines: ['AST', 'ER'] },
  { kind: 'ferry', name: 'East 34th St ferry landing', lat: 40.7439, lon: -73.9708, lines: ['AST', 'ER', 'SV'] },
  { kind: 'ferry', name: 'East 90th St ferry landing', lat: 40.7775, lon: -73.9441, lines: ['AST', 'SV'] },
  { kind: 'ferry', name: 'Wall St / Pier 11 ferry landing', lat: 40.7033, lon: -74.0059, lines: ['AST', 'ER', 'SV'] },
];

export async function stationsWithFallback(origin, dest) {
  const near = (s, p) => haversine(p, [s.lat, s.lon]) <= (s.kind === 'ferry' ? 1100 : 950);
  let osm = [];
  let note = null;
  try {
    osm = await findStations(origin, dest);
  } catch (err) {
    note = 'Station locations came from SafeExit\'s built-in station list (the live OpenStreetMap service was busy).';
  }
  // Fill in, per mode, whatever OpenStreetMap missed (e.g. the tram ends).
  const hasKindBothEnds = (kind) => osm.some((s) => s.kind === kind && near(s, origin)) && osm.some((s) => s.kind === kind && near(s, dest));
  const extra = BUILTIN_STATIONS.filter(
    (s) =>
      !hasKindBothEnds(s.kind) &&
      (near(s, origin) || near(s, dest)) &&
      !osm.some((o) => o.kind === s.kind && haversine([o.lat, o.lon], [s.lat, s.lon]) < 150),
  ).map((s) => ({ ...s, source: 'builtin' }));
  if (extra.length && !note) note = 'Some station locations came from SafeExit\'s built-in station list.';
  return { stations: [...osm, ...extra], note };
}

// ---- Modeled transit timing --------------------------------------------

export function subwayWaitMin(hour) {
  if (hour >= 6 && hour < 21) return 5;
  if (hour >= 21 || hour < 1) return 8;
  return 12; // overnight service is much less frequent
}

// Roosevelt Island Tram approximate schedule (verify before relying on it).
export function tramStatus(hour, weekday) {
  const weekend = weekday === 'Fri' || weekday === 'Sat';
  const closesAt = weekend ? 3.5 : 2;
  const running = hour >= 6 || hour < closesAt;
  const wait = hour >= 7 && hour < 21 ? 5 : 8;
  return { running, wait };
}

// NYC Ferry runs roughly 6:30 AM–10 PM; boats every 20–50 min (Staten Island Ferry runs 24/7).
export function ferryStatus(hour, name = '') {
  const allDay = /whitehall|st\.? george|staten/i.test(name);
  const running = allDay || (hour >= 6 && hour < 22);
  return { running, wait: allDay ? (hour >= 6 && hour < 21 ? 10 : 20) : 15, free: allDay };
}

const WALK_MPS = 1.3;

export function estimatePair(origin, dest, a, b, hour, weekday) {
  const walk1 = haversine(origin, [a.lat, a.lon]) * 1.25;
  const walk2 = haversine([b.lat, b.lon], dest) * 1.25;
  const ride = haversine([a.lat, a.lon], [b.lat, b.lon]);
  let wait;
  let rideMin;
  let transfer = 0;
  const notes = [];
  if (a.kind === 'tram') {
    const st = tramStatus(hour, weekday);
    if (!st.running) return null;
    wait = st.wait;
    rideMin = (ride * 1.1) / (16 / 3.6) / 60;
  } else if (a.kind === 'ferry') {
    const st = ferryStatus(hour, a.name);
    if (!st.running) return null;
    if (a.lines.length && b.lines.length && !a.lines.some((l) => b.lines.includes(l))) return null; // different ferry routes
    wait = st.wait;
    rideMin = (ride * 1.3) / (25 / 3.6) / 60 + 2; // includes docking time
    if (!a.lines.length || !b.lines.length) notes.push('Ferry route connection not verified; check the NYC Ferry app.');
  } else {
    wait = subwayWaitMin(hour);
    rideMin = (ride * 1.25) / (27 / 3.6) / 60;
    if (a.lines.length && b.lines.length) {
      if (!a.lines.some((l) => b.lines.includes(l))) {
        transfer = 7;
        notes.push('Likely needs a transfer (no shared line in OpenStreetMap tags).');
      }
    } else {
      notes.push('Line connection not verified; check the MTA app.');
    }
  }
  const total = (walk1 + walk2) / WALK_MPS / 60 + wait + rideMin + transfer;
  return { a, b, walk1, walk2, ride, wait, rideMin, transfer, total, notes };
}

export function choosePairs(origin, dest, stations, hour, weekday) {
  const out = [];
  for (const kind of ['subway', 'tram', 'ferry']) {
    const radius = kind === 'ferry' ? 1100 : 950;
    const starts = stations.filter((s) => s.kind === kind && haversine(origin, [s.lat, s.lon]) <= radius);
    const ends = stations.filter((s) => s.kind === kind && haversine(dest, [s.lat, s.lon]) <= radius);
    const pairs = [];
    for (const a of starts) {
      for (const b of ends) {
        // Compare locations, not names: both tram stations are called "Roosevelt Island Tramway".
        if (haversine([a.lat, a.lon], [b.lat, b.lon]) < 700) continue;
        const est = estimatePair(origin, dest, a, b, hour, weekday);
        if (est) pairs.push(est);
      }
    }
    pairs.sort((x, y) => x.total - y.total);
    // At most 2 subway options and 1 tram / ferry option, with distinct boarding stations where possible.
    const limit = kind === 'subway' ? 2 : 1;
    const used = new Set();
    for (const p of pairs) {
      if (out.filter((o) => o.a.kind === kind).length >= limit) break;
      if (used.has(p.a.name) && pairs.length > limit) continue;
      used.add(p.a.name);
      out.push(p);
    }
  }
  return out;
}

// ---- Fares --------------------------------------------------------------

export function rideshareFare(distanceM, durationMin) {
  const miles = distanceM / 1609.34;
  const base = (3.5 + 2.0 * miles + 0.55 * durationMin) * 1.11;
  const mid = Math.max(10, base);
  return { low: round(mid * 0.85), high: round(mid * 1.3), estimate: true };
}

const round = (n) => Math.round(n * 100) / 100;

// ---- Assemble all candidates ------------------------------------------

export async function buildCandidates(origin, dest, when = new Date()) {
  const { hour, weekday } = nyParts(when);
  const direct = haversine(origin, dest);
  const warnings = [];
  const notices = [];
  const candidates = [];

  const settle = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, e }));

  const [walkR, bikeR, carR, stationsR] = await Promise.all([
    direct <= 6000 ? settle(osrmRoute('walk', origin, dest)) : Promise.resolve({ ok: false, e: new Error('too far to walk') }),
    direct <= 12000 ? settle(osrmRoute('bike', origin, dest)) : Promise.resolve({ ok: false, e: new Error('too far to bike') }),
    settle(osrmRoute('car', origin, dest)),
    settle(stationsWithFallback(origin, dest)),
  ]);

  if (walkR.ok) {
    const r = walkR.v[0];
    if (r.durationMin <= 75) {
      candidates.push({
        id: 'walk',
        mode: 'walk',
        label: 'Walk',
        durationMin: r.durationMin,
        distanceM: r.distanceM,
        cost: { low: 0, high: 0 },
        legs: [{ type: 'walk', coords: r.coords, durationMin: r.durationMin, distanceM: r.distanceM, label: 'Walk the whole way' }],
        steps: r.steps,
        notes: [],
      });
    }
  } else if (direct <= 6000) warnings.push(`Walking route unavailable: ${walkR.e.message}`);

  if (bikeR.ok) {
    const r = bikeR.v[0];
    const dur = r.durationMin + 4;
    candidates.push({
      id: 'bike',
      mode: 'bike',
      label: 'Bike share',
      durationMin: dur,
      distanceM: r.distanceM,
      cost: { low: config.fareBikeShare, high: config.fareBikeShare },
      legs: [
        { type: 'wait', coords: [origin], durationMin: 4, distanceM: 0, label: 'Unlock a bike (dock availability not checked)' },
        { type: 'bike', coords: r.coords, durationMin: r.durationMin, distanceM: r.distanceM, label: 'Ride' },
      ],
      steps: r.steps,
      notes: ['Bike-share dock availability is not checked.', 'Fare is a configured estimate.'],
    });
  } else if (direct <= 12000) warnings.push(`Bike route unavailable: ${bikeR.e.message}`);

  if (carR.ok) {
    const r = carR.v[0];
    const pickup = hour >= 22 || hour < 5 ? 7 : 5;
    const fare = rideshareFare(r.distanceM, r.durationMin);
    candidates.push({
      id: 'rideshare',
      mode: 'rideshare',
      label: 'Rideshare (Lyft/Uber)',
      durationMin: r.durationMin + pickup,
      distanceM: r.distanceM,
      cost: fare,
      legs: [
        { type: 'wait', coords: [origin], durationMin: pickup, distanceM: 0, label: 'Wait indoors, step out when the car arrives', sheltered: true },
        { type: 'car', coords: r.coords, durationMin: r.durationMin, distanceM: r.distanceM, label: 'Ride' },
      ],
      steps: r.steps,
      notes: ['No live traffic or price quote: drive time is OSRM free-flow, fare is a modeled range.', 'Booking is not connected yet.'],
    });
  } else warnings.push(`Driving route unavailable: ${carR.e.message}`);

  if (stationsR.ok) {
    if (stationsR.v.note) notices.push(stationsR.v.note);
    const pairs = choosePairs(origin, dest, stationsR.v.stations, hour, weekday);
    const transit = await Promise.all(pairs.map((p, i) => settle(buildTransit(origin, dest, p, i))));
    for (const t of transit) if (t.ok) candidates.push(t.v);
    if (!pairs.length) warnings.push('No subway or tram stations found near both ends (or the tram is closed at this hour).');
  } else warnings.push(`Transit stations unavailable: ${stationsR.e.message}`);

  return { candidates, warnings, notices, context: { hour, weekday, directDistanceM: direct } };
}

async function buildTransit(origin, dest, p, index) {
  const a = [p.a.lat, p.a.lon];
  const b = [p.b.lat, p.b.lon];
  const [w1, w2] = await Promise.all([
    osrmRoute('walk', origin, a).catch(() => null),
    osrmRoute('walk', b, dest).catch(() => null),
  ]);
  const walkLeg = (r, from, to, label) =>
    r
      ? { type: 'walk', coords: r[0].coords, durationMin: r[0].durationMin, distanceM: r[0].distanceM, label }
      : {
          type: 'walk',
          coords: [from, to],
          durationMin: (haversine(from, to) * 1.25) / WALK_MPS / 60,
          distanceM: haversine(from, to) * 1.25,
          label,
          approximate: true,
        };
  const isTram = p.a.kind === 'tram';
  const isFerry = p.a.kind === 'ferry';
  const rideType = p.a.kind;
  const rideName = isTram ? 'Roosevelt Island Tram' : isFerry ? 'Ferry' : 'Subway';
  const legs = [
    walkLeg(w1, origin, a, `Walk to ${p.a.name}`),
    { type: 'wait', coords: [a], durationMin: p.wait, distanceM: 0, label: `Wait at ${p.a.name} (modeled)` },
  ];
  if (p.transfer) {
    legs.push({ type: 'wait', coords: [a], durationMin: p.transfer, distanceM: 0, label: 'Transfer allowance (modeled)' });
  }
  legs.push({
    type: rideType,
    coords: [a, b],
    durationMin: p.rideMin,
    distanceM: p.ride,
    label: p.a.name === p.b.name ? `${rideName} across` : `${rideName} ${p.a.name} → ${p.b.name}${!isFerry && p.a.lines.length ? ` (${p.a.lines.join('/')})` : ''}`,
    approximate: true,
  });
  legs.push(walkLeg(w2, b, dest, `Walk from ${p.b.name}`));
  const durationMin = legs.reduce((s, l) => s + l.durationMin, 0);
  const distanceM = legs.reduce((s, l) => s + l.distanceM, 0);
  const steps = [
    ...(w1 ? w1[0].steps.filter((s) => !s.text.startsWith('Arrive')) : []),
    { text: `Take the ${rideName.toLowerCase()} from ${p.a.name} to ${p.b.name}`, distanceM: Math.round(p.ride), location: a },
    ...(w2 ? w2[0].steps : []),
  ];
  return {
    id: `${rideType}-${index}`,
    mode: rideType,
    label: isTram ? 'Roosevelt Island Tram + walk' : isFerry ? `NYC Ferry from ${p.a.name.replace(/ ferry landing/i, '')}` : `Subway via ${p.a.name}`,
    durationMin,
    distanceM,
    cost: isFerry
      ? ferryStatus(12, p.a.name).free ? { low: 0, high: 0 } : { low: config.fareFerry, high: config.fareFerry }
      : { low: config.fareSubway, high: config.fareSubway },
    legs,
    steps,
    notes: [
      'Wait and ride times are modeled from typical service, not the live MTA schedule.',
      ...(isTram ? ['Tram hours are approximate; check RIOC before late trips.'] : []),
      ...(isFerry ? ['Ferry times are approximate; check the NYC Ferry app for the next boat.'] : []),
      ...p.notes,
    ],
  };
}

export function routeGeometry(candidate) {
  return candidate.legs.flatMap((l) => l.coords);
}

export function exposure(candidate) {
  // Minutes spent outside a vehicle (walking, biking, waiting).
  let outdoor = 0;
  for (const l of candidate.legs) if (l.type === 'walk' || l.type === 'bike' || l.type === 'wait') outdoor += l.durationMin;
  return { outdoorMin: outdoor, totalMin: candidate.durationMin, lengthM: lineLength(routeGeometry(candidate)) };
}
