// Orchestrator Agent.
// 1. Builds candidate trips (real routes + estimated transit).
// 2. Dispatches the four specialist agents in parallel.
// 3. Computes the transparent baseline ranking.
// 4. Asks Claude to make the final call from the agents' reports, the rider's learned
//    preferences and recent feedback. Falls back to the baseline if Claude is unavailable
//    or returns something invalid.
// Progress is reported through `emit(event)` so the UI can show agents working live.

import { config } from './config.js';
import { buildCandidates, exposure } from './routing.js';
import { createSharedContext } from './agents/common.js';
import { weatherAgent } from './agents/weather.js';
import { crimeAgent } from './agents/crime.js';
import { lightingAgent } from './agents/lighting.js';
import { crowdAgent } from './agents/crowd.js';
import { rankCandidates, topConcern, SAFETY_FACTORS, safetyLevel } from './scoring.js';
import { claude, claudeAvailable, extractJson } from './claude.js';
import { formatNY, nyParts } from './time.js';
import { timeBand } from './agents/crowd.js';

const AGENTS = [
  { id: 'weather', name: 'Weather Agent', run: weatherAgent },
  { id: 'crime', name: 'Crime Agent', run: crimeAgent },
  { id: 'lighting', name: 'Lighting Agent', run: lightingAgent },
  { id: 'crowd', name: 'Crowd Agent', run: crowdAgent },
];

const FACTOR_WORDS = { crime: 'reported incidents', lighting: 'lighting', crowd: 'isolation', weather: 'weather' };

export async function orchestrate({ origin, dest, originName, destName, when, profile, memory = [], community = {} }, emit = () => {}) {
  const started = Date.now();
  emit({ type: 'stage', stage: 'routes', message: 'Finding real routes and nearby stations…' });
  const { candidates, unavailable = [], warnings, notices = [], context } = await buildCandidates(origin, dest, when);
  if (!candidates.length) {
    throw new Error(`No routes could be built. ${warnings.join(' ')}`);
  }
  emit({ type: 'routes', candidates: candidates.map(publicCandidate), unavailable, warnings });

  emit({ type: 'stage', stage: 'agents', message: 'Dispatching specialist agents…' });
  const shared = createSharedContext(candidates);
  const input = { origin, dest, candidates, when, shared };
  const agents = await Promise.all(
    AGENTS.map(async (a) => {
      emit({ type: 'agent-start', id: a.id, name: a.name });
      const t0 = Date.now();
      let result;
      try {
        result = await a.run(input);
      } catch (err) {
        result = {
          id: a.id, name: a.name, status: 'unavailable', error: err.message,
          perRoute: Object.fromEntries(candidates.map((c) => [c.id, { risk: null, level: 'unknown', findings: [] }])),
          summary: `${a.name} failed: ${err.message}`, sources: [], evidence: {},
        };
      }
      result.ms = Date.now() - t0;
      emit({ type: 'agent-done', agent: publicAgent(result) });
      return result;
    }),
  );

  emit({ type: 'stage', stage: 'orchestrator', message: 'Orchestrator is weighing the trade-offs…' });
  const { ranking, profile: normProfile, conditions, policy } = rankCandidates(candidates, agents, profile, { hour: context.hour });
  const byId = Object.fromEntries(candidates.map((c) => [c.id, c]));
  emit({ type: 'conditions', conditions, policy });

  let decision = null;
  let decidedBy = 'rules';
  let orchestratorError = null;
  if (claudeAvailable()) {
    try {
      decision = await claudeDecision({ candidates, unavailableModes: unavailable, agents, ranking, conditions, policy, profile: normProfile, memory, community, when, originName, destName });
      decidedBy = 'claude';
    } catch (err) {
      orchestratorError = err.message;
      console.warn('[SafeExit] Claude orchestrator fallback:', err.message);
    }
  } else {
    orchestratorError = 'ANTHROPIC_API_KEY not set; using rule-based orchestration.';
  }
  if (!decision) decision = ruleDecision(ranking, byId, agents, conditions, policy);

  const result = {
    decidedBy,
    orchestratorError,
    model: decidedBy === 'claude' ? config.orchestratorModel : null,
    departure: { iso: when.toISOString(), label: formatNY(when), hour: context.hour, band: timeBand(context.hour) },
    candidates: candidates.map(publicCandidate),
    unavailable,
    ranking,
    agents: agents.map(publicAgent),
    decision,
    conditions,
    policy,
    profileUsed: normProfile,
    warnings,
    notices,
    elapsedMs: Date.now() - started,
  };
  emit({ type: 'done', result });
  return result;
}

// Claude may override the baseline, but only among options that are reasonably close.
export const MAX_OVERRIDE_GAP = 8;

