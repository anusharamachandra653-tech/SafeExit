// End-to-end orchestration with every external API mocked (no network needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.ANTHROPIC_API_KEY = 'test-key';

const A = [40.7556, -73.9557];
const B = [40.7596, -73.9612];
const calls = [];
let claudeMode = 'good';
let lastPayload = null;
let overpassFail = false;
let overpassXml = false;
let transitousDown = false;

function encodePolyline(points, precision = 6) {
  const f = 10 ** precision;
  let out = '';
  let pl = 0;
  let pn = 0;
  const enc = (v) => {
    v = v < 0 ? ~(v << 1) : v << 1;
    let s = '';
    while (v >= 0x20) {
      s += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
      v >>= 5;
    }
    return s + String.fromCharCode(v + 63);
  };
  for (const [la, lo] of points) {
    const a = Math.round(la * f);
    const b = Math.round(lo * f);
    out += enc(a - pl) + enc(b - pn);
    pl = a;
    pn = b;
  }
  return out;
}

function transitousResponse(url) {
  const q = new URL(url).searchParams;
  const modes = q.get('transitModes') || '';
  const t0 = new Date(q.get('time')).getTime();
  const iso = (m) => new Date(t0 + m * 60000).toISOString();
  const leg = (mode, from, to, startM, endM, extra = {}) => ({
    mode,
    from: { name: from.name, lat: from.lat, lon: from.lon },
    to: { name: to.name, lat: to.lat, lon: to.lon },
    startTime: iso(startM), endTime: iso(endM), scheduledStartTime: iso(startM), scheduledEndTime: iso(endM),
    realTime: mode === 'SUBWAY', scheduled: true, duration: (endM - startM) * 60,
    legGeometry: { points: encodePolyline([[from.lat, from.lon], [to.lat, to.lon]]), precision: 6, length: 2 },
    ...extra,
  });
  const o = { name: 'START', lat: 40.7556, lon: -73.9557 };
  const ri = { name: 'Roosevelt Island', lat: 40.7592, lon: -73.953 };
  const lex = { name: 'Lexington Av/63 St', lat: 40.7646, lon: -73.9663 };
  const d = { name: 'END', lat: 40.7596, lon: -73.9612 };
  if (modes.includes('SUBWAY')) {
    return json({ direct: [], itineraries: [{
      id: 'it1', duration: 19 * 60, startTime: iso(2), endTime: iso(21), transfers: 0,
      legs: [leg('WALK', o, ri, 2, 8), leg('SUBWAY', ri, lex, 11, 14, { routeShortName: 'F', headsign: 'Jamaica' }), leg('WALK', lex, d, 14, 21)],
    }] });
  }
  if (modes === 'TRANSIT') {
    const tramI = { name: 'Roosevelt Island Tramway', lat: 40.757, lon: -73.9538 };
    const tramM = { name: 'Tramway Plaza', lat: 40.7613, lon: -73.9643 };
    const lex59 = { name: 'Lexington Av/59 St', lat: 40.7626, lon: -73.9676 };
    return json({ direct: [], itineraries: [
      { id: 'a1', duration: 19 * 60, startTime: iso(2), endTime: iso(21), transfers: 0,
        legs: [leg('WALK', o, ri, 2, 8), leg('SUBWAY', ri, lex, 11, 14, { routeShortName: 'F' }), leg('WALK', lex, d, 14, 21)] },
      { id: 'a2', duration: 20 * 60, startTime: iso(4), endTime: iso(24), transfers: 1,
        legs: [leg('WALK', o, tramI, 4, 8), leg('AERIAL_LIFT', tramI, tramM, 10, 14, { routeShortName: 'RIT' }), leg('WALK', tramM, lex59, 14, 18), leg('SUBWAY', lex59, lex59, 20, 21, { routeShortName: 'N' }), leg('WALK', lex59, d, 21, 24)] },
      { id: 'a3', duration: 22 * 60, startTime: iso(1), endTime: iso(23), transfers: 1,
        legs: [leg('WALK', o, ri, 1, 4), leg('BUS', ri, ri, 5, 9, { routeShortName: 'Q102' }), leg('SUBWAY', ri, lex, 11, 14, { routeShortName: 'F' }), leg('WALK', lex, d, 14, 23)] },
    ] });
  }
  return json({ direct: [], itineraries: [] }); // no tram / ferry itineraries in open data for this trip
}

