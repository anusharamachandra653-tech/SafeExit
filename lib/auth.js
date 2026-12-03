// Email + password accounts with signed, HTTP-only session cookies.
// No third-party auth service: passwords are hashed with scrypt (Node crypto),
// users live in the same Redis store as feedback, sessions are HMAC-signed cookies.

import { randomBytes, scryptSync, timingSafeEqual, createHmac, randomUUID } from 'node:crypto';
import { getUser, createUser, storeKind } from './store.js';

export const SESSION_COOKIE = 'se_session';
const SESSION_DAYS = 30;

let devSecret = null;
function secret() {
  const s = process.env.AUTH_SECRET;
  if (s && s.length >= 16) return s;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('AUTH_SECRET is not set (needs 16+ characters). Add it in Vercel → Settings → Environment Variables.');
  }
  // Local development only: a random secret per server start (you'll be logged out on restart).
  devSecret = devSecret || randomBytes(32).toString('hex');
  return devSecret;
}

export function authConfigured() {
  return Boolean(process.env.AUTH_SECRET && process.env.AUTH_SECRET.length >= 16);
}

// ---- passwords --------------------------------------------------------------

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

export function verifyPassword(password, salt, hash) {
  const a = scryptSync(password, salt, 64);
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---- validation -------------------------------------------------------------

export function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

export function validateSignup({ name, email, password }) {
  const e = normalizeEmail(email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e)) return 'Enter a valid email address.';
  if (!String(name || '').trim()) return 'Enter your name.';
  if (String(password || '').length < 8) return 'Password must be at least 8 characters.';
  if (String(password).length > 200) return 'Password is too long.';
  return null;
}

// ---- sessions ---------------------------------------------------------------

const b64 = (s) => Buffer.from(s).toString('base64url');
const sign = (payload) => createHmac('sha256', secret()).update(payload).digest('base64url');

export function createSessionToken(user) {
  const payload = b64(JSON.stringify({ uid: user.id, email: user.email, name: user.name, exp: Date.now() + SESSION_DAYS * 86400e3 }));
  return `${payload}.${sign(payload)}`;
}

export function readSessionToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  let expected;
  try {
    expected = sign(payload);
  } catch {
    return null;
  }
  const a = Buffer.from(sig || '');
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (!data.exp || data.exp < Date.now()) return null;
    return { id: data.uid, email: data.email, name: data.name };
  } catch {
    return null;
  }
}

function cookieValue(req, name) {
  const header = req.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

export function sessionUser(req) {
  return readSessionToken(cookieValue(req, SESSION_COOKIE));
}

export function sessionCookie(token, req) {
  const secure = process.env.NODE_ENV === 'production' || new URL(req.url).protocol === 'https:';
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure ? '; Secure' : ''}`;
}

export function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

// Use at the top of protected API routes:  const auth = requireUser(req); if (auth.response) return auth.response;
export function requireUser(req) {
  const user = sessionUser(req);
  if (!user) return { response: Response.json({ error: 'Please log in to continue.' }, { status: 401 }) };
  return { user };
}

// ---- account operations -----------------------------------------------------

function requirePersistentStore() {
  if (storeKind() === 'memory' && process.env.NODE_ENV === 'production') {
    throw new Error('Account storage is not set up. In Vercel, open Storage → add Upstash for Redis → connect it to this project, then redeploy.');
  }
}

export async function signup({ name, email, password }) {
  requirePersistentStore();
  const problem = validateSignup({ name, email, password });
  if (problem) return { error: problem, status: 400 };
  const e = normalizeEmail(email);
  const { salt, hash } = hashPassword(password);
  const user = { id: randomUUID(), name: String(name).trim().slice(0, 60), email: e, salt, hash, createdAt: new Date().toISOString() };
  const created = await createUser(user);
  if (!created) return { error: 'An account with this email already exists. Log in instead.', status: 409 };
  return { user: publicUser(user) };
}

export async function login({ email, password }) {
  requirePersistentStore();
  const e = normalizeEmail(email);
  const user = await getUser(e);
  // Same message either way, so emails can't be probed.
  if (!user || !verifyPassword(String(password || ''), user.salt, user.hash)) {
    return { error: 'Incorrect email or password.', status: 401 };
  }
  return { user: publicUser(user) };
}

export function publicUser(u) {
  return { id: u.id, name: u.name, email: u.email };
}
