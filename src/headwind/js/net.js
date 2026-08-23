// Fetch with retry.
//
// The free forecast tier rate-limits, and mobile networks drop requests. Both
// failures are transient and both would otherwise dead-end a route load, so
// they get a few patient retries rather than an error message.

const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504]);

export class HttpError extends Error {
  constructor(status, message, retryable) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.retryable = retryable;
  }
}

export async function fetchRetry(url, {
  signal, attempts = 4, baseDelay = 700, headers,
} = {}) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) {
      // Exponential backoff with jitter, so a burst of parallel requests
      // doesn't retry in lockstep and re-trip the limit.
      const wait = baseDelay * 2 ** (attempt - 1) * (0.7 + Math.random() * 0.6);
      await new Promise((r) => setTimeout(r, wait));
    }
    try {
      const res = await fetch(url, { signal, headers });
      if (res.ok) return res;
      if (!RETRYABLE.has(res.status) || attempt === attempts - 1) {
        throw new HttpError(res.status, describe(res.status), RETRYABLE.has(res.status));
      }
      lastError = new HttpError(res.status, describe(res.status), true);
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      if (e instanceof HttpError && !e.retryable) throw e;
      if (attempt === attempts - 1) throw e;
      lastError = e;
    }
  }
  throw lastError;
}

function describe(status) {
  if (status === 429) {
    // Open-Meteo's free tier caps requests per minute, per hour and per day.
    // The hourly cap resets on the hour, so backing off for a few seconds
    // will not clear it — say something the user can act on.
    return 'the free weather service\'s request limit is used up — it resets on the hour';
  }
  if (status >= 500) return `the weather service is having trouble (${status})`;
  return `request failed (${status})`;
}
