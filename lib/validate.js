import { inNYC } from './config.js';

export function parsePoint(p, label) {
  const lat = Number(p?.lat);
  const lon = Number(p?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error(`${label}: missing coordinates`);
  if (!inNYC(lat, lon)) throw new Error(`${label} must be inside New York City (data sources cover NYC only).`);
  return { point: [lat, lon], name: typeof p.name === 'string' ? p.name.slice(0, 120) : '' };
}

export function parseDeparture(value) {
  if (!value) return new Date();
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return new Date();
  const now = Date.now();
  // Forecasts only reach ~2 days ahead; past times are fine for "what if" demos within a day.
  const min = now - 24 * 3600e3;
  const max = now + 40 * 3600e3;
  return new Date(Math.max(min, Math.min(max, d.getTime())));
}

// Very small per-instance rate limiter (protects the Claude budget from accidental loops).
const hits = globalThis.__safeexitHits || (globalThis.__safeexitHits = new Map());
export function rateLimited(key, limit = 12, windowMs = 60000) {
  const now = Date.now();
  const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
  arr.push(now);
  hits.set(key, arr);
  return arr.length > limit;
}

export function clientKey(req) {
  return req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
}
