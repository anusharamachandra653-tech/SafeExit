import { test } from 'node:test';
import assert from 'node:assert/strict';
import { haversine, samplePolyline, lineLength, projectOnLine, pointAlong, buildGrid, bboxOf } from '../lib/geo.js';
import { solarElevation, darknessLevel, hourDistance, nyParts } from '../lib/time.js';
import { weatherSeverity, routeWeatherRisk } from '../lib/agents/weather.js';
import { incidentWeight, scoreRouteCrime } from '../lib/agents/crime.js';
import { scoreRouteLighting } from '../lib/agents/lighting.js';
import { scoreRouteCrowd, timeBand } from '../lib/agents/crowd.js';
import { rankCandidates, normalizeProfile, conditionsContext, effectiveSafetyPriority } from '../lib/scoring.js';
import { applyFeedback, memoryNotes } from '../lib/learning.js';
import { estimatePair, tramStatus, rideshareFare, choosePairs, ferryStatus, BUILTIN_STATIONS } from '../lib/routing.js';
import { FOOTFALL_FACTOR, crimeTimeBand } from '../lib/agents/crime.js';
import { policyFor } from '../lib/policy.js';
import { extractJson } from '../lib/claude.js';

const A = [40.7556, -73.9557];
const B = [40.7596, -73.9612];
const walkLine = [A, [40.757, -73.958], [40.7585, -73.96], B];

const cand = (id, mode, legs) => ({ id, mode, label: id, durationMin: legs.reduce((s, l) => s + l.durationMin, 0), cost: { low: 0, high: 0 }, legs, notes: [] });
const walkC = cand('walk', 'walk', [{ type: 'walk', coords: walkLine, durationMin: 20, distanceM: lineLength(walkLine) }]);
const carC = cand('rideshare', 'rideshare', [
  { type: 'wait', coords: [A], durationMin: 5, sheltered: true },
  { type: 'car', coords: walkLine, durationMin: 10 },
]);
carC.cost = { low: 14, high: 21 };

test('geo basics', () => {
  const d = haversine(A, B);
  assert.ok(d > 550 && d < 700, `distance ${d}`);
  const s = samplePolyline(walkLine, 50);
  assert.ok(s.length >= Math.floor(lineLength(walkLine) / 50));
  assert.deepEqual(s[0], A);
  assert.deepEqual(s[s.length - 1], B);
  const mid = pointAlong(walkLine, lineLength(walkLine) / 2);
  const proj = projectOnLine(mid, walkLine);
  assert.ok(proj.distance < 1);
  assert.ok(Math.abs(proj.along - lineLength(walkLine) / 2) < 5);
  const grid = buildGrid([{ lat: A[0], lon: A[1] }, { lat: B[0], lon: B[1] }]);
  assert.equal(grid.near(A[0], A[1], 50).length, 1);
  const bb = bboxOf([A, B], 100);
  assert.ok(bb.south < A[0] && bb.north > B[0]);
});

test('sun position: NYC noon is light, midnight is dark', () => {
  const noon = new Date('2026-12-03T17:00:00Z'); // 12:00 EST
  const midnight = new Date('2026-12-04T05:00:00Z');
  assert.ok(solarElevation(noon, A[0], A[1]) > 20);
  assert.equal(darknessLevel(midnight, A[0], A[1]).level, 1);
  assert.equal(nyParts(noon).hour, 12);
  assert.equal(hourDistance(23, 1), 2);
});

test('weather severity and exposure', () => {
  const calm = weatherSeverity({ weather_code: 1, precipitation: 0, precipitation_probability: 5, snowfall: 0, apparent_temperature: 50, wind_gusts_10m: 8, visibility: 20000 });
  assert.equal(calm.severity, 0);
  const storm = weatherSeverity({ weather_code: 95, precipitation: 8, precipitation_probability: 90, snowfall: 0, apparent_temperature: 60, wind_gusts_10m: 40, visibility: 5000 });
  assert.ok(storm.severity >= 80);
  assert.ok(routeWeatherRisk(walkC, storm.severity).risk > routeWeatherRisk(carC, storm.severity).risk);
});

