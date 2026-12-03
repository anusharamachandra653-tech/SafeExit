import { applyFeedback } from '../../../lib/learning.js';
import { getCommunity, getHistory, getProfile, saveFeedback, saveProfile, storeKind } from '../../../lib/store.js';
import { rateLimited } from '../../../lib/validate.js';
import { requireUser } from '../../../lib/auth.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TRADEOFFS = ['right', 'too_slow', 'too_expensive', 'felt_unsafe'];
const MATTERED = ['crime', 'lighting', 'crowd', 'weather', 'speed', 'cost'];

export async function POST(req) {
  const auth = requireUser(req);
  if (auth.response) return auth.response;
  if (rateLimited(`fb:${auth.user.id}`, 20)) return Response.json({ error: 'Slow down' }, { status: 429 });
  const body = await req.json().catch(() => null);
  if (!body?.feedback) return Response.json({ error: 'feedback required' }, { status: 400 });
  const f = body.feedback;
  const rating = Number(f.safetyRating);
  if (!(rating >= 1 && rating <= 5)) return Response.json({ error: 'Please rate how safe you felt (1-5).' }, { status: 400 });
  if (f.followed !== 'yes' && f.followed !== 'no') return Response.json({ error: 'Please say whether you took the recommended option.' }, { status: 400 });
  // No silent defaults: unanswered questions are recorded as unanswered and do not move the learning.
  const feedback = {
    safetyRating: Math.round(rating),
    tradeoff: TRADEOFFS.includes(f.tradeoff) ? f.tradeoff : null,
    mattered: (Array.isArray(f.mattered) ? f.mattered : []).filter((x) => MATTERED.includes(x)),
    followed: f.followed,
    comment: typeof f.comment === 'string' ? f.comment.slice(0, 300) : '',
  };
  const trip = body.trip || {};
  const userId = auth.user.id;
  const baseProfile = body.profile || (await getProfile(userId).catch(() => null)) || {};
  const { profile, changes } = applyFeedback(baseProfile, feedback, {
    mode: trip.mode,
    factors: trip.factors || {},
    compare: trip.compare,
  });
  const record = {
    ...feedback,
    recommendedMode: typeof trip.compare?.recommended?.mode === 'string' ? trip.compare.recommended.mode : null,
    mode: typeof trip.mode === 'string' ? trip.mode : null,
    routeId: typeof trip.routeId === 'string' ? trip.routeId : null,
    timeBand: typeof trip.timeBand === 'string' ? trip.timeBand : null,
    decidedBy: trip.decidedBy || null,
    at: new Date().toISOString(),
  };
  let stored = true;
  try {
    await saveFeedback(userId, record);
    await saveProfile(userId, profile);
  } catch {
    stored = false;
  }
  return Response.json({ profile, changes, stored, storage: storeKind() });
}

export async function GET(req) {
  const auth = requireUser(req);
  if (auth.response) return auth.response;
  const deviceId = auth.user.id;
  const [history, community] = await Promise.all([getHistory(deviceId, 10).catch(() => []), getCommunity().catch(() => ({}))]);
  return Response.json({ history, community, storage: storeKind() });
}