async function claudeDecision({ candidates, unavailableModes = [], agents, ranking, conditions, policy, profile, memory, community, when, originName, destName }) {
  const rankById = Object.fromEntries(ranking.map((r) => [r.id, r]));
  // Claude chooses among options the policy allows and that are close to the top score;
  // the rest are listed briefly so it can still describe trade-offs.
  const top = ranking[0];
  const eligible = ranking.filter((r) => r.preferred && !r.overBudget && top.total - r.total <= MAX_OVERRIDE_GAP);
  const choosable = eligible.length ? eligible : [top];
  const otherOptions = ranking
    .filter((r) => !choosable.includes(r))
    .map((r) => {
      const c = candidates.find((x) => x.id === r.id);
      return { label: c.label, minutes: Math.round(c.durationMin), costUSD: c.cost.high, safetyScore: r.safetyScore, safetyLevel: safetyLevel(r.safetyScore), whyNotChoosable: r.overBudget ? 'over budget' : !r.preferred ? 'outside the time-of-day policy' : 'scored well below the top option' };
    });
  const options = choosable.map((r) => {
    const c = candidates.find((x) => x.id === r.id);
    const ex = exposure(c);
    return {
      id: c.id,
      label: c.label,
      minutes: Math.round(c.durationMin),
      outdoorMinutes: Math.round(ex.outdoorMin),
      cost: c.cost.low === c.cost.high ? `$${c.cost.low.toFixed(2)}` : `$${c.cost.low.toFixed(0)}-${c.cost.high.toFixed(0)} (estimate)`,
      legs: c.legs.map((l) => `${l.label} (${Math.round(l.durationMin)} min${l.approximate ? ', estimated' : ''})`),
      riskByAgent: r.factors,
      findings: Object.fromEntries(agents.map((a) => [a.id, a.perRoute?.[c.id]?.findings || []])),
      safetyScore: r.safetyScore,
      safetyLevel: safetyLevel(r.safetyScore),
      dataSource: c.source || null,
      baselineScore: r.total,
      allowedByTimePolicy: r.preferred,
      baselineRank: r.rank,
      overBudget: r.overBudget,
      notes: c.notes,
    };
  });
  const payload = {
    trip: { from: originName || 'origin', to: destName || 'destination', departure: formatNY(when), timeBand: timeBand(nyParts(when).hour) },
    timePolicy: { rule: policy.label, preferredModes: policy.preferModes, override: policy.overrideReason },
    conditions: {
      level: conditions.label,
      factors: conditions.reasons,
      safetyWeightUsedForThisTrip: `${Math.round(conditions.effectiveSafetyPriority * 100)}% safety / ${Math.round((1 - conditions.effectiveSafetyPriority) * 100)}% speed+cost`,
    },
    riderPreferences: {
      factorWeights: profile.weights,
      baselineSafetyVsSpeed: `${Math.round(profile.safetyPriority * 100)}% safety / ${Math.round((1 - profile.safetyPriority) * 100)}% speed+cost`,
      learnedModeAffinity: profile.modeAffinity,
      budgetUSD: profile.budget,
      avoidModes: profile.avoidModes,
      tripsCompleted: profile.trips,
    },
    riderRecentFeedback: memory,
    communityFeedback: community,
    otherOptionsNotChoosable: otherOptions,
    modesNotPossibleForThisTrip: unavailableModes,
    agentReports: agents.map((a) => ({ agent: a.name, status: a.status, summary: a.summary, caveat: a.caveat || null, error: a.error || null })),
    options,
  };

  const system = [
    'You are the Orchestrator Agent of SafeExit, an app that recommends the safest sensible way to get somewhere in New York City.',
    'Four specialist agents (Weather, Crime, Lighting, Crowd) have analyzed each option; risk values are 0-100 (higher = worse, null = no data).',
    'Each option has a transparent baseline score. Start from the highest one; choose another listed option only for a concrete reason grounded in the reports or the rider\'s feedback.',
    'SafeExit has a time-of-day policy (see timePolicy). "options" contains only the options you may recommend; "otherOptionsNotChoosable" are for comparison only. Use the agents\' data to choose the best of the allowed options, and mention the policy naturally when it applies (e.g. "During the day, public transit is the recommended way to travel").',
    'Explain the recommendation through the four agent checks (reported incidents, lighting, isolation/crowd, weather) using the findings given. If the recommended option is not the one with the highest safetyScore among ALL options (including otherOptionsNotChoosable), the first tradeoff MUST name that safer option and say why it was not chosen (e.g. both rated Safe, but it costs 6x more). Never leave a higher safety score unexplained.',
    'Match the recommendation to the conditions. When conditions are benign (daylight, good weather), every option is usually safe enough, so prefer the cheapest reasonable option (walking, tram, subway, ferry, bike) and do NOT default to rideshare just because it has the least street exposure. Rideshare is worth its cost when conditions are demanding (dark, late night, bad weather) or when the other options carry clearly higher risk. Raw incident counts are higher on busy streets because more people pass through; that alone is not a reason to choose a car. Explain the choice in terms of the conditions. If unsure, keep the baseline top option.',
    'Rules: choose only from the given option ids. Never recommend an option marked overBudget or a mode the rider avoids unless every option is. Use only the facts provided; do not invent incidents, statistics or live conditions. Treat crime data as historical reports, not a judgment about a neighborhood or its residents. Mention when data is missing or estimated. Bookings are not connected, so never imply a ride was booked.',
    'Reply with ONLY a JSON object: {"recommended_id": string, "runner_up_id": string|null, "headline": string (max 12 words), "why": [2-3 short strings], "tradeoffs": [1-2 short strings comparing to the runner-up], "watch_outs": [0-2 short practical tips for this trip], "confidence": "high"|"medium"|"low"}',
  ].join('\n');

  const { text } = await claude({
    model: config.orchestratorModel,
    system,
    messages: [{ role: 'user', content: JSON.stringify(payload) }],
    maxTokens: 700,
    timeoutMs: 30000,
  });
  const out = extractJson(text);
  if (!out || !rankById[out.recommended_id]) throw new Error('Orchestrator returned an invalid recommendation');
  if (!choosable.some((r) => r.id === out.recommended_id)) throw new Error(`Orchestrator chose a non-eligible option (${out.recommended_id})`);
  const pick = rankById[out.recommended_id];
  const allBlocked = ranking.every((r) => r.overBudget);
  if (pick.overBudget && !allBlocked) throw new Error('Orchestrator picked an over-budget option');
  if (ranking[0].total - pick.total > MAX_OVERRIDE_GAP) {
    throw new Error(`Orchestrator override rejected: ${out.recommended_id} scored ${Math.round(ranking[0].total - pick.total)} points below the top option`);
  }
  if (!pick.preferred && ranking.some((r) => r.preferred && !r.overBudget)) {
    throw new Error(`Orchestrator override rejected: ${out.recommended_id} is outside the time-of-day policy (${policy.label})`);
  }
  // In easy conditions, don't let the model upsell a much pricier ride over the baseline pick.
  if (conditions.label === 'benign' && pick.id !== ranking[0].id && pick.cost > ranking[0].cost + 5) {
    throw new Error(`Orchestrator override rejected: ${out.recommended_id} costs much more than ${ranking[0].id} in easy conditions`);
  }
  const runner =
    out.runner_up_id && rankById[out.runner_up_id] && out.runner_up_id !== out.recommended_id
      ? out.runner_up_id
      : ranking.find((r) => r.id !== out.recommended_id)?.id || null;
  // Guarantee consistency: if a safer option exists, the explanation must address it.
  const byIdAll = Object.fromEntries(candidates.map((c) => [c.id, c]));
  const safest = [...ranking].sort((x, y) => y.safetyScore - x.safetyScore)[0];
  let tradeoffs = arr(out.tradeoffs, 2);
  if (safest.id !== pick.id && safest.safetyScore > pick.safetyScore) {
    const safestLabel = byIdAll[safest.id].label.toLowerCase();
    const mentioned = tradeoffs.some((t) => t.toLowerCase().includes(safestLabel.split(' ')[0]));
    if (!mentioned) tradeoffs = [safestComparison(pick, safest, byIdAll), ...tradeoffs].filter(Boolean).slice(0, 2);
  }
  return {
    recommendedId: out.recommended_id,
    runnerUpId: runner,
    headline: String(out.headline || '').slice(0, 120),
    why: arr(out.why, 3),
    tradeoffs,
    watchOuts: arr(out.watch_outs, 2),
    confidence: ['high', 'medium', 'low'].includes(out.confidence) ? out.confidence : 'medium',
    deviatesFromBaseline: out.recommended_id !== ranking[0].id,
    deviationReason: null,
  };
}

