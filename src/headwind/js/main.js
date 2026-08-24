// Application controller: wires the panel inputs to the route/weather/physics
// modules and paints the results.

import { parseRouteFile, fetchElevation, computeGrades, isClosedLoop } from './route.js';
import { chooseSamplePoints, M_PER_MILE, compass } from './geo.js';
import { waypointsToStops, estimateBreakMinutes, DEFAULT_STOP_MINUTES } from './stops.js';
import { fetchForecast, fetchAlerts, MODELS, describeCode, resolutionAt } from './weather.js';
import { simulate, scorePlan, brief, outAndBackWarning, WIND_EXPOSURE } from './plan.js';
import { calibrate, DEFAULTS } from './physics.js';
import { makeFormatter, windColour } from './format.js';
import { RideMap } from './map.js';
import { WindProfileChart, renderTimeline, renderStartComparison } from './charts.js';
import * as strava from '../../lib/strava.js';
import { zonedToUtc, browserZone, zoneForPoint, zoneLabel } from './timezone.js';

const $ = (id) => document.getElementById(id);
const STORE_KEY = 'headwind.settings.v1';

const state = {
  route: null,
  plan: null,
  locations: null,
  samplePoints: null,
  alerts: null,
  activities: null,
  calibration: null,
  timezone: browserZone(),
  stops: [],
  units: 'imperial',
  settings: { ...DEFAULTS },
  model: 'best_match',
  exposure: WIND_EXPOSURE,
  stopRatio: 1.25,
  powerManual: false,
};

let fmt = makeFormatter(state.units, state.timezone);
let rideMap = null;
let chart = null;
let onResize = null;

// --------------------------------------------------------------- persistence

function saveSettings() {
  const payload = {
    units: state.units,
    settings: state.settings,
    model: state.model,
    exposure: state.exposure,
    stopRatio: state.stopRatio,
    powerManual: state.powerManual,
  };
  try { localStorage.setItem(STORE_KEY, JSON.stringify(payload)); } catch { /* private mode */ }
}

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return;
    const p = JSON.parse(raw);
    Object.assign(state, {
      units: p.units ?? state.units,
      model: p.model ?? state.model,
      exposure: p.exposure ?? state.exposure,
      stopRatio: p.stopRatio ?? state.stopRatio,
      powerManual: p.powerManual ?? false,
    });
    state.settings = { ...DEFAULTS, ...(p.settings || {}) };
  } catch { /* ignore corrupt state */ }
}

// --------------------------------------------------------------------- setup

export function init() {
  loadSettings();
  fmt = makeFormatter(state.units, state.timezone);

  rideMap = new RideMap($('map'));
  chart = new WindProfileChart($('windChart'), fmt);

  rideMap.onHover = (i) => setCursor(i);
  chart.onHover = (i) => setCursor(i);
  $('timeline').addEventListener('cell-hover', (e) => setCursor(e.detail));

  bindPanel();
  bindRouteInputs();
  renderStops();
  applySettingsToInputs();
  setDefaultDateTime();
  populateModels();
  refreshStrava();

  onResize = debounce(() => {
    if (state.plan) chart.draw();
    rideMap.invalidate();
  }, 150);
  window.addEventListener('resize', onResize);

  // The service worker is registered by the shell, once, for both tabs.

  const params = new URLSearchParams(location.search);
  if (params.get('strava_error')) {
    showError(`Strava connection failed: ${params.get('strava_error')}`);
  }
  if (params.has('strava') || params.has('strava_error')) {
    history.replaceState(null, '', location.pathname);
  }
}

/**
 * Called when the Headwind tab becomes visible.
 *
 * Leaflet measures its container once and caches the result. Mounted inside a
 * hidden pane that container is zero-sized, so without this the map computes
 * its zoom from a zero box and collapses the whole route to a single
 * street-level tile. The canvas chart has the same problem for the same reason.
 */