const CITIBIKE_INFO = { data: { stations: [
  { station_id: '1', name: 'Main St & Cornell Tech', lat: 40.7559, lon: -73.9552 },
  { station_id: '2', name: 'E 59 St & 1 Ave', lat: 40.7600, lon: -73.9615 },
] } };
const CITIBIKE_STATUS = { last_updated: Math.floor(Date.now() / 1000), data: { stations: [
  { station_id: '1', num_bikes_available: 6, num_ebikes_available: 2, num_docks_available: 10, is_renting: 1, is_returning: 1 },
  { station_id: '2', num_bikes_available: 3, num_ebikes_available: 0, num_docks_available: 12, is_renting: 1, is_returning: 1 },
] } };

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function osrm(url) {
  const m = url.match(/\/(-?[\d.]+),(-?[\d.]+);(-?[\d.]+),(-?[\d.]+)/);
  const [lon1, lat1, lon2, lat2] = m.slice(1).map(Number);
  const mid = [(lon1 + lon2) / 2 + 0.002, (lat1 + lat2) / 2];
  const speed = url.includes('routed-foot') ? 1.35 : url.includes('routed-bike') ? 4.5 : 7;
  const dist = Math.hypot((lon2 - lon1) * 84000, (lat2 - lat1) * 111000) * 1.4 + (url.includes('routed-car') ? 4000 : url.includes('routed-foot') ? 2500 : 0);
  return json({
    code: 'Ok',
    routes: [{
      distance: dist,
      duration: dist / speed,
      geometry: { coordinates: [[lon1, lat1], mid, [lon2, lat2]] },
      legs: [{ steps: [
        { distance: dist / 2, name: 'Main St', maneuver: { type: 'depart', bearing_after: 0, location: [lon1, lat1] } },
        { distance: dist / 2, name: 'E 59th St', maneuver: { type: 'turn', modifier: 'left', location: mid } },
        { distance: 0, name: '', maneuver: { type: 'arrive', location: [lon2, lat2] } },
      ] }],
    }],
  });
}

function overpassResponse(body) {
  const q = decodeURIComponent(body);
  if (q.includes('aerialway')) {
    return json({ elements: [
      { type: 'way', id: 1, center: { lat: 40.7573, lon: -73.9536 }, tags: { aerialway: 'station', name: 'Roosevelt Island Tramway' } },
      { type: 'node', id: 2, lat: 40.7613, lon: -73.9645, tags: { aerialway: 'station', name: 'Roosevelt Island Tramway' } },
      { type: 'node', id: 6, lat: 40.7578, lon: -73.9502, tags: { amenity: 'ferry_terminal', name: 'Roosevelt Island' } },
      { type: 'node', id: 3, lat: 40.759, lon: -73.953, tags: { railway: 'station', station: 'subway', name: 'Roosevelt Island', route_ref: 'F' } },
      { type: 'node', id: 4, lat: 40.7644, lon: -73.9661, tags: { railway: 'station', station: 'subway', name: 'Lexington Av/63 St', route_ref: 'F;Q' } },
      { type: 'node', id: 5, lat: 40.7626, lon: -73.9675, tags: { railway: 'station', station: 'subway', name: 'Lexington Av/59 St', route_ref: 'N;R;W;4;5;6' } },
    ] });
  }
  return json({ elements: [
    { type: 'way', id: 10, center: { lat: 40.757, lon: -73.958 }, tags: { highway: 'footway', lit: 'yes' } },
    { type: 'way', id: 11, center: { lat: 40.7585, lon: -73.96 }, tags: { highway: 'footway', lit: 'no' } },
    { type: 'node', id: 20, lat: 40.7594, lon: -73.961, tags: { amenity: 'bar', name: 'Bar' } },
    { type: 'node', id: 21, lat: 40.7595, lon: -73.9615, tags: { shop: 'convenience', opening_hours: '24/7' } },
  ] });
}

