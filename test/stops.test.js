import { describe, it, expect } from 'vitest';
import { estimateBreakMinutes, waypointsToStops, DEFAULT_STOP_MINUTES } from '../src/headwind/js/stops.js';
import { M_PER_MILE } from '../src/headwind/js/geo.js';

// A 150-mile straight line, so distance along the track is trivially checkable.
const track = Array.from({ length: 1501 }, (_, i) => ({
  lat: 41 + i * 0.001, lon: -73.9, dist: (i / 1500) * 150 * M_PER_MILE,
}));

describe('estimating how long a stop takes', () => {
  it('reads the name you gave it', () => {
    expect(estimateBreakMinutes('COFFEE RYE')).toBe(20);
    expect(estimateBreakMinutes('Lunch at the diner')).toBe(25);
    expect(estimateBreakMinutes('water fountain')).toBe(5);
    expect(estimateBreakMinutes('Gas station')).toBe(12);
    expect(estimateBreakMinutes('Bodega')).toBe(15);
    expect(estimateBreakMinutes('Regroup')).toBe(10);
    expect(estimateBreakMinutes('Overlook')).toBe(5);
  });

  it('does not care about case or surrounding words', () => {
    expect(estimateBreakMinutes('coffee')).toBe(estimateBreakMinutes('COFFEE RYE'));
    expect(estimateBreakMinutes('Stop for Coffee before the climb')).toBe(20);
  });

  it('falls back to something plausible for a name it cannot read', () => {
    expect(estimateBreakMinutes('Zzyzx')).toBe(DEFAULT_STOP_MINUTES);
    expect(estimateBreakMinutes('')).toBe(DEFAULT_STOP_MINUTES);
    expect(estimateBreakMinutes(undefined, [])).toBe(DEFAULT_STOP_MINUTES);
  });

  it('uses a Strava category when there is one', () => {
    expect(estimateBreakMinutes('Checkpoint 2', ['aid_station'])).toBe(10);
    expect(estimateBreakMinutes('Refill', ['water'])).toBe(5);
  });

  it('lets a specific name beat a vague category', () => {
    // "food" says 20; "lunch" says 25. The name is the better signal.
    expect(estimateBreakMinutes('Lunch', ['food'])).toBe(25);
  });

  it('gives a marking no time, so it is not treated as a break', () => {
    expect(estimateBreakMinutes('Sharp left — caution', ['danger'])).toBe(0);
    expect(estimateBreakMinutes('Gravel starts')).toBe(0);
  });
});

describe('turning route waypoints into stops', () => {
  // The real case: a waypoint named COFFEE RYE at mile 35.9 of a 150.
  const coffeeRye = {
    title: 'COFFEE RYE', categories: [], distance: 35.9 * M_PER_MILE, lat: null, lon: null,
  };

  it('keeps the name and the mile you put it at', () => {
    const [stop] = waypointsToStops([coffeeRye], track);
    expect(stop.label).toBe('COFFEE RYE');
    expect(stop.distance / M_PER_MILE).toBeCloseTo(35.9, 3);
    expect(stop.minutes).toBe(20);
    expect(stop.fromRoute).toBe(true);
  });

  it('uses distance_into_route directly rather than re-deriving it', () => {
    const [stop] = waypointsToStops([{ ...coffeeRye, lat: 0, lon: 0 }], track);
    expect(stop.distance).toBe(35.9 * M_PER_MILE);
  });

  it('snaps a GPX waypoint, which carries only a coordinate', () => {
    const wpt = { title: 'Deli', categories: [], distance: null, lat: track[750].lat, lon: track[750].lon };
    const [stop] = waypointsToStops([wpt], track);
    expect(stop.distance / M_PER_MILE).toBeCloseTo(75, 0);
  });

  it('returns them in the order you ride past them', () => {
    const stops = waypointsToStops([
      { title: 'Deli', distance: 90 * M_PER_MILE },
      { title: 'COFFEE RYE', distance: 35.9 * M_PER_MILE },
      { title: 'Water', distance: 60 * M_PER_MILE },
    ], track);
    expect(stops.map((s) => s.label)).toEqual(['COFFEE RYE', 'Water', 'Deli']);
  });

  it('drops markings, which are not stops', () => {
    const stops = waypointsToStops([
      { title: 'COFFEE RYE', distance: 35.9 * M_PER_MILE },
      { title: 'Sharp left', distance: 40 * M_PER_MILE },
      { title: 'Gravel starts', distance: 50 * M_PER_MILE },
    ], track);
    expect(stops.map((s) => s.label)).toEqual(['COFFEE RYE']);
  });

  it('drops a waypoint sitting on the start or the finish', () => {
    const stops = waypointsToStops([
      { title: 'Start coffee', distance: 0 },
      { title: 'COFFEE RYE', distance: 35.9 * M_PER_MILE },
      { title: 'Finish beer', distance: 150 * M_PER_MILE },
    ], track);
    expect(stops.map((s) => s.label)).toEqual(['COFFEE RYE']);
  });

  it('treats two waypoints at the same spot as one stop', () => {
    const stops = waypointsToStops([
      { title: 'Coffee', distance: 35.9 * M_PER_MILE },
      { title: 'Bathroom', distance: 35.92 * M_PER_MILE },
    ], track);
    expect(stops).toHaveLength(1);
  });

  it('is empty rather than broken for a route with no waypoints', () => {
    expect(waypointsToStops([], track)).toEqual([]);
    expect(waypointsToStops(undefined, track)).toEqual([]);
  });

  it('survives a waypoint with no usable position at all', () => {
    const stops = waypointsToStops([{ title: 'Somewhere', distance: null, lat: null, lon: null }], track);
    expect(stops).toEqual([]);
  });
});
