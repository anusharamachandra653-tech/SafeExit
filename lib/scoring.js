// Deterministic multi-factor ranking. The orchestrator uses this as the baseline the
// LLM must reason from (and falls back to it entirely if Claude is unavailable).

export const SAFETY_FACTORS = ['crime', 'lighting', 'crowd', 'weather'];

export const DEFAULT_PROFILE = {
  weights: { crime: 0.35, lighting: 0.2, crowd: 0.2, weather: 0.25 },
  safetyPriority: 0.7, // 0 = only speed/cost, 1 = only safety
  budget: null, // max USD, or null
  avoidModes: [],
  trips: 0,
};

const clamp = (n, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, n));

export function normalizeProfile(p = {}) {
  const weights = { ...DEFAULT_PROFILE.weights, ...(p.weights || {}) };
  const sum = SAFETY_FACTORS.reduce((s, f) => s + Math.max(0, Number(weights[f]) || 0), 0) || 1;
  for (const f of SAFETY_FACTORS) weights[f] = Math.max(0, Number(weights[f]) || 0) / sum;
  const sp = Number(p.safetyPriority);
  return {
    weights,
    safetyPriority: Number.isFinite(sp) ? Math.max(0, Math.min(1, sp)) : DEFAULT_PROFILE.safetyPriority,
    budget: p.budget == null || p.budget === '' ? null : Math.max(0, Number(p.budget)),
    avoidModes: Array.isArray(p.avoidModes) ? p.avoidModes : [],
    trips: Number(p.trips) || 0,
  };
}

export function rankCandidates(candidates, agents, rawProfile) {
  const profile = normalizeProfile(rawProfile);
  const byId = Object.fromEntries(agents.map((a) => [a.id, a]));
  const minDur = Math.min(...candidates.map((c) => c.durationMin));
  let pool = candidates.filter((c) => !profile.avoidModes.includes(c.mode));
  if (!pool.length) pool = candidates;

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
    const safetyScore = safetyRisk == null ? 50 : 100 - safetyRisk;
    const timeScore = clamp(100 - ((c.durationMin - minDur) / Math.max(minDur, 1)) * 80);
    const costScore = clamp(100 - (c.cost?.high || 0) * 4);
    const efficiency = 0.75 * timeScore + 0.25 * costScore;
    const overBudget = profile.budget != null && (c.cost?.low || 0) > profile.budget;
    const total = profile.safetyPriority * safetyScore + (1 - profile.safetyPriority) * efficiency;
    return {
      id: c.id,
      factors,
      safetyScore: Math.round(safetyScore),
      timeScore: Math.round(timeScore),
      costScore: Math.round(costScore),
      total: Math.round(total * 10) / 10,
      overBudget,
      dataCoverage: Math.round(coverage * 100),
    };
  });
  // Budget is a hard constraint: anything over budget ranks below every option within it.
  scored.sort((a, b) => Number(a.overBudget) - Number(b.overBudget) || b.total - a.total);
  scored.forEach((s, i) => (s.rank = i + 1));
  return { ranking: scored, profile };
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
