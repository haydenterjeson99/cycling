// Unit formatting. Everything upstream of here is SI; this is the only place
// that knows the user prefers miles.

import { M_PER_MILE, compass } from './geo.js';
import { rgb } from '../../lib/palette.js';

export function makeFormatter(units = 'imperial', timeZone = undefined) {
  const imperial = units !== 'metric';

  const clockFmt = new Intl.DateTimeFormat('en-US', {
    hour: 'numeric', minute: '2-digit', timeZone,
  });
  const dayFmt = new Intl.DateTimeFormat('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', timeZone,
  });

  const speed = (ms) => {
    if (ms == null || !Number.isFinite(ms)) return '—';
    return imperial
      ? `${Math.round(ms * 2.2369362920544)} mph`
      : `${Math.round(ms * 3.6)} km/h`;
  };

  return {
    imperial,
    units,

    distance(m, decimals = 1) {
      if (m == null) return '—';
      return imperial
        ? `${(m / M_PER_MILE).toFixed(decimals)} mi`
        : `${(m / 1000).toFixed(decimals)} km`;
    },
    distanceValue(m) {
      return imperial ? m / M_PER_MILE : m / 1000;
    },
    distanceUnit: imperial ? 'mi' : 'km',

    elevation(m) {
      if (m == null) return '—';
      return imperial
        ? `${Math.round(m / 0.3048).toLocaleString()} ft`
        : `${Math.round(m).toLocaleString()} m`;
    },
    elevationUnit: imperial ? 'ft' : 'm',
    elevationValue(m) { return imperial ? m / 0.3048 : m; },

    temp(c) {
      if (c == null || !Number.isFinite(c)) return '—';
      return imperial ? `${Math.round(c * 9 / 5 + 32)}°` : `${Math.round(c)}°`;
    },
    tempValue(c) { return imperial ? c * 9 / 5 + 32 : c; },
    tempUnit: imperial ? '°F' : '°C',

    speed,
    speedValue(ms) { return imperial ? ms * 2.2369362920544 : ms * 3.6; },
    speedUnit: imperial ? 'mph' : 'km/h',

    // Signed wind, phrased the way a rider thinks about it.
    signedWind(head) {
      if (head == null || !Number.isFinite(head)) return '—';
      const mag = speed(Math.abs(head));
      if (head > 0.5) return `${mag} headwind`;
      if (head < -0.5) return `${mag} tailwind`;
      return 'no net wind';
    },

    wind(speedMs, dirDeg) {
      return `${speed(speedMs)} ${compass(dirDeg)}`;
    },

    precip(mm) {
      if (mm == null) return '—';
      return imperial ? `${(mm / 25.4).toFixed(2)}"` : `${mm.toFixed(1)} mm`;
    },

    clock(ms) { return ms == null ? '—' : clockFmt.format(new Date(ms)); },
    day(ms) { return ms == null ? '—' : dayFmt.format(new Date(ms)); },

    duration(seconds) {
      if (seconds == null || !Number.isFinite(seconds)) return '—';
      const h = Math.floor(seconds / 3600);
      const m = Math.round((seconds % 3600) / 60);
      if (m === 60) return `${h + 1}h 00m`;
      return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`;
    },

    percent(v) { return v == null ? '—' : `${Math.round(v)}%`; },
    grade(g) { return g == null ? '—' : `${(g * 100).toFixed(1)}%`; },
  };
}

// Diverging colour for the head/tailwind component: green with you, red
// against you, neutral grey in between. Scaled so that a 20 mph headwind is
// fully saturated.
export function windColour(headMs) {
  if (headMs == null || !Number.isFinite(headMs)) return `rgb(${rgb.transit.join(', ')})`;
  const t = Math.max(-1, Math.min(1, headMs / 8.9));
  if (t >= 0) {
    // neutral -> against you
    const a = t;
    return mix(rgb.transit, rgb.hard, Math.pow(a, 0.75));
  }
  const a = -t;
  return mix(rgb.transit, rgb.easy, Math.pow(a, 0.75));
}

function mix(a, b, t) {
  const c = a.map((v, i) => Math.round(v + (b[i] - v) * t));
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

export function precipColour(mmPerHour) {
  if (!mmPerHour) return null;
  const t = Math.min(1, mmPerHour / 6);
  return `rgba(${rgb.accent.join(', ')}, ${0.18 + t * 0.55})`;
}
