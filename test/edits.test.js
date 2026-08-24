import { describe, it, expect } from 'vitest';
import { parseEvents, classify } from '../src/trainer/lib/parse.js';
import { summarise } from '../src/trainer/lib/week.js';
import {
  generateWeek, toCalendarEvents, reconcile, buildScorecard, homeBy,
} from '../src/trainer/lib/review.js';
import { buildReviewEvent, parseReviewDoc, reviewUid } from '../src/trainer/lib/reviewDoc.js';
import { mergeGeneratedEvent } from '../src/trainer/lib/edit.js';
import { parseMeta } from '../src/trainer/lib/meta.js';
import { reviewNarrative } from '../src/trainer/lib/narrative.js';
import { weekdayWindowFor, WEEKDAY_WINDOWS } from '../src/trainer/config.js';
import { WEEK_01_EVENTS } from './fixtures/week-01.js';

const isoDay = (d) => {
  const [y, m, dd] = d.split('-').map(Number);
  const n = new Date(Date.UTC(y, m - 1, dd)).getUTCDay();
  return n === 0 ? 7 : n;
};
const allWeeks = () => Array.from({ length: 15 }, (_, i) =>
  generateWeek(i + 2, { lastThirdRide: 'Rapha Thursday Night Delight' }));

// --------------------------------------------------------------- midday ban

describe('weekday sessions avoid the working day', () => {
  it('classifies the windows it is given', () => {
    expect(weekdayWindowFor('07:00')).toBe('morning');
    expect(weekdayWindowFor('18:45')).toBe('evening');
    expect(weekdayWindowFor('12:15')).toBeNull();
    expect(weekdayWindowFor('13:30')).toBeNull();
    expect(weekdayWindowFor(null)).toBeNull();
  });

  it('has no overlap between morning and evening', () => {
    const [am, pm] = WEEKDAY_WINDOWS;
    expect(am.to < pm.from).toBe(true);
  });

  // The Wednesday recovery spin used to sit at 12:15 on a work-from-home day.
  // Working from home is still working.
  it('never generates a Monday-to-Friday session in the middle of the day', () => {
    for (const plan of allWeeks()) {
      for (const s of plan.sessions) {
        if (isoDay(s.date) > 5) continue;
        const start = s.rollOut || s.startTime;
        expect(
          weekdayWindowFor(start),
          `Week ${plan.weekNumber} ${s.name} starts at ${start}`,
        ).not.toBeNull();
      }
    }
  });

  it('puts the Wednesday recovery spin in the morning, not opposite the run', () => {
    const plan = generateWeek(2, { lastThirdRide: 'Rapha Thursday Night Delight' });
    const spin = plan.sessions.find((s) => s.name === 'Recovery Spin');
    const run = plan.sessions.find((s) => s.discipline === 'run' && s.date === spin.date);
    expect(weekdayWindowFor(spin.startTime)).toBe('morning');
    if (run) expect(weekdayWindowFor(run.startTime)).toBe('evening');
  });
});

// ------------------------------------------------------------------ home by

