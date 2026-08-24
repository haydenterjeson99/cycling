import React, { useEffect, useRef } from 'react';
import { init, teardown, onTabShown } from './js/main.js';

/**
 * Headwind, mounted as-is.
 *
 * The markup below is the original index.html body, converted once to JSX. The
 * behaviour underneath it is still the original imperative controller: it
 * queries these nodes by id and drives them directly. That is deliberate — nine
 * of its twelve modules are pure functions with no DOM at all, and rewriting the
 * three that do touch it would risk a working app for no user-visible gain.
 *
 * React never renders inside this subtree after the first pass, so the two
 * models of the DOM never contend for the same nodes.
 */
export default function Headwind({ active }) {
  const started = useRef(false);

  useEffect(() => {
    // StrictMode mounts twice in development. The controller registers
    // listeners and constructs a Leaflet map, neither of which is idempotent.
    if (started.current) return undefined;
    started.current = true;
    init();
    return () => { teardown(); started.current = false; };
  }, []);

  // Leaflet measures its container once and caches the result. Mounted inside a
  // hidden tab that container is zero-sized, so the map has to be told to look
  // again the moment the tab is shown or the whole route collapses into one
  // street-level tile.
  useEffect(() => { if (active) onTabShown(); }, [active]);

  return (
    <div className="headwind">
      <div className="hw-toolbar">
        <button id="unitToggle" className="ghost" title="Switch units">mi / °F</button>
        <button id="panelToggle" className="ghost only-mobile" aria-label="Ride setup">Setup</button>
      </div>

      <div className="layout">
        <aside className="panel" id="panel">
          <section className="card">
            <h2>1 · Route</h2>

            <div id="stravaBox" className="strava-box">
              <div id="stravaStatus" className="muted small">Checking Strava…</div>
              <div id="stravaActions"></div>
            </div>

            <div id="routeList" className="route-list hidden"></div>

            <div className="dropzone" id="dropzone" tabIndex={0} role="button" aria-label="Upload a GPX file">
              <input type="file" id="fileInput" accept=".gpx,.tcx,.kml,.xml" hidden />
              <strong>Drop a GPX here</strong>
              <span className="muted small">or click to choose · GPX, TCX, KML</span>
            </div>

            <div id="routeSummary" className="route-summary hidden"></div>
          </section>

          <section className="card">
            <h2>2 · When</h2>
            <div className="row">
              <label className="field">
                <span>Date</span>
                <input type="date" id="rideDate" />
              </label>
              <label className="field">
                <span>Start</span>
                <input type="time" id="rideTime" step="300" />
              </label>
            </div>
            <div id="horizonNote" className="note hidden"></div>
          </section>

          <section className="card">
            <h2>3 · You</h2>
            <div id="calibrationNote" className="muted small">
              Connect Strava to calibrate pace from your own rides.
            </div>
            <div className="row">
              <label className="field">
                <span>Rider <em>kg</em></span>
                <input type="number" id="riderMass" min="35" max="200" step="0.5" />
              </label>
              <label className="field">
                <span>Bike + kit <em>kg</em></span>
                <input type="number" id="bikeMass" min="4" max="40" step="0.5" />
              </label>
            </div>
            <label className="field">
              <span>Sustained power <em>W</em></span>
              <div className="inline">
                <input type="range" id="powerRange" min="70" max="400" step="5" />
                <output id="powerOut">190 W</output>
              </div>
            </label>
            <label className="field">
              <span>Stopped-time allowance</span>
              <div className="inline">
                <input type="range" id="stopRatio" min="1" max="1.6" step="0.01" />
                <output id="stopRatioOut">+25%</output>
              </div>
            </label>
            <details className="advanced">
              <summary>Advanced</summary>
              <label className="field">
                <span>Aero <em>CdA m²</em></span>
                <div className="inline">
                  <input type="range" id="cda" min="0.22" max="0.45" step="0.005" />
                  <output id="cdaOut">0.32</output>
                </div>
              </label>
              <label className="field">
                <span>Rolling resistance <em>Crr</em></span>
                <div className="inline">
                  <input type="range" id="crr" min="0.003" max="0.016" step="0.0005" />
                  <output id="crrOut">0.0050</output>
                </div>
              </label>
              <label className="field">
                <span>Wind exposure at rider height</span>
                <div className="inline">
                  <input type="range" id="exposure" min="0.4" max="1" step="0.05" />
                  <output id="exposureOut">75%</output>
                </div>
              </label>
              <label className="field">
                <span>Forecast model</span>
                <select id="modelSelect"></select>
              </label>
            </details>
          </section>

          <section className="card">
            <h2>4 · Stops</h2>
            <div id="stopList" className="stop-list"></div>
            <div className="stop-actions">
              <button id="addStop" className="ghost small">+ Add a stop</button>
              <button id="restoreStops" className="ghost small hidden">Restore stops from the route</button>
            </div>
            <p className="muted small">
              Waypoints you named in Strava arrive here as stops, with a break
              length guessed from what you called them. Everything after a stop
              shifts later, which on a long day means different weather.
            </p>
          </section>

          <button id="planBtn" className="primary" disabled>Forecast this ride</button>
          <div id="panelError" className="error hidden"></div>
        </aside>

        <main className="main">
          <div id="emptyState" className="empty">
            <h1>What the wind is going to do to you</h1>
            <p>
              Pick a Strava route or drop a GPX, set your date and start time, and
              this samples the forecast at your actual position along the road — every
              few miles, at the clock time you&rsquo;ll be there.
            </p>
            <ul className="empty__notes">
              <li><b>Wind is decomposed into head, cross and tail</b> against your direction of travel at every point.</li>
              <li><b>Pace comes from physics</b> — grade, air density and the wind itself — calibrated against your Strava history.</li>
              <li><b>Sub-hourly detail inside 18 hours</b>, from NOAA HRRR. Beyond that, hourly.</li>
            </ul>
          </div>

          <div id="results" className="results hidden">
            <div id="alertBanner" className="alerts hidden"></div>

            <div className="map-wrap">
              <div id="map"></div>
              <div className="map-legend">
                <span className="swatch swatch--tail"></span> tailwind
                <span className="swatch swatch--neutral"></span> cross
                <span className="swatch swatch--head"></span> headwind
              </div>
              <div id="hoverCard" className="hover-card hidden"></div>
            </div>

            <div className="stat-row" id="statRow"></div>

            <section className="card card--brief">
              <h2>The brief</h2>
              <ul id="briefList" className="brief"></ul>
              <div id="turnWarning" className="turn-warning hidden"></div>
            </section>

            <section className="card">
              <h2>Wind along the route</h2>
              <p className="muted small">
                Above the line is wind against you, below is wind with you. Grey band
                is the terrain; blue shading is rain.
              </p>
              <canvas id="windChart" className="chart"></canvas>
            </section>

            <section className="card">
              <h2>By the clock</h2>
              <div id="timeline" className="timeline"></div>
            </section>

            <section className="card">
              <h2>Would a different start be better?</h2>
              <div id="startCompare" className="start-compare"></div>
              <p className="muted small">Same route, same stops, shifted departure. Longer bar is better.</p>
            </section>

            <section className="card">
              <h2>Every sample point</h2>
              <div className="table-scroll">
                <table id="detailTable" className="detail"></table>
              </div>
              <p id="sourceNote" className="muted small"></p>
            </section>
          </div>

          <div id="busy" className="busy hidden">
            <div className="spinner"></div><span id="busyText">Working…</span>
          </div>
        </main>
      </div>
    </div>
  );
}
