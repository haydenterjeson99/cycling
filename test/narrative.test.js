import { describe, it, expect } from 'vitest';
import { parseEvents } from '../src/trainer/lib/parse.js';
import { summarise } from '../src/trainer/lib/week.js';
import { reconcile, buildScorecard, generateWeek } from '../src/trainer/lib/review.js';
import { reviewNarrative, outlookNarrative } from '../src/trainer/lib/narrative.js';
import { WEEK_01_EVENTS } from './fixtures/week-01.js';

const week = summarise(parseEvents(WEEK_01_EVENTS), '2026-08-17');
const cardFor = (activities) => buildScorecard(week, reconcile(week, activities));
const text = (paras) => paras.join(' ');

// A ride that matches a planned session closely enough to reconcile against it.
const ride = (date, name, distanceMi) => ({
  id: `${date}-${name}`, name, type: 'Ride', discipline: 'bike',
  date, startLocal: `${date}T06:00:00`, distanceMi,
  movingMin: Math.round(distanceMi * 3), elapsedMin: Math.round(distanceMi * 3.4),
  elevationFt: 400, avgSpeedMph: 17, url: `https://www.strava.com/activities/${date}`,
});

describe('reviewNarrative', () => {
  it('says nothing when there is no scorecard', () => {
    expect(reviewNarrative(null)).toEqual([]);
  });

  it('produces prose from a real week without throwing', () => {
    const paras = reviewNarrative(cardFor([]));
    expect(paras.length).toBeGreaterThan(0);
    for (const p of paras) expect(typeof p).toBe('string');
  });

  it('leads with the floor and names the margin', () => {
    const card = cardFor([]);
    expect(paras0(card)).toMatch(/floor/i);
    expect(paras0(card)).toContain(String(card.floor));
  });

  it('says a missed week is gone rather than owed', () => {
    const card = { ...cardFor([]), clearedFloor: false, actualBikeMi: 120, floor: 170 };
    expect(text(reviewNarrative(card))).toMatch(/does not move into next week/i);
  });

  it('credits the group rides when they all held', () => {
    const card = {
      ...cardFor([]), clearedFloor: true, actualBikeMi: 190,
      missed: [], groupRidesDone: 3, groupRidesPlanned: 3, sessionsPlanned: 6, sessionsDone: 6,
    };
    expect(text(reviewNarrative(card))).toMatch(/group rides/i);
  });

  it('names a missed group ride as the structural loss', () => {
    const card = {
      ...cardFor([]), groupRidesDone: 2, groupRidesPlanned: 3,
      missed: [{ name: 'Good Guys Night Laps', date: '2026-08-18', mi: 27, isGroupRide: true, why: '' }],
    };
    const t = text(reviewNarrative(card));
    expect(t).toContain('Good Guys Night Laps');
    expect(t).toMatch(/Tuesday/);
  });

  it('draws the Sunday-to-Monday chain when the bedtime slipped', () => {
    const card = {
      ...cardFor([]),
      missed: [{ name: 'Duck Fleet Recovery Laps', date: '2026-08-17', mi: 30, isGroupRide: true, why: '' }],
    };
    const t = text(reviewNarrative(card, { bedtimeHit: false }));
    expect(t).toMatch(/lights-out/i);
    expect(t).toMatch(/Duck Fleet Recovery Laps/);
  });

  it('quotes the reasons back rather than inventing them', () => {
    const card = {
      ...cardFor([]),
      missed: [{ name: 'Easy Ride', date: '2026-08-19', mi: 12, isGroupRide: false, why: 'work ran late' }],
    };
    expect(text(reviewNarrative(card))).toContain('work ran late');
  });

  it('counts unplanned riding but does not treat it as structure', () => {
    const card = { ...cardFor([]), unplanned: [{ name: 'DAS HEISSE RENNEN', date: '2026-08-22', mi: 64, url: 'u' }] };
    const t = text(reviewNarrative(card));
    expect(t).toContain('DAS HEISSE RENNEN');
    expect(t).toMatch(/not something the next week can be built on/i);
  });

  const paras0 = (card) => reviewNarrative(card)[0];
});

describe('outlookNarrative', () => {
  const plan = generateWeek(2, { lastThirdRide: 'Rapha Thursday Night Delight' });

  it('says nothing without a plan', () => {
    expect(outlookNarrative(null, null)).toEqual([]);
  });

  it('opens with the week, the volume and the margin over the floor', () => {
    const first = outlookNarrative(plan, null)[0];
    expect(first).toMatch(/Week 2/);
    expect(first).toMatch(/floor of \d+/);
    expect(first).toMatch(/margin over the floor/);
  });

  it('carries the rotation engine own reasoning through', () => {
    const t = text(outlookNarrative(plan, null));
    for (const note of plan.rotation.notes) expect(t).toContain(note);
  });

  it('identifies which rides are load-bearing', () => {
    expect(text(outlookNarrative(plan, null))).toMatch(/load-bearing|cannot slide|under the floor on its own/i);
  });

  // It claimed "two of those and the week is under the floor" about a list it
  // had just defined as rides that each break the floor on their own.
  it('never says two rides are needed to break a floor one ride breaks', () => {
    for (let w = 2; w <= 16; w += 1) {
      const p = generateWeek(w, { lastThirdRide: 'Rapha Thursday Night Delight' });
      expect(text(outlookNarrative(p, null))).not.toMatch(/Two of those/i);
    }
  });

  it('names Sunday lights-out as the thing decided in advance', () => {
    expect(text(outlookNarrative(plan, null))).toMatch(/Sunday lights-out/i);
  });

  it('refuses to roll a short week forward', () => {
    const card = { ...cardFor([]), clearedFloor: false, actualBikeMi: 120, floor: 170, target: 200 };
    expect(text(outlookNarrative(plan, card))).toMatch(/none of that volume is added here/i);
  });

  it('does not grow the week after an oversized one', () => {
    const card = { ...cardFor([]), clearedFloor: true, actualBikeMi: 260, floor: 170, target: 200 };
    expect(text(outlookNarrative(plan, card))).toMatch(/deliberately not larger/i);
  });

  it('survives every week of the build', () => {
    for (let w = 2; w <= 16; w += 1) {
      const p = generateWeek(w, { lastThirdRide: 'Rapha Thursday Night Delight' });
      const paras = outlookNarrative(p, cardFor([ride('2026-08-17', 'Duck Fleet Recovery Laps', 30)]));
      expect(paras.length).toBeGreaterThan(2);
      for (const s of paras) expect(s.trim()).not.toBe('');
    }
  });
});