test('crime weighting prefers street violence at similar hour', () => {
  const street = incidentWeight({ ofns_desc: 'ROBBERY', law_cat_cd: 'FELONY', prem_typ_desc: 'STREET', cmplnt_fr_tm: '23:10:00' }, 23);
  const home = incidentWeight({ ofns_desc: 'ROBBERY', law_cat_cd: 'FELONY', prem_typ_desc: 'RESIDENCE - APT. HOUSE', cmplnt_fr_tm: '23:10:00' }, 23);
  const morning = incidentWeight({ ofns_desc: 'ROBBERY', law_cat_cd: 'FELONY', prem_typ_desc: 'STREET', cmplnt_fr_tm: '09:00:00' }, 23);
  assert.ok(street > home && street > morning);
  const items = samplePolyline(walkLine, 40).map(([lat, lon], i) => ({ lat, lon, _i: i, _w: 3, _personal: true }));
  const grid = buildGrid(items);
  const w = scoreRouteCrime(walkC, grid, 23);
  const c = scoreRouteCrime(carC, grid, 23);
  assert.ok(w.risk > c.risk, `walk ${w.risk} vs car ${c.risk}`);
});

test('lighting only matters in the dark, and unlit is worse', () => {
  const unlit = buildGrid(samplePolyline(walkLine, 40).map(([lat, lon]) => ({ lat, lon, lit: 'no' })));
  const lit = buildGrid(samplePolyline(walkLine, 40).map(([lat, lon]) => ({ lat, lon, lit: 'yes' })));
  const darkUnlit = scoreRouteLighting(walkC, { darkness: 1, litGrid: unlit, outageGrid: null }).risk;
  const darkLit = scoreRouteLighting(walkC, { darkness: 1, litGrid: lit, outageGrid: null }).risk;
  const day = scoreRouteLighting(walkC, { darkness: 0, litGrid: unlit, outageGrid: null }).risk;
  assert.ok(darkUnlit > darkLit);
  assert.equal(day, 0);
});

test('crowd: empty streets at night score worse than busy ones', () => {
  const busy = buildGrid(samplePolyline(walkLine, 30).map(([lat, lon]) => ({ lat, lon, kind: 'bar', hours: '' })));
  const empty = scoreRouteCrowd(walkC, { poiGrid: buildGrid([]), hour: 1 }).risk;
  const lively = scoreRouteCrowd(walkC, { poiGrid: busy, hour: 1 }).risk;
  assert.ok(empty > lively);
  assert.equal(timeBand(1), 'late-night');
});

test('ranking respects budget, avoid list and missing data', () => {
  const agents = [
    { id: 'crime', perRoute: { walk: { risk: 60 }, rideshare: { risk: 5 } } },
    { id: 'weather', perRoute: { walk: { risk: null }, rideshare: { risk: null } } },
  ];
  const r1 = rankCandidates([walkC, carC], agents, { safetyPriority: 0.9 });
  assert.equal(r1.ranking[0].id, 'rideshare');
  const r2 = rankCandidates([walkC, carC], agents, { safetyPriority: 0.9, budget: 5 });
  assert.equal(r2.ranking[0].id, 'walk');
  assert.ok(r2.ranking.find((r) => r.id === 'rideshare').overBudget);
  const r3 = rankCandidates([walkC, carC], agents, { avoidModes: ['rideshare'] });
  assert.equal(r3.ranking.length, 1);
});

test('feedback learning moves weights and balance, with a floor', () => {
  const base = normalizeProfile({});
  const { profile, changes } = applyFeedback(base, { safetyRating: 2, tradeoff: 'felt_unsafe', mattered: ['lighting'] }, { mode: 'walk', factors: { lighting: 80, crime: 10 } });
  assert.ok(profile.weights.lighting > base.weights.lighting);
  assert.ok(profile.safetyPriority > base.safetyPriority);
  assert.equal(profile.trips, 1);
  assert.ok(changes.length > 0);
  const sum = Object.values(profile.weights).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 1) < 0.01);
  let p = base;
  assert.ok(profile.modeAffinity.walk < 0, 'low rating lowers that mode');
  for (let i = 0; i < 30; i++) p = applyFeedback(p, { safetyRating: 5, tradeoff: 'too_slow', mattered: ['crime'] }, { mode: 'tram' }).profile;
  assert.ok(p.modeAffinity.tram <= 1 && p.modeAffinity.tram > 0.5);
  assert.ok(p.weights.weather >= 0.04);
  assert.ok(p.safetyPriority >= 0.35);
  assert.equal(memoryNotes([{ mode: 'tram', timeBand: 'evening', safetyRating: 4, mattered: ['lighting'] }]).length, 1);
});

