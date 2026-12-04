// Time-of-day recommendation policy.
//
// SafeExit's product rule, applied on top of the agents' scores:
//   Daytime  (06:00–15:59)  public options first: tram, subway, ferry, walk or bike. Agents pick which one.
//   Evening  (16:00–21:59)  no preference: the condition-aware score decides.
//   Late night (22:00–05:59) door-to-door rideshare first.
// Safety overrides: severe weather in the day lets rideshare compete; if rideshare is
// unavailable, avoided or over budget at night, the safest public option is used.
// Change the hours here; everything else (UI, orchestrator, tests) reads from this file.

export const POLICY_HOURS = {
  publicFirst: { start: 6, end: 16 }, // [start, end)
  rideshareFirst: { start: 22, end: 6 }, // wraps past midnight
};

export const PUBLIC_MODES = ['tram', 'subway', 'ferry', 'bus', 'walk', 'bike'];
const SAFE_SCORE = 75; // keep in sync with scoring.js
const SEVERE_WEATHER = 70;

const inWindow = (h, { start, end }) => (start <= end ? h >= start && h < end : h >= start || h < end);
const fmt = (h) => `${((h + 11) % 12) + 1} ${h < 12 ? 'AM' : 'PM'}`;

export function policyFor(hour, agents = [], ranking = []) {
  if (!Number.isFinite(hour)) return { window: 'none', label: 'No time policy', preferModes: null, overrideReason: null };
  const weather = agents.find((a) => a.id === 'weather')?.evidence || {};
  const severeAlert = (weather.alerts || []).some((a) => /\((Severe|Extreme)\)/.test(a));
  const severeWeather = severeAlert || (weather.severity ?? 0) >= SEVERE_WEATHER;
  const available = (modes) => ranking.filter((r) => modes.includes(r.mode) && !r.overBudget);

  if (inWindow(hour, POLICY_HOURS.publicFirst)) {
    const base = {
      window: 'day',
      label: `Daytime (${fmt(POLICY_HOURS.publicFirst.start)}–${fmt(POLICY_HOURS.publicFirst.end)}): public options first`,
    };
    if (severeWeather) {
      return { ...base, preferModes: null, overrideReason: severeAlert ? 'Severe weather alert: all options compete on safety.' : 'Very bad weather: all options compete on safety.' };
    }
    if (ranking.length && !available(PUBLIC_MODES).length) {
      return { ...base, preferModes: null, overrideReason: 'No public option is available for this trip.' };
    }
    // Public-first only applies to public options that the agents rate Safe.
    if (ranking.length && !available(PUBLIC_MODES).some((r) => r.safetyScore >= SAFE_SCORE)) {
      return { ...base, preferModes: null, overrideReason: 'No public option is rated Safe right now, so every option competes on safety.' };
    }
    return { ...base, preferModes: PUBLIC_MODES, minSafety: SAFE_SCORE, overrideReason: null };
  }

  if (inWindow(hour, POLICY_HOURS.rideshareFirst)) {
    const base = {
      window: 'late-night',
      label: `Late night (${fmt(POLICY_HOURS.rideshareFirst.start)}–${fmt(POLICY_HOURS.rideshareFirst.end)}): door-to-door rideshare first`,
    };
    if (ranking.length && !available(['rideshare']).length) {
      const why = ranking.some((r) => r.mode === 'rideshare') ? 'Rideshare is over your budget' : 'Rideshare is unavailable or switched off';
      return { ...base, preferModes: null, overrideReason: `${why}, so the safest public option is chosen.` };
    }
    return { ...base, preferModes: ['rideshare'], overrideReason: null };
  }

  return { window: 'evening', label: `Evening (${fmt(POLICY_HOURS.publicFirst.end)}–${fmt(POLICY_HOURS.rideshareFirst.start)}): the data decides`, preferModes: null, overrideReason: null };
}

// Stable re-order used for the final ranking.
export function applyPolicy(ranking, policy) {
  for (const r of ranking) {
    r.preferred = policy.preferModes ? policy.preferModes.includes(r.mode) && (!policy.minSafety || r.safetyScore >= policy.minSafety) : true;
  }
  // Order: within budget → allowed by the time-of-day rule → rated Safe → best score.
  // So whenever any option is rated Safe, a Safe option is recommended; price/speed only
  // decide among options at the same safety tier.
  const safe = (r) => Number(r.safetyScore >= SAFE_SCORE);
  ranking.sort(
    (a, b) =>
      Number(a.overBudget) - Number(b.overBudget) ||
      Number(b.preferred) - Number(a.preferred) ||
      safe(b) - safe(a) ||
      b.total - a.total,
  );
  ranking.forEach((r, i) => (r.rank = i + 1));
  return ranking;
}