export function onTabShown() {
  if (!rideMap) return;
  // Two frames: one for the pane to un-hide and lay out, one to measure it.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    rideMap.invalidate();
    rideMap.refit();
    if (state.plan && chart) chart.draw();
  }));
}

/** Release what init() acquired, so a remount does not double up. */
export function teardown() {
  if (onResize) {
    window.removeEventListener('resize', onResize);
    onResize = null;
  }
  if (rideMap) {
    rideMap.destroy();
    rideMap = null;
  }
  chart = null;
}

function populateModels() {
  const sel = $('modelSelect');
  sel.innerHTML = '';
  for (const [k, label] of Object.entries(MODELS)) {
    const opt = document.createElement('option');
    opt.value = k; opt.textContent = label;
    if (k === state.model) opt.selected = true;
    sel.appendChild(opt);
  }
  sel.addEventListener('change', () => { state.model = sel.value; saveSettings(); });
}

function setDefaultDateTime() {
  const now = new Date();
  const tomorrow = new Date(now.getTime() + 86400_000);
  $('rideDate').value = [
    tomorrow.getFullYear(),
    String(tomorrow.getMonth() + 1).padStart(2, '0'),
    String(tomorrow.getDate()).padStart(2, '0'),
  ].join('-');
  $('rideTime').value = '07:00';
  $('rideDate').addEventListener('change', updateHorizonNote);
  $('rideTime').addEventListener('change', updateHorizonNote);
  updateHorizonNote();
}

// Says plainly how much the forecast is worth at the chosen lead time. The
// 15-minute HRRR series only reaches 18 hours; pretending otherwise would be
// the one thing that makes this tool untrustworthy.
function updateHorizonNote() {
  const start = readStartTime();
  const el = $('horizonNote');
  if (!start) { el.classList.add('hidden'); return; }
  const hours = (start - Date.now()) / 3600_000;
  el.classList.remove('hidden');
  if (hours < 0) {
    el.textContent = 'That start time is in the past.';
  } else if (hours <= 18) {
    el.textContent = `${Math.round(hours)} h out — 15-minute resolution from NOAA HRRR. This is as good as it gets.`;
  } else if (hours <= 48) {
    el.textContent = `${Math.round(hours)} h out — hourly resolution. Wind direction is usually reliable at this range.`;
  } else if (hours <= 24 * 7) {
    el.textContent = `${Math.round(hours / 24)} days out — hourly from the global models. Treat wind direction as a hint, not a plan.`;
  } else {
    el.textContent = 'Beyond a week out there is no usable wind forecast. Check back closer to the day.';
  }
}

function readStartTime() {
  const d = $('rideDate').value;
  const t = $('rideTime').value;
  if (!d || !t) return null;
  const [y, m, day] = d.split('-').map(Number);
  const [hh, mm] = t.split(':').map(Number);
  return zonedToUtc(y, m, day, hh, mm, state.timezone);
}

// --------------------------------------------------------------- panel input