describe('home time', () => {
  it('is roll-out plus the door-to-door duration', () => {
    expect(homeBy({ rollOut: '05:55', durationMin: 124 })).toBe('07:59');
    expect(homeBy({ startTime: '07:00', durationMin: 55 })).toBe('07:55');
  });

  it('prefers roll-out over the calendar start, which precedes the alarm', () => {
    expect(homeBy({ rollOut: '05:55', startTime: '05:30', durationMin: 60 })).toBe('06:55');
  });

  it('returns nothing rather than a wrong time when it cannot know', () => {
    expect(homeBy({ durationMin: 60 })).toBeNull();
    expect(homeBy({ rollOut: '06:00' })).toBeNull();
  });

  it('is written on every generated event', () => {
    for (const plan of allWeeks()) {
      for (const ev of toCalendarEvents(plan)) {
        expect(ev.description, `${plan.weekNumber} ${ev.summary}`).toMatch(/- Home by: \d{1,2}:\d{2}(am|pm)/);
      }
    }
  });

  it('is read back off a generated event', () => {
    const plan = generateWeek(2, { lastThirdRide: 'Rapha Thursday Night Delight' });
    const ev = toCalendarEvents(plan).find((e) => /Recovery Spin/.test(e.summary));
    const parsed = parseEvents([{ ...ev, id: 'x', status: 'confirmed' }]).sessions[0];
    expect(parsed.homeBy).toBe('07:55');
  });

  // The Citi Bike note used to state three fixed times, and disagreed with the
  // computed home time by eight minutes the moment a duration moved.
  it('agrees with the Citi Bike note it sits above', () => {
    for (const plan of allWeeks()) {
      for (const ev of toCalendarEvents(plan)) {
        const note = /Citi Bike to work\. Home (\d{1,2}:\d{2}(?:am|pm)),/.exec(ev.description);
        if (!note) continue;
        const stated = /- Home by: (\d{1,2}:\d{2}(?:am|pm))/.exec(ev.description);
        expect(stated).not.toBeNull();
        expect(note[1]).toBe(stated[1]);
      }
    }
  });

  // Week 1 was hand-built and predates the "Home by" line entirely.
  it('is derived for hand-built events that never stated it', () => {
    const { sessions } = parseEvents(WEEK_01_EVENTS);
    const withDuration = sessions.filter((s) => s.durationMin > 0);
    expect(withDuration.length).toBeGreaterThan(0);
    for (const s of withDuration) expect(s.homeBy).toMatch(/^\d{2}:\d{2}$/);
  });
});

// ------------------------------------------------------------ stored review

