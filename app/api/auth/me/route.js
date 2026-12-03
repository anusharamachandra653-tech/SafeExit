import { sessionUser } from '../../../../lib/auth.js';
import { getProfile } from '../../../../lib/store.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Who is logged in, plus their saved preferences (so they follow the account across devices).
export async function GET(req) {
  const user = sessionUser(req);
  if (!user) return Response.json({ user: null }, { status: 401 });
  const profile = await getProfile(user.id).catch(() => null);
  return Response.json({ user, profile });
}