globalThis.fetch = async (url, opts = {}) => {
  url = String(url);
  calls.push(url);
  if (url.includes('routing.openstreetmap.de')) return osrm(url);
  if (url.includes('api.transitous.org')) return transitousDown ? json({ error: 'down' }, 503) : transitousResponse(url);
  if (url.includes('station_information')) return json(CITIBIKE_INFO);
  if (url.includes('station_status')) return json(CITIBIKE_STATUS);
  if (url.includes('overpass')) {
    if (overpassFail && decodeURIComponent(opts.body).includes('aerialway')) return json({ error: 'busy' }, 504);
    if (overpassXml) {
      return new Response('<?xml version="1.0" encoding="UTF-8"?><osm><remark> runtime error: open64: 0 Success /osm3s_osm_base Dispatcher_Client::request_read_and_idx::timeout. </remark></osm>', {
        status: 200,
        headers: { 'content-type': 'application/osm3s+xml' },
      });
    }
    return overpassResponse(opts.body);
  }
  if (url.includes('5uac-w243')) {
    return json(Array.from({ length: 40 }, (_, i) => ({
      cmplnt_fr_dt: '2026-09-1' + (i % 9) + 'T00:00:00.000',
      cmplnt_fr_tm: i % 2 ? '23:15:00' : '12:00:00',
      ofns_desc: i % 3 ? 'PETIT LARCENY' : 'ROBBERY',
      law_cat_cd: i % 3 ? 'MISDEMEANOR' : 'FELONY',
      prem_typ_desc: 'STREET',
      latitude: String(40.7585 + (i % 5) * 0.0002),
      longitude: String(-73.96 - (i % 4) * 0.0002),
    })));
  }
  if (url.includes('erm2-nwe9')) return json([{ created_date: '2026-11-20T00:00:00', complaint_type: 'Street Light Condition', status: 'Open', latitude: '40.7585', longitude: '-73.960' }]);
  if (url.includes('open-meteo')) {
    const t0 = Math.floor(Date.now() / 3600000) * 3600;
    const n = 48;
    const arr = (v) => Array(n).fill(v);
    return json({ hourly: {
      time: Array.from({ length: n }, (_, i) => t0 - 86400 + i * 3600),
      temperature_2m: arr(38), apparent_temperature: arr(30), precipitation: arr(3), precipitation_probability: arr(80),
      snowfall: arr(0), weather_code: arr(63), wind_gusts_10m: arr(20), visibility: arr(9000),
    } });
  }
  if (url.includes('weather.gov')) return json({ features: [] });
  if (url.includes('api.anthropic.com')) {
    const body = JSON.parse(opts.body);
    if (body.system.includes('Orchestrator Agent')) {
      if (claudeMode === 'bad') return json({ content: [{ type: 'text', text: '{"recommended_id":"nope"}' }] });
      const payload = JSON.parse(body.messages[0].content);
      lastPayload = payload;
      const pick =
        claudeMode === 'override' ? { id: 'rideshare' }
        : claudeMode === 'pick-rideshare' ? payload.options.find((o) => o.id === 'rideshare') || payload.options[0]
        : payload.options[0];
      return json({ content: [{ type: 'text', text: JSON.stringify({
        recommended_id: pick.id, runner_up_id: payload.options[1]?.id ?? null, headline: 'Take the tram, short covered wait',
        why: ['Rain makes long walks worse.', 'Short exposed time.'], tradeoffs: ['Slightly slower than a car.'],
        watch_outs: ['Check tram hours.'], confidence: 'medium', deviates_from_baseline: false, deviation_reason: null,
      }) }] });
    }
    return json({ content: [{ type: 'text', text: 'Agent summary from data.' }] });
  }
  return json({ error: `unmocked ${url}` }, 404);
};

const { orchestrate } = await import('../lib/orchestrator.js');
const { clearOverpassCache } = await import('../lib/opendata.js');
const { clearTransitousCache } = await import('../lib/transitous.js');
const byMode = (r, id) => r.candidates.find((c) => c.id === id)?.mode;