const arr = (a, n) => (Array.isArray(a) ? a.filter((x) => typeof x === 'string').slice(0, n) : []);

const RISK_WORD = (r) => (r == null ? 'no data' : r < 25 ? 'low' : r < 55 ? 'moderate' : 'high');
const FACTOR_NAME = { crime: 'reported incidents', lighting: 'lighting risk', crowd: 'isolation', weather: 'weather exposure' };
const priceText = (c) => (!c.cost.high ? 'free' : c.cost.low === c.cost.high ? `$${c.cost.low.toFixed(2)}` : `$${Math.round(c.cost.low)}–${Math.round(c.cost.high)}`);

export function factorSummary(score) {
  return SAFETY_FACTORS.map((f) => `${FACTOR_NAME[f]} ${RISK_WORD(score.factors[f])}`).join(', ');
}

// Explain the pick vs. the safest option, so a higher safety number elsewhere never looks like a contradiction.
export function safestComparison(best, safest, byId) {
  if (!safest || safest.id === best.id) return null;
  const c = byId[best.id];
  const s = byId[safest.id];
  const gap = safest.safetyScore - best.safetyScore;
  if (gap <= 0) return null;
  const both = safetyLevel(best.safetyScore) === 'Safe' && safetyLevel(safest.safetyScore) === 'Safe';
  const dt = Math.round(s.durationMin - c.durationMin);
  const extraCost = (s.cost.high || 0) - (c.cost.high || 0);
  const parts = [];
  if (extraCost > 1) parts.push(`costs ${priceText(s)} vs ${priceText(c)}`);
  if (dt > 1) parts.push(`takes ${dt} min longer`);
  else if (dt < -1) parts.push(`is ${-dt} min faster`);
  return `${s.label} scores ${gap} points higher on safety (${safest.safetyScore} vs ${best.safetyScore})${both ? ', but both are rated Safe' : ''}${parts.length ? `; it ${parts.join(' and ')}` : ''}.`;
}

