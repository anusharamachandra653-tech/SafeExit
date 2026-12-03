import { orchestrate } from '../../../lib/orchestrator.js';
import { parsePoint, parseDeparture, rateLimited, clientKey } from '../../../lib/validate.js';
import { getHistory, getCommunity, getProfile } from '../../../lib/store.js';
import { memoryNotes } from '../../../lib/learning.js';
import { requireUser } from '../../../lib/auth.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(req) {
  const auth = requireUser(req);
  if (auth.response) return auth.response;
  if (rateLimited(`rec:${auth.user.id}`, 10)) {
    return Response.json({ error: 'Too many requests. Wait a minute and try again.' }, { status: 429 });
  }
  let body;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  let origin;
  let dest;
  try {
    origin = parsePoint(body.origin, 'Start');
    dest = parsePoint(body.dest, 'Destination');
  } catch (err) {
    return Response.json({ error: err.message }, { status: 400 });
  }
  const when = parseDeparture(body.departure);
  const deviceId = auth.user.id; // learning is tied to the account

  const [history, community, serverProfile] = await Promise.all([
    getHistory(deviceId, 5).catch(() => []),
    getCommunity().catch(() => ({})),
    getProfile(deviceId).catch(() => null),
  ]);
  // The device sends its current preferences; learned weights fall back to the server copy.
  const profile = {
    ...(serverProfile || {}),
    ...(body.profile || {}),
    weights: body.profile?.weights || serverProfile?.weights,
  };

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (event) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      try {
        await orchestrate(
          {
            origin: origin.point,
            dest: dest.point,
            originName: origin.name,
            destName: dest.name,
            when,
            profile,
            memory: memoryNotes(history),
            community,
          },
          emit,
        );
      } catch (err) {
        emit({ type: 'error', message: err.message || 'Recommendation failed' });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' },
  });
}
