// Route ingestion: GPX / TCX / KML text in, a clean elevation-profiled track
// out.

import {
  withDistance, resample, totalDistance, travelBearings, bbox,
} from './geo.js';
import { fetchRetry } from './net.js';

const OPEN_METEO_ELEVATION = 'https://api.open-meteo.com/v1/elevation';

function num(v) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

// Parses GPX (trk or rte), TCX and KML. Strava route exports are GPX <trk>;
// hand-drawn routes from some planners come through as <rte>.
export function parseRouteFile(text, filename = '') {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('That file is not valid XML — is it really a GPX?');
  }

  const local = (el, name) => el.localName === name;
  const all = (name) =>
    Array.from(doc.getElementsByTagName('*')).filter((el) => local(el, name));

  let pts = [];

  // GPX track points, then GPX route points, then TCX trackpoints.
  const trkpt = all('trkpt').concat(all('rtept'));
  if (trkpt.length) {
    pts = trkpt.map((el) => {
      const eleEl = Array.from(el.children).find((c) => local(c, 'ele'));
      return {
        lat: num(el.getAttribute('lat')),
        lon: num(el.getAttribute('lon')),
        ele: eleEl ? num(eleEl.textContent) : null,
      };
    });
  } else {
    const tp = all('Trackpoint');
    if (tp.length) {
      pts = tp.map((el) => {
        const pos = Array.from(el.children).find((c) => local(c, 'Position'));
        const lat = pos && Array.from(pos.children).find((c) => local(c, 'LatitudeDegrees'));
        const lon = pos && Array.from(pos.children).find((c) => local(c, 'LongitudeDegrees'));
        const alt = Array.from(el.children).find((c) => local(c, 'AltitudeMeters'));
        return {
          lat: lat ? num(lat.textContent) : null,
          lon: lon ? num(lon.textContent) : null,
          ele: alt ? num(alt.textContent) : null,
        };
      });
    } else {
      // KML <coordinates> is lon,lat[,ele] whitespace-separated.
      const coords = all('coordinates');
      for (const c of coords) {
        for (const tuple of c.textContent.trim().split(/\s+/)) {
          const [lon, lat, ele] = tuple.split(',').map(num);
          if (lat != null && lon != null) pts.push({ lat, lon, ele: ele ?? null });
        }
      }
    }
  }

  pts = pts.filter(
    (p) => p.lat != null && p.lon != null &&
      Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180,
  );
  if (pts.length < 2) {
    throw new Error('No track points found in that file.');
  }

  // The route's name, not the first <name> in the file. GPX orders <wpt>
  // before <trk>, so a route with a waypoint on it would otherwise be named
  // after that waypoint — "COFFEE RYE" instead of "Monster 150".
  const nameOwners = ['trk', 'rte', 'metadata', 'Course', 'Activity'];
  const named = Array.from(doc.getElementsByTagName('*')).filter((el) => local(el, 'name'));
  const nameEl = named.find((el) => el.parentElement && nameOwners.includes(el.parentElement.localName))
    || named.find((el) => !el.parentElement || el.parentElement.localName !== 'wpt');
  const name = (nameEl && nameEl.textContent.trim()) ||
    filename.replace(/\.(gpx|tcx|kml|xml)$/i, '') || 'Imported route';

  // GPX <wpt> is where a named stop lives in an exported file — the same thing
  // Strava returns as a route waypoint. Read them here so a dropped GPX gets
  // the same stops a Strava route does. They carry no distance along the
  // route, so they are snapped to the track later, once it has one.
  const waypoints = all('wpt').map((el) => {
    const child = (n) => {
      const c = Array.from(el.children).find((x) => local(x, n));
      return c ? c.textContent.trim() : '';
    };
    return {
      title: child('name') || child('desc') || 'Stop',
      description: child('desc'),
      categories: child('type') ? [child('type')] : [],
      distance: null,
      lat: num(el.getAttribute('lat')),
      lon: num(el.getAttribute('lon')),
    };
  }).filter((w) => Number.isFinite(w.lat) && Number.isFinite(w.lon));

  const route = buildRoute(pts, name);
  route.waypoints = waypoints;
  return route;
}

export function buildRoute(rawPoints, name) {
  const withDist = withDistance(rawPoints);
  if (withDist.length < 2) throw new Error('Route is too short to plan.');

  // 50 m spacing keeps grade estimates stable without making the arrays huge:
  // a 130-mile route lands around 4,200 points.
  const track = resample(withDist, 50);
  const hasEle = track.some((p) => p.ele != null && p.ele !== 0);

  return {
    name,
    track,
    hasElevation: hasEle,
    distance: totalDistance(track),
    bbox: bbox(track),
  };
}

