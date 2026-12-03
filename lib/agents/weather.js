// Weather Agent: Open-Meteo forecast for the departure hour + active National Weather Service alerts.

import { config } from '../config.js';
import { fetchJson } from '../http.js';
import { agentNarrative, clamp, levelOf } from './common.js';
import { formatNY } from '../time.js';

const WMO = {
  0: 'clear', 1: 'mostly clear', 2: 'partly cloudy', 3: 'overcast', 45: 'fog', 48: 'freezing fog',
  51: 'light drizzle', 53: 'drizzle', 55: 'heavy drizzle', 56: 'freezing drizzle', 57: 'freezing drizzle',
  61: 'light rain', 63: 'rain', 65: 'heavy rain', 66: 'freezing rain', 67: 'freezing rain',
  71: 'light snow', 73: 'snow', 75: 'heavy snow', 77: 'snow grains', 80: 'rain showers', 81: 'rain showers',
  82: 'violent rain showers', 85: 'snow showers', 86: 'heavy snow showers', 95: 'thunderstorm',
  96: 'thunderstorm with hail', 99: 'thunderstorm with hail',
};

export function describeCode(code) {
  return WMO[code] || `weather code ${code}`;
}

// Severity 0..100 of conditions for someone outdoors, with the reasons.
export function weatherSeverity(h, alerts = []) {
  const parts = [];
  const code = h.weather_code;
  if (code >= 95) parts.push([80, 'thunderstorms']);
  if ([56, 57, 66, 67, 48].includes(code)) parts.push([65, 'freezing precipitation or fog (slippery surfaces)']);
  if (h.snowfall > 0.5) parts.push([60, `snowfall ${h.snowfall} cm/h`]);
  else if (h.snowfall > 0) parts.push([35, 'light snow']);
  if (h.precipitation >= 7) parts.push([75, `heavy rain ${h.precipitation} mm/h`]);
  else if (h.precipitation >= 2.5) parts.push([55, `rain ${h.precipitation} mm/h`]);
  else if (h.precipitation >= 0.3) parts.push([30, `light rain ${h.precipitation} mm/h`]);
  else if (h.precipitation_probability >= 60) parts.push([15, `${h.precipitation_probability}% chance of rain`]);
  if (h.apparent_temperature <= 15) parts.push([50, `feels like ${Math.round(h.apparent_temperature)}°F`]);
  else if (h.apparent_temperature <= 28) parts.push([25, `feels like ${Math.round(h.apparent_temperature)}°F`]);
  if (h.apparent_temperature >= 95) parts.push([45, `heat: feels like ${Math.round(h.apparent_temperature)}°F`]);
  if (h.wind_gusts_10m >= 45) parts.push([60, `gusts ${Math.round(h.wind_gusts_10m)} mph`]);
  else if (h.wind_gusts_10m >= 30) parts.push([30, `gusts ${Math.round(h.wind_gusts_10m)} mph`]);
  if (h.visibility != null && h.visibility < 1000) parts.push([35, 'low visibility']);
  for (const a of alerts) {
    const sev = { Extreme: 90, Severe: 70, Moderate: 40, Minor: 15 }[a.severity] ?? 20;
    parts.push([sev, `NWS ${a.event}`]);
  }
  if (!parts.length) return { severity: 0, reasons: [] };
  parts.sort((a, b) => b[0] - a[0]);
  const severity = clamp(parts[0][0] + parts.slice(1).reduce((s, p) => s + p[0] * 0.25, 0));
  return { severity, reasons: parts.map((p) => p[1]) };
}

// How much of that severity a route actually experiences (full effect at ~30 exposed minutes).
export function routeWeatherRisk(candidate, severity) {
  let minutes = 0;
  for (const l of candidate.legs) {
    if (l.type === 'walk') minutes += l.durationMin;
    else if (l.type === 'bike') minutes += l.durationMin * 1.4;
    else if (l.type === 'wait') minutes += l.durationMin * (l.sheltered ? 0.1 : 0.8);
    else if (l.type === 'ferry') minutes += l.durationMin * 0.3; // open water, partly on deck
  }
  return { risk: clamp(severity * Math.min(1, minutes / 30)), outdoorMin: minutes };
}

function pickHour(hourly, when) {
  const target = when.getTime() / 1000;
  let best = 0;
  for (let i = 0; i < hourly.time.length; i++) {
    if (Math.abs(hourly.time[i] - target) < Math.abs(hourly.time[best] - target)) best = i;
  }
  const h = {};
  for (const k of Object.keys(hourly)) h[k] = hourly[k][best];
  return h;
}