function bindPanel() {
  $('unitToggle').addEventListener('click', () => {
    state.units = state.units === 'imperial' ? 'metric' : 'imperial';
    fmt = makeFormatter(state.units, state.timezone);
    chart.fmt = fmt;
    $('unitToggle').textContent = state.units === 'imperial' ? 'mi / °F' : 'km / °C';
    saveSettings();
    if (state.plan) renderResults();
    if (state.route) renderRouteSummary();
  });
  $('unitToggle').textContent = state.units === 'imperial' ? 'mi / °F' : 'km / °C';

  $('panelToggle').addEventListener('click', () => {
    $('panel').classList.toggle('collapsed');
  });

  slider('powerRange', 'powerOut', (v) => `${Math.round(v)} W`, (v) => {
    state.settings.power = v;
    // Only repaint the note on the transition into manual mode, not on every
    // frame of a drag.
    const wasManual = state.powerManual;
    state.powerManual = true;
    if (!wasManual) updateCalibrationNote();
  });
  slider('stopRatio', 'stopRatioOut', (v) => `+${Math.round((v - 1) * 100)}%`, (v) => {
    state.stopRatio = v;
  });
  slider('cda', 'cdaOut', (v) => v.toFixed(3), (v) => { state.settings.cda = v; });
  slider('crr', 'crrOut', (v) => v.toFixed(4), (v) => { state.settings.crr = v; });
  slider('exposure', 'exposureOut', (v) => `${Math.round(v * 100)}%`, (v) => { state.exposure = v; });

  for (const [id, key] of [['riderMass', 'riderMass'], ['bikeMass', 'bikeMass']]) {
    $(id).addEventListener('change', () => {
      const v = parseFloat($(id).value);
      if (Number.isFinite(v)) { state.settings[key] = v; saveSettings(); }
    });
  }

  $('addStop').addEventListener('click', () => {
    const at = state.route ? state.route.distance / 2 : 40 * M_PER_MILE;
    state.stops.push({ distance: at, minutes: DEFAULT_STOP_MINUTES, label: '', fromRoute: false });
    state.stops.sort((a, b) => a.distance - b.distance);
    renderStops(); saveSettings(); replanIfPlanned();
  });

  $('restoreStops').addEventListener('click', () => {
    state.stops = (state.routeStops || []).map((x) => ({ ...x }));
    renderStops(); saveSettings(); replanIfPlanned();
  });

  $('planBtn').addEventListener('click', () => runPlan());
}

function slider(id, outId, label, onChange) {
  const el = $(id);
  const out = $(outId);
  const update = () => {
    const v = parseFloat(el.value);
    out.textContent = label(v);
    onChange(v);
  };
  el.addEventListener('input', update);
  el.addEventListener('change', () => { update(); saveSettings(); });
}

function applySettingsToInputs() {
  $('riderMass').value = state.settings.riderMass;
  $('bikeMass').value = state.settings.bikeMass;
  $('powerRange').value = state.settings.power;
  $('powerOut').textContent = `${Math.round(state.settings.power)} W`;
  $('stopRatio').value = state.stopRatio;
  $('stopRatioOut').textContent = `+${Math.round((state.stopRatio - 1) * 100)}%`;
  $('cda').value = state.settings.cda;
  $('cdaOut').textContent = state.settings.cda.toFixed(3);
  $('crr').value = state.settings.crr;
  $('crrOut').textContent = state.settings.crr.toFixed(4);
  $('exposure').value = state.exposure;
  $('exposureOut').textContent = `${Math.round(state.exposure * 100)}%`;
}

function renderStops() {
  const list = $('stopList');
  list.innerHTML = '';

  if (state.stops.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'muted small';
    empty.textContent = state.route
      ? 'No stops. Every mile is ridden straight through.'
      : 'Load a route and any waypoints you named in Strava arrive here as stops.';
    list.appendChild(empty);
  }

  state.stops.forEach((stop, idx) => {
    const row = document.createElement('div');
    row.className = 'stop-row' + (stop.fromRoute ? ' stop-row--route' : '');
    const atUnits = fmt.distanceValue(stop.distance).toFixed(1);
    row.innerHTML = `
      <input class="stop-label" type="text" value="${escapeHtml(stop.label || '')}"
             placeholder="Stop" aria-label="Stop name">
      <input class="stop-at" type="number" step="0.5" min="0" value="${atUnits}"
             aria-label="Stop distance" title="At ${fmt.distanceUnit}">
      <input class="stop-min" type="number" step="5" min="0" value="${stop.minutes}"
             aria-label="Stop minutes" title="Minutes">
      <button class="ghost" aria-label="Remove stop" title="Remove">✕</button>`;
    const [labelEl, distEl, minEl, delEl] = row.children;

    labelEl.addEventListener('change', () => {
      state.stops[idx].label = labelEl.value.trim();
      saveSettings();
    });
    distEl.addEventListener('change', () => {
      const v = parseFloat(distEl.value);
      if (Number.isFinite(v)) {
        state.stops[idx].distance = state.units === 'imperial' ? v * M_PER_MILE : v * 1000;
        saveSettings();
        replanIfPlanned();
      }
    });
    minEl.addEventListener('change', () => {
      const v = parseFloat(minEl.value);
      if (Number.isFinite(v)) {
        state.stops[idx].minutes = v;
        saveSettings();
        replanIfPlanned();
      }
    });
    delEl.addEventListener('click', () => {
      state.stops.splice(idx, 1);
      renderStops();
      saveSettings();
      replanIfPlanned();
    });
    list.appendChild(row);
  });

  // Only offered once the route's own stops have actually been changed, so it
  // is a way back rather than a button that does nothing.
  const restore = $('restoreStops');
  if (restore) {
    const routeStops = state.routeStops || [];
    restore.classList.toggle('hidden', routeStops.length === 0 || sameStops(state.stops, routeStops));
    restore.textContent = `Restore ${routeStops.length} stop${routeStops.length === 1 ? '' : 's'} from the route`;
  }
}

