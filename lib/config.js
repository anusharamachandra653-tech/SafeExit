// Central server-side configuration. Never import this from client components:
// it reads secrets from the environment.

const env = (typeof process !== 'undefined' && process.env) || {};

export const config = {
  anthropicKey: env.ANTHROPIC_API_KEY || '',
  orchestratorModel: env.ORCHESTRATOR_MODEL || 'claude-sonnet-5-5',
  agentModel: env.AGENT_MODEL || 'claude-haiku-5-5',
  agentSummaries: (env.AGENT_LLM_SUMMARIES || 'true').toLowerCase() !== 'false',
  openDataToken: env.NYC_OPEN_DATA_APP_TOKEN || '',
  userAgent: env.CONTACT_USER_AGENT || 'SafeExit student prototype (Cornell Tech)',
  kvUrl: env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL || '',
  kvToken: env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN || '',
  fareSubway: Number(env.FARE_SUBWAY || 3.0),
  fareBikeShare: Number(env.FARE_BIKE_SHARE || 4.99),
  fareFerry: Number(env.FARE_FERRY || 4.5),
  overpassUrl: env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter',
  overpassFallbackUrl: 'https://overpass.kumi.systems/api/interpreter',
  osrmBase: 'https://routing.openstreetmap.de',
  timeZone: 'America/New_York',
};

// NYC bounding box (generous). Data sources (NYPD, 311) only cover NYC.
export const NYC_BOUNDS = { south: 40.477, west: -74.26, north: 40.92, east: -73.69 };

export function inNYC(lat, lon) {
  return lat >= NYC_BOUNDS.south && lat <= NYC_BOUNDS.north && lon >= NYC_BOUNDS.west && lon <= NYC_BOUNDS.east;
}
