import { describe, it, expect } from 'vitest';
import { windToBearing } from '../src/headwind/js/geo.js';
import { decomposeWind } from '../src/headwind/js/plan.js';
import { windColour } from '../src/headwind/js/format.js';

// The bug these cover: the map drew an arrow whose head was at the BOTTOM of
// its viewBox, then rotated it by the same bearing the timeline used for an
// up-pointing glyph. Both looked plausible in isolation and disagreed by half
// a turn, so a tailwind was drawn green and pointing straight at the rider.

describe('windToBearing', () => {
  it('turns a wind FROM the north into an arrow pointing south', () => {
    expect(windToBearing(0)).toBe(180);
  });

  it('turns a wind FROM the south into an arrow pointing north', () => {
    expect(windToBearing(180)).toBe(0);
  });

  it('stays inside one turn', () => {
    for (const d of [0, 90, 179, 180, 181, 270, 359, 360, 720]) {
      const b = windToBearing(d);
      expect(b).toBeGreaterThanOrEqual(0);
      expect(b).toBeLessThan(360);
    }
  });

  it('is its own inverse', () => {
    for (const d of [0, 37, 90, 214, 359]) {
      expect(windToBearing(windToBearing(d))).toBe(d % 360);
    }
  });
});

describe('decomposeWind', () => {
  it('calls a wind from dead ahead a headwind', () => {
    // Riding north, wind from the north.
    expect(decomposeWind(10, 0, 0).head).toBeCloseTo(10, 6);
  });

  it('calls a wind from behind a tailwind', () => {
    expect(decomposeWind(10, 180, 0).head).toBeCloseTo(-10, 6);
  });

  it('calls a wind from the side neither', () => {
    expect(decomposeWind(10, 90, 0).head).toBeCloseTo(0, 6);
    expect(Math.abs(decomposeWind(10, 90, 0).cross)).toBeCloseTo(10, 6);
  });
});

describe('the colour agrees with the sign', () => {
  const red = windColour(decomposeWind(10, 0, 0).head);
  const green = windColour(decomposeWind(10, 180, 0).head);

  const channels = (s) => s.match(/\d+/g).map(Number);

  it('paints a headwind toward red', () => {
    const [r, g] = channels(red);
    expect(r).toBeGreaterThan(g);
  });

  it('paints a tailwind toward green', () => {
    const [r, g] = channels(green);
    expect(g).toBeGreaterThan(r);
  });

  // The arrow and the colour are driven by the same wind direction, so a
  // tailwind must both read green AND point roughly the way the rider is
  // travelling. This is the pairing that was broken.
  it('points a tailwind arrow along the direction of travel', () => {
    const travelBearing = 0;                 // riding north
    const windFrom = 180;                    // wind out of the south
    expect(decomposeWind(10, windFrom, travelBearing).head).toBeLessThan(0);
    expect(windToBearing(windFrom)).toBe(travelBearing);
  });

  it('points a headwind arrow against the direction of travel', () => {
    const travelBearing = 0;
    const windFrom = 0;
    expect(decomposeWind(10, windFrom, travelBearing).head).toBeGreaterThan(0);
    expect(windToBearing(windFrom)).toBe(180);
  });
});