function sameStops(a, b) {
  if (a.length !== b.length) return false;
  return a.every((s, i) => Math.abs(s.distance - b[i].distance) < 1
    && s.minutes === b[i].minutes && (s.label || '') === (b[i].label || ''));
}

/**
 * A stop changes every time after it, so the numbers on screen are wrong the
 * moment one is edited. Re-run rather than leave a stale plan showing.
 */
function replanIfPlanned() {
  if (state.plan) runPlan();
}

// ------------------------------------------------------------- route sources

function bindRouteInputs() {
  const dz = $('dropzone');
  const input = $('fileInput');
  dz.addEventListener('click', () => input.click());
  dz.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); }
  });
  input.addEventListener('change', () => {
    if (input.files && input.files[0]) loadFile(input.files[0]);
  });
  for (const ev of ['dragenter', 'dragover']) {
    dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('dropzone--over'); });
  }
  for (const ev of ['dragleave', 'drop']) {
    dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('dropzone--over'); });
  }
  dz.addEventListener('drop', (e) => {
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) loadFile(file);
  });
}

async function loadFile(file) {
  clearError();
  try {
    busy('Reading route…');
    const text = await file.text();
    const route = parseRouteFile(text, file.name);
    await adoptRoute(route);
  } catch (e) {
    showError(e.message);
  } finally {
    idle();
  }
}

async function refreshStrava() {
  const box = $('stravaStatus');
  const actions = $('stravaActions');
  const s = await strava.status();

  if (!s.configured) {
    box.innerHTML =
      'Strava isn\'t configured on this deployment. GPX upload works fine — ' +
      'see the README to add your Strava keys.';
    actions.innerHTML = '';
    return;
  }
  if (!s.connected) {
    box.textContent = 'Load routes straight from your Strava account.';
    actions.innerHTML = '<button class="strava-btn">Connect Strava</button>';
    actions.querySelector('button').addEventListener('click', () => {
      location.href = strava.loginUrl('headwind');
    });
    return;
  }

  box.textContent = 'Connected to Strava.';
  actions.innerHTML = '<button class="ghost small" id="stravaOut">Disconnect</button>';
  $('stravaOut').addEventListener('click', async () => {
    await strava.logout();
    $('routeList').classList.add('hidden');
    refreshStrava();
  });
  loadStravaRoutes();
  loadActivities();
}

async function loadStravaRoutes() {
  const list = $('routeList');
  try {
    const routes = await strava.listRoutes();
    const rides = routes.filter((r) => r.type !== 'Run');
    if (!rides.length) {
      list.classList.add('hidden');
      return;
    }
    list.innerHTML = '';
    for (const r of rides) {
      const btn = document.createElement('button');
      btn.className = 'route-item';
      btn.innerHTML =
        `<b>${escapeHtml(r.name)}</b>` +
        `<span>${fmt.distance(r.distance)} · ${fmt.elevation(r.elevationGain)} up` +
        `${r.private ? ' · private' : ''}</span>`;
      btn.addEventListener('click', () => {
        for (const el of list.children) el.classList.remove('route-item--active');
        btn.classList.add('route-item--active');
        loadStravaRoute(r);
      });
      list.appendChild(btn);
    }
    list.classList.remove('hidden');
  } catch (e) {
    if (e.code !== 'unauthorised') showError(e.message);
    list.classList.add('hidden');
  }
}

