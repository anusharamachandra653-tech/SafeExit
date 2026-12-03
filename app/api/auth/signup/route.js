import { signup, createSessionToken, sessionCookie } from '../../../../lib/auth.js';
import { rateLimited, clientKey } from '../../../../lib/validate.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req) {
  if (rateLimited(`signup:${clientKey(req)}`, 5)) return Response.json({ error: 'Too many attempts. Try again in a minute.' }, { status: 429 });
  const body = await req.json().catch(() => ({}));
  try {
    const r = await signup(body);
    if (r.error) return Response.json({ error: r.error }, { status: r.status });
    return Response.json({ user: r.user }, { headers: { 'Set-Cookie': sessionCookie(createSessionToken(r.user), req) } });
  } catch (err) {
    return Response.json({ error: err.message }, { status: 500 });
  }
}
