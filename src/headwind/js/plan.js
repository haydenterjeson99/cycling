// Ride simulation.
//
// Where you are at 2pm depends on how fast you rode all morning, and how fast
// you rode all morning depends on the wind you were riding into — which
// depends on where you were and when. That circularity is real, so we solve it
// by iteration: ride the route with no wind, look up the weather along that
// timeline, ride it again against that weather, and repeat until the arrival
// times stop moving. Three passes is plenty; the first correction is large,
// the second is minutes, the third is seconds.

import { angleDelta, compass, M_PER_MILE } from './geo.js';
import { speedFromPower, airDensity, powerAtHour, riderParams } from './physics.js';
import { sampleAt, describeCode } from './weather.js';

// Wind is forecast at 10 m. A rider sits around 1.5 m, inside the boundary
// layer, behind hedges and buildings. The power-law profile for open country
// puts that at roughly three quarters of the 10 m value; we report the raw
// forecast wind but push the reduced figure through the physics.
export const WIND_EXPOSURE = 0.75;

function windAt(locations, assignment, i, timeMs) {
  const { a, b, f } = assignment[i];
  const wa = sampleAt(locations[a], timeMs);
  if (a === b || f === 0) return wa;
  const wb = sampleAt(locations[b], timeMs);
  const out = { ...wa };
  for (const key of Object.keys(wa)) {
    if (key === 't' || key === 'resolution' || key === '_edge') continue;
    const av = wa[key], bv = wb[key];
    if (typeof av !== 'number' || typeof bv !== 'number') continue;
    if (key === 'wind_direction_10m' || key === 'weather_code') continue;
    out[key] = av + (bv - av) * f;
  }
  // Blend wind as a vector between the two forecast points.
  const d1 = (wa.wind_direction_10m ?? 0) * Math.PI / 180;
  const d2 = (wb.wind_direction_10m ?? 0) * Math.PI / 180;
  const s1 = wa.wind_speed_10m ?? 0, s2 = wb.wind_speed_10m ?? 0;
  const x = s1 * Math.sin(d1) * (1 - f) + s2 * Math.sin(d2) * f;
  const y = s1 * Math.cos(d1) * (1 - f) + s2 * Math.cos(d2) * f;
  out.wind_direction_10m = (Math.atan2(x, y) * 180 / Math.PI + 360) % 360;
  out.weather_code = f < 0.5 ? wa.weather_code : wb.weather_code;
  return out;
}

// Map every track point onto the two forecast sample points that bracket it,
// so weather transitions gradually along the road instead of snapping between
// grid cells.
function assignSamples(track, samplePoints) {
  const out = new Array(track.length);
  let j = 0;
  for (let i = 0; i < track.length; i++) {
    const d = track[i].dist;
    while (j < samplePoints.length - 2 && samplePoints[j + 1].dist < d) j++;
    const a = j;
    const b = Math.min(j + 1, samplePoints.length - 1);
    const span = samplePoints[b].dist - samplePoints[a].dist;
    const f = span > 0 ? Math.max(0, Math.min(1, (d - samplePoints[a].dist) / span)) : 0;
    out[i] = { a, b, f };
  }
  return out;
}

// Head/cross wind decomposition. Meteorological wind direction is the
// direction the wind blows *from*, so a wind from due north hitting a rider
// heading due north is a pure headwind.
export function decomposeWind(windSpeed, windFromDeg, travelBearingDeg) {
  const rel = angleDelta(travelBearingDeg, windFromDeg) * Math.PI / 180;
  return {
    head: windSpeed * Math.cos(rel),   // + headwind, - tailwind
    cross: windSpeed * Math.sin(rel),  // + from the right
  };
}

