// Geodesic helpers. All distances in metres, all bearings in degrees clockwise
// from true north.

const R_EARTH = 6371008.8; // IUGG mean radius
const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

export function haversine(a, b) {
  const dLat = (b.lat - a.lat) * D2R;
  const dLon = (b.lon - a.lon) * D2R;
  const lat1 = a.lat * D2R;
  const lat2 = b.lat * D2R;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Initial great-circle bearing from a to b.
export function bearing(a, b) {
  const lat1 = a.lat * D2R;
  const lat2 = b.lat * D2R;
  const dLon = (b.lon - a.lon) * D2R;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (Math.atan2(y, x) * R2D + 360) % 360;
}

function mod(n, m) { return ((n % m) + m) % m; }

// Smallest signed difference b - a, in [-180, 180).
export function angleDelta(a, b) {
  return mod(b - a + 180, 360) - 180;
}

// Annotate a raw point list with cumulative distance. Drops zero-length steps
// and obvious GPS spikes (>500 m between consecutive samples with no time gap
// is a teleport, not a bike).
export function withDistance(points) {
  const out = [];
  let cum = 0;
  for (const p of points) {
    if (out.length === 0) {
      out.push({ ...p, dist: 0 });
      continue;
    }
    const prev = out[out.length - 1];
    const step = haversine(prev, p);
    if (step < 0.5) continue; // duplicate / stationary sample
    if (step > 5000) continue; // spike
    cum += step;
    out.push({ ...p, dist: cum });
  }
  return out;
}

export function totalDistance(points) {
  return points.length ? points[points.length - 1].dist : 0;
}

// Resample a distance-annotated track onto an even spacing. Linear
// interpolation in lat/lon/ele, which is fine at the spacings we use (<=100 m,
// far below the curvature scale that would matter).
export function resample(points, spacing) {
  if (points.length < 2) return points.slice();
  const total = totalDistance(points);
  const n = Math.max(1, Math.round(total / spacing));
  const step = total / n;
  const out = [];
  let j = 0;
  for (let i = 0; i <= n; i++) {
    const target = i * step;
    while (j < points.length - 2 && points[j + 1].dist < target) j++;
    const a = points[j];
    const b = points[Math.min(j + 1, points.length - 1)];
    const span = b.dist - a.dist;
    const t = span > 0 ? (target - a.dist) / span : 0;
    out.push({
      lat: a.lat + (b.lat - a.lat) * t,
      lon: a.lon + (b.lon - a.lon) * t,
      ele: a.ele != null && b.ele != null ? a.ele + (b.ele - a.ele) * t : a.ele,
      dist: target,
    });
  }
  return out;
}

export function bbox(points) {
  let n = -90, s = 90, e = -180, w = 180;
  for (const p of points) {
    if (p.lat > n) n = p.lat;
    if (p.lat < s) s = p.lat;
    if (p.lon > e) e = p.lon;
    if (p.lon < w) w = p.lon;
  }
  return { north: n, south: s, east: e, west: w };
}

// Bearing of travel at each index, smoothed over a window so that a single
// jittery GPS point doesn't register as a hairpin. Window is in metres.
export function travelBearings(points, window = 150) {
  const out = new Array(points.length);
  for (let i = 0; i < points.length; i++) {
    let lo = i, hi = i;
    while (lo > 0 && points[i].dist - points[lo].dist < window / 2) lo--;
    while (hi < points.length - 1 && points[hi].dist - points[i].dist < window / 2) hi++;
    if (lo === hi) {
      out[i] = i > 0 ? out[i - 1] ?? 0 : 0;
    } else {
      out[i] = bearing(points[lo], points[hi]);
    }
  }
  return out;
}

// Choose forecast sample points along the route. The underlying models have a
// ~3 km grid, so sampling much finer than that returns interpolated duplicates
// and burns request budget for nothing. We also cap the count because the
// forecast API takes all coordinates in one request.
export function chooseSamplePoints(points, { minSpacing = 4000, maxCount = 48 } = {}) {
  const total = totalDistance(points);
  const spacing = Math.max(minSpacing, total / (maxCount - 1));
  const picks = [];
  let next = 0;
  for (const p of points) {
    if (p.dist >= next - 1e-6) {
      picks.push(p);
      next = p.dist + spacing;
    }
  }
  const last = points[points.length - 1];
  if (picks.length && picks[picks.length - 1].dist < last.dist - spacing / 2) {
    picks.push(last);
  }
  return picks;
}

export const M_PER_MILE = 1609.344;
export const M_PER_FOOT = 0.3048;

export function metresToMiles(m) { return m / M_PER_MILE; }
export function metresToFeet(m) { return m / M_PER_FOOT; }
export function msToMph(v) { return v * 2.2369362920544; }
export function mphToMs(v) { return v / 2.2369362920544; }
export function cToF(c) { return c * 9 / 5 + 32; }
export function mmToIn(mm) { return mm / 25.4; }

const COMPASS = ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'];
export function compass(deg) {
  return COMPASS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
}

/**
 * The compass bearing a wind arrow should point along.
 *
 * Meteorological wind direction is the direction the wind blows *from*; an
 * arrow is far easier to read pointing the way the air is actually going,
 * because that is the way it pushes you. Both renderers call this, and both
 * must draw a glyph that points NORTH at zero rotation — a glyph that points
 * south with this bearing applied is off by exactly half a turn and will show
 * a tailwind as an arrow in your face.
 */
export function windToBearing(windFromDeg) {
  return ((windFromDeg % 360) + 540) % 360;
}
