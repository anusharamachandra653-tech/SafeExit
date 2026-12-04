export const PRESETS = {
  cornellTech: { name: 'Cornell Tech, Roosevelt Island', lat: 40.7556, lon: -73.9557 },
  traderJoes: { name: "Trader Joe's, 405 E 59th St", lat: 40.7596, lon: -73.9612 },
};

export const DEMO_TRIP = { origin: PRESETS.cornellTech, dest: PRESETS.traderJoes };

export const MODE_ICON = { walk: '🚶', bike: '🚲', rideshare: '🚗', subway: '🚇', tram: '🚡', ferry: '⛴️', bus: '🚌' };

// Icons for every vehicle in an option, e.g. tram → subway shows 🚡→🚇
export function modeIcons(c) {
  const list = c.modes?.length ? c.modes : [c.mode];
  return list.map((m) => MODE_ICON[m] || '🚏').join('→');
}

export const MODE_NAME = { subway: 'Subway', tram: 'Roosevelt Island Tram', ferry: 'Ferry', bus: 'Bus', walk: 'Walk', bike: 'Citi Bike', rideshare: 'Rideshare (Uber/Lyft)' };

export const FACTOR_LABEL = { crime: 'Incidents', lighting: 'Lighting', crowd: 'Isolation', weather: 'Weather' };

export const LEG_COLOR = { walk: '#5EE6B8', bike: '#7FD1FF', car: '#FFC861', subway: '#B79CFF', tram: '#FF8FB1', ferry: '#4FC3F7', bus: '#4DD0A1', wait: '#ffffff' };

export function formatCost(cost) {
  if (!cost || (!cost.low && !cost.high)) return 'Free';
  if (cost.low === cost.high) return `$${cost.low.toFixed(2)}`;
  return `$${Math.round(cost.low)}–${Math.round(cost.high)}`;
}

export function formatMin(m) {
  const n = Math.round(m);
  if (n < 60) return `${n} min`;
  return `${Math.floor(n / 60)} h ${n % 60} min`;
}

export function formatDist(m) {
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1609.34).toFixed(1)} mi`;
}
