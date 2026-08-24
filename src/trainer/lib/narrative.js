/**
 * The written half of the weekly review, generated locally.
 *
 * This used to be an Anthropic call. It is arithmetic now, for two reasons.
 * The obvious one is that it costs nothing and needs no key. The better one is
 * that everything worth saying about a training week is already determined by
 * the scorecard — which sessions held, which gave way, and whether the floor
 * was cleared — so a model was being asked to restate facts it had just been
 * handed. Deterministic text also means the same week always reads the same
 * way, which matters when the point is to notice a pattern across weeks.
 *
 * Voice, matching the rest of the app: plain sentences, no encouragement for
 * its own sake and no scolding. Name the mechanism, not the mood.
 *
 * The facts about the plan these rules encode:
 *  - Block 1's goal is consistency. Clearing the floor is the only metric.
 *  - The failure mode is a huge week followed by a collapsed one.
 *  - Missed volume is never rolled forward. A lost ride is lost.
 *  - Group rides predict whether a week holds together, because somebody else
 *    scheduled them.
 *  - Sunday lights-out is the single point of failure for Monday morning.
 */

const DAY = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function isoDay(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const n = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return n === 0 ? 7 : n;
}

const mi = (n) => `${Math.round(n)} mi`;

function list(items) {
  if (items.length === 0) return '';
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/**
 * What happened last week. Returns an array of paragraphs.
 */
export function reviewNarrative(card, { bedtimeHit = true } = {}) {
  if (!card) return [];
  const out = [];

  const over = Math.round(card.actualBikeMi - card.floor);
  const shortOfTarget = Math.round(card.target - card.actualBikeMi);

  // 1. The verdict, with the size of the margin, because a week that clears by
  //    two miles and a week that clears by forty are not the same week.
  if (card.clearedFloor) {
    const margin = over === 0
      ? 'exactly on the floor'
      : over <= 5
        ? `${over} mi clear of the floor, which is inside the noise of a single ride`
        : `${over} mi clear`;
    out.push(
      `Week ${card.weekNumber} landed at ${mi(card.actualBikeMi)} against a floor of ${card.floor} — ${margin}.` +
      (shortOfTarget > 0 ? ` The ${card.target} target was ${shortOfTarget} mi away, which does not matter in Block 1.` : ''),
    );
  } else {
    out.push(
      `Week ${card.weekNumber} finished ${Math.abs(over)} mi under the floor, at ${mi(card.actualBikeMi)} against ${card.floor}. ` +
      'That volume is gone rather than owed — it does not move into next week.',
    );
  }

  // 2. The mechanism. Group rides first, because they are the load-bearing part.
  const missedGroup = card.missed.filter((m) => m.isGroupRide);
  const missedSolo = card.missed.filter((m) => !m.isGroupRide);
  const groupsHeld = card.groupRidesPlanned > 0 && card.groupRidesDone === card.groupRidesPlanned;

  if (groupsHeld && missedSolo.length === 0) {
    out.push(
      `Every session went: ${card.groupRidesDone} of ${card.groupRidesPlanned} group rides and all ` +
      `${card.sessionsPlanned} sessions. Nothing had to be rescued, which is the shape you want repeated.`,
    );
  } else if (groupsHeld && missedSolo.length > 0) {
    out.push(
      `All ${card.groupRidesPlanned} group rides held and the solo riding is what slipped — ` +
      `${list(missedSolo.map((m) => `${DAY[isoDay(m.date)]} ${m.name}`))}. ` +
      'That is the better failure of the two: the rides somebody else scheduled are the ones that keep a week upright.',
    );
  } else if (missedGroup.length > 0) {
    out.push(
      `${list(missedGroup.map((m) => `${DAY[isoDay(m.date)]} ${m.name}`))} did not happen, ` +
      `which is ${mi(missedGroup.reduce((t, m) => t + m.mi, 0))} of the week's volume and the part with an ` +
      'external commitment holding it up. When those go, the rest of the week has nothing structural left in it.',
    );
  }

  // 3. The Sunday-to-Monday chain, stated as the causal link it is.
  if (!bedtimeHit) {
    const monday = card.missed.find((m) => isoDay(m.date) === 1);
    out.push(
      'Sunday lights-out slipped.' +
      (monday
        ? ` Monday's ${monday.name} went with it, which is the chain working exactly as expected rather than bad luck.`
        : ' Monday survived it this time; it usually does not.'),
    );
  }

  // 4. Reasons he gave, quoted back rather than reinterpreted.
  const withWhy = card.missed.filter((m) => m.why);
  if (withWhy.length > 0) {
    out.push(`Reasons recorded: ${list(withWhy.map((m) => `${m.name} — ${m.why}`))}.`);
  }

  // 5. Riding that was not on the plan still costs the same legs.
  if (card.unplanned.length > 0) {
    const unplannedMi = card.unplanned.reduce((t, u) => t + u.mi, 0);
    out.push(
      `${mi(unplannedMi)} of the total came from riding that was not on the plan ` +
      `(${list(card.unplanned.map((u) => u.name))}). It counts toward the floor and costs the same legs, ` +
      'but it is not something the next week can be built on.',
    );
  }

  // 6. Weekday volume, which is the number that quietly predicts the next week.
  if (card.weekdayPlanned > 0) {
    const share = card.weekdayActual / card.weekdayPlanned;
    if (share < 0.7) {
      out.push(
        `Weekday riding came in at ${mi(card.weekdayActual)} against ${mi(card.weekdayPlanned)} planned. ` +
        'A week carried by the weekend is the one that collapses when the weekend is busy.',
      );
    }
  }

  return out;
}

/**
 * What next week asks for, and where it is fragile. Returns paragraphs.
 */
export function outlookNarrative(plan, card) {
  if (!plan) return [];
  const out = [];
  const t = plan.targets;
  const totals = plan.totals;

  const margin = Math.round(totals.bikeMi - t.floor);

  out.push(
    `Week ${plan.weekNumber} is ${t.isRecoveryWeek ? 'a recovery week in ' : ''}Block ${t.block}, ` +
    `built to ${mi(totals.bikeMi)} on the bike and ${totals.runMi} mi running, against a floor of ${t.floor} ` +
    `and a target of ${t.target}. That leaves ${margin} mi of margin over the floor.`,
  );

  if (t.isRecoveryWeek) {
    out.push(
      'Volume drops about 30% while the number of sessions holds. The frequency is the point — ' +
      'the aim is to arrive at the next block having never stopped riding, not to be fresh.',
    );
  }

  // Whatever the rotation engine decided, in its own words.
  for (const note of plan.rotation.notes) out.push(note);

  // Which single session is load-bearing. This is the question the week view
  // answers with "If you drop one", asked ahead of time instead of after.
  const droppable = plan.sessions
    .filter((s) => s.discipline === 'bike' && !s.contingency)
    .map((s) => ({ name: s.name, day: DAY[isoDay(s.date)], without: Math.round(totals.bikeMi - s.distanceMi) }))
    .filter((s) => s.without < t.floor)
    .sort((a, b) => a.without - b.without);

  if (droppable.length === 0) {
    out.push(
      `No single ride is load-bearing: the week still clears ${t.floor} with any one of them dropped. ` +
      'That is the shape to aim for, because it means no one evening can cost you the week.',
    );
  } else if (droppable.length === 1) {
    const d = droppable[0];
    out.push(
      `${d.day}'s ${d.name} is the one that cannot slide — without it the week lands at ${d.without} mi, ` +
      `under the ${t.floor} floor. Everything else has somewhere to go.`,
    );
  } else if (droppable.length <= 3) {
    out.push(
      `Any one of ${list(droppable.map((d) => `${d.day}'s ${d.name}`))} takes the week under the floor on its own. ` +
      'Losing one is recoverable only by replacing the miles, not by absorbing them.',
    );
  } else {
    // Enumerating six rides is noise. The number that actually explains the
    // week is the margin: with this little slack, almost any ride is critical.
    out.push(
      `The margin is only ${margin} mi, so ${droppable.length} of the rides take the week under the floor if they go ` +
      `missing — starting with ${droppable[0].day}'s ${droppable[0].name}. This week has almost no slack in it: ` +
      'treat every session as load-bearing rather than picking one to protect.',
    );
  }

  // The 80/20 guide, when the group rides push past it.
  if (totals.hardShare > 0.2) {
    out.push(
      `${Math.round(totals.hardShare * 100)}% of the miles are tempo or harder, against the 80/20 guide. ` +
      'The group rides do that on their own; the fix is easier easy days, not fewer group rides.',
    );
  }

  // The one thing that actually decides Monday.
  const monday = plan.sessions.find((s) => isoDay(s.date) === 1 && s.isGroupRide);
  if (monday && monday.wake) {
    out.push(
      `Monday's ${monday.name} needs a ${monday.wake} wake, so Sunday lights-out is the thing that decides it. ` +
      'It is the only item on this list you act on before the week starts.',
    );
  }

  // Continuity with what just happened.
  if (card && !card.clearedFloor) {
    out.push(
      'Last week missed the floor, and none of that volume is added here. ' +
      'The correction for a short week is an ordinary next week, not a big one.',
    );
  } else if (card && card.actualBikeMi > card.target + 20) {
    out.push(
      `Last week ran ${Math.round(card.actualBikeMi - card.target)} mi over target. ` +
      'The pattern to avoid is a large week followed by a collapsed one, so this week is deliberately not larger.',
    );
  }

  return out;
}
