import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.AUTH_SECRET = 'test-secret-0123456789abcdef';

const auth = await import('../lib/auth.js');
const signupRoute = await import('../app/api/auth/signup/route.js');
const loginRoute = await import('../app/api/auth/login/route.js');
const meRoute = await import('../app/api/auth/me/route.js');
const recommendRoute = await import('../app/api/recommend/route.js');

const req = (path, body, cookie) =>
  new Request(`http://localhost${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), 'x-forwarded-for': `10.0.0.${Math.floor(Math.random() * 250)}` },
    body: body ? JSON.stringify(body) : undefined,
  });
const cookieOf = (res) => res.headers.get('set-cookie').split(';')[0];

test('password hashing and verification', () => {
  const { salt, hash } = auth.hashPassword('correct horse');
  assert.ok(auth.verifyPassword('correct horse', salt, hash));
  assert.ok(!auth.verifyPassword('wrong', salt, hash));
});

test('session tokens: valid, tampered, expired', () => {
  const t = auth.createSessionToken({ id: 'u1', email: 'a@b.co', name: 'A' });
  assert.equal(auth.readSessionToken(t).id, 'u1');
  const [p, s] = t.split('.');
  const forged = Buffer.from(JSON.stringify({ uid: 'admin', exp: Date.now() + 1e9 })).toString('base64url');
  assert.equal(auth.readSessionToken(`${forged}.${s}`), null);
  assert.equal(auth.readSessionToken(`${p}.AAAA`), null);
  assert.equal(auth.readSessionToken('garbage'), null);
});

test('signup validation', () => {
  assert.match(auth.validateSignup({ name: 'A', email: 'bad', password: '12345678' }), /email/);
  assert.match(auth.validateSignup({ name: 'A', email: 'a@b.co', password: 'short' }), /8 characters/);
  assert.equal(auth.validateSignup({ name: 'A', email: 'a@b.co', password: '12345678' }), null);
});

test('signup → me → duplicate → login → wrong password', async () => {
  const email = `anu${Date.now()}@cornell.edu`;
  const r1 = await signupRoute.POST(req('/api/auth/signup', { name: 'Anu', email, password: 'safeexit123' }));
  assert.equal(r1.status, 200);
  const cookie = cookieOf(r1);
  assert.match(r1.headers.get('set-cookie'), /HttpOnly/);

  const me = await meRoute.GET(req('/api/auth/me', null, cookie));
  assert.equal(me.status, 200);
  assert.equal((await me.json()).user.email, email);

  const dup = await signupRoute.POST(req('/api/auth/signup', { name: 'Anu', email: email.toUpperCase(), password: 'safeexit123' }));
  assert.equal(dup.status, 409);

  const ok = await loginRoute.POST(req('/api/auth/login', { email, password: 'safeexit123' }));
  assert.equal(ok.status, 200);
  const bad = await loginRoute.POST(req('/api/auth/login', { email, password: 'nope-nope' }));
  assert.equal(bad.status, 401);
});

test('protected API rejects anonymous requests (protects the Claude key)', async () => {
  const r = await recommendRoute.POST(req('/api/recommend', { origin: { lat: 40.75, lon: -73.95 }, dest: { lat: 40.76, lon: -73.96 } }));
  assert.equal(r.status, 401);
  const me = await meRoute.GET(req('/api/auth/me'));
  assert.equal(me.status, 401);
});
