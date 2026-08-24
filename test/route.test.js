// @vitest-environment jsdom
//
// Route parsing needs a real DOMParser. It is the only part of the app that
// does, so jsdom is loaded for this file alone rather than the whole suite.
import { describe, it, expect } from 'vitest';
import { parseRouteFile } from '../src/headwind/js/route.js';
import { waypointsToStops } from '../src/headwind/js/stops.js';

// Points about a kilometre apart: geo.withDistance drops anything more than
// 5 km from the last one as a GPS spike, so a toy track of four far-flung
// corners parses to nothing.
const TRK = Array.from({ length: 60 }, (_, i) =>
  `<trkpt lat="${(41 + i * 0.009).toFixed(6)}" lon="-73.90"><ele>${50 + i}</ele></trkpt>`).join('');

const gpx = (extra = '') => `<?xml version="1.0"?>
<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>Monster 150</name></metadata>
  ${extra}
  <trk><name>Monster 150</name><trkseg>${TRK}</trkseg></trk>
</gpx>`;

// Halfway along the track.
const COFFEE = '<wpt lat="41.261" lon="-73.90"><name>COFFEE RYE</name><type>food</type></wpt>';

describe('parsing a route with waypoints on it', () => {
  // GPX orders <wpt> before <trk>. Taking the first <name> in the document
  // named the route after its first waypoint: "COFFEE RYE", not "Monster 150".
  it('is named after the track, not the first waypoint', () => {
    expect(parseRouteFile(gpx(COFFEE), 'monster.gpx').name).toBe('Monster 150');
  });

  it('is still named correctly with no waypoints at all', () => {
    expect(parseRouteFile(gpx(), 'monster.gpx').name).toBe('Monster 150');
  });

  it('reads the waypoint, its name and its type', () => {
    const [w] = parseRouteFile(gpx(COFFEE), 'monster.gpx').waypoints;
    expect(w.title).toBe('COFFEE RYE');
    expect(w.categories).toEqual(['food']);
    expect(w.lat).toBeCloseTo(41.261, 5);
  });

  it('gives an empty list rather than undefined when there are none', () => {
    expect(parseRouteFile(gpx(), 'monster.gpx').waypoints).toEqual([]);
  });

  it('turns it into a stop at the right mile of the real track', () => {
    const route = parseRouteFile(gpx(COFFEE), 'monster.gpx');
    const [stop] = waypointsToStops(route.waypoints, route.track);
    expect(stop.label).toBe('COFFEE RYE');
    expect(stop.minutes).toBe(20);
    // Dropped halfway along, so it should snap to roughly the midpoint.
    const total = route.track[route.track.length - 1].dist;
    expect(stop.distance / total).toBeGreaterThan(0.4);
    expect(stop.distance / total).toBeLessThan(0.6);
  });

  it('ignores a waypoint with no coordinates', () => {
    const route = parseRouteFile(gpx('<wpt><name>Nowhere</name></wpt>'), 'monster.gpx');
    expect(route.waypoints).toEqual([]);
  });
});