export async function weatherAgent({ origin, dest, candidates, when }) {
  const mid = [(origin[0] + dest[0]) / 2, (origin[1] + dest[1]) / 2];
  const sources = [];
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${mid[0].toFixed(4)}&longitude=${mid[1].toFixed(4)}` +
    '&hourly=temperature_2m,apparent_temperature,precipitation,precipitation_probability,snowfall,weather_code,wind_gusts_10m,visibility' +
    '&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=GMT&timeformat=unixtime&forecast_days=2&past_days=1';
  const alertUrl = `https://api.weather.gov/alerts/active?point=${origin[0].toFixed(4)},${origin[1].toFixed(4)}`;

  const [fc, al] = await Promise.allSettled([
    fetchJson(url, {}, 8000),
    fetchJson(alertUrl, { headers: { 'User-Agent': config.userAgent, Accept: 'application/geo+json' } }, 8000),
  ]);

  if (fc.status !== 'fulfilled') {
    return {
      id: 'weather', name: 'Weather Agent', status: 'unavailable',
      error: fc.reason?.message, perRoute: Object.fromEntries(candidates.map((c) => [c.id, { risk: null, level: 'unknown', findings: [] }])),
      summary: 'Weather data could not be fetched, so weather is not part of this recommendation.',
      sources: [{ name: 'Open-Meteo', url: 'https://open-meteo.com', ok: false }], evidence: {},
    };
  }
  sources.push({ name: 'Open-Meteo forecast', url: 'https://open-meteo.com', ok: true, fetchedAt: new Date().toISOString() });

  const alerts =
    al.status === 'fulfilled'
      ? (al.value.features || []).map((f) => ({
          event: f.properties.event,
          severity: f.properties.severity,
          headline: f.properties.headline,
          expires: f.properties.expires,
        }))
      : [];
  sources.push({ name: 'National Weather Service alerts', url: 'https://www.weather.gov', ok: al.status === 'fulfilled' });

  const h = pickHour(fc.value.hourly, when);
  const { severity, reasons } = weatherSeverity(h, alerts);
  const perRoute = {};
  for (const c of candidates) {
    const { risk, outdoorMin } = routeWeatherRisk(c, severity);
    perRoute[c.id] = {
      risk: Math.round(risk),
      level: levelOf(risk),
      findings: severity > 0 ? [`About ${Math.round(outdoorMin)} min exposed to ${reasons[0]}.`] : [`${Math.round(outdoorMin)} min outdoors; conditions are fine.`],
    };
  }
  const evidence = {
    conditions: describeCode(h.weather_code),
    temperatureF: Math.round(h.temperature_2m),
    feelsLikeF: Math.round(h.apparent_temperature),
    precipitationMm: h.precipitation,
    precipitationProbability: h.precipitation_probability,
    windGustsMph: Math.round(h.wind_gusts_10m),
    alerts: alerts.map((a) => `${a.event} (${a.severity})`),
    severity: Math.round(severity),
    reasons,
  };
  const fallback =
    `${capital(evidence.conditions)}, ${evidence.temperatureF}°F (feels ${evidence.feelsLikeF}°F)` +
    (alerts.length ? `; active alert: ${alerts[0].event}.` : '.') +
    (severity >= 30 ? ' Options with long outdoor stretches are penalized.' : ' Weather is not a major factor right now.');
  const narrative = await agentNarrative('Weather Agent', { evidence, perRoute }, fallback);
  const dataUsed = [
    { label: 'Sources', value: 'Open-Meteo hourly forecast · National Weather Service active alerts' },
    { label: 'Forecast hour used', value: formatNY(new Date(h.time * 1000)) },
    { label: 'Location', value: `Trip midpoint (${mid[0].toFixed(4)}, ${mid[1].toFixed(4)})` },
    { label: 'Conditions', value: `${capital(evidence.conditions)}, ${evidence.temperatureF}°F (feels ${evidence.feelsLikeF}°F)` },
    { label: 'Precipitation', value: `${h.precipitation ?? 0} mm/h · ${h.precipitation_probability ?? 0}% chance` },
    { label: 'Wind gusts', value: `${evidence.windGustsMph} mph` },
    { label: 'NWS alerts', value: al.status !== 'fulfilled' ? 'Could not be checked' : alerts.length ? alerts.map((a) => `${a.event} (${a.severity})`).join('; ') : 'None active' },
    { label: 'Outdoor severity', value: `${evidence.severity}/100${reasons.length ? ` (${reasons.slice(0, 2).join(', ')})` : ''}` },
    { label: 'How it is used', value: 'Severity × minutes each option spends walking, biking or waiting outdoors' },
  ];
  return {
    dataUsed,
    fetchedAt: new Date().toISOString(),
    id: 'weather',
    name: 'Weather Agent',
    status: al.status === 'fulfilled' ? 'live' : 'partial',
    perRoute,
    summary: narrative.text,
    summaryBy: narrative.by,
    evidence,
    sources,
  };
}

const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
