import { test } from 'node:test';
import assert from 'node:assert/strict';
import { haversine, samplePolyline, lineLength, projectOnLine, pointAlong, buildGrid, bboxOf } from '../lib/geo.js';
import { solarElevation, darknessLevel, hourDistance, nyParts } from '../lib/time.js';
import { weatherSeverity, routeWeatherRisk } from '../lib/agents/weather.js';
import { incidentWeight, scoreRouteCrime } from '../lib/agents/crime.js';
import { scoreRouteLighting } from '../lib/agents/lighting.js';
import { scoreRouteCrowd, timeBand } from '../lib/agents/crowd.js';
import { rankCandidates, normalizeProfile } from '../lib/scoring.js';
import { applyFeedback, memoryNotes } from '../lib/learning.js';
import { estimatePair, tramStatus, rideshareFare } from '../lib/routing.js';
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
  const { profile, changes } = applyFeedback(base, { safetyRating: 2, tradeoff: 'felt_unsafe', mattered: ['lighting'] }, { lighting: 80, crime: 10 });
  assert.ok(profile.weights.lighting > base.weights.lighting);
  assert.ok(profile.safetyPriority > base.safetyPriority);
  assert.equal(profile.trips, 1);
  assert.ok(changes.length > 0);
  const sum = Object.values(profile.weights).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 1) < 0.01);
  let p = base;
  for (let i = 0; i < 30; i++) p = applyFeedback(p, { safetyRating: 5, tradeoff: 'too_slow', mattered: ['crime'] }).profile;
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