export function simulate(route, options) {
  const {
    startTime,
    locations,
    power,
    settings = {},
    stops = [],
    stopRatio = 1,
    windExposure = WIND_EXPOSURE,
    iterations = 3,
  } = options;

  const params = riderParams({ ...settings, power });
  const track = route.track;
  const grades = route.grades;
  const bearings = route.bearings;
  const assignment = locations && locations.length
    ? assignSamples(track, options.samplePoints)
    : null;

  // Incidental stopped time — traffic lights, refills, photographs — spread
  // across the ride in proportion to distance. Explicit stops are added on top
  // at the mile they happen.
  const incidental = Math.max(0, stopRatio - 1);

  const sortedStops = [...stops]
    .filter((s) => s.minutes > 0)
    .sort((a, b) => a.distance - b.distance);

  const startMs = startTime.getTime();
  let times = new Array(track.length).fill(0);
  let speeds = new Array(track.length).fill(8);
  let weather = new Array(track.length).fill(null);

  for (let pass = 0; pass < iterations; pass++) {
    let elapsed = 0;
    let stopIdx = 0;
    times[0] = startMs;

    for (let i = 0; i < track.length; i++) {
      const tMs = startMs + elapsed * 1000;
      times[i] = tMs;

      let wx = null;
      let head = 0;
      let rho = 1.2;
      if (assignment) {
        wx = windAt(locations, assignment, i, tMs);
        const ws = (wx.wind_speed_10m ?? 0) * windExposure;
        head = decomposeWind(ws, wx.wind_direction_10m ?? 0, bearings[i]).head;
        rho = airDensity(track[i].ele ?? 0, wx.temperature_2m ?? 15);
        weather[i] = wx;
      } else {
        rho = airDensity(track[i].ele ?? 0, 15);
      }

      const hours = elapsed / 3600;
      const p = powerAtHour(params.power, hours, params.fatigue);
      const v = speedFromPower(p, {
        ...params,
        grade: grades[i],
        rho,
        headwind: head,
      });
      speeds[i] = v;

      if (i < track.length - 1) {
        const seg = track[i + 1].dist - track[i].dist;
        const vNext = v;
        elapsed += (seg / vNext) * (1 + incidental);

        // Explicit stops fire once, when the rider first passes their mile.
        while (
          stopIdx < sortedStops.length &&
          sortedStops[stopIdx].distance <= track[i + 1].dist
        ) {
          elapsed += sortedStops[stopIdx].minutes * 60;
          stopIdx++;
        }
      }
    }
  }

  return buildResult(route, { times, speeds, weather, startMs, sortedStops, incidental, windExposure });
}

function buildResult(route, ctx) {
  const { times, speeds, weather, startMs, sortedStops, incidental, windExposure } = ctx;
  const track = route.track;
  const n = track.length;

  const points = [];
  for (let i = 0; i < n; i++) {
    const wx = weather[i];
    const ws = wx ? (wx.wind_speed_10m ?? 0) : 0;
    const wdir = wx ? (wx.wind_direction_10m ?? 0) : 0;
    const comp = decomposeWind(ws * windExposure, wdir, route.bearings[i]);
    points.push({
      i,
      dist: track[i].dist,
      lat: track[i].lat,
      lon: track[i].lon,
      ele: track[i].ele,
      grade: route.grades[i],
      bearing: route.bearings[i],
      time: times[i],
      speed: speeds[i],
      wind: ws,
      windDir: wdir,
      gust: wx ? (wx.wind_gusts_10m ?? null) : null,
      head: comp.head,
      cross: comp.cross,
      temp: wx ? wx.temperature_2m : null,
      feels: wx ? wx.apparent_temperature : null,
      precip: wx ? wx.precipitation : null,
      precipProb: wx ? wx.precipitation_probability : null,
      humidity: wx ? wx.relative_humidity_2m : null,
      cloud: wx ? wx.cloud_cover : null,
      visibility: wx ? wx.visibility : null,
      uv: wx ? wx.uv_index : null,
      code: wx ? wx.weather_code : null,
      resolution: wx ? wx.resolution : null,
      isDay: wx ? wx.is_day : null,
    });
  }

  const finish = times[n - 1];
  // Elapsed = moving * (1 + incidental) + explicit stops, so invert that.
  const explicitStopS = sortedStops.reduce((s, x) => s + x.minutes * 60, 0);
  const movingSeconds = ((finish - startMs) / 1000 - explicitStopS) / (1 + incidental);

  return {
    route,
    points,
    startMs,
    finishMs: finish,
    durationS: (finish - startMs) / 1000,
    movingS: Math.max(0, movingSeconds),
    stops: sortedStops,
    incidental,
    windExposure,
    summary: summarise(points, route),
  };
}

