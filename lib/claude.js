// Minimal Claude Messages API client (no SDK dependency).

import { config } from './config.js';
import { fetchWithTimeout } from './http.js';

export function claudeAvailable() {
  return Boolean(config.anthropicKey);
}

export async function claude({ model, system, messages, maxTokens = 800, timeoutMs = 30000 }) {
  if (!config.anthropicKey) throw new Error('ANTHROPIC_API_KEY is not set');
  const res = await fetchWithTimeout(
    'https://api.anthropic.com/v1/messages',
    {
      method: 'POST',
      headers: {
        'x-api-key': config.anthropicKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ model, max_tokens: maxTokens, system, messages }),
    },
    timeoutMs,
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    throw new Error(`Claude API error: ${msg}`);
  }
  const text = (data.content || [])
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim();
  return { text, usage: data.usage, model: data.model };
}

// Pull the first JSON object out of a model response.
export function extractJson(text) {
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}
