// Wall-clock times belong to the place the ride happens, not the place the
// browser is sitting. "I leave at 7am" means 7am at the trailhead, even when
// you're planning a Pyrenean route from a laptop in New York.

const partsCache = new Map();

function tzParts(ts, tz) {
  let fmt = partsCache.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hour12: false,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    partsCache.set(tz, fmt);
  }
  const out = {};
  for (const p of fmt.formatToParts(new Date(ts))) {
    if (p.type !== 'literal') out[p.type] = parseInt(p.value, 10);
  }
  return out;
}

// UTC instant for a wall-clock date/time in a named zone. Two passes settle
// the offset even across a DST boundary.
export function zonedToUtc(y, month, day, hour, minute, tz) {
  if (!tz) return new Date(y, month - 1, day, hour, minute).getTime();
  const wall = Date.UTC(y, month - 1, day, hour, minute);
  let ts = wall;
  for (let i = 0; i < 2; i++) {
    const p = tzParts(ts, tz);
    const seen = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
    ts = wall - (seen - ts);
  }
  return ts;
}

export function browserZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return undefined; }
}

// Ask Open-Meteo which zone a coordinate is in. One tiny request, and it means
// the clock labels are right for routes away from home.
export async function zoneForPoint(lat, lon, signal) {
  try {
    const url = 'https://api.open-meteo.com/v1/forecast' +
      `?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}` +
      '&timezone=auto&forecast_days=1&hourly=temperature_2m';
    const res = await fetch(url, { signal });
    if (!res.ok) return browserZone();
    const json = await res.json();
    return json.timezone || browserZone();
  } catch {
    return browserZone();
  }
}

export function zoneLabel(ts, tz) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' })
      .formatToParts(new Date(ts));
    const name = parts.find((p) => p.type === 'timeZoneName');
    return name ? name.value : tz;
  } catch {
    return tz || '';
  }
}