// Fills in (or replaces) elevation from Open-Meteo's 90 m Copernicus DEM.
// Uploaded GPX files frequently carry no elevation at all, and phone-recorded
// barometric elevation is often worse than the DEM anyway.
export async function fetchElevation(route, { force = false, signal } = {}) {
  if (route.hasElevation && !force) return route;

  // The API caps coordinates per request, so ask for a coarse spine and
  // interpolate back onto the full track.
  const spine = resample(route.track, Math.max(80, route.distance / 400));
  const chunks = [];
  for (let i = 0; i < spine.length; i += 100) chunks.push(spine.slice(i, i + 100));

  const elevations = [];
  try {
    for (const chunk of chunks) {
      const url = `${OPEN_METEO_ELEVATION}?latitude=${chunk.map((p) => p.lat.toFixed(5)).join(',')}` +
        `&longitude=${chunk.map((p) => p.lon.toFixed(5)).join(',')}`;
      const res = await fetchRetry(url, { signal });
      const json = await res.json();
      elevations.push(...json.elevation);
    }
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    // A route with no elevation is still worth forecasting: the wind analysis
    // is unaffected and only the pace estimate degrades. Refusing to load at
    // all would be the worse failure.
    route.elevationError = e.message;
    route.hasElevation = false;
    for (const p of route.track) p.ele = p.ele ?? 0;
    return route;
  }

  for (let i = 0; i < spine.length; i++) spine[i].ele = elevations[i] ?? 0;

  // Interpolate the spine's elevation back onto every track point.
  let j = 0;
  for (const p of route.track) {
    while (j < spine.length - 2 && spine[j + 1].dist < p.dist) j++;
    const a = spine[j];
    const b = spine[Math.min(j + 1, spine.length - 1)];
    const span = b.dist - a.dist;
    p.ele = span > 0 ? a.ele + (b.ele - a.ele) * ((p.dist - a.dist) / span) : a.ele;
  }
  route.hasElevation = true;
  return route;
}

// Grade at every point, from elevation smoothed over `window` metres. Raw
// point-to-point grade off a DEM or a barometer is dominated by noise; 200 m
// is about the shortest window that yields grades a rider would recognise.
export function computeGrades(route, window = 200) {
  const t = route.track;
  const smooth = new Array(t.length);
  for (let i = 0; i < t.length; i++) {
    let lo = i, hi = i, sum = 0, n = 0;
    while (lo > 0 && t[i].dist - t[lo].dist < window / 2) lo--;
    while (hi < t.length - 1 && t[hi].dist - t[i].dist < window / 2) hi++;
    for (let k = lo; k <= hi; k++) { sum += t[k].ele ?? 0; n++; }
    smooth[i] = sum / Math.max(1, n);
  }

  const grades = new Array(t.length);
  for (let i = 0; i < t.length; i++) {
    const lo = Math.max(0, i - 2);
    const hi = Math.min(t.length - 1, i + 2);
    const run = t[hi].dist - t[lo].dist;
    grades[i] = run > 0 ? (smooth[hi] - smooth[lo]) / run : 0;
    // Clamp to something rideable; anything beyond is a data artefact.
    grades[i] = Math.max(-0.30, Math.min(0.30, grades[i]));
  }

  // The smoothing window is one-sided at the two ends, which biases the grade
  // there and can report the first metre of a route as a 7% descent. Hold the
  // first and last fully-supported values instead.
  const inset = t.findIndex((p) => p.dist >= window / 2);
  if (inset > 0) {
    for (let i = 0; i < inset; i++) grades[i] = grades[inset];
    const tail = t.length - 1 - inset;
    for (let i = tail + 1; i < t.length; i++) grades[i] = grades[Math.max(0, tail)];
  }

  route.grades = grades;
  route.smoothEle = smooth;
  route.bearings = travelBearings(t);

  let gain = 0;
  for (let i = 1; i < smooth.length; i++) {
    const d = smooth[i] - smooth[i - 1];
    if (d > 0) gain += d;
  }
  route.elevationGain = gain;
  return route;
}

// True if the route ends near where it started (loop or out-and-back).
export function isClosedLoop(route) {
  const t = route.track;
  const gap = Math.hypot(
    (t[0].lat - t[t.length - 1].lat) * 111000,
    (t[0].lon - t[t.length - 1].lon) * 111000 * Math.cos(t[0].lat * Math.PI / 180),
  );
  return gap < Math.max(500, route.distance * 0.02);
}