async function loadStravaRoute(meta) {
  clearError();
  try {
    busy(`Loading “${meta.name}”…`);
    // export_gpx carries the track and nothing else, so the waypoints come
    // from the route detail. A failure there must not cost you the route.
    const [gpx, waypoints] = await Promise.all([
      strava.routeGpx(meta.id),
      strava.routeWaypoints(meta.id).catch(() => []),
    ]);
    const route = parseRouteFile(gpx, meta.name);
    route.name = meta.name;
    route.waypoints = waypoints;
    await adoptRoute(route);
  } catch (e) {
    showError(`Could not load that route: ${e.message}`);
  } finally {
    idle();
  }
}

async function loadActivities() {
  try {
    state.activities = await strava.recentActivities();
    updateCalibrationNote();
  } catch {
    state.activities = null;
  }
}

async function adoptRoute(route) {
  busy('Reading elevation…');
  await fetchElevation(route);
  computeGrades(route);

  state.route = route;
  state.plan = null;
  state.locations = null;

  // The stops you already marked on the route are the starting point, every
  // time a route is loaded. Carrying the previous route's stops over would be
  // worse than useless — they would be at the wrong miles.
  state.routeStops = waypointsToStops(route.waypoints || [], route.track);
  state.stops = state.routeStops.map((s2) => ({ ...s2 }));
  saveSettings();

  // Times are shown in the route's own zone, which matters the moment you
  // plan a ride away from home.
  const first = route.track[0];
  state.timezone = await zoneForPoint(first.lat, first.lon);
  fmt = makeFormatter(state.units, state.timezone);
  chart.fmt = fmt;

  renderRouteSummary();
  renderStops();
  updateHorizonNote();
  updateCalibrationNote();

  $('planBtn').disabled = false;
  $('emptyState').classList.add('hidden');
  $('results').classList.remove('hidden');
  rideMap.invalidate();
  rideMap.drawPlainRoute(route.track);
}

function renderRouteSummary() {
  const r = state.route;
  if (!r) return;
  const el = $('routeSummary');
  el.classList.remove('hidden');
  const loop = isClosedLoop(r) ? ' · loop' : ' · point to point';
  el.innerHTML =
    `<b>${escapeHtml(r.name)}</b><br>` +
    `<span class="muted">${fmt.distance(r.distance)} · ` +
    `${fmt.elevation(r.elevationGain)} climbing${loop}</span>` +
    // Elevation is optional: without it the wind analysis is unchanged and
    // only the pace estimate suffers, so say so and carry on.
    (r.elevationError
      ? `<div class="note" style="margin-top:8px">No elevation data — ` +
        `${escapeHtml(r.elevationError)}. Wind is unaffected; pace assumes ` +
        `flat, so hilly routes will read fast. Reload the route to retry.</div>`
      : '');
}

function updateCalibrationNote() {
  const el = $('calibrationNote');
  if (!state.activities) {
    el.textContent = 'Connect Strava to calibrate pace from your own rides.';
    return;
  }
  if (state.powerManual) {
    el.innerHTML = `Using your manual setting of <b>${Math.round(state.settings.power)} W</b>. ` +
      `<a href="#" id="recal">Recalibrate from Strava</a>`;
    const link = $('recal');
    if (link) {
      link.addEventListener('click', (e) => {
        e.preventDefault();
        state.powerManual = false;
        applyCalibration();
      });
    }
    return;
  }
  applyCalibration();
}

