// Deterministic, condition-aware multi-factor ranking. The orchestrator uses this as the
// baseline the LLM must reason from (and falls back to it entirely if Claude is unavailable).
//
// Key idea: how much safety should outweigh cost and speed depends on CONDITIONS.
// On a clear afternoon every option is safe enough, so the cheap/fast one should win.
// Late at night in the rain, safety dominates and a door-to-door ride becomes worth paying for.

import { policyFor, applyPolicy } from './policy.js';

export const SAFETY_FACTORS = ['crime', 'lighting', 'crowd', 'weather'];

// Shared safety vocabulary, used by the policy, the explanations and the UI.
export const SAFE_SCORE = 75;
export function safetyLevel(score) {
  if (score == null) return 'Unknown';
  if (score >= SAFE_SCORE) return 'Safe';
  if (score >= 55) return 'Use caution';
  return 'Higher risk';
}
export const MODES = ['walk', 'bike', 'rideshare', 'subway', 'tram', 'ferry', 'bus'];

export const DEFAULT_PROFILE = {
  weights: { crime: 0.35, lighting: 0.2, crowd: 0.2, weather: 0.25 },
  safetyPriority: 0.7, // rider's personal baseline: 0 = only speed/cost, 1 = only safety
  budget: null, // max USD, or null
  avoidModes: [],
  modeAffinity: {}, // learned from feedback, -1..1 per mode
  trips: 0,
};

// Risk below this level counts as "safe enough": being 5 points safer than an
// already-low-risk option shouldn't justify paying 6x more. The bar is generous in easy
// conditions (30) and strict in demanding ones (10).
export function comfortThreshold(contextValue) {
  return Math.round(30 - 20 * Math.max(0, Math.min(1, contextValue)));
}

const clamp = (n, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, n));

export function normalizeProfile(p = {}) {
  const weights = { ...DEFAULT_PROFILE.weights, ...(p.weights || {}) };
  const sum = SAFETY_FACTORS.reduce((s, f) => s + Math.max(0, Number(weights[f]) || 0), 0) || 1;
  for (const f of SAFETY_FACTORS) weights[f] = Math.max(0, Number(weights[f]) || 0) / sum;
  const sp = Number(p.safetyPriority);
  const modeAffinity = {};
  for (const m of MODES) {
    const v = Number(p.modeAffinity?.[m]);
    if (Number.isFinite(v) && v !== 0) modeAffinity[m] = Math.max(-1, Math.min(1, v));
  }
  return {
    weights,
    safetyPriority: Number.isFinite(sp) ? Math.max(0, Math.min(1, sp)) : DEFAULT_PROFILE.safetyPriority,
    budget: p.budget == null || p.budget === '' ? null : Math.max(0, Number(p.budget)),
    avoidModes: Array.isArray(p.avoidModes) ? p.avoidModes : [],
    modeAffinity,
    trips: Number(p.trips) || 0,
  };
}

// How demanding are the conditions right now? 0 = benign (clear daytime), 1 = hostile (late night + rain).
export function conditionsContext(agents, hour) {
  const byId = Object.fromEntries(agents.map((a) => [a.id, a]));
  const sky = byId.lighting?.evidence?.sky;
  const darkness = sky === 'dark' ? 1 : sky === 'twilight' ? 0.5 : sky === 'daylight' ? 0 : null;
  const weatherSev = byId.weather?.evidence?.severity;
  const h = Number.isFinite(hour) ? hour : byId.crowd?.evidence?.hour;
  const lateNight = Number.isFinite(h) && (h >= 22 || h < 5);

  const reasons = [];
  let score = 0;
  // Dark at 5 PM in December (busy streets) is not the same as dark at 1 AM.
  const lateEvening = Number.isFinite(h) && (h >= 21 || h < 6);
  if (darkness === 1) {
    score += lateEvening ? 0.45 : 0.2;
    reasons.push(lateEvening ? 'dark' : 'dark (early evening)');
  } else if (darkness === 0.5) {
    score += 0.12;
    reasons.push('twilight');
  } else if (darkness === 0) reasons.push('daylight');
  if (lateNight) {
    score += 0.25;
    reasons.push('late night');
  }
  if (Number.isFinite(weatherSev)) {
    score += 0.6 * (weatherSev / 100);
    if (weatherSev >= 50) reasons.push('bad weather');
    else if (weatherSev >= 25) reasons.push('some rain/cold');
    else reasons.push('good weather');
  }
  const value = Math.max(0, Math.min(1, score));
  const label = value < 0.3 ? 'benign' : value < 0.65 ? 'moderate' : 'demanding';
  return { value: Math.round(value * 100) / 100, label, reasons };
}