// Condense the point series into the handful of facts a rider actually acts on.
function summarise(points, route) {
  const n = points.length;
  if (!n) return null;
  const has = points[0].wind != null && points.some((p) => p.temp != null);

  const stat = (fn) => {
    let min = Infinity, max = -Infinity, sum = 0, count = 0;
    for (const p of points) {
      const v = fn(p);
      if (v == null || !Number.isFinite(v)) continue;
      if (v < min) min = v;
      if (v > max) max = v;
      sum += v; count++;
    }
    return count ? { min, max, mean: sum / count } : null;
  };

  // Distance-weighted head/tailwind exposure. `netWork` is the honest
  // single number (signed, over the whole route); `headWork` answers the
  // different question of how hard the into-the-wind sections are.
  let headMetres = 0, tailMetres = 0, headWork = 0, netWork = 0, total = 0;
  for (let i = 1; i < n; i++) {
    const seg = points[i].dist - points[i - 1].dist;
    total += seg;
    const h = points[i].head;
    if (Number.isFinite(h)) netWork += h * seg;
    if (h > 0.5) { headMetres += seg; headWork += h * seg; }
    else if (h < -0.5) tailMetres += seg;
  }

  // Longest continuous stretch of headwind above a threshold a rider notices.
  let worst = null, run = null;
  for (const p of points) {
    if (p.head > 2.2) {
      if (!run) run = { from: p.dist, to: p.dist, peak: p.head, fromTime: p.time };
      run.to = p.dist;
      run.peak = Math.max(run.peak, p.head);
      run.toTime = p.time;
    } else if (run) {
      if (!worst || run.to - run.from > worst.to - worst.from) worst = run;
      run = null;
    }
  }
  if (run && (!worst || run.to - run.from > worst.to - worst.from)) worst = run;

  const wet = points.filter((p) => (p.precip ?? 0) > 0.05);
  const wetStart = wet.length ? wet[0] : null;

  return {
    hasWeather: has,
    temp: stat((p) => p.temp),
    feels: stat((p) => p.feels),
    wind: stat((p) => p.wind),
    gust: stat((p) => p.gust),
    head: stat((p) => p.head),
    precipProb: stat((p) => p.precipProb),
    totalPrecip: points.reduce((s, p) => s + (p.precip ?? 0), 0) / Math.max(1, n) * (points.length),
    headFraction: total ? headMetres / total : 0,
    tailFraction: total ? tailMetres / total : 0,
    meanHeadwind: headMetres ? headWork / headMetres : 0,
    netHeadwind: total ? netWork / total : 0,
    worstHeadwind: worst,
    firstWet: wetStart,
    wetFraction: n ? wet.length / n : 0,
    elevationGain: route.elevationGain,
  };
}

// Score a departure time so alternatives can be ranked. Lower is better.
// Headwind dominates because it is the thing you feel for hours; rain and
// temperature extremes are weighted behind it.
export function scorePlan(plan) {
  const s = plan.summary;
  if (!s || !s.hasWeather) return null;
  const headPenalty = Math.max(0, s.netHeadwind) * 9 +
    s.headFraction * Math.max(0, s.meanHeadwind) * 3;
  const gustPenalty = Math.max(0, (s.gust?.max ?? 0) - 11) * 1.5;
  const rainPenalty = s.wetFraction * 40 + Math.min(30, (s.precipProb?.mean ?? 0) * 0.25);
  const heat = Math.max(0, (s.feels?.max ?? 20) - 30) * 1.6;
  const cold = Math.max(0, 6 - (s.feels?.min ?? 20)) * 1.6;
  return headPenalty + gustPenalty + rainPenalty + heat + cold;
}