test('transit estimates and fares', () => {
  const a = { kind: 'tram', name: 'Roosevelt Island', lat: 40.7573, lon: -73.9536, lines: [] };
  const b = { kind: 'tram', name: 'Manhattan', lat: 40.7613, lon: -73.9645, lines: [] };
  const e = estimatePair(A, B, a, b, 14, 'Wed');
  assert.ok(e.total > 8 && e.total < 30, `tram total ${e.total}`);
  assert.equal(estimatePair(A, B, a, b, 4, 'Wed'), null); // tram closed at 4am
  assert.equal(tramStatus(2.5, 'Sat').running, true);
  const fare = rideshareFare(5000, 15);
  assert.ok(fare.low >= 10 && fare.high > fare.low);
});

test('extractJson handles fenced and bare JSON', () => {
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('Sure: {"b":2} done'), { b: 2 });
  assert.equal(extractJson('nope'), null);
});


// ---- Condition-aware weighting (the "always rideshare" fix) ----------------
const mk = (id, mode, minutes, cost) => ({ id, mode, label: id, durationMin: minutes, cost: { low: cost[0], high: cost[1] }, legs: [], notes: [] });
const OPTIONS = [
  mk('tram', 'tram', 18, [3, 3]),
  mk('subway', 'subway', 22, [3, 3]),
  mk('walk', 'walk', 65, [0, 0]),
  mk('bike', 'bike', 20, [4.99, 4.99]),
  mk('rideshare', 'rideshare', 20, [18, 27]),
];
function agentsFor(risks, { sky, severity, hour }) {
  const per = (f) => Object.fromEntries(Object.entries(risks).map(([id, r]) => [id, { risk: r[f] }]));
  return [
    { id: 'crime', perRoute: per(0), evidence: {} },
    { id: 'lighting', perRoute: per(1), evidence: { sky } },
    { id: 'crowd', perRoute: per(2), evidence: { hour } },
    { id: 'weather', perRoute: per(3), evidence: { severity } },
  ];
}

test('clear afternoon: cheap transit beats rideshare', () => {
  const agents = agentsFor(
    { tram: [20, 0, 5, 0], subway: [25, 0, 6, 0], walk: [60, 0, 10, 0], bike: [30, 0, 5, 0], rideshare: [0, 0, 0, 0] },
    { sky: 'daylight', severity: 0, hour: 14 },
  );
  const { ranking, conditions } = rankCandidates(OPTIONS, agents, {}, { hour: 14 });
  assert.equal(conditions.label, 'benign');
  assert.equal(conditions.effectiveSafetyPriority, 0.35);
  assert.equal(ranking[0].id, 'tram');
  assert.ok(ranking.findIndex((r) => r.id === 'rideshare') >= 2, ranking.map((r) => `${r.id}:${r.total}`).join(' '));
});

test('late night + rain: rideshare wins', () => {
  const agents = agentsFor(
    { tram: [30, 25, 50, 30], subway: [35, 25, 55, 30], walk: [75, 40, 70, 60], bike: [45, 35, 60, 70], rideshare: [2, 1, 2, 3] },
    { sky: 'dark', severity: 55, hour: 1 },
  );
  const { ranking, conditions } = rankCandidates(OPTIONS, agents, {}, { hour: 1 });
  assert.equal(conditions.label, 'demanding');
  assert.ok(conditions.effectiveSafetyPriority >= 0.8);
  assert.equal(ranking[0].id, 'rideshare', ranking.map((r) => `${r.id}:${r.total}`).join(' '));
});

test('dark but dry evening with low risks still favors transit', () => {
  const agents = agentsFor(
    { tram: [15, 10, 20, 0], subway: [20, 10, 20, 0], walk: [60, 30, 40, 0], bike: [30, 20, 30, 0], rideshare: [1, 0, 1, 0] },
    { sky: 'dark', severity: 5, hour: 19 },
  );
  const { ranking } = rankCandidates(OPTIONS, agents, {}, { hour: 19 });
  assert.equal(ranking[0].id, 'tram', ranking.map((r) => `${r.id}:${r.total}`).join(' '));
});

test('busy daytime streets: moderate crime counts still do not push to rideshare', () => {
  const agents = agentsFor(
    { tram: [45, 0, 5, 0], subway: [50, 0, 5, 0], walk: [80, 0, 10, 0], bike: [40, 0, 5, 0], rideshare: [0, 0, 0, 0] },
    { sky: 'daylight', severity: 0, hour: 16 },
  );
  const { ranking } = rankCandidates(OPTIONS, agents, {}, { hour: 16 });
  assert.notEqual(ranking[0].id, 'rideshare', ranking.map((r) => `${r.id}:${r.total}`).join(' '));
});