function applyCalibration() {
  if (!state.activities || !state.route) {
    $('calibrationNote').textContent = state.activities
      ? 'Load a route to calibrate pace against comparable rides.'
      : 'Connect Strava to calibrate pace from your own rides.';
    return;
  }
  const cal = calibrate(state.activities, state.route, state.settings);
  state.calibration = cal;
  if (!state.powerManual) {
    state.settings.power = Math.round(cal.power);
    state.stopRatio = cal.stopRatio;
    applySettingsToInputs();
  }
  const names = (cal.neighbours || []).slice(0, 3).map((n) => n.name);
  $('calibrationNote').innerHTML =
    `Pace calibrated to <b>${Math.round(cal.power)} W</b> from ${cal.sampleSize} comparable ` +
    `rides${names.length ? ` (${names.map(escapeHtml).join(', ')})` : ''}, plus ` +
    `<b>+${Math.round((cal.stopRatio - 1) * 100)}%</b> stopped time from your elapsed-vs-moving history.`;
}

// ------------------------------------------------------------------ planning

async function runPlan() {
  if (!state.route) return;
  clearError();
  const startMs = readStartTime();
  if (startMs == null) { showError('Pick a date and a start time.'); return; }

  try {
    $('planBtn').disabled = true;
    busy('Estimating your pace…');

    const route = state.route;
    const samplePoints = chooseSamplePoints(route.track);
    state.samplePoints = samplePoints;

    // Dry run with no weather, to learn roughly how long the ride takes and
    // therefore how much forecast to ask for.
    const dry = simulate(route, {
      startTime: new Date(startMs),
      locations: null,
      power: state.settings.power,
      settings: state.settings,
      stops: state.stops,
      stopRatio: state.stopRatio,
      iterations: 1,
    });

    // Pad wide enough that the alternative-start comparison is free.
    const windowStart = new Date(startMs - 4 * 3600_000);
    const windowEnd = new Date(startMs + dry.durationS * 1000 + 5 * 3600_000);

    busy('Pulling forecasts along the route…');
    const locations = await fetchForecast(samplePoints, {
      start: windowStart, end: windowEnd, model: state.model,
    });
    state.locations = locations;

    busy('Riding it against the wind…');
    const plan = simulate(route, {
      startTime: new Date(startMs),
      locations,
      samplePoints,
      power: state.settings.power,
      settings: state.settings,
      stops: state.stops,
      stopRatio: state.stopRatio,
      windExposure: state.exposure,
      iterations: 3,
    });

    busy('Checking weather alerts…');
    try {
      plan.alerts = await fetchAlerts(samplePoints);
    } catch {
      plan.alerts = [];   // NWS is US-only and occasionally down; not fatal.
    }
    state.alerts = plan.alerts;
    state.plan = plan;

    renderResults();
    $('panel').classList.add('collapsed');
  } catch (e) {
    showError(e.message || String(e));
  } finally {
    $('planBtn').disabled = false;
    idle();
  }
}

function alternativeStarts() {
  if (!state.route || !state.locations) return [];
  const base = state.plan.startMs;
  const offsets = [-180, -120, -60, 0, 60, 120, 180];
  const out = [];
  for (const off of offsets) {
    const startMs = base + off * 60_000;
    const p = simulate(state.route, {
      startTime: new Date(startMs),
      locations: state.locations,
      samplePoints: state.samplePoints,
      power: state.settings.power,
      settings: state.settings,
      stops: state.stops,
      stopRatio: state.stopRatio,
      windExposure: state.exposure,
      iterations: 2,
    });
    const score = scorePlan(p);
    if (score == null) continue;
    out.push({ startMs, score, summary: p.summary, plan: p, isCurrent: off === 0 });
  }
  return out;
}

// ----------------------------------------------------------------- rendering