test('full pipeline with Claude orchestrator', async () => {
  const events = [];
  const when = new Date();
  const r = await orchestrate({ origin: A, dest: B, originName: 'Cornell Tech', destName: "Trader Joe's", when, profile: {}, memory: ['tram at evening: felt 4/5'] }, (e) => events.push(e.type));
  assert.equal(r.decidedBy, 'claude');
  const modes = r.candidates.map((c) => c.mode);
  for (const m of ['walk', 'bike', 'rideshare', 'tram', 'subway']) assert.ok(modes.includes(m), `missing ${m}: ${modes}`);
  // every one of the six modes is either an option or explained
  for (const m of ['subway', 'tram', 'ferry', 'walk', 'bike', 'rideshare']) {
    assert.ok(modes.includes(m) || r.unavailable.some((u) => u.mode === m && u.reason), `mode ${m} neither offered nor explained`);
  }
  const subway = r.candidates.find((c) => c.mode === 'subway');
  assert.equal(subway.live, true, 'subway comes from the live timetable');
  assert.match(subway.label, /F/);
  assert.ok(subway.legs.some((l) => l.type === 'wait'), 'platform wait derived from real times');
  const bike = r.candidates.find((c) => c.mode === 'bike');
  assert.ok(bike.notes.some((n) => /Live: 6 bikes/.test(n)), 'live Citi Bike availability');
  assert.ok(r.candidates.some((c) => c.modes.includes('tram')), 'a tram option exists (live or estimated)');
  assert.ok(r.unavailable.find((u) => u.mode === 'ferry'));
  assert.equal(r.agents.length, 4);
  for (const a of r.agents) assert.notEqual(a.status, 'unavailable', `${a.id}: ${a.error}`);
  assert.equal(r.decision.recommendedId, r.ranking[0].id);
  assert.ok(r.conditions && typeof r.conditions.effectiveSafetyPriority === 'number');
  assert.ok(lastPayload.conditions.level, 'conditions passed to Claude');
  for (const a of r.agents) assert.ok(a.dataUsed.length >= 4, `${a.id} reports the data it used`);
  console.log('crime data used:', r.agents.find((a) => a.id === 'crime').dataUsed.map((d) => `${d.label}: ${d.value}`).join(' | '));
  assert.ok(events.includes('routes') && events.filter((e) => e === 'agent-done').length === 4 && events.at(-1) === 'done');
  const weather = r.agents.find((a) => a.id === 'weather');
  assert.ok(weather.perRoute.walk.risk > weather.perRoute.rideshare.risk);
  const crime = r.agents.find((a) => a.id === 'crime');
  assert.ok(crime.perRoute.walk.risk >= crime.perRoute.rideshare.risk);
  const overpassCalls = calls.filter((u) => u.includes('overpass')).length;
  assert.ok(overpassCalls <= 2, 'at most: stations (only if needed) + one shared context query');
  console.log('candidates:', r.candidates.map((c) => `${c.id} ${Math.round(c.durationMin)}min`).join(', '));
  console.log('ranking:', r.ranking.map((x) => `${x.id}:${x.total}`).join(' '));
});

test('a pick outside the allowed options is rejected (rule-based fallback)', async () => {
  claudeMode = 'override';
  const r = await orchestrate({ origin: A, dest: B, when: new Date('2026-12-04T15:00:00Z'), profile: {} });
  assert.equal(r.decidedBy, 'rules');
  assert.match(r.orchestratorError, /non-eligible/);
  assert.notEqual(byMode(r, r.decision.recommendedId), 'rideshare');
  claudeMode = 'good';
});

test('10 AM: Claude cannot push rideshare past the daytime policy', async () => {
  claudeMode = 'pick-rideshare';
  const tenAm = new Date('2026-12-04T15:00:00Z'); // 10:00 New York
  const r = await orchestrate({ origin: A, dest: B, when: tenAm, profile: {} });
  assert.equal(r.policy.window, 'day');
  assert.notEqual(byMode(r, r.decision.recommendedId), 'rideshare');
  claudeMode = 'good';
});

test('11 PM: rideshare is recommended', async () => {
  const elevenPm = new Date('2026-12-04T04:00:00Z'); // 23:00 New York
  const r = await orchestrate({ origin: A, dest: B, when: elevenPm, profile: {} });
  assert.equal(r.policy.window, 'late-night');
  assert.equal(byMode(r, r.decision.recommendedId), 'rideshare');
});

test('mixed itineraries (tram → subway, bus → subway) are offered as separate options', async () => {
  clearTransitousCache();
  const r = await orchestrate({ origin: A, dest: B, when: new Date('2026-12-04T15:00:00Z'), profile: {} });
  const mixed = r.candidates.filter((c) => c.modes.length > 1);
  assert.ok(mixed.some((c) => c.modes.includes('tram') && c.modes.includes('subway')), r.candidates.map((c) => c.label).join(' | '));
  assert.ok(mixed.some((c) => c.modes.includes('bus') && c.modes.includes('subway')));
  const fSubway = r.candidates.filter((c) => c.label.startsWith('Subway F'));
  assert.equal(fSubway.length, 1, 'the plain F subway option is not duplicated');
  assert.match(fSubway[0].label, /\+ walk/);
  assert.ok(!r.candidates.some((c) => c.mode === 'tram' && c.estimated), 'live tram itinerary replaces the estimate');
  for (const c of mixed) assert.ok(r.ranking.some((x) => x.id === c.id), 'mixed options are scored by the agents');
  for (const a of r.agents) for (const c of mixed) assert.ok(a.perRoute[c.id], `${a.id} scored ${c.id}`);
});