test('5 PM in December (dark, dry) is not treated like 1 AM', () => {
  const agents = agentsFor(
    { tram: [30, 20, 15, 0], subway: [35, 20, 15, 0], walk: [70, 35, 30, 0], bike: [40, 30, 20, 0], rideshare: [1, 0, 1, 0] },
    { sky: 'dark', severity: 0, hour: 17 },
  );
  const { ranking, conditions } = rankCandidates(OPTIONS, agents, {}, { hour: 17 });
  assert.equal(conditions.label, 'benign');
  assert.equal(ranking[0].id, 'tram', ranking.map((r) => `${r.id}:${r.total}`).join(' '));
});

test('late at night with real exposure on transit legs, a cautious rider gets rideshare', () => {
  const agents = agentsFor(
    { tram: [45, 35, 45, 0], subway: [50, 35, 50, 0], walk: [80, 50, 60, 0], bike: [55, 45, 50, 0], rideshare: [1, 0, 1, 0] },
    { sky: 'dark', severity: 0, hour: 23 },
  );
  const { ranking } = rankCandidates(OPTIONS, agents, { safetyPriority: 0.95 }, { hour: 23 });
  assert.equal(ranking[0].id, 'rideshare', ranking.map((r) => `${r.id}:${r.total}`).join(' '));
});

test('conditions context and priority mapping', () => {
  assert.equal(conditionsContext([], 14).value, 0);
  assert.equal(effectiveSafetyPriority(0.7, 0), 0.35);
  assert.equal(effectiveSafetyPriority(0.7, 1), 0.85);
});

test('feedback: unanswered trade-off does not move the balance; skipping the recommendation teaches', () => {
  const base = normalizeProfile({});
  const neutral = applyFeedback(base, { safetyRating: 3, followed: 'yes', tradeoff: null, mattered: [] }, { mode: 'tram' });
  assert.equal(neutral.profile.safetyPriority, base.safetyPriority);
  const chosePricier = applyFeedback(
    base,
    { safetyRating: 4, followed: 'no', tradeoff: null, mattered: [] },
    { mode: 'rideshare', compare: { taken: { mode: 'rideshare', cost: 25, minutes: 20, safety: 98 }, recommended: { mode: 'tram', cost: 3, minutes: 18, safety: 85 } } },
  );
  assert.ok(chosePricier.profile.safetyPriority > base.safetyPriority);
  assert.ok(chosePricier.profile.modeAffinity.rideshare > 0);
  assert.ok(chosePricier.profile.modeAffinity.tram < 0);
});

test('crime footfall factor is lower by day', () => {
  assert.ok(FOOTFALL_FACTOR[crimeTimeBand(14)] < FOOTFALL_FACTOR[crimeTimeBand(1)]);
});

// ---- Time-of-day policy -------------------------------------------------------
// Worst case for the daytime rule: transit legs look risky in the data, rideshare looks spotless.
const RISKY_TRANSIT = { tram: [70, 0, 20, 0], subway: [75, 0, 20, 0], walk: [90, 0, 30, 0], bike: [70, 0, 20, 0], rideshare: [0, 0, 0, 0] };

test('10 AM sunny: tram (rated Safe) beats rideshare even though rideshare scores safer', () => {
  const agents = agentsFor(
    { tram: [40, 0, 10, 0], subway: [45, 0, 10, 0], walk: [80, 0, 20, 0], bike: [50, 0, 10, 0], rideshare: [0, 0, 0, 0] },
    { sky: 'daylight', severity: 0, hour: 10 },
  );
  const { ranking, policy } = rankCandidates(OPTIONS, agents, { safetyPriority: 0.95 }, { hour: 10 });
  assert.equal(policy.window, 'day');
  assert.equal(ranking[0].id, 'tram', ranking.map((r) => `${r.id}:${r.total}`).join(' '));
  assert.ok(ranking.find((r) => r.id === 'rideshare').safetyScore > ranking[0].safetyScore);
});

test('daytime, but no public option is rated Safe: every option competes on the factors', () => {
  const agents = agentsFor(
    { tram: [95, 0, 60, 0], subway: [95, 0, 60, 0], walk: [99, 0, 80, 0], bike: [95, 0, 60, 0], rideshare: [0, 0, 0, 0] },
    { sky: 'daylight', severity: 0, hour: 10 },
  );
  const { ranking, policy } = rankCandidates(OPTIONS, agents, {}, { hour: 10 });
  assert.match(policy.overrideReason, /No public option is rated Safe/);
  assert.equal(ranking[0].id, 'rideshare');
});