function renderResults() {
  const plan = state.plan;
  if (!plan) return;

  rideMap.invalidate();
  rideMap.render(plan, fmt);
  chart.setPlan(plan);
  renderTimeline($('timeline'), plan, fmt);
  renderStats(plan);
  renderBrief(plan);
  renderAlerts(plan.alerts || []);
  renderTable(plan);

  renderStartComparison($('startCompare'), alternativeStarts(), fmt, (opt) => {
    // Write date as well as time: a -3 h offset from an early start can land
    // on the previous day, and setting only the clock would silently move the
    // ride 24 hours.
    const parts = new Intl.DateTimeFormat('en-CA', {
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
      timeZone: state.timezone,
    }).formatToParts(new Date(opt.startMs));
    const get = (t) => parts.find((p) => p.type === t).value;
    // Some engines render midnight as hour 24 under hour12:false.
    const hh = String(Number(get('hour')) % 24).padStart(2, '0');
    $('rideDate').value = `${get('year')}-${get('month')}-${get('day')}`;
    $('rideTime').value = `${hh}:${get('minute')}`;
    updateHorizonNote();
    runPlan();
  });

  const res = resolutionAt(state.locations, plan.startMs);
  $('sourceNote').innerHTML =
    `Forecast: Open-Meteo (${escapeHtml(MODELS[state.model])}), ` +
    `${res === '15min' ? '15-minute NOAA HRRR' : 'hourly'} resolution at the start, ` +
    `sampled at ${state.samplePoints.length} points along the route. ` +
    `Alerts: NOAA/NWS. Times in ${escapeHtml(zoneLabel(plan.startMs, state.timezone))}. ` +
    `Wind shown is the 10 m forecast; ${Math.round(state.exposure * 100)}% of it is ` +
    `applied to the rider.`;
}

function renderStats(plan) {
  const s = plan.summary;
  const row = $('statRow');
  const stat = (label, value, sub) =>
    `<div class="stat"><div class="stat__label">${label}</div>` +
    `<div class="stat__value">${value}</div>` +
    `<div class="stat__sub">${sub || ''}</div></div>`;

  const netHead = s.headFraction >= s.tailFraction;
  row.innerHTML = [
    stat('Finish', fmt.clock(plan.finishMs),
      `${fmt.duration(plan.durationS)} elapsed · ${fmt.duration(plan.movingS)} moving`),
    stat('Distance', fmt.distance(plan.route.distance, 1),
      `${fmt.elevation(plan.route.elevationGain)} climbing`),
    stat('Avg speed',
      fmt.speed(plan.route.distance / Math.max(1, plan.movingS)), 'moving average'),
    stat('Wind',
      `${fmt.speed(s.wind?.mean)}`,
      s.gust?.max ? `gusts to ${fmt.speed(s.gust.max)}` : ''),
    stat(netHead ? 'Headwind' : 'Tailwind',
      `${Math.round((netHead ? s.headFraction : s.tailFraction) * 100)}%`,
      netHead ? `avg ${fmt.speed(s.meanHeadwind)} against` : 'of the route'),
    stat('Temperature',
      `${fmt.temp(s.temp?.min)}–${fmt.temp(s.temp?.max)}`,
      `feels ${fmt.temp(s.feels?.min)}–${fmt.temp(s.feels?.max)}`),
    stat('Rain', s.wetFraction > 0.01
      ? `${Math.round(s.wetFraction * 100)}% of route`
      : `${Math.round(s.precipProb?.max ?? 0)}% chance`,
      s.firstWet ? `from mile ${(s.firstWet.dist / M_PER_MILE).toFixed(0)}` : 'none forecast'),
  ].join('');
}

function renderBrief(plan) {
  const list = $('briefList');
  list.innerHTML = '';
  for (const line of brief(plan, fmt)) {
    const li = document.createElement('li');
    li.textContent = line;
    list.appendChild(li);
  }
  const warn = outAndBackWarning(plan, fmt);
  const box = $('turnWarning');
  if (warn) {
    box.innerHTML = `<b>Wind turns on the way home.</b> ${escapeHtml(warn.text)}`;
    box.classList.remove('hidden');
  } else {
    box.classList.add('hidden');
  }
}

