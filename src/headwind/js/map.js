// The map view: the route coloured by what the wind is doing to you, with
// wind arrows at each forecast point and NWS alert polygons on top.

import { windColour, precipColour } from './format.js';
import { compass, M_PER_MILE, windToBearing } from './geo.js';
import { palette } from '../../lib/palette.js';

function escapeHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const TILES = 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png';
const TILES_DARK = 'https://{s}.basemaps.cartocdn.com/rastertiles/dark_all/{z}/{x}/{y}{r}.png';
const ATTRIB =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> ' +
  '&copy; <a href="https://carto.com/attributions">CARTO</a>';

export class RideMap {
  constructor(el) {
    this.map = L.map(el, {
      zoomControl: true,
      scrollWheelZoom: true,
      attributionControl: true,
    });
    // Light only, deliberately, to match the rest of the app. The dark tile
    // URL is kept for the day a dark theme is actually designed rather than
    // inverted -- see the note at the top of tokens.css.
    this.dark = false;
    this.tiles = L.tileLayer(this.dark ? TILES_DARK : TILES, {
      maxZoom: 19,
      attribution: ATTRIB,
    }).addTo(this.map);

    this.routeLayer = L.layerGroup().addTo(this.map);
    this.precipLayer = L.layerGroup().addTo(this.map);
    this.alertLayer = L.layerGroup().addTo(this.map);
    this.windLayer = L.layerGroup().addTo(this.map);
    this.markerLayer = L.layerGroup().addTo(this.map);
    this.cursorLayer = L.layerGroup().addTo(this.map);

    this.map.setView([40.78, -73.97], 11);
    this.onHover = null;

    this._pendingFit = null;
    this._lastFit = null;
    this._fitTries = 0;

    // Leaflet caches the container size and computes zoom from it. If a fit
    // runs while the element is still being laid out, the size reads as zero
    // and getBoundsZoom returns maxZoom -- the whole route collapses to a
    // single street-level tile. Watching the container catches that, and also
    // handles phone rotation and Safari's collapsing toolbar.
    if (typeof ResizeObserver !== 'undefined') {
      this._observer = new ResizeObserver(() => {
        this.map.invalidateSize({ animate: false });
        if (this._pendingFit) this._tryFit();
      });
      this._observer.observe(el);
    }

    // A hidden tab gets no animation frames, so a fit queued while the app is
    // backgrounded stays queued. Finish it when the user comes back.
    this._onVisible = () => {
      if (!document.hidden) {
        this._fitTries = 0;
        this.map.invalidateSize({ animate: false });
        this._tryFit();
      }
    };
    document.addEventListener('visibilitychange', this._onVisible);
  }

  invalidate() { this.map.invalidateSize({ animate: false }); }

  // Fit the view to these points, waiting for a real layout if necessary.
  fit(latlngs) {
    if (!latlngs.length) return;
    this._pendingFit = L.latLngBounds(latlngs);
    this._lastFit = this._pendingFit;
    this._fitTries = 0;
    this._tryFit();
  }

  // Redo the last fit. The tab this map lives in can be hidden when a route is
  // loaded, and a fit computed against a zero-sized container is meaningless.
  refit() {
    if (!this._lastFit) return;
    this._pendingFit = this._lastFit;
    this._fitTries = 0;
    this._tryFit();
  }

  destroy() {
    if (this._observer) this._observer.disconnect();
    document.removeEventListener('visibilitychange', this._onVisible);
    this.map.remove();
  }

  _tryFit() {
    if (!this._pendingFit) return;
    this.map.invalidateSize({ animate: false });
    const size = this.map.getSize();
    if (size.x < 40 || size.y < 40) {
      // Not laid out yet. Retry on the next frame; the ResizeObserver will
      // also fire once the element gets its real width.
      if (this._fitTries++ < 60) requestAnimationFrame(() => this._tryFit());
      return;
    }
    this.map.fitBounds(this._pendingFit, { padding: [30, 30] });
    this._pendingFit = null;
  }

