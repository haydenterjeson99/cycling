// The note summariser. Everything that needs the Anthropic key goes through
// /api/claude on this same origin.
//
// This used to point at a Cloudflare Worker, which existed only because GitHub
// Pages cannot host a function. On a host that can, the endpoint is local, the
// CORS allowlist is gone, and there is no second deployment holding a copy of
// the key.
//
// Strava no longer lives here at all — see src/lib/strava.js, which both tabs
// share.

async function call(path, init = {}) {
  const res = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  if (!res.ok) {
    let msg = `${path} failed (${res.status})`;
    try { msg = (await res.json()).error || msg; } catch { /* not JSON */ }
    throw new Error(msg);
  }
  return res.json();
}

/**
 * Ask Claude to turn a rough note about a missed or altered session into a
 * one-line cause. The function builds the prompt; this endpoint cannot be used
 * as a general-purpose model proxy.
 */
export async function summariseNote({ session, note, weekContext }) {
  const data = await call('/api/claude', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'session-note',
      session: {
        name: session.name,
        date: session.date,
        status: session.meta.status,
        plannedMi: session.distanceMi,
        actualMi: session.meta.actualMi,
        isGroupRide: session.isGroupRide,
        band: session.band,
      },
      note,
      weekContext,
    }),
  });
  return data.text || '';
}

/** A short read on the week as a whole, from the same fixed-prompt endpoint. */
export async function summariseWeek({ scorecard, notes }) {
  const data = await call('/api/claude', {
    method: 'POST',
    body: JSON.stringify({ kind: 'week-review', scorecard, notes }),
  });
  return data.text || '';
}
