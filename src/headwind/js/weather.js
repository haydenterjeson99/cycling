// Weather data. Two free, key-less, CORS-enabled sources:
//
//   Open-Meteo  — gridded forecasts at any lat/lon. In North America the
//                 15-minute series comes from NOAA's HRRR, which runs on a
//                 3 km grid but only reaches 18 hours ahead. Past that we fall
//                 back to the hourly series (GFS/ECMWF blend, 16 days).
//   api.weather.gov — NWS active alerts. Not a forecast source here; it is the
//                 authoritative feed for wind advisories and severe
//                 thunderstorm warnings, which is the part of a long ride
//                 forecast that actually ruins your day.

import { fetchRetry } from './net.js';

const OM_FORECAST = 'https://api.open-meteo.com/v1/forecast';
const NWS_ALERTS = 'https://api.weather.gov/alerts/active';

const HOURLY_VARS = [
  'temperature_2m', 'apparent_temperature', 'dew_point_2m',
  'relative_humidity_2m', 'precipitation', 'precipitation_probability',
  'weather_code', 'cloud_cover', 'visibility', 'wind_speed_10m',
  'wind_direction_10m', 'wind_gusts_10m', 'uv_index', 'is_day',
];

const MIN15_VARS = [
  'temperature_2m', 'apparent_temperature', 'precipitation', 'weather_code',
  'visibility', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m',
];

// Models worth comparing. `best_match` is Open-Meteo's own per-location pick
// and is the sensible default; the others exist so that disagreement between
// them can be shown rather than hidden.
export const MODELS = {
  best_match: 'Best available',
  gfs_seamless: 'NOAA GFS / HRRR',
  ecmwf_ifs025: 'ECMWF IFS',
  icon_seamless: 'DWD ICON',
};