  clear() {
    for (const l of [this.routeLayer, this.precipLayer, this.alertLayer,
      this.windLayer, this.markerLayer, this.cursorLayer]) l.clearLayers();
  }

  // A plain grey line, for when a route is loaded but not yet forecast.
  drawPlainRoute(track) {
    this.routeLayer.clearLayers();
    const latlngs = track.map((p) => [p.lat, p.lon]);
    L.polyline(latlngs, { color: palette.transit, weight: 4, opacity: 0.9 })
      .addTo(this.routeLayer);
    this.fit(latlngs);
  }

  render(plan, fmt, { showWind = true, showPrecip = true, showAlerts = true } = {}) {
    this.clear();
    const pts = plan.points;
    if (!pts.length) return;

    // Colour the line by headwind. Rendering every 50 m point as its own
    // polyline would be tens of thousands of SVG paths, so bucket into
    // segments short enough that the colour still reads as a gradient.
    const target = 320;
    const stride = Math.max(1, Math.floor(pts.length / target));
    for (let i = 0; i < pts.length - 1; i += stride) {
      const end = Math.min(pts.length - 1, i + stride);
      const slice = pts.slice(i, end + 1).map((p) => [p.lat, p.lon]);
      const mid = pts[Math.floor((i + end) / 2)];
      L.polyline(slice, {
        color: windColour(mid.head),
        weight: 6,
        opacity: 0.95,
        lineCap: 'round',
      }).addTo(this.routeLayer);
    }

    // Wet stretches get a translucent blue casing under the route line.
    if (showPrecip) {
      let run = null;
      const flush = () => {
        if (run && run.pts.length > 1) {
          L.polyline(run.pts, {
            color: precipColour(run.peak) || 'rgba(56,128,214,0.4)',
            weight: 16,
            opacity: 1,
            lineCap: 'butt',
          }).addTo(this.precipLayer);
        }
        run = null;
      };
      for (const p of pts) {
        const mm = p.precip ?? 0;
        if (mm > 0.05) {
          if (!run) run = { pts: [], peak: 0 };
          run.pts.push([p.lat, p.lon]);
          run.peak = Math.max(run.peak, mm);
        } else flush();
      }
      flush();
      this.precipLayer.eachLayer((l) => l.bringToBack());
    }

    if (showWind) this.drawWindArrows(plan, fmt);
    if (showAlerts && plan.alerts) this.drawAlerts(plan.alerts);

    this.drawEndpoints(plan, fmt);
    this.drawStops(plan, fmt);

    this.fit(pts.map((p) => [p.lat, p.lon]));
    this.bindHover(pts);
  }

  drawWindArrows(plan, fmt) {
    const pts = plan.points;
    // One arrow roughly every 6% of the route, which keeps them legible at the
    // zoom level a whole route is viewed at.
    const count = Math.max(6, Math.min(22, Math.round(plan.route.distance / 8000)));
    const step = Math.floor(pts.length / count);

    for (let k = 0; k < count; k++) {
      const p = pts[Math.min(pts.length - 1, Math.floor(k * step + step / 2))];
      if (p.wind == null) continue;
      const colour = windColour(p.head);
      // Arrow points the way the wind is going, not where it comes from.
      const heading = windToBearing(p.windDir);
      const mph = fmt.speedValue(p.wind);

      const icon = L.divIcon({
        className: 'wind-arrow',
        iconSize: [46, 46],
        iconAnchor: [23, 23],
        html: `
          <div class="wind-arrow__inner" style="--c:${colour}">
            <svg viewBox="0 0 40 40" style="transform:rotate(${heading}deg)">
              <path d="M20 33 L20 5 M20 5 L14 13 M20 5 L26 13"
                    stroke="${colour}" stroke-width="3.4" fill="none"
                    stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            <span class="wind-arrow__label" style="color:${colour}">${Math.round(mph)}</span>
          </div>`,
      });

      L.marker([p.lat, p.lon], { icon, interactive: true })
        .bindTooltip(
          `<b>Mile ${(p.dist / M_PER_MILE).toFixed(1)}</b> · ${fmt.clock(p.time)}<br>` +
          `Wind ${fmt.speed(p.wind)} from ${compass(p.windDir)}<br>` +
          `<b>${fmt.signedWind(p.head)}</b>` +
          (p.gust != null ? `<br>Gusts ${fmt.speed(p.gust)}` : ''),
          { direction: 'top', offset: [0, -14] },
        )
        .addTo(this.windLayer);
    }
  }

