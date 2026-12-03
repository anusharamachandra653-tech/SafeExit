// Deployment check: /api/health shows configuration; /api/health?ping=1 also tests every data source.

import { config } from '../../../lib/config.js';
import { fetchWithTimeout } from '../../../lib/http.js';
import { storeKind } from '../../../lib/store.js';
import { claude, claudeAvailable } from '../../../lib/claude.js';
import { authConfigured, sessionUser } from '../../../lib/auth.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const CHECKS = [
  ['Open-Meteo', 'https://api.open-meteo.com/v1/forecast?latitude=40.75&longitude=-73.95&current=temperature_2m', {}],
  ['NWS alerts', 'https://api.weather.gov/alerts/active?point=40.75,-73.95', { 'User-Agent': config.userAgent }],
  ['NYPD complaints', 'https://data.cityofnewyork.us/resource/5uac-w243.json?$limit=1', {}],
  ['NYC 311', 'https://data.cityofnewyork.us/resource/erm2-nwe9.json?$limit=1', {}],
  ['OSRM foot', 'https://routing.openstreetmap.de/routed-foot/route/v1/foot/-73.9557,40.7556;-73.9604,40.7591?overview=false', { 'User-Agent': config.userAgent }],
  ['Transitous (live transit)', 'https://api.transitous.org/api/v5/plan?fromPlace=40.7556,-73.9557&toPlace=40.7596,-73.9612&transitModes=SUBWAY&directModes=', { 'User-Agent': `SafeExit/3.0 (${config.userAgent})` }],
  ['Citi Bike live status', 'https://gbfs.citibikenyc.com/gbfs/en/station_status.json', {}],
  ['Nominatim', 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=Cornell%20Tech', { 'User-Agent': config.userAgent }],
];

export async function GET(req) {
  // Pinging calls every external service (and Claude), so it requires a logged-in user.
  const ping = new URL(req.url).searchParams.get('ping') === '1' && Boolean(sessionUser(req));
  const out = {
    claudeKey: claudeAvailable(),
    orchestratorModel: config.orchestratorModel,
    agentModel: config.agentModel,
    agentSummaries: config.agentSummaries,
    openDataToken: Boolean(config.openDataToken),
    storage: storeKind(),
    authSecret: authConfigured(),
  };
  if (ping) {
    out.sources = await Promise.all(
      CHECKS.map(async ([name, url, headers]) => {
        const t0 = Date.now();
        try {
          const r = await fetchWithTimeout(url, { headers }, 8000);
          return { name, ok: r.ok, status: r.status, ms: Date.now() - t0 };
        } catch (e) {
          return { name, ok: false, error: e.message, ms: Date.now() - t0 };
        }
      }),
    );
    if (claudeAvailable()) {
      const t0 = Date.now();
      try {
        await claude({ model: config.agentModel, maxTokens: 5, messages: [{ role: 'user', content: 'Reply OK' }] });
        out.sources.push({ name: `Claude (${config.agentModel})`, ok: true, ms: Date.now() - t0 });
      } catch (e) {
        out.sources.push({ name: `Claude (${config.agentModel})`, ok: false, error: e.message });
      }
    }
  }
  return Response.json(out);
}