function ymd(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}-${p(date.getUTCMonth() + 1)}-${p(date.getUTCDate())}`;
}

// One request covers the whole route: Open-Meteo accepts comma-separated
// coordinate lists and returns an array of per-location forecasts.
export async function fetchForecast(points, { start, end, model = 'best_match', signal } = {}) {
  const pad = 3 * 3600 * 1000;
  const from = new Date(start.getTime() - pad);
  const to = new Date(end.getTime() + pad);

  const params = new URLSearchParams({
    latitude: points.map((p) => p.lat.toFixed(4)).join(','),
    longitude: points.map((p) => p.lon.toFixed(4)).join(','),
    hourly: HOURLY_VARS.join(','),
    minutely_15: MIN15_VARS.join(','),
    timeformat: 'unixtime',
    timezone: 'UTC',
    wind_speed_unit: 'ms',
    temperature_unit: 'celsius',
    precipitation_unit: 'mm',
    start_date: ymd(from),
    end_date: ymd(to),
    cell_selection: 'nearest',
  });
  if (model && model !== 'best_match') params.set('models', model);

  const res = await fetchRetry(`${OM_FORECAST}?${params}`, { signal });
  const json = await res.json();
  const list = Array.isArray(json) ? json : [json];

  return list.map((loc, i) => ({
    index: i,
    lat: loc.latitude,
    lon: loc.longitude,
    elevation: loc.elevation,
    hourly: seriesToRows(loc.hourly, HOURLY_VARS),
    minutely15: seriesToRows(loc.minutely_15, MIN15_VARS),
  }));
}

function seriesToRows(series, vars) {
  if (!series || !series.time) return [];
  const rows = [];
  for (let i = 0; i < series.time.length; i++) {
    const row = { t: series.time[i] * 1000 };
    let any = false;
    for (const v of vars) {
      const val = series[v] ? series[v][i] : null;
      row[v] = val;
      if (val != null) any = true;
    }
    if (any) rows.push(row);
  }
  return rows;
}

// Linear interpolation between the bracketing samples. Wind direction is
// interpolated as a vector, because averaging 350° and 10° arithmetically
// gives 180° — exactly backwards.
function interpolateRow(rows, t) {
  if (!rows.length) return null;
  if (t <= rows[0].t) return { ...rows[0], _edge: true };
  if (t >= rows[rows.length - 1].t) return { ...rows[rows.length - 1], _edge: true };

  let lo = 0, hi = rows.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].t <= t) lo = mid; else hi = mid;
  }
  const a = rows[lo], b = rows[hi];
  const span = b.t - a.t;
  const f = span > 0 ? (t - a.t) / span : 0;

  const out = { t };
  for (const key of Object.keys(a)) {
    if (key === 't' || key === '_edge') continue;
    const av = a[key], bv = b[key];
    if (av == null || bv == null) { out[key] = av ?? bv; continue; }
    if (key === 'wind_direction_10m') continue; // handled below
    if (key === 'weather_code' || key === 'is_day') { out[key] = f < 0.5 ? av : bv; continue; }
    out[key] = av + (bv - av) * f;
  }

  const d1 = (a.wind_direction_10m ?? 0) * Math.PI / 180;
  const d2 = (b.wind_direction_10m ?? 0) * Math.PI / 180;
  const s1 = a.wind_speed_10m ?? 1, s2 = b.wind_speed_10m ?? 1;
  const x = s1 * Math.sin(d1) * (1 - f) + s2 * Math.sin(d2) * f;
  const y = s1 * Math.cos(d1) * (1 - f) + s2 * Math.cos(d2) * f;
  out.wind_direction_10m = (Math.atan2(x, y) * 180 / Math.PI + 360) % 360;

  return out;
}

// Sample the forecast for one location at one instant, preferring the
// high-resolution series when the time falls inside its window.
export function sampleAt(location, timeMs) {
  const m15 = location.minutely15;
  const inM15 = m15.length &&
    timeMs >= m15[0].t && timeMs <= m15[m15.length - 1].t;

  const hourly = interpolateRow(location.hourly, timeMs) || {};
  if (!inM15) {
    return { ...hourly, resolution: 'hourly' };
  }
  const fine = interpolateRow(m15, timeMs) || {};
  // The 15-minute series carries a subset of variables; backfill the rest from
  // the hourly series so callers always see the same shape.
  return {
    ...hourly,
    ...Object.fromEntries(Object.entries(fine).filter(([, v]) => v != null)),
    resolution: '15min',
  };
}

// Reports which resolution tier covers a given instant, so the UI can say how
// much the number in front of you is worth.
export function resolutionAt(locations, timeMs) {
  if (!locations.length) return 'none';
  const m15 = locations[0].minutely15;
  if (m15.length && timeMs >= m15[0].t && timeMs <= m15[m15.length - 1].t) return '15min';
  return 'hourly';
}

// NWS active alerts near the route. We probe a handful of points rather than
// every sample; alert polygons are county-scale, so a fine sweep would return
// the same handful of alerts many times over.
export async function fetchAlerts(points, { signal } = {}) {
  const probes = [];
  const stride = Math.max(1, Math.floor(points.length / 8));
  for (let i = 0; i < points.length; i += stride) probes.push(points[i]);
  if (points.length) probes.push(points[points.length - 1]);

  const seen = new Map();
  const results = await Promise.allSettled(
    probes.map((p) =>
      fetch(`${NWS_ALERTS}?point=${p.lat.toFixed(4)},${p.lon.toFixed(4)}`, {
        signal,
        headers: { Accept: 'application/geo+json' },
      }).then((r) => (r.ok ? r.json() : null)),
    ),
  );

  for (const r of results) {
    if (r.status !== 'fulfilled' || !r.value || !r.value.features) continue;
    for (const f of r.value.features) {
      if (!seen.has(f.id)) seen.set(f.id, f);
    }
  }

  return Array.from(seen.values()).map((f) => ({
    id: f.id,
    event: f.properties.event,
    severity: f.properties.severity,
    urgency: f.properties.urgency,
    headline: f.properties.headline,
    description: f.properties.description,
    onset: f.properties.onset ? Date.parse(f.properties.onset) : null,
    ends: f.properties.ends ? Date.parse(f.properties.ends) : null,
    geometry: f.geometry,
  }));
}

// WMO weather codes, condensed to what a rider needs to know.
const WMO = {
  0: ['Clear', '☀'], 1: ['Mostly clear', '🌤'], 2: ['Partly cloudy', '⛅'],
  3: ['Overcast', '☁'], 45: ['Fog', '🌫'], 48: ['Freezing fog', '🌫'],
  51: ['Light drizzle', '🌦'], 53: ['Drizzle', '🌦'], 55: ['Heavy drizzle', '🌧'],
  56: ['Freezing drizzle', '🌧'], 57: ['Freezing drizzle', '🌧'],
  61: ['Light rain', '🌦'], 63: ['Rain', '🌧'], 65: ['Heavy rain', '🌧'],
  66: ['Freezing rain', '🌧'], 67: ['Freezing rain', '🌧'],
  71: ['Light snow', '🌨'], 73: ['Snow', '🌨'], 75: ['Heavy snow', '❄'],
  77: ['Snow grains', '🌨'], 80: ['Rain showers', '🌦'],
  81: ['Rain showers', '🌧'], 82: ['Violent showers', '⛈'],
  85: ['Snow showers', '🌨'], 86: ['Snow showers', '❄'],
  95: ['Thunderstorm', '⛈'], 96: ['Thunderstorm, hail', '⛈'],
  99: ['Thunderstorm, hail', '⛈'],
};

export function describeCode(code) {
  const entry = WMO[Math.round(code ?? 0)];
  return entry ? { text: entry[0], icon: entry[1] } : { text: '—', icon: '·' };
}
