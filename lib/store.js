// Feedback / profile storage. Uses Upstash Redis over REST when configured
// (Vercel Storage → Upstash), otherwise an in-memory store that resets on redeploy.

import { config } from './config.js';
import { fetchWithTimeout } from './http.js';

const MODES = ['walk', 'bike', 'rideshare', 'subway', 'tram', 'ferry', 'bus'];

export function storeKind() {
  return config.kvUrl && config.kvToken ? 'redis' : 'memory';
}

async function redis(cmd) {
  const res = await fetchWithTimeout(
    config.kvUrl.replace(/\/$/, ''),
    { method: 'POST', headers: { Authorization: `Bearer ${config.kvToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) },
    5000,
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error(`Redis: ${data.error || res.status}`);
  return data.result;
}

// ---- in-memory fallback --------------------------------------------------
const mem = globalThis.__safeexitMem || (globalThis.__safeexitMem = { lists: new Map(), kv: new Map(), hashes: new Map() });

const memory = {
  async lpush(key, value, max) {
    const l = mem.lists.get(key) || [];
    l.unshift(value);
    mem.lists.set(key, l.slice(0, max));
  },
  async lrange(key, n) {
    return (mem.lists.get(key) || []).slice(0, n);
  },
  async get(key) {
    return mem.kv.get(key) ?? null;
  },
  async set(key, value) {
    mem.kv.set(key, value);
  },
  async hincr(key, field, by) {
    const h = mem.hashes.get(key) || {};
    h[field] = (Number(h[field]) || 0) + by;
    mem.hashes.set(key, h);
  },
  async hgetall(key) {
    return { ...(mem.hashes.get(key) || {}) };
  },
};

const remote = {
  async lpush(key, value, max) {
    await redis(['LPUSH', key, value]);
    await redis(['LTRIM', key, '0', String(max - 1)]);
  },
  async lrange(key, n) {
    return (await redis(['LRANGE', key, '0', String(n - 1)])) || [];
  },
  async get(key) {
    return redis(['GET', key]);
  },
  async set(key, value) {
    await redis(['SET', key, value]);
  },
  async hincr(key, field, by) {
    await redis(['HINCRBYFLOAT', key, field, String(by)]);
  },
  async hgetall(key) {
    const r = await redis(['HGETALL', key]);
    if (Array.isArray(r)) {
      const o = {};
      for (let i = 0; i < r.length; i += 2) o[r[i]] = r[i + 1];
      return o;
    }
    return r || {};
  },
};

const db = () => (storeKind() === 'redis' ? remote : memory);
const safeId = (id) => String(id || 'anonymous').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 64) || 'anonymous';

export async function saveFeedback(deviceId, record) {
  const id = safeId(deviceId);
  const json = JSON.stringify(record);
  const s = db();
  await s.lpush(`fb:${id}`, json, 50);
  await s.lpush('fb:all', json, 500);
  if (record.mode) {
    await s.hincr(`stats:mode:${record.mode}`, 'count', 1);
    await s.hincr(`stats:mode:${record.mode}`, 'ratingSum', Number(record.safetyRating) || 0);
  }
  for (const f of record.mattered || []) await s.hincr('stats:mattered', f, 1);
}

export async function getHistory(deviceId, n = 5) {
  const rows = await db().lrange(`fb:${safeId(deviceId)}`, n);
  return rows.map((r) => (typeof r === 'string' ? JSON.parse(r) : r));
}

export async function getProfile(deviceId) {
  const raw = await db().get(`profile:${safeId(deviceId)}`);
  if (!raw) return null;
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
}

export async function saveProfile(deviceId, profile) {
  await db().set(`profile:${safeId(deviceId)}`, JSON.stringify(profile));
}

export async function getCommunity() {
  const s = db();
  const modes = {};
  for (const m of MODES) {
    const h = await s.hgetall(`stats:mode:${m}`);
    const count = Number(h.count) || 0;
    if (count) modes[m] = { trips: count, avgSafety: Math.round((Number(h.ratingSum) / count) * 10) / 10 };
  }
  const mattered = await s.hgetall('stats:mattered');
  return { modes, mattered: Object.fromEntries(Object.entries(mattered).map(([k, v]) => [k, Number(v)])) };
}

// ---- user accounts ----------------------------------------------------------
// Stored as user:<email> → JSON { id, name, email, salt, hash, createdAt }.

export async function getUser(email) {
  const raw = storeKind() === 'redis' ? await redis(['GET', `user:${email}`]) : mem.kv.get(`user:${email}`);
  if (!raw) return null;
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
}

// Returns false if the email is already registered (atomic in Redis via SET NX).
export async function createUser(user) {
  const key = `user:${user.email}`;
  const value = JSON.stringify(user);
  if (storeKind() === 'redis') {
    const r = await redis(['SET', key, value, 'NX']);
    return r === 'OK';
  }
  if (mem.kv.has(key)) return false;
  mem.kv.set(key, value);
  return true;
}
