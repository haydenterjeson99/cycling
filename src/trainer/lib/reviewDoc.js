/**
 * The weekly review, as a calendar event.
 *
 * A review that only exists in React state stops existing when you close the
 * tab, which makes it a thing you re-run rather than a thing you have. The
 * calendar is this app's store for everything else a session knows, so the
 * review lives there too: one all-day event on the Sunday of the week it is
 * about, carrying the prose for anyone reading the calendar and a fenced JSON
 * block for the app to re-render the scorecard exactly.
 *
 * Both halves matter. The prose is the point on a phone at the top of Sunday.
 * The JSON is what stops a stored review from drifting out of step with the
 * scorecard UI as that UI changes.
 *
 * The narrative is deliberately NOT read back from the JSON — it is
 * regenerated from the stored card, so improving narrative.js improves every
 * week already written rather than only the next one.
 */

export const REVIEW_TITLE = 'Weekly Plan Review';

const FENCE = /\[trainer-review\]\n([\s\S]*?)\n?\[\/trainer-review\]/;

export function reviewUid(weekNumber) {
  return `ht-review-w${weekNumber}@haydens-trainer`;
}

function isoDayOf(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const n = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return n === 0 ? 7 : n;
}

function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) + n * 86400000).toISOString().slice(0, 10);
}

/**
 * Build the event body. `happened` and `coming` are arrays of paragraphs;
 * `coming` is empty until the next week has actually been generated, and the
 * same event is patched to add it later.
 */
export function buildReviewEvent({
  weekStart, weekNumber, block, card, bedtimeHit, usedStrava,
  happened = [], coming = [], nextWeekNumber = null,
}) {
  const sunday = addDays(weekStart, 6);
  const lines = [];

  lines.push(`WEEK ${weekNumber} REVIEW${block ? ` · BLOCK ${block}` : ''}`);
  lines.push('');
  lines.push(card.clearedFloor
    ? `Cleared the floor — ${card.actualBikeMi} mi against ${card.floor}.`
    : `Under the floor — ${card.actualBikeMi} mi against ${card.floor}.`);
  lines.push('');

  lines.push('WHAT HAPPENED');
  lines.push('');
  for (const p of happened) { lines.push(p); lines.push(''); }

  if (coming.length > 0) {
    lines.push(`WHAT'S COMING${nextWeekNumber ? ` — WEEK ${nextWeekNumber}` : ''}`);
    lines.push('');
    for (const p of coming) { lines.push(p); lines.push(''); }
  }

  lines.push(`Bike ${card.actualBikeMi} / ${card.plannedBikeMi} mi · ` +
    `weekday ${card.weekdayActual} / ${card.weekdayPlanned} mi · ` +
    `run ${card.actualRunMi} / ${card.plannedRunMi} mi · ` +
    `sessions ${card.sessionsDone} / ${card.sessionsPlanned} · ` +
    `group rides ${card.groupRidesDone} / ${card.groupRidesPlanned} · ` +
    `Sunday bedtime ${bedtimeHit ? 'held' : 'missed'}.`);
  lines.push('');
  lines.push(`[trainer-review]\n${JSON.stringify({ v: 1, card, bedtimeHit, usedStrava, nextWeekNumber })}\n[/trainer-review]`);

  return {
    iCalUID: reviewUid(weekNumber),
    summary: `${REVIEW_TITLE} — Week ${weekNumber}`,
    description: lines.join('\n'),
    // All-day on the Sunday, so it reads as a banner over the week it closes
    // rather than competing with the sessions for a slot. Google's end date
    // for an all-day event is exclusive.
    start: { date: sunday },
    end: { date: addDays(sunday, 1) },
    transparency: 'transparent',
    colorId: '8',
    reminders: { useDefault: false, overrides: [] },
  };
}

/** Read a stored review back, or null if this is not one. */
export function parseReviewDoc(description = '') {
  const m = FENCE.exec(description || '');
  if (!m) return null;
  try {
    const data = JSON.parse(m[1]);
    if (!data || !data.card) return null;
    return {
      card: data.card,
      bedtimeHit: data.bedtimeHit !== false,
      usedStrava: Boolean(data.usedStrava),
      nextWeekNumber: data.nextWeekNumber ?? null,
    };
  } catch {
    // A review somebody edited by hand into invalid JSON should not take the
    // week view down with it.
    return null;
  }
}

export { isoDayOf, addDays as addDaysISO };