function renderAlerts(alerts) {
  const box = $('alertBanner');
  const relevant = alerts.filter((a) => {
    if (!state.plan) return true;
    // Only alerts overlapping the ride window are worth shouting about.
    const s = state.plan.startMs, e = state.plan.finishMs;
    if (a.ends && a.ends < s) return false;
    if (a.onset && a.onset > e) return false;
    return true;
  });
  if (!relevant.length) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  box.innerHTML = relevant.map((a) =>
    `<div class="alert ${/Warning/i.test(a.event) ? 'alert--severe' : ''}">` +
    `<b>${escapeHtml(a.event)}</b>${escapeHtml(a.headline || '')}</div>`).join('');
  box.classList.remove('hidden');
}

function renderTable(plan) {
  const table = $('detailTable');
  const pts = plan.points;
  const rows = [];
  const stride = Math.max(1, Math.floor(pts.length / 40));
  for (let i = 0; i < pts.length; i += stride) rows.push(pts[i]);
  if (rows[rows.length - 1] !== pts[pts.length - 1]) rows.push(pts[pts.length - 1]);

  table.innerHTML =
    `<thead><tr>
      <th>${fmt.distanceUnit}</th><th>Time</th><th>Temp</th><th>Feels</th>
      <th>Wind</th><th>Gust</th><th>Head/tail</th><th>Rain</th><th>Sky</th>
      <th>Speed</th><th>Grade</th>
    </tr></thead><tbody>` +
    rows.map((p) => {
      const sky = describeCode(p.code);
      return `<tr>
        <td>${fmt.distanceValue(p.dist).toFixed(1)}</td>
        <td>${fmt.clock(p.time)}</td>
        <td>${fmt.temp(p.temp)}</td>
        <td>${fmt.temp(p.feels)}</td>
        <td>${fmt.speed(p.wind)} ${compass(p.windDir)}</td>
        <td>${p.gust != null ? fmt.speed(p.gust) : '—'}</td>
        <td class="head-cell" style="color:${windColour(p.head)}">${fmt.signedWind(p.head)}</td>
        <td>${p.precipProb != null ? Math.round(p.precipProb) + '%' : '—'}</td>
        <td>${sky.icon} ${escapeHtml(sky.text)}</td>
        <td>${fmt.speed(p.speed)}</td>
        <td>${fmt.grade(p.grade)}</td>
      </tr>`;
    }).join('') + '</tbody>';
}

function setCursor(i) {
  const plan = state.plan;
  if (!plan) return;
  const card = $('hoverCard');
  if (i == null) {
    card.classList.add('hidden');
    rideMap.setCursor(null);
    chart.setHover(null);
    return;
  }
  const p = typeof i === 'object' ? i : plan.points[i];
  if (!p) return;
  rideMap.setCursor(p);
  chart.setHover(p.i);
  const sky = describeCode(p.code);
  card.classList.remove('hidden');
  card.innerHTML =
    `<b>${fmt.distanceValue(p.dist).toFixed(1)} ${fmt.distanceUnit}</b> · ${fmt.clock(p.time)}
     <dl>
       <dt>Wind</dt><dd>${fmt.speed(p.wind)} ${compass(p.windDir)}</dd>
       <dt>On you</dt><dd style="color:${windColour(p.head)}">${fmt.signedWind(p.head)}</dd>
       <dt>Temp</dt><dd>${fmt.temp(p.temp)} (feels ${fmt.temp(p.feels)})</dd>
       <dt>Sky</dt><dd>${sky.icon} ${escapeHtml(sky.text)}</dd>
       <dt>Rain</dt><dd>${p.precipProb != null ? Math.round(p.precipProb) + '%' : '—'}</dd>
       <dt>Grade</dt><dd>${fmt.grade(p.grade)}</dd>
       <dt>Speed</dt><dd>${fmt.speed(p.speed)}</dd>
     </dl>`;
}

// ------------------------------------------------------------------- helpers

function busy(text) {
  $('busyText').textContent = text;
  $('busy').classList.remove('hidden');
}
function idle() { $('busy').classList.add('hidden'); }

function showError(msg) {
  const el = $('panelError');
  el.textContent = msg;
  el.classList.remove('hidden');
}
function clearError() { $('panelError').classList.add('hidden'); }

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}
