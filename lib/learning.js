// Feedback learning. No model training: each trip's feedback adjusts the rider's
// factor weights, safety/speed balance and per-mode affinity, and recent trip notes are
// passed to the orchestrator as context. Every change is recorded so the UI can show it.

import { normalizeProfile, SAFETY_FACTORS, MODES } from './scoring.js';

const ETA = 0.12;
const FLOOR = 0.05;
const P_MIN = 0.35;
const P_MAX = 0.95;

const LABEL = { crime: 'reported incidents', lighting: 'lighting', crowd: 'people around', weather: 'weather' };
const MODE_LABEL = { walk: 'walking', bike: 'bike share', rideshare: 'rideshare', subway: 'subway', tram: 'the tram', ferry: 'the ferry', bus: 'the bus' };

/**
 * @param rawProfile current profile
 * @param feedback   { safetyRating 1-5, followed 'yes'|'no', tradeoff 'right'|'too_slow'|'too_expensive'|'felt_unsafe'|null, mattered[], comment }
 * @param trip       { mode, factors: {crime,..}, compare: { taken:{mode,cost,minutes,safety}, recommended:{...} } }
 */
export function applyFeedback(rawProfile, feedback, trip = {}) {
  const before = normalizeProfile(rawProfile);
  const w = { ...before.weights };
  let p = before.safetyPriority;
  const affinity = { ...before.modeAffinity };
  const changes = [];
  const mattered = Array.isArray(feedback.mattered) ? feedback.mattered : [];
  const rating = Number(feedback.safetyRating) || null;
  const tripFactors = trip.factors || {};

  // 1. Which safety factors matter to this rider.
  for (const f of mattered) if (SAFETY_FACTORS.includes(f)) w[f] += ETA;
  if (rating && rating <= 2) {
    // Felt unsafe: lean on whichever factors were worst on this trip.
    for (const f of SAFETY_FACTORS) {
      const r = tripFactors[f];
      if (r != null) w[f] += (ETA * r) / 100;
    }
    p += 0.05;
    changes.push('You felt unsafe, so safety now counts more than speed and cost.');
  }

  // 2. The safety vs speed/cost balance.
  if (feedback.tradeoff === 'too_slow') {
    p -= 0.06;
    changes.push('Trip felt too slow: faster options get more credit next time.');
  } else if (feedback.tradeoff === 'too_expensive') {
    p -= 0.05;
    changes.push('Trip felt too expensive: cheaper options get more credit.');
  } else if (feedback.tradeoff === 'felt_unsafe' && !(rating && rating <= 2)) {
    p += 0.06;
    changes.push('You flagged safety: safer options get more credit.');
  } else if (feedback.tradeoff === 'right' && rating >= 4) {
    changes.push('Trip felt right: your balance is kept.');
  }
  if (mattered.includes('speed')) p -= 0.03;
  if (mattered.includes('cost')) p -= 0.03;

  // 3. Learn from what the rider actually chose when they skipped the recommendation.
  const cmp = trip.compare;
  if (feedback.followed === 'no' && cmp?.taken && cmp?.recommended && cmp.taken.mode !== cmp.recommended.mode) {
    const cheaper = cmp.taken.cost < cmp.recommended.cost - 1;
    const safer = cmp.taken.safety > cmp.recommended.safety + 5;
    const faster = cmp.taken.minutes < cmp.recommended.minutes - 3;
    if (safer && !cheaper) {
      p += 0.04;
      changes.push(`You chose a safer option than recommended, so safety gets more weight.`);
    } else if (cheaper || faster) {
      p -= 0.04;
      changes.push(`You chose a ${cheaper ? 'cheaper' : 'faster'} option than recommended, so ${cheaper ? 'cost' : 'speed'} gets more weight.`);
    }
    affinity[cmp.taken.mode] = (affinity[cmp.taken.mode] || 0) + 0.15;
    affinity[cmp.recommended.mode] = (affinity[cmp.recommended.mode] || 0) - 0.1;
  }

  // 4. Per-mode affinity from how the trip felt.
  const mode = trip.mode;
  if (MODES.includes(mode) && rating) {
    const delta = rating >= 4 ? 0.15 : rating <= 2 ? -0.25 : 0;
    if (delta) {
      affinity[mode] = (affinity[mode] || 0) + delta;
      changes.push(`${capital(MODE_LABEL[mode])} ${delta > 0 ? 'gets a small boost' : 'is ranked lower'} in future trips (you rated it ${rating}/5).`);
    }
  }
  for (const m of Object.keys(affinity)) affinity[m] = Math.round(Math.max(-1, Math.min(1, affinity[m])) * 100) / 100;

  // Normalize with a floor so no factor is ever ignored completely.
  const sum = SAFETY_FACTORS.reduce((s, f) => s + w[f], 0);
  for (const f of SAFETY_FACTORS) w[f] = w[f] / sum;
  for (const f of SAFETY_FACTORS) if (w[f] < FLOOR) w[f] = FLOOR;
  const sum2 = SAFETY_FACTORS.reduce((s, f) => s + w[f], 0);
  for (const f of SAFETY_FACTORS) w[f] = Math.round((w[f] / sum2) * 1000) / 1000;
  p = Math.round(Math.max(P_MIN, Math.min(P_MAX, p)) * 100) / 100;

  for (const f of SAFETY_FACTORS) {
    const d = w[f] - before.weights[f];
    if (Math.abs(d) >= 0.01) changes.push(`${capital(LABEL[f])} weight ${d > 0 ? 'up' : 'down'} ${Math.round(Math.abs(d) * 100)} pts (now ${Math.round(w[f] * 100)}%).`);
  }
  if (Math.abs(p - before.safetyPriority) >= 0.01) {
    changes.push(`Your baseline balance: ${Math.round(before.safetyPriority * 100)}% → ${Math.round(p * 100)}% safety.`);
  }

  const after = { ...before, weights: w, safetyPriority: p, modeAffinity: affinity, trips: before.trips + 1 };
  return { profile: normalizeProfile(after), changes: [...new Set(changes)] };
}

// Short memory the orchestrator reads: the rider's last few trips in plain words.
export function memoryNotes(history = []) {
  return history.slice(0, 5).map((h) => {
    const bits = [`${h.mode || 'trip'} at ${h.timeBand || 'unknown time'}: felt ${h.safetyRating}/5`];
    if (h.tradeoff && h.tradeoff !== 'right') bits.push(h.tradeoff.replace('_', ' '));
    if (h.mattered?.length) bits.push(`cared about ${h.mattered.join(', ')}`);
    if (h.followed === 'no') bits.push(`chose ${h.mode} instead of the recommended ${h.recommendedMode || 'option'}`);
    if (h.comment) bits.push(`said: "${String(h.comment).slice(0, 120)}"`);
    return bits.join('; ');
  });
}

const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
