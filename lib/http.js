// fetch with timeout and readable errors. Works in Node 20+ and the browser.

export class FetchError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export async function fetchWithTimeout(url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal, cache: 'no-store' });
    return res;
  } catch (err) {
    if (err.name === 'AbortError') throw new FetchError(`Timed out after ${timeoutMs} ms`, 0);
    throw new FetchError(err.message || 'Network error', 0);
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchJson(url, options = {}, timeoutMs = 10000) {
  const res = await fetchWithTimeout(url, options, timeoutMs);
  if (!res.ok) {
    let body = '';
    try {
      body = (await res.text()).slice(0, 300);
    } catch {
      /* ignore */
    }
    throw new FetchError(`HTTP ${res.status} from ${new URL(url).host}${body ? `: ${body}` : ''}`, res.status);
  }
  return res.json();
}