describe('the review lives on the calendar', () => {
  const week = summarise(parseEvents(WEEK_01_EVENTS), '2026-08-17');
  const card = buildScorecard(week, reconcile(week, []));
  const build = (over = {}) => buildReviewEvent({
    weekStart: week.weekStart, weekNumber: week.weekNumber, block: 1,
    card, bedtimeHit: false, usedStrava: true,
    happened: reviewNarrative(card, { bedtimeHit: false }),
    ...over,
  });

  it('lands as an all-day event on the Sunday of its own week', () => {
    const ev = build();
    expect(ev.start.date).toBe('2026-08-23');
    expect(isoDay(ev.start.date)).toBe(7);
    expect(ev.end.date).toBe('2026-08-24');   // Google's end date is exclusive
    expect(ev.transparency).toBe('transparent');
  });

  it('carries a stable uid so re-running replaces rather than duplicates', () => {
    expect(build().iCalUID).toBe(reviewUid(week.weekNumber));
    expect(build().iCalUID).toBe(build().iCalUID);
  });

  it('is classified as a review, not as a session', () => {
    expect(classify(build())).toBe('review');
  });

  it('round-trips the scorecard', () => {
    const doc = parseReviewDoc(build().description);
    expect(doc.card.actualBikeMi).toBe(card.actualBikeMi);
    expect(doc.card.floor).toBe(card.floor);
    expect(doc.bedtimeHit).toBe(false);
    expect(doc.usedStrava).toBe(true);
  });

  it('is readable as prose by someone who only has the calendar', () => {
    const d = build().description;
    expect(d).toMatch(/WEEK 1 REVIEW/);
    expect(d).toMatch(/WHAT HAPPENED/);
    expect(d).toMatch(/Sunday bedtime missed/);
  });

  it('adds the outlook when the next week has been generated', () => {
    const d = build({ coming: ['Week 2 is built to 181 mi.'], nextWeekNumber: 2 }).description;
    expect(d).toMatch(/WHAT'S COMING — WEEK 2/);
    expect(d).toContain('Week 2 is built to 181 mi.');
  });

  it('comes back attached to the week it is about', () => {
    const ev = { ...build(), id: 'rev-1', status: 'confirmed' };
    const w = summarise(parseEvents([...WEEK_01_EVENTS, ev]), '2026-08-17');
    expect(w.review).not.toBeNull();
    expect(w.review.id).toBe('rev-1');
    expect(w.review.card.actualBikeMi).toBe(card.actualBikeMi);
  });

  it('does not attach to a different week', () => {
    const ev = { ...build(), id: 'rev-1', status: 'confirmed' };
    const w = summarise(parseEvents([...WEEK_01_EVENTS, ev]), '2026-08-24');
    expect(w.review).toBeNull();
  });

  // The calendar already holds standing "Weekly Plan Review" reminders with no
  // payload. One of those must not read as an empty review for the week.
  it('ignores a bare review reminder', () => {
    const bare = {
      id: 'old', status: 'confirmed',
      summary: 'Weekly Plan Review', description: 'Sit down and score the week.',
      start: { date: '2026-08-23' }, end: { date: '2026-08-24' },
    };
    const w = summarise(parseEvents([...WEEK_01_EVENTS, bare]), '2026-08-17');
    expect(w.review).toBeNull();
  });

  it('survives a payload someone corrupted by hand', () => {
    expect(parseReviewDoc('[trainer-review]\nnot json\n[/trainer-review]')).toBeNull();
    expect(parseReviewDoc('nothing here')).toBeNull();
    expect(parseReviewDoc('[trainer-review]\n{"v":1}\n[/trainer-review]')).toBeNull();
  });
});

// ------------------------------------------------- regenerating a live week

describe('rewriting a week that is already on the calendar', () => {
  const plan = generateWeek(2, { lastThirdRide: 'Rapha Thursday Night Delight' });
  const spin = toCalendarEvents(plan).find((e) => /Recovery Spin/.test(e.summary));

  // The old Wednesday event, written before the midday rule existed.
  const onCalendar = {
    id: 'evt-old',
    summary: 'Recovery Spin — 13 mi / 0:55 · RPE 2 · PROSPECT PARK',
    description: 'WEEK 2 · BLOCK 1 · Day 3\n\n- Start: 12:15pm\n- Duration: 0:55',
    start: { dateTime: '2026-08-26T12:15:00-04:00' },
  };

  it('carries the new start time over the old one', () => {
    const patch = mergeGeneratedEvent(spin, onCalendar);
    expect(patch.start.dateTime).toContain('T07:00');
    expect(patch.description).toMatch(/- Start: 7:00am/);
    expect(patch.description).toMatch(/- Home by: 7:55am/);
    expect(patch.description).not.toMatch(/12:15pm/);
  });

  it('never tries to change the uid, which Google refuses', () => {
    expect(mergeGeneratedEvent(spin, onCalendar)).not.toHaveProperty('iCalUID');
  });

  it('leaves a fresh event alone rather than bolting an empty block on', () => {
    const patch = mergeGeneratedEvent(spin, onCalendar);
    expect(patch.description).not.toMatch(/\[trainer\]/);
  });

  // The generator owns the plan. It does not own what happened.
  it('keeps completion, actuals and notes written by the rider', () => {
    const ridden = {
      ...onCalendar,
      description: `${onCalendar.description}\n\n[trainer]\nstatus=done\nactualMi=14.2\nnote=felt good\nwhy=\n[/trainer]`,
    };
    const patch = mergeGeneratedEvent(spin, ridden);
    expect(patch.description).toMatch(/- Start: 7:00am/);
    const meta = parseMeta(patch.description);
    expect(meta.status).toBe('done');
    expect(meta.actualMi).toBe(14.2);
    expect(meta.note).toBe('felt good');
  });

  it('keeps a skip and its reason', () => {
    const skipped = {
      ...onCalendar,
      description: `${onCalendar.description}\n\n[trainer]\nstatus=skipped\nwhy=work ran late\n[/trainer]`,
    };
    const meta = parseMeta(mergeGeneratedEvent(spin, skipped).description);
    expect(meta.status).toBe('skipped');
    expect(meta.why).toBe('work ran late');
  });

  it('survives an event with no description at all', () => {
    expect(() => mergeGeneratedEvent(spin, { id: 'x' })).not.toThrow();
    expect(mergeGeneratedEvent(spin, { id: 'x' }).description).toBe(spin.description);
  });
});
