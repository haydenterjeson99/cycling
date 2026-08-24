// The one Strava client, shared by both tabs.
//
// This module is the whole reason the two apps merged. Strava permits exactly
// one Authorization Callback Domain per application, and it invalidates an
// athlete's existing token when the same application re-authorises them with a
// different scope set. Two deployments therefore could not both hold a working
// connection: whichever one you logged into last silently broke the other.
//
// One origin, one callback, one cookie. Nothing here ever sees a token — the
// session lives in an httpOnly cookie that only /api/strava/* can read, so a
// bug on this side cannot leak it.

const PROXY = '/api/strava/proxy';
const METERS_PER_MILE = 1609.344;

async function call(path, params = {}) {
  const qs = new URLSearchParams({ path, ...params });
  const res = await fetch(`${PROXY}?${qs}`, { credentials: 'same-origin' });
  if (res.status === 401) {
    const err = new Error('Not connected to Strava.');
    err.code = 'unauthorised';
    throw err;
  }
  if (res.status === 429) {
    throw new Error('Strava rate limit reached. Try again in fifteen minutes.');
  }
  if (!res.ok) {
    let msg = `Strava request failed (${res.status})`;
    try { msg = (await res.json()).error || msg; } catch { /* not JSON */ }
    throw new Error(msg);
  }
  return res;
}

// --------------------------------------------------------------- connection

export async function status() {
  try {
    const res = await fetch('/api/strava/status', { credentials: 'same-origin' });
    if (!res.ok) return { configured: false, connected: false };
    return await res.json();
  } catch {
    // No backend at all — a static host. GPX upload still works.
    return { configured: false, connected: false };
  }
}

/**
 * `from` names the tab that offered the button. Strava hands it back untouched
 * as the OAuth `state`, and the shell reads it off the return URL, so
 * connecting from Headwind does not dump you on the training week afterwards.
 */
export function loginUrl(from) {
  return from ? `/api/strava/login?from=${encodeURIComponent(from)}` : '/api/strava/login';
}

export async function logout() {
  await fetch('/api/strava/logout', { method: 'POST', credentials: 'same-origin' });
}

export async function athlete() {
  return (await call('/athlete')).json();
}

// -------------------------------------------------------------- Headwind use

export async function listRoutes({ perPage = 60 } = {}) {
  const raw = await (await call('/athlete/routes', { per_page: perPage })).json();
  return raw.map((r) => ({
    id: r.id_str || String(r.id),
    name: r.name,
    distance: r.distance,
    elevationGain: r.elevation_gain,
    type: r.type === 1 ? 'Ride' : r.type === 2 ? 'Run' : 'Other',
    subType: r.sub_type,
    private: Boolean(r.private),
    starred: Boolean(r.starred),
    updatedAt: r.updated_at,
    polyline: (r.map && (r.map.summary_polyline || r.map.polyline)) || null,
  }));
}

export async function routeGpx(id) {
  const res = await call(`/routes/${id}/export_gpx`);
  return res.text();
}

/**
 * The route detail, for the custom waypoints you dropped on it in Strava.
 *
 * These do not come through `export_gpx` — that carries the track and nothing
 * else — so the waypoints need their own call. Each one gives a title, and
 * `distance_into_route` in metres, which is exactly the anchor a stop needs, so
 * nothing has to be inferred from coordinates.
 */
export async function routeWaypoints(id) {
  const raw = await (await call(`/routes/${id}`)).json();
  return (raw.waypoints || []).map((w) => ({
    title: (w.title || '').trim(),
    description: (w.description || '').trim(),
    categories: Array.isArray(w.categories) ? w.categories : [],
    distance: Number(w.distance_into_route),
    lat: Array.isArray(w.latlng) ? w.latlng[0] : null,
    lon: Array.isArray(w.latlng) ? w.latlng[1] : null,
  })).filter((w) => Number.isFinite(w.distance));
}

// Recent rides, used to calibrate the power model. Ninety days is long enough
// to cover a range of terrain and short enough to reflect current fitness.
export async function recentActivities({ days = 120, pages = 3 } = {}) {
  const after = Math.floor((Date.now() - days * 86400_000) / 1000);
  const all = [];
  for (let page = 1; page <= pages; page++) {
    const batch = await (await call('/athlete/activities', {
      after, page, per_page: 100,
    })).json();
    if (!Array.isArray(batch) || batch.length === 0) break;
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all.map((a) => ({
    id: String(a.id),
    name: a.name,
    type: a.sport_type || a.type,
    distance: a.distance,
    movingTime: a.moving_time,
    elapsedTime: a.elapsed_time,
    elevationGain: a.total_elevation_gain,
    averageSpeed: a.average_speed,
    startDate: a.start_date_local,
  }));
}

// --------------------------------------------------------------- Trainer use

/**
 * Activities in a date range, in the shape the weekly review reconciler wants:
 * imperial, minutes, and a discipline split.
 *
 * This used to go through a Cloudflare Worker holding a hand-minted refresh
 * token as a secret. It reads the same browser session as Headwind now, so
 * there is one connection to keep alive instead of two that fought each other.
 */
export async function activitiesBetween({ after, before }) {
  const raw = await (await call('/athlete/activities', {
    after: String(Math.floor(new Date(after).getTime() / 1000)),
    before: String(Math.floor(new Date(before).getTime() / 1000)),
    per_page: 100,
  })).json();

  return (raw || []).map((a) => ({
    id: a.id,
    name: a.name,
    type: a.sport_type || a.type,
    discipline: /run/i.test(a.sport_type || a.type || '') ? 'run' : 'bike',
    startLocal: a.start_date_local,
    date: (a.start_date_local || '').slice(0, 10),
    distanceMi: Math.round((a.distance / METERS_PER_MILE) * 10) / 10,
    movingMin: Math.round(a.moving_time / 60),
    elapsedMin: Math.round(a.elapsed_time / 60),
    elevationFt: Math.round(a.total_elevation_gain * 3.28084),
    avgSpeedMph: Math.round((a.average_speed * 2.2369362) * 10) / 10,
    url: `https://www.strava.com/activities/${a.id}`,
  }));
}

// ------------------------------------------------------------------- helpers

// Google's encoded polyline, used for the route thumbnails in the picker.
export function decodePolyline(str) {
  if (!str) return [];
  const points = [];
  let index = 0, lat = 0, lon = 0;
  while (index < str.length) {
    let result = 0, shift = 0, b;
    do { b = str.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    lat += (result & 1) ? ~(result >> 1) : (result >> 1);
    result = 0; shift = 0;
    do { b = str.charCodeAt(index++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
    lon += (result & 1) ? ~(result >> 1) : (result >> 1);
    points.push({ lat: lat / 1e5, lon: lon / 1e5 });
  }
  return points;
}
