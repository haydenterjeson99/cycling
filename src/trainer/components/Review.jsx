import React, { useState } from 'react';
import { reconcile, buildScorecard, generateWeek, toCalendarEvents } from '../lib/review.js';
import { summariseWeek } from '../lib/proxy.js';
import { activitiesBetween } from '../../lib/strava.js';
import StravaConnect from '../../components/StravaConnect.jsx';
import { addDays } from '../lib/week.js';
import { reviewNarrative, outlookNarrative } from '../lib/narrative.js';
import { buildReviewEvent } from '../lib/reviewDoc.js';
import { PARKS } from '../config.js';

const DAY = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function isoDayOf(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const n = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return n === 0 ? 7 : n;
}

export default function Review({ week, onWriteWeek, onSaveReview, strava, claude }) {
  // A review already written to the calendar IS the review. Opening a past week
  // should show it, not offer to compute it again.
  const saved = week.review;

  const [step, setStep] = useState(saved ? 'scored' : 'idle');
  const [result, setResult] = useState(saved
    ? { card: saved.card, usedStrava: saved.usedStrava, matches: [], unplanned: [] }
    : null);
  const [prose, setProse] = useState('');
  const [plan, setPlan] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [savedAt, setSavedAt] = useState(saved ? 'calendar' : null);

  // The Sunday-night bedtime is the single point of failure for the Monday ride,
  // so it is tracked explicitly rather than inferred.
  const [bedtimeHit, setBedtimeHit] = useState(saved ? saved.bedtimeHit : true);
  const [sundayConflict, setSundayConflict] = useState(week.imported.some((i) => isoDayOf(i.date) === 7));

  const c = result?.card;

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      let activities = [];
      let usedStrava = false;
      if (strava.connected) {
        try {
          activities = await activitiesBetween({
            after: `${week.weekStart}T00:00:00`,
            before: `${addDays(week.weekEnd, 1)}T00:00:00`,
          });
          usedStrava = true;
        } catch (err) {
          // Strava is best-effort. The cards carry enough to score the week.
          setError(`${err.message} Scoring from the cards instead.`);
        }
      }
      const rec = reconcile(week, activities);
      const card = buildScorecard(week, rec);
      setResult({ ...rec, card, usedStrava });
      setStep('scored');
      await persist(card, usedStrava, []);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  /**
   * Write the review onto the calendar, upserting the one event for this week.
   * Failing to save must not lose the review that is already on screen, so this
   * reports and carries on rather than throwing.
   */
  const persist = async (card, usedStrava, coming, nextWeekNumber = null) => {
    if (!onSaveReview) return;
    try {
      await onSaveReview(buildReviewEvent({
        weekStart: week.weekStart,
        weekNumber: week.weekNumber,
        block: week.targets?.block,
        card,
        bedtimeHit,
        usedStrava,
        happened: reviewNarrative(card, { bedtimeHit }),
        coming,
        nextWeekNumber,
      }), saved?.id || null);
      setSavedAt('calendar');
    } catch (err) {
      setError(`Scored, but saving the review to the calendar failed: ${err.message}`);
    }
  };

  const explain = async () => {
    setBusy(true);
    setError(null);
    try {
      const notes = week.sessions
        .filter((s) => s.meta.note || s.meta.why)
        .map((s) => ({ session: s.name, date: s.date, status: s.meta.status, note: s.meta.note, why: s.meta.why }));
      const text = await summariseWeek({
        scorecard: { ...result.card, sundayBedtimeHit: bedtimeHit },
        notes,
      });
      setProse(text);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const build = () => {
    setError(null);
    try {
      const lastThird = week.sessions.find((s) => s.name === 'Rapha Thursday Night Delight')
        ? 'Rapha Thursday Night Delight'
        : week.sessions.find((s) => s.name === 'Duck Fleet Coffee Laps')
          ? 'Duck Fleet Coffee Laps'
          : null;
      const next = generateWeek(week.weekNumber + 1, {
        lastThirdRide: lastThird,
        sundayConflict,
        sundayBedtimeMissed: !bedtimeHit,
      });
      setPlan(next);
      setStep('planned');
      if (c) persist(c, result.usedStrava, outlookNarrative(next, c), next.weekNumber);
    } catch (err) {
      setError(err.message);
    }
  };

  const write = async () => {
    setBusy(true);
    setError(null);
    try {
      await onWriteWeek(toCalendarEvents(plan));
      setStep('written');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="review">
      <h2>Weekly review</h2>
      <p className="quiet">
        {savedAt
          ? 'Saved on the calendar, on the Sunday of this week. It will be here whenever you come back to it.'
          : 'Sunday 6:00pm. Score the week, then generate the next one. Missed volume never rolls forward.'}
      </p>

      <div className="review-toggles">
        <label className="check">
          <input type="checkbox" checked={bedtimeHit} onChange={(e) => setBedtimeHit(e.target.checked)} />
          Sunday lights-out held (10:00pm)
        </label>
        <label className="check">
          <input type="checkbox" checked={sundayConflict} onChange={(e) => setSundayConflict(e.target.checked)} />
          Big Sunday — race or long day
        </label>
      </div>

      {step === 'idle' && (
        <button className="btn btn-primary" onClick={run} disabled={busy}>
          {busy ? 'Reading the week' : 'Run the review'}
        </button>
      )}

      {c && (
        <div className="scorecard">
          <div className={`verdict ${c.clearedFloor ? 'good' : 'bad'}`}>
            {c.clearedFloor
              ? `Cleared the floor — ${c.actualBikeMi} mi against ${c.floor}.`
              : `Under the floor — ${c.actualBikeMi} mi against ${c.floor}.`}
          </div>
          {!result.usedStrava && (
            <div className="score-note">
              <p className="quiet small">
                Scored from what you marked on the cards, not from Strava.
              </p>
              {!strava.connected && <StravaConnect status={strava} compact />}
            </div>
          )}
          <table className="score-table">
            <tbody>
              <tr><td>Bike</td><td>{c.actualBikeMi} / {c.plannedBikeMi} mi</td></tr>
              <tr><td>Weekday</td><td>{c.weekdayActual} / {c.weekdayPlanned} mi</td></tr>
              <tr><td>Run</td><td>{c.actualRunMi} / {c.plannedRunMi} mi</td></tr>
              <tr><td>Sessions</td><td>{c.sessionsDone} / {c.sessionsPlanned}</td></tr>
              <tr className="row-key">
                <td>Group rides</td>
                <td>{c.groupRidesDone} / {c.groupRidesPlanned}</td>
              </tr>
              <tr><td>Sunday bedtime</td><td>{bedtimeHit ? 'held' : 'missed'}</td></tr>
            </tbody>
          </table>

          <div className="narrative">
            <h3>What happened</h3>
            {reviewNarrative(c, { bedtimeHit }).map((para) => <p key={para}>{para}</p>)}
          </div>

          {c.missed.length > 0 && (
            <div className="missed">
              <h3>Missed</h3>
              <ul>
                {c.missed.map((m) => (
                  <li key={`${m.name}-${m.date}`}>
                    <strong>{DAY[isoDayOf(m.date)]} {m.name}</strong> — {m.mi} mi
                    {m.isGroupRide && <span className="tag tag-group">Group</span>}
                    {m.why && <div className="quiet">{m.why}</div>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {c.unplanned.length > 0 && (
            <div className="missed">
              <h3>Unplanned riding</h3>
              <ul>
                {c.unplanned.map((u) => (
                  <li key={u.url}>{DAY[isoDayOf(u.date)]} {u.name} — {u.mi} mi</li>
                ))}
              </ul>
            </div>
          )}

          {claude.configured && (
            <div className="explain-row">
              <button className="btn btn-quiet" onClick={explain} disabled={busy}>
                {busy ? 'Thinking' : 'Second read on the week'}
              </button>
              {prose && <p className="why">{prose}</p>}
            </div>
          )}

          {step === 'scored' && (
            <button className="btn btn-primary" onClick={build}>
              Generate Week {week.weekNumber + 1}
            </button>
          )}

          {savedAt && (
            <button className="btn btn-link" onClick={run} disabled={busy}>
              {busy ? 'Re-reading the week' : 'Score it again from Strava'}
            </button>
          )}
        </div>
      )}

      {plan && (
        <div className="plan-preview">
          <h3>Week {plan.weekNumber} · Block {plan.targets.block}</h3>
          <p className="quiet">
            {plan.totals.bikeMi} bike mi / {plan.totals.runMi} run mi · floor {plan.targets.floor} · target {plan.targets.target}
            {plan.totals.overTarget > 0 && ` · ${plan.totals.overTarget} over target`}
          </p>
          <div className="narrative">
            <h3>What's coming</h3>
            {outlookNarrative(plan, c).map((para) => <p key={para}>{para}</p>)}
          </div>
          <ul className="plan-list">
            {plan.sessions.map((s) => (
              <li key={`${s.name}-${s.date}`} className={s.contingency ? 'quiet' : ''}>
                <span className="plan-day">{DAY[isoDayOf(s.date)]}</span>
                <span className="plan-name">
                  {s.name}
                  {s.isGroupRide && <span className="tag tag-group">Group</span>}
                </span>
                <span className="plan-mi">{s.distanceMi} mi</span>
                <span className="quiet">{s.park ? PARKS[s.park].name : 'from the door'}</span>
              </li>
            ))}
          </ul>
          {step === 'planned' && (
            <button className="btn btn-primary" onClick={write} disabled={busy}>
              {busy ? 'Writing' : `Write ${plan.sessions.length} events to Training`}
            </button>
          )}
          {step === 'planned' && (
            <p className="quiet small">
              Sessions already on the calendar for this week are revised in place, not duplicated.
              Anything you marked done, and any note you wrote, is kept.
            </p>
          )}
          {step === 'written' && <p className="good">Written to the Training calendar.</p>}
        </div>
      )}

      {error && <p className="error">{error}</p>}
    </section>
  );
}
