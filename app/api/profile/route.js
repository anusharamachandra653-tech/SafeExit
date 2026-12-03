import { requireUser } from '../../../lib/auth.js';
import { saveProfile } from '../../../lib/store.js';
import { normalizeProfile } from '../../../lib/scoring.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Save preferences edited in the Preferences sheet.
export async function POST(req) {
  const auth = requireUser(req);
  if (auth.response) return auth.response;
  const body = await req.json().catch(() => ({}));
  const profile = normalizeProfile(body.profile || {});
  await saveProfile(auth.user.id, profile);
  return Response.json({ profile });
}
