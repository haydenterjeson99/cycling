// Stops: the ones you already marked on the route, and the ones you add here.
//
// A stop is not a detail. On a long day it is the largest single error in the
// whole forecast — twenty minutes over a coffee at mile 36 moves every sample
// point after it twenty minutes later, and on a summer afternoon that is a
// different sky. The route already knows where they are, because you dropped a
// waypoint and named it, so the only thing left to guess is how long.

import { M_PER_MILE } from './geo.js';

/**
 * How long a stop takes, guessed from what you called it.
 *
 * Deliberately coarse. The point is a sane default you can correct in one
 * keystroke, not a model of your coffee habit — and every one of these is
 * editable, so being roughly right beats being confidently specific.
 */
// Waypoints that mark something rather than pause for it. These are not
// stops, and listing them with a break time attached would only train you to
// ignore the list.
const MARKINGS = [
  /\b(turn|junction|exit|fork|roundabout)\b/i,
  /\b(sharp|hard|tricky|blind)\s+(left|right|bend|corner|descent)\b/i,
  /\b(caution|danger|hazard|careful|watch out|potholes?)\b/i,
  /\bgravel\s+(starts?|section|begins)\b/i,
  /\b(pavement|road|surface)\s+(changes?|ends?|starts?)\b/i,
  /\b(gate|cattle grid|railroad|rail crossing|tracks)\b/i,
  /\b(kom|qom|sprint|segment|climb starts?|descent starts?)\b/i,
];

const RULES = [
  { minutes: 25, re: /\b(lunch|brunch|dinner|diner|restaurant|bbq|taco|pizza)\b/i },
  { minutes: 20, re: /\b(coffee|caf[ée]|espresso|breakfast|bakery|rye|pastry|bagel)\b/i },
  { minutes: 15, re: /\b(deli|store|market|bodega|shop|7.?eleven|wawa|sheetz|general)\b/i },
  { minutes: 12, re: /\b(gas|petrol|fuel|convenience)\b/i },
  { minutes: 10, re: /\b(rest ?stop|aid|control|checkpoint|regroup|meet|meetup)\b/i },
  { minutes: 8, re: /\b(lock|ferry|crossing|shuttle)\b/i },
  { minutes: 5, re: /\b(water|fountain|refill|bottle|spigot|hydrant)\b/i },
  { minutes: 5, re: /\b(bathroom|restroom|toilet|wc|porta)\b/i },
  { minutes: 5, re: /\b(view|vista|overlook|summit|photo|scenic)\b/i },
];

// Strava's own waypoint categories, when it has one.
const CATEGORY_MINUTES = {
  aid_station: 10,
  food: 20,
  water: 5,
  rest_stop: 10,
  control: 10,
  viewpoint: 5,
  danger: 0,
  hazard: 0,
  caution: 0,
  segment_start: 0,
  segment_end: 0,
};

export const DEFAULT_STOP_MINUTES = 10;

export function estimateBreakMinutes(title = '', categories = []) {
  const text = String(title ?? '');

  // Checked before anything else: a waypoint that warns you about a corner is
  // a marking whatever category Strava filed it under.
  if (MARKINGS.some((re) => re.test(text))) return 0;

  for (const c of categories) {
    const key = String(c).toLowerCase().replace(/[\s-]+/g, '_');
    if (key in CATEGORY_MINUTES) {
      // A named category wins, but a title that says "lunch" beats a category
      // that only says "food".
      const byTitle = RULES.find((r) => r.re.test(text));
      return byTitle ? Math.max(byTitle.minutes, CATEGORY_MINUTES[key]) : CATEGORY_MINUTES[key];
    }
  }

  const hit = RULES.find((r) => r.re.test(text));
  if (hit) return hit.minutes;
  return DEFAULT_STOP_MINUTES;
}

/** Nearest distance along the track to a coordinate, in metres. */
function snapToTrack(track, lat, lon) {
  let best = null;
  let bestD2 = Infinity;
  for (const p of track) {
    const dLat = p.lat - lat;
    // Longitude degrees shrink with latitude; good enough for picking a point.
    const dLon = (p.lon - lon) * Math.cos((lat * Math.PI) / 180);
    const d2 = dLat * dLat + dLon * dLon;
    if (d2 < bestD2) { bestD2 = d2; best = p; }
  }
  return best ? best.dist : null;
}

/**
 * Turn route waypoints into stops.
 *
 * Strava gives `distance_into_route` outright. A GPX `<wpt>` gives only a
 * coordinate, so it is snapped to the nearest point on the track.
 *
 * Waypoints that are markings rather than pauses — a "turn left", a "gravel
 * starts", a segment marker — estimate to zero minutes and are dropped. A stop
 * that costs no time is not a stop, and listing it would only train you to
 * ignore the list.
 */
export function waypointsToStops(waypoints = [], track = []) {
  const total = track.length ? track[track.length - 1].dist : Infinity;

  return waypoints
    .map((w) => {
      const distance = Number.isFinite(w.distance)
        ? w.distance
        : (Number.isFinite(w.lat) && Number.isFinite(w.lon) ? snapToTrack(track, w.lat, w.lon) : null);
      if (!Number.isFinite(distance)) return null;
      return {
        distance,
        minutes: estimateBreakMinutes(w.title, w.categories),
        label: w.title || 'Stop',
        fromRoute: true,
      };
    })
    .filter((s) => s && s.minutes > 0)
    // A waypoint on the start or finish line is not a mid-ride stop.
    .filter((s) => s.distance > 100 && s.distance < total - 100)
    .sort((a, b) => a.distance - b.distance)
    // Two waypoints within a tenth of a mile are one stop.
    .filter((s, i, arr) => i === 0 || s.distance - arr[i - 1].distance > M_PER_MILE * 0.1);
}
