// Live-trip check-in. The phone sends its position every couple of minutes; this re-checks
// weather alerts, darkness, recent reported incidents and light outages right around the rider.

import { config, inNYC } from '../../../lib/config.js';
import { fetchJson } from '../../../lib/http.js';
import { DATASETS, socrataBoxQuery, isoDaysAgo } from '../../../lib/opendata.js';
import { bboxOf } from '../../../lib/geo.js';
import { darknessLevel, nyParts, hourDistance } from '../../../lib/time.js';
import { weatherSeverity, describeCode } from '../../../lib/agents/weather.js';
import { rateLimited } from '../../../lib/validate.js';
import { requireUser } from '../../../lib/auth.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const cache = new Map();
const PERSONAL = /ROBBERY|ASSAULT|RAPE|SEX CRIME|MURDER|KIDNAP|WEAPON/;

export async function POST(req) {
  const auth = requireUser(req);
  if (auth.response) return auth.response;
  if (rateLimited(`trk:${auth.user.id}`, 30)) return Response.json({ error: 'Slow down' }, { status: 429 });
  const body = await req.json().catch(() => ({}));
  const lat = Number(body.lat);
  const lon = Number(body.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return Response.json({ error: 'lat/lon required' }, { status: 400 });

  const key = `${lat.toFixed(3)},${lon.toFixed(3)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < 120000) return Response.json(hit.v);

  const now = new Date();
  const { hour } = nyParts(now);
  const advisories = [];
  const sources = [];
  const dark = darknessLevel(now, lat, lon);
  const legType = body.legType || 'walk';
  const exposed = legType === 'walk' || legType === 'bike' || legType === 'wait';

  const box = bboxOf([[lat, lon]], 150);
  const [wx, alerts, crime, lights] = await Promise.allSettled([
    fetchJson(
      `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
        '&current=temperature_2m,apparent_temperature,precipitation,snowfall,weather_code,wind_gusts_10m' +
        '&temperature_unit=fahrenheit&wind_speed_unit=mph',
      {},
      6000,
    ),
    fetchJson(`https://api.weather.gov/alerts/active?point=${lat.toFixed(4)},${lon.toFixed(4)}`, { headers: { 'User-Agent': config.userAgent, Accept: 'application/geo+json' } }, 6000),
    inNYC(lat, lon) && exposed
      ? socrataBoxQuery(DATASETS.nypdComplaintsYTD.id, {
          bbox: box,
          where: `cmplnt_fr_dt > '${isoDaysAgo(365, now)}'`,
          select: 'cmplnt_fr_tm,ofns_desc,prem_typ_desc',
          limit: 2000,
        })
      : Promise.resolve(null),
    inNYC(lat, lon) && exposed && dark.level > 0
      ? socrataBoxQuery(DATASETS.nyc311.id, {
          bbox: bboxOf([[lat, lon]], 100),
          where: `created_date > '${isoDaysAgo(30, now)}' AND upper(complaint_type) like '%STREET LIGHT%'`,
          select: 'created_date,status',
          limit: 200,
        }, ['location'])
      : Promise.resolve(null),
  ]);

  const alertList = alerts.status === 'fulfilled' ? (alerts.value.features || []).map((f) => ({ event: f.properties.event, severity: f.properties.severity })) : [];
  if (wx.status === 'fulfilled') {
    const c = wx.value.current || {};
    const { severity, reasons } = weatherSeverity({ ...c, precipitation_probability: 0 }, alertList);
    sources.push('Open-Meteo');
    if (severity >= 50) advisories.push({ level: 'warn', agent: 'weather', text: `Weather: ${reasons.slice(0, 2).join(', ')}. Consider shelter or a covered option.` });
    else advisories.push({ level: 'info', agent: 'weather', text: `${describeCode(c.weather_code)}, ${Math.round(c.temperature_2m)}°F.` });
  }
  for (const a of alertList.slice(0, 2)) advisories.push({ level: 'warn', agent: 'weather', text: `NWS alert: ${a.event}.` });
  if (alerts.status === 'fulfilled') sources.push('National Weather Service');

  if (crime.status === 'fulfilled' && crime.value) {
    sources.push('NYPD complaints (historical)');
    const similar = crime.value.filter((r) => {
      const h = parseInt(String(r.cmplnt_fr_tm || '').slice(0, 2), 10);
      return PERSONAL.test((r.ofns_desc || '').toUpperCase()) && !Number.isNaN(h) && hourDistance(h, hour) <= 2 && !/RESIDENCE|APT|HOTEL/.test(r.prem_typ_desc || '');
    }).length;
    if (similar >= 4) advisories.push({ level: 'warn', agent: 'crime', text: `${similar} robbery/assault reports within ~150 m at this time of day in the past year. Stay on the main street and keep your phone away.` });
  }
  if (lights.status === 'fulfilled' && lights.value?.length) {
    sources.push('NYC 311');
    advisories.push({ level: 'warn', agent: 'lighting', text: `${lights.value.length} street-light outage report(s) right around you in the last 30 days.` });
  }
  if (dark.level === 1 && exposed) advisories.push({ level: 'info', agent: 'lighting', text: 'It is dark. Prefer the lit avenue over side streets and parks.' });

  const v = { advisories, checkedAt: now.toISOString(), sky: dark.label, sources };
  cache.set(key, { t: Date.now(), v });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return Response.json(v);
}