test('every daytime hour 6 AM–3 PM recommends a public option when transit is rated Safe', () => {
  const SAFE_TRANSIT = { tram: [35, 0, 15, 0], subway: [40, 0, 15, 0], walk: [70, 0, 25, 0], bike: [45, 0, 15, 0], rideshare: [0, 0, 0, 0] };
  for (let h = 6; h < 16; h++) {
    const agents = agentsFor(SAFE_TRANSIT, { sky: h < 17 ? 'daylight' : 'dark', severity: 10, hour: h });
    const { ranking } = rankCandidates(OPTIONS, agents, {}, { hour: h });
    assert.notEqual(ranking[0].mode, 'rideshare', `hour ${h}`);
  }
});

test('every late-night hour 10 PM–5 AM recommends rideshare', () => {
  for (const h of [22, 23, 0, 1, 2, 3, 4, 5]) {
    const agents = agentsFor({ tram: [10, 5, 10, 0], subway: [10, 5, 10, 0], walk: [20, 10, 20, 0], bike: [15, 10, 15, 0], rideshare: [1, 0, 1, 0] }, { sky: 'dark', severity: 0, hour: h });
    const { ranking } = rankCandidates(OPTIONS, agents, {}, { hour: h });
    assert.equal(ranking[0].mode, 'rideshare', `hour ${h}`);
  }
});

test('late night but rideshare over budget: safest public option instead', () => {
  const agents = agentsFor({ tram: [30, 20, 40, 0], subway: [40, 25, 50, 0], walk: [80, 50, 60, 0], bike: [60, 40, 50, 0], rideshare: [1, 0, 1, 0] }, { sky: 'dark', severity: 0, hour: 23 });
  const { ranking, policy } = rankCandidates(OPTIONS, agents, { budget: 5 }, { hour: 23 });
  assert.match(policy.overrideReason, /over your budget/);
  assert.equal(ranking[0].id, 'tram');
});

test('daytime severe weather alert lets rideshare compete', () => {
  const agents = agentsFor(RISKY_TRANSIT, { sky: 'daylight', severity: 85, hour: 11 });
  agents.find((a) => a.id === 'weather').evidence.alerts = ['Blizzard Warning (Extreme)'];
  const policy = policyFor(11, agents, []);
  assert.equal(policy.preferModes, null);
  assert.match(policy.overrideReason, /Severe weather/);
});

test('evening window: data decides', () => {
  assert.equal(policyFor(21, [], []).preferModes, null);
  assert.equal(policyFor(21, [], []).window, 'evening');
});

// ---- Stations: tram name bug + ferry ---------------------------------------------
test('tram pair is found even when both stations share the same OSM name', () => {
  const stations = [
    { kind: 'tram', name: 'Roosevelt Island Tramway', lat: 40.757, lon: -73.9538, lines: [] },
    { kind: 'tram', name: 'Roosevelt Island Tramway', lat: 40.7613, lon: -73.9643, lines: [] },
  ];
  const pairs = choosePairs(A, B, stations, 10, 'Thu');
  assert.equal(pairs.filter((p) => p.a.kind === 'tram').length, 1);
  assert.equal(pairs[0].a.lat, 40.757, 'boards on the island side');
});

test('ferry: same-route landings pair up, different routes do not, night service stops', () => {
  const ri = BUILTIN_STATIONS.find((s) => /Roosevelt Island ferry/.test(s.name));
  const e34 = BUILTIN_STATIONS.find((s) => /East 34th/.test(s.name));
  const nearRi = [ri.lat + 0.002, ri.lon - 0.002];
  const nearE34 = [e34.lat + 0.003, e34.lon + 0.002];
  const day = choosePairs(nearRi, nearE34, [ri, e34], 10, 'Thu');
  assert.equal(day.filter((p) => p.a.kind === 'ferry').length, 1);
  assert.equal(choosePairs(nearRi, nearE34, [ri, e34], 23, 'Thu').length, 0, 'no NYC Ferry at 11 PM');
  const other = { ...e34, lines: ['SG'] };
  assert.equal(choosePairs(nearRi, nearE34, [ri, other], 10, 'Thu').length, 0, 'different routes');
  assert.equal(ferryStatus(3, 'Whitehall Terminal').running, true, 'Staten Island Ferry runs 24/7');
});

test('policy treats ferry as a public option', () => {
  const opts = [...OPTIONS, mk('ferry', 'ferry', 25, [4.5, 4.5])];
  const risks = { ...RISKY_TRANSIT, ferry: [5, 0, 5, 0] };
  const agents = agentsFor(risks, { sky: 'daylight', severity: 0, hour: 10 });
  const { ranking } = rankCandidates(opts, agents, {}, { hour: 10 });
  assert.equal(ranking.find((r) => r.id === 'ferry').preferred, true);
});