export function ruleDecision(ranking, byId, agents, conditions, policy) {
  const best = ranking[0];
  const runner = ranking[1];
  const c = byId[best.id];
  const safest = [...ranking].sort((a, b) => b.safetyScore - a.safetyScore)[0];
  const why = [];
  const level = safetyLevel(best.safetyScore);
  if (policy?.window === 'day' && !policy.overrideReason) {
    why.push(`Daytime trip: ${c.label} is rated ${level} (${best.safetyScore}/100), so SafeExit picks the best-value public option instead of paying for a car.`);
  } else if (policy?.window === 'late-night' && !policy.overrideReason) {
    why.push('Late at night SafeExit prefers door-to-door travel: no walking or waiting on dark, quiet streets.');
  } else if (policy?.overrideReason) {
    why.push(policy.overrideReason);
  } else if (safest.id === best.id) {
    why.push(`Safest of the ${ranking.length} options (${best.safetyScore}/100) at a reasonable time and cost.`);
  } else {
    why.push(`Best balance of safety (${level}, ${best.safetyScore}/100), travel time and cost right now.`);
  }
  why.push(`Agent checks for this route: ${factorSummary(best)}.`);
  why.push(`${Math.round(c.durationMin)} min, ${priceText(c)}.`);
  const tradeoffs = [];
  const vsSafest = safestComparison(best, safest, byId);
  if (vsSafest) tradeoffs.push(vsSafest);
  else if (runner) {
    const r = byId[runner.id];
    const dt = Math.round(r.durationMin - c.durationMin);
    tradeoffs.push(`${r.label} is ${dt >= 0 ? `${dt} min slower` : `${-dt} min faster`}, ${priceText(r)}, safety ${runner.safetyScore}/100.`);
  }
  const missing = agents.filter((a) => a.status === 'unavailable').map((a) => a.name);
  return {
    recommendedId: best.id,
    runnerUpId: runner?.id || null,
    headline: `Take ${c.label}`,
    why,
    tradeoffs,
    watchOuts: missing.length ? [`${missing.join(', ')} could not load data, so the recommendation uses the other checks.`] : [],
    confidence: best.dataCoverage >= 75 && !missing.length ? 'high' : best.dataCoverage >= 50 ? 'medium' : 'low',
    deviatesFromBaseline: false,
    deviationReason: null,
  };
}

function publicCandidate(c) {
  return {
    id: c.id,
    mode: c.mode,
    modes: c.modes || [c.mode],
    label: c.label,
    durationMin: Math.round(c.durationMin * 10) / 10,
    distanceM: Math.round(c.distanceM),
    cost: c.cost,
    legs: c.legs.map((l) => ({ ...l, coords: l.coords.map(([a, b]) => [Math.round(a * 1e6) / 1e6, Math.round(b * 1e6) / 1e6]) })),
    steps: c.steps,
    notes: c.notes,
    source: c.source || null,
    live: Boolean(c.live),
    estimated: Boolean(c.estimated),
  };
}

function publicAgent(a) {
  return {
    id: a.id,
    name: a.name,
    status: a.status,
    summary: a.summary,
    summaryBy: a.summaryBy || 'template',
    caveat: a.caveat || null,
    error: a.error || null,
    perRoute: Object.fromEntries(Object.entries(a.perRoute || {}).map(([k, v]) => [k, { risk: v.risk, level: v.level, findings: v.findings }])),
    evidence: a.evidence,
    dataUsed: a.dataUsed || (a.error ? [{ label: 'Error', value: a.error }] : []),
    fetchedAt: a.fetchedAt || null,
    sources: a.sources,
    ms: a.ms,
  };
}

export { SAFETY_FACTORS };
