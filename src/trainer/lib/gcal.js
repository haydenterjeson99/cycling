// Google Calendar, straight from the browser.
//
// Google Identity Services token flow: needs only the OAuth *client ID*, which
// is not a secret, so this works on a static host with no backend.
//
// The access token is held in memory and never written to storage. It is a
// bearer credential for a calendar; an hour of convenience is not worth
// leaving one at rest where any script on the origin can read it.
//
// That used to mean clicking Connect on every single load. It does not now,
// because a token is not the only way to survive a reload: Google already
// holds the session and the granted consent, so `prompt: 'none'` mints a fresh
// token with no popup and no interaction. `resume()` does that on startup, and
// a timer repeats it before the hour is up. The button is only ever shown to
// someone who has genuinely never connected, or whose consent was revoked.

import { GOOGLE_CLIENT_ID, CALENDAR_ID, GOOGLE_SCOPE } from '../config.js';

const API = 'https://www.googleapis.com/calendar/v3';

// Not the token — just the fact that consent was granted once on this device,
// so startup knows whether to attempt a silent resume or offer the button.
const CONNECTED_KEY = 'trainer.gcal.connected.v1';

let accessToken = null;
let expiresAt = 0;
let tokenClient = null;
let renewTimer = null;
const listeners = new Set();

function remember(connected) {
  try {
    if (connected) localStorage.setItem(CONNECTED_KEY, '1');
    else localStorage.removeItem(CONNECTED_KEY);
  } catch { /* private mode */ }
}

/** Has this browser ever completed the consent screen? */
export function hasConnectedBefore() {
  try {
    return localStorage.getItem(CONNECTED_KEY) === '1';
  } catch {
    return false;
  }
}

export function onAuthChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit() {
  for (const fn of listeners) fn(isSignedIn());
}

export function isSignedIn() {
  return Boolean(accessToken) && Date.now() < expiresAt;
}

export function signOut() {
  if (accessToken && window.google?.accounts?.oauth2) {
    window.google.accounts.oauth2.revoke(accessToken, () => {});
  }
  accessToken = null;
  expiresAt = 0;
  clearTimeout(renewTimer);
  renewTimer = null;
  // Signing out has to clear this, or startup would silently sign straight
  // back in and the button would appear not to work.
  remember(false);
  emit();
}

function gisReady() {
  return new Promise((resolve, reject) => {
    if (window.google?.accounts?.oauth2) return resolve();
    let waited = 0;
    const t = setInterval(() => {
      if (window.google?.accounts?.oauth2) {
        clearInterval(t);
        resolve();
      } else if ((waited += 100) > 10000) {
        clearInterval(t);
        reject(new Error('Google Identity Services failed to load.'));
      }
    }, 100);
  });
}

/**
 * @param {boolean} interactive false attempts a silent refresh (no popup).
 */
export async function signIn(interactive = true) {
  if (!GOOGLE_CLIENT_ID) {
    throw new Error('VITE_GOOGLE_CLIENT_ID is not set. See the README.');
  }
  await gisReady();

  return new Promise((resolve, reject) => {
    tokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: GOOGLE_SCOPE,
      prompt: interactive ? '' : 'none',
      callback: (resp) => {
        if (resp.error) return reject(new Error(resp.error_description || resp.error));
        accessToken = resp.access_token;
        expiresAt = Date.now() + (Number(resp.expires_in || 3600) - 60) * 1000;
        remember(true);
        scheduleRenew();
        emit();
        resolve(accessToken);
      },
      error_callback: (err) => reject(new Error(err?.message || 'Google sign-in was cancelled.')),
    });
    tokenClient.requestAccessToken();
  });
}

/**
 * Renew a minute before the token dies, so a session left open overnight does
 * not fail its next write with a 401.
 */
function scheduleRenew() {
  clearTimeout(renewTimer);
  const wait = expiresAt - Date.now() - 60_000;
  if (wait <= 0) return;
  renewTimer = setTimeout(() => {
    signIn(false).catch(() => { /* the next call will prompt if it has to */ });
  }, wait);
}

/**
 * Try to pick the session back up without showing anything. Returns whether it
 * worked. Safe to call when never connected — it just returns false.
 */
export async function resume() {
  if (isSignedIn()) return true;
  if (!GOOGLE_CLIENT_ID || !hasConnectedBefore()) return false;
  try {
    await signIn(false);
    return true;
  } catch {
    // Consent revoked, or no Google session in this browser. Fall back to the
    // button rather than throwing a startup error at someone.
    return false;
  }
}

async function call(path, { method = 'GET', body, params } = {}) {
  // Silent first: an expired token is the normal case, not an event worth
  // interrupting somebody for.
  if (!isSignedIn() && hasConnectedBefore()) {
    await signIn(false).catch(() => {});
  }
  if (!isSignedIn()) await signIn(true);

  const url = new URL(API + path);
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null) url.searchParams.set(k, v);
  }

  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  if (res.status === 401) {
    accessToken = null;
    expiresAt = 0;
    emit();
    throw new Error('Google session expired. Sign in again.');
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error(`Calendar ${method} ${path} failed (${res.status}). ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

const cal = () => encodeURIComponent(CALENDAR_ID);

export async function listEvents({ timeMin, timeMax }) {
  const out = [];
  let pageToken;
  do {
    const page = await call(`/calendars/${cal()}/events`, {
      params: {
        timeMin, timeMax, singleEvents: true, orderBy: 'startTime',
        maxResults: 250, pageToken,
      },
    });
    out.push(...(page.items || []));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return out;
}

export function patchEvent(eventId, patch) {
  return call(`/calendars/${cal()}/events/${encodeURIComponent(eventId)}`, {
    method: 'PATCH',
    body: patch,
    params: { sendUpdates: 'none' },
  });
}

export function insertEvent(event) {
  return call(`/calendars/${cal()}/events`, {
    method: 'POST',
    body: event,
    params: { sendUpdates: 'none' },
  });
}

/**
 * The one event carrying this iCalUID, or null.
 *
 * Generated sessions carry a deterministic uid, which is what makes writing a
 * week safe to retry. It is also the only way to find an event again from a
 * plan, since the plan has no idea what event id Google handed out.
 */
export async function findByUid(iCalUID) {
  const page = await call(`/calendars/${cal()}/events`, {
    params: { iCalUID, singleEvents: true, maxResults: 2, showDeleted: false },
  });
  return (page.items || [])[0] || null;
}

export function deleteEvent(eventId) {
  return call(`/calendars/${cal()}/events/${encodeURIComponent(eventId)}`, { method: 'DELETE' });
}

/**
 * Week window for the API call. Padded a day either side so the DST offset can
 * never clip a Monday or Sunday; summarise() filters to the exact week by date
 * string afterwards.
 */
export function weekWindow(weekStart) {
  return {
    timeMin: `${addDaysStr(weekStart, -1)}T00:00:00Z`,
    timeMax: `${addDaysStr(weekStart, 8)}T00:00:00Z`,
  };
}

function addDaysStr(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d) + n * 86400000);
  return t.toISOString().slice(0, 10);
}