  drawAlerts(alerts) {
    for (const a of alerts) {
      if (!a.geometry) continue;
      const severe = /Warning/i.test(a.event);
      L.geoJSON(a.geometry, {
        style: {
          color: severe ? palette.hardInk : palette.tempoInk,
          weight: 2,
          fillColor: severe ? palette.hard : palette.tempo,
          fillOpacity: 0.14,
          dashArray: severe ? null : '5,4',
        },
      })
        .bindPopup(`<b>${a.event}</b><br>${a.headline || ''}`)
        .addTo(this.alertLayer);
    }
  }

  drawEndpoints(plan, fmt) {
    const first = plan.points[0];
    const last = plan.points[plan.points.length - 1];
    const dot = (p, label, cls) =>
      L.marker([p.lat, p.lon], {
        icon: L.divIcon({
          className: `endpoint ${cls}`,
          iconSize: [64, 26],
          iconAnchor: [32, 13],
          html: `<span>${label}</span>`,
        }),
      }).addTo(this.markerLayer);

    dot(first, `Start ${fmt.clock(first.time)}`, 'endpoint--start');
    dot(last, `Finish ${fmt.clock(last.time)}`, 'endpoint--finish');
  }

  drawStops(plan, fmt) {
    for (const stop of plan.stops || []) {
      const p = plan.points.find((q) => q.dist >= stop.distance) ||
        plan.points[plan.points.length - 1];
      L.circleMarker([p.lat, p.lon], {
        radius: 6, color: palette.surface, weight: 2,
        fillColor: palette.accent, fillOpacity: 1,
      })
        .bindTooltip(
          `<b>${escapeHtml(stop.label || 'Stop')}</b> · ${stop.minutes} min<br>` +
          `Mile ${(stop.distance / M_PER_MILE).toFixed(1)} · ${fmt.clock(p.time)}`,
          { direction: 'top' },
        )
        .addTo(this.markerLayer);
    }
  }

  bindHover(pts) {
    this._pts = pts;
    if (this._hoverBound) return;
    this._hoverBound = true;
    this.map.on('mousemove', (e) => {
      if (!this._pts || !this.onHover) return;
      const near = this.nearestPoint(e.latlng);
      if (near) this.onHover(near.i);
    });
    this.map.on('mouseout', () => { if (this.onHover) this.onHover(null); });
  }

  nearestPoint(latlng) {
    if (!this._pts) return null;
    // Coarse then fine, so dragging the mouse across a long route stays smooth.
    let best = null, bestD = Infinity;
    const coarse = Math.max(1, Math.floor(this._pts.length / 400));
    for (let i = 0; i < this._pts.length; i += coarse) {
      const p = this._pts[i];
      const d = (p.lat - latlng.lat) ** 2 + (p.lon - latlng.lng) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    for (let i = Math.max(0, best - coarse); i < Math.min(this._pts.length, best + coarse); i++) {
      const p = this._pts[i];
      const d = (p.lat - latlng.lat) ** 2 + (p.lon - latlng.lng) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    // Ignore hovers far from the route.
    return Math.sqrt(bestD) < 0.02 ? this._pts[best] : null;
  }

  // Marks the point the user is inspecting, driven from the charts as well as
  // the map itself.
  setCursor(point) {
    this.cursorLayer.clearLayers();
    if (!point) return;
    L.circleMarker([point.lat, point.lon], {
      radius: 8, color: palette.text, weight: 3,
      fillColor: palette.tempo, fillOpacity: 1,
    }).addTo(this.cursorLayer);
  }

  panTo(point) {
    if (point) this.map.panTo([point.lat, point.lon]);
  }
}