test('Transitous down: subway and tram are estimated, ferry explained', async () => {
  clearOverpassCache();
  clearTransitousCache();
  transitousDown = true;
  const r = await orchestrate({ origin: A, dest: B, when: new Date('2026-12-04T15:00:00Z'), profile: {} });
  transitousDown = false;
  clearTransitousCache();
  const modes = r.candidates.map((c) => c.mode);
  assert.ok(modes.includes('subway') && modes.includes('tram'), modes.join(','));
  assert.ok(r.candidates.filter((c) => c.mode === 'subway').every((c) => c.estimated));
  assert.ok(r.notices.some((n) => /Live transit planner unavailable/.test(n)));
});

test('recommendation never leaves a higher safety score unexplained', async () => {
  for (const when of [new Date('2026-12-04T15:00:00Z'), new Date('2026-12-04T04:00:00Z')]) {
    for (const mode of ['good', 'bad']) {
      claudeMode = mode;
      const r = await orchestrate({ origin: A, dest: B, when, profile: {} });
      const pick = r.ranking.find((x) => x.id === r.decision.recommendedId);
      const safest = [...r.ranking].sort((x, y) => y.safetyScore - x.safetyScore)[0];
      if (safest.safetyScore > pick.safetyScore) {
        const label = r.candidates.find((c) => c.id === safest.id).label.split(' ')[0].toLowerCase();
        assert.ok(r.decision.tradeoffs.some((t) => t.toLowerCase().includes(label)), `${mode}: ${JSON.stringify(r.decision.tradeoffs)}`);
      }
    }
  }
  claudeMode = 'good';
});

test('station lookup failure falls back to the built-in station table', async () => {
  claudeMode = 'good';
  clearOverpassCache();
  clearTransitousCache();
  overpassFail = true;
  transitousDown = true; // force the estimate path
  const r = await orchestrate({ origin: A, dest: B, when: new Date('2026-12-04T15:00:00Z'), profile: {} });
  overpassFail = false;
  transitousDown = false;
  clearTransitousCache();
  const modes = r.candidates.map((c) => c.mode);
  assert.ok(modes.includes('tram') && modes.includes('subway'), modes.join(','));
  assert.ok(r.notices.some((w) => /built-in station list/.test(w)));
  assert.equal(r.warnings.length, 0, 'fallback is a quiet notice, not a warning');
});

test('Overpass XML error pages are handled on every mirror, without crashing agents', async () => {
  clearOverpassCache();
  overpassXml = true;
  const r = await orchestrate({ origin: A, dest: B, when: new Date('2026-12-04T15:00:00Z'), profile: {} });
  overpassXml = false;
  clearOverpassCache();
  assert.ok(r.candidates.some((c) => c.mode === 'tram'), 'built-in stations still give a tram option');
  assert.ok(!JSON.stringify(r.warnings).includes('Unexpected token'));
  assert.ok(!JSON.stringify(r.notices).includes('Unexpected token'));
  const lighting = r.agents.find((a) => a.id === 'lighting');
  assert.notEqual(lighting.status, 'unavailable');
  const overpassHosts = new Set(calls.filter((u) => u.includes('interpreter')).map((u) => new URL(u).host));
  assert.ok(overpassHosts.size >= 3, `tried mirrors: ${[...overpassHosts]}`);
});

test('Claude only sees options it is allowed to recommend', async () => {
  claudeMode = 'good';
  await orchestrate({ origin: A, dest: B, when: new Date('2026-12-04T15:00:00Z'), profile: {} });
  assert.ok(lastPayload.options.every((o) => o.allowedByTimePolicy), 'only policy-allowed options are choosable');
  assert.ok(!lastPayload.options.some((o) => o.id === 'rideshare'));
});

test('invalid Claude output falls back to rules', async () => {
  claudeMode = 'bad';
  const r = await orchestrate({ origin: A, dest: B, when: new Date(), profile: { budget: 5 } });
  assert.equal(r.decidedBy, 'rules');
  assert.match(r.orchestratorError, /invalid/);
  assert.notEqual(r.decision.recommendedId, 'rideshare'); // over budget
});
