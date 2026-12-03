// Feedback learning. No model training: each trip's feedback adjusts the rider's
// factor weights and safety/speed balance, and community aggregates are passed to
// the orchestrator as context. Every change is recorded so the UI can show what was learned.

import { normalizeProfile, SAFETY_FACTORS } from './scoring.js';

const ETA = 0.12;
const FLOOR = 0.05;
const P_MIN = 0.35;
const P_MAX = 0.95;

const LABEL = { crime: 'reported incidents', lighting: 'lighting', crowd: 'people around', weather: 'weather' };

export function applyFeedback(rawProfile, feedback, tripFactors = {}) {
  const before = normalizeProfile(rawProfile);
  const w = { ...before.weights };
  let p = before.safetyPriority;
  const changes = [];
  const mattered = Array.isArray(feedback.mattered) ? feedback.mattered : [];

  for (const f of mattered) {
    if (SAFETY_FACTORS.includes(f)) w[f] += ETA;
  }
  const rating = Number(feedback.safetyRating);
  if (rating && rating <= 2) {
    // Felt unsafe: lean harder on whichever factors were worst on this trip.
    for (const f of SAFETY_FACTORS) {
      const r = tripFactors[f];
      if (r != null) w[f] += (ETA * r) / 100;
    }
    p += 0.05;
    changes.push('You felt unsafe, so safety now counts more than speed.');
  } else if (rating >= 4 && feedback.tradeoff === 'right') {
    changes.push('Trip felt right: current balance kept.');
  }
  if (feedback.tradeoff === 'too_slow') {
    p -= 0.06;
    changes.push('Trip felt too slow: faster options get more credit next time.');
  } else if (feedback.tradeoff === 'too_expensive') {
    p -= 0.03;
    changes.push('Trip felt too expensive: cheaper options get more credit.');
  } else if (feedback.tradeoff === 'felt_unsafe' && !(rating && rating <= 2)) {
    p += 0.06;
    changes.push('You flagged safety: safer options get more credit.');
  }
  if (mattered.includes('speed')) p -= 0.03;
  if (mattered.includes('cost')) p -= 0.02;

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
    changes.push(`Safety vs speed balance ${Math.round(before.safetyPriority * 100)}% → ${Math.round(p * 100)}%.`);
  }

  const after = { ...before, weights: w, safetyPriority: p, trips: before.trips + 1 };
  return { profile: after, changes: dedupe(changes) };
}

// Short memory the orchestrator reads: the rider's last few trips in plain words.
export function memoryNotes(history = []) {
  return history.slice(0, 5).map((h) => {
    const bits = [`${h.mode || 'trip'} at ${h.timeBand || 'unknown time'}: felt ${h.safetyRating}/5`];
    if (h.tradeoff && h.tradeoff !== 'right') bits.push(h.tradeoff.replace('_', ' '));
    if (h.mattered?.length) bits.push(`cared about ${h.mattered.join(', ')}`);
    if (h.followed === 'no') bits.push('did not follow the recommendation');
    if (h.comment) bits.push(`said: "${String(h.comment).slice(0, 120)}"`);
    return bits.join('; ');
  });
}

const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const dedupe = (a) => [...new Set(a)];