// Plain-language brief. Written to be read on a phone at 5am.
export function brief(plan, fmt) {
  const s = plan.summary;
  const out = [];
  if (!s || !s.hasWeather) return ['No weather loaded yet.'];

  const start = plan.points[0];
  const startWind = `${fmt.speed(start.wind)} ${compass(start.windDir)}`;
  out.push(
    `Rolling out into ${fmt.temp(start.temp)} (feels ${fmt.temp(start.feels)}), wind ${startWind}.`,
  );

  if (s.tailFraction > 0.55) {
    out.push(`Tailwind for ${Math.round(s.tailFraction * 100)}% of the route — a good day to go long.`);
  } else if (s.headFraction > 0.55) {
    out.push(
      `Headwind for ${Math.round(s.headFraction * 100)}% of the route, averaging ` +
      `${fmt.speed(s.meanHeadwind)} against you. This will be work.`,
    );
  } else {
    out.push(
      `Mixed wind: ${Math.round(s.headFraction * 100)}% into it, ` +
      `${Math.round(s.tailFraction * 100)}% with it.`,
    );
  }

  if (s.worstHeadwind && s.worstHeadwind.to - s.worstHeadwind.from > 3000) {
    out.push(
      `Hardest stretch is mile ${(s.worstHeadwind.from / M_PER_MILE).toFixed(0)}–` +
      `${(s.worstHeadwind.to / M_PER_MILE).toFixed(0)}, peaking at ` +
      `${fmt.speed(s.worstHeadwind.peak)} on the nose around ` +
      `${fmt.clock(s.worstHeadwind.fromTime)}.`,
    );
  }

  if (s.firstWet) {
    out.push(
      `Rain reaching the route near mile ${(s.firstWet.dist / M_PER_MILE).toFixed(0)} ` +
      `around ${fmt.clock(s.firstWet.time)}.`,
    );
  } else if ((s.precipProb?.max ?? 0) >= 30) {
    out.push(`No rain in the forecast, but the chance peaks at ${Math.round(s.precipProb.max)}%.`);
  } else {
    out.push('Dry throughout.');
  }

  const swing = (s.feels?.max ?? 0) - (s.feels?.min ?? 0);
  if (swing > 8) {
    out.push(
      `Feels-like swings ${fmt.temp(s.feels.min)} to ${fmt.temp(s.feels.max)} — dress in layers.`,
    );
  }

  if ((s.gust?.max ?? 0) > 13) {
    out.push(`Gusts to ${fmt.speed(s.gust.max)}. Watch for crosswind on exposed sections.`);
  }

  // Stopped time is usually the largest error in the whole forecast and the
  // easiest one to forget, so it is stated rather than left implicit in the
  // finish time.
  const stops = plan.stops || [];
  if (stops.length) {
    const total = stops.reduce((t, x) => t + x.minutes, 0);
    const named = stops.filter((x) => x.label);
    out.push(
      `${stops.length} stop${stops.length === 1 ? '' : 's'} costing ${total} min` +
      (named.length
        ? ` — ${named.map((x) => `${x.label} at mile ${(x.distance / M_PER_MILE).toFixed(1)}`).join(', ')}`
        : '') +
      `. Everything after the first one happens ${stops[0].minutes} min later than the wind alone would put it.`,
    );
  }

  return out;
}

// Detect the classic long-ride trap: an easy tailwind outbound and a headwind
// on the way home, when there is nothing left in the legs.
export function outAndBackWarning(plan, fmt) {
  const pts = plan.points;
  if (pts.length < 20) return null;
  const half = Math.floor(pts.length / 2);

  const avg = (from, to) => {
    let sum = 0, n = 0;
    for (let i = from; i < to; i++) {
      if (Number.isFinite(pts[i].head)) { sum += pts[i].head; n++; }
    }
    return n ? sum / n : 0;
  };

  const first = avg(0, half);
  const second = avg(half, pts.length);
  if (second - first < 1.3 || second < 1.0) return null;

  return {
    outbound: first,
    homeward: second,
    text:
      `The wind turns on you: the first half averages ${fmt.signedWind(first)} and the ` +
      `second half averages ${fmt.signedWind(second)}. You will be riding into it ` +
      `from mile ${(pts[half].dist / M_PER_MILE).toFixed(0)} onward, tired.`,
  };
}

export { describeCode };