// Rider baseline 0.7 → 0.35 on a clear day, 0.6 on a dark dry evening, 0.85 late night in rain.
export function effectiveSafetyPriority(base, contextValue) {
  return Math.round(Math.max(0.2, Math.min(0.95, base - 0.35 + 0.5 * contextValue)) * 100) / 100;
}

export function rankCandidates(candidates, agents, rawProfile, { hour } = {}) {
  const profile = normalizeProfile(rawProfile);
  const conditions = conditionsContext(agents, hour);
  const p = effectiveSafetyPriority(profile.safetyPriority, conditions.value);
  const threshold = comfortThreshold(conditions.value);
  const byId = Object.fromEntries(agents.map((a) => [a.id, a]));
  let pool = candidates.filter((c) => !profile.avoidModes.includes(c.mode));
  if (!pool.length) pool = candidates;
  const minDur = Math.min(...pool.map((c) => c.durationMin));

  const scored = pool.map((c) => {
    const factors = {};
    let wSum = 0;
    let rSum = 0;
    for (const f of SAFETY_FACTORS) {
      const r = byId[f]?.perRoute?.[c.id]?.risk;
      factors[f] = r == null ? null : r;
      if (r != null) {
        wSum += profile.weights[f];
        rSum += profile.weights[f] * r;
      }
    }
    const coverage = wSum; // share of the safety weight we actually have data for
    const safetyRisk = wSum > 0 ? rSum / wSum : null;
    // Displayed safety score is the plain inverse of risk; the ranking uses the
    // "safe enough" version so tiny differences between low-risk options don't decide.
    const safetyScore = safetyRisk == null ? 50 : 100 - safetyRisk;
    const safetyUtility = safetyRisk == null ? 50 : 100 - (Math.max(0, safetyRisk - threshold) / (100 - threshold)) * 100;
    const timeScore = clamp(100 - ((c.durationMin - minDur) / Math.max(minDur, 1)) * 80);
    const costScore = clamp(100 - (c.cost?.high || 0) * 5);
    const efficiency = 0.55 * timeScore + 0.45 * costScore;
    const overBudget = profile.budget != null && (c.cost?.low || 0) > profile.budget;
    const affinity = profile.modeAffinity[c.mode] || 0;
    const total = p * safetyUtility + (1 - p) * efficiency + affinity * 8;
    return {
      id: c.id,
      factors,
      safetyScore: Math.round(safetyScore),
      safetyRisk: safetyRisk == null ? null : Math.round(safetyRisk),
      safetyUtility: Math.round(safetyUtility),
      mode: c.mode,
      cost: c.cost?.high || 0,
      minutes: Math.round(c.durationMin),
      timeScore: Math.round(timeScore),
      costScore: Math.round(costScore),
      affinityBonus: Math.round(affinity * 8 * 10) / 10,
      total: Math.round(total * 10) / 10,
      overBudget,
      dataCoverage: Math.round(coverage * 100),
    };
  });
  // Budget is a hard constraint, then the time-of-day policy, then the score.
  const policyHour = Number.isFinite(hour) ? hour : agents.find((a) => a.id === 'crowd')?.evidence?.hour;
  const policy = policyFor(policyHour, agents, scored);
  applyPolicy(scored, policy);
  return { ranking: scored, policy, profile, conditions: { ...conditions, baseSafetyPriority: profile.safetyPriority, effectiveSafetyPriority: p, comfortThreshold: threshold } };
}

// Strongest safety concern for a candidate (for explanations).
export function topConcern(score) {
  let best = null;
  for (const f of SAFETY_FACTORS) {
    const r = score.factors[f];
    if (r != null && (!best || r > best.risk)) best = { factor: f, risk: r };
  }
  return best;
}
