# cycling

Two tools I use for my own riding, in one web app.

The Trainer is my training week. It reads the plan from a Google Calendar,
lets me mark each session done, short or skipped with a note, and writes that
back to the calendar. On Sunday it scores the week against a mileage floor and
generates the next one.

Headwind takes a route from Strava or a GPX file and tells me what the wind
will do on it. It predicts where I'll be at each point from physics (grade, air
density, the wind itself) with power calibrated from my Strava history, samples
the forecast at that place and time, and splits the wind into head, cross and
tail. I built it to replace a paid app.

Live: <https://cycling-tau.vercel.app>. The Trainer needs my Google Calendar;
Headwind works with any GPX file.

I built it with Claude Code. Stack: React and Vite on Vercel, Vercel functions
for Strava OAuth and an optional Claude note summariser, Open-Meteo and the
National Weather Service for forecasts and alerts, Leaflet for the map.

## Why it's one app

They used to be two deployments. They are one now, and the reason is Strava.

Strava permits exactly **one Authorization Callback Domain per application**,
and re-authorising the same athlete with a different scope set invalidates the
token they already had. Two deployments could not both hold a working
connection:

- Headwind needed the callback domain pointed at its Vercel host.
- The Trainer needed it pointed at `localhost`, to hand-mint the long-lived
  refresh token its Cloudflare Worker held as a secret.
- Connecting one silently broke the other, and fixing that broke the first.

One origin ends it. One callback domain, one OAuth round trip, one httpOnly
cookie, both tabs reading the same session. The Trainer no longer holds a Strava
token of its own, and the Worker is gone, everything that needed a secret is a
function on this origin now.

---

## What's here

```
index.html              Shell
vite.config.js          No `base`, this must be served from a domain root
src/
  App.jsx               The two top-level tabs
  main.jsx              Entry point, service worker registration
  lib/
    strava.js           THE Strava client. Both tabs use it.
    useStrava.js        Connection status, shared
    palette.js          The theme, for canvas and Leaflet
  components/
    StravaConnect.jsx   Connect / disconnect, shared
  trainer/
    Trainer.jsx         Week view and weekly review
    components/         Summary, Card, Review
    lib/                Calendar I/O, parsing, week maths, rotation engine
    config.js           The plan: blocks, floors, group rides, work schedule
    lib/narrative.js    The review, in prose, generated locally
    lib/reviewDoc.js    That review, as a calendar event
  headwind/
    Headwind.jsx        Markup; mounts the controller below
    js/                 Route, physics, weather, plan, map, charts
  styles/
    tokens.css          The theme. One source.
    base.css            Reset and the tab bar
    trainer.css         Scoped to `.trainer`
    headwind.css        Scoped to `.headwind`
api/
  strava/               login, callback, logout, status, proxy
  claude.js             Note summariser
public/
  vendor/               Leaflet, vendored so the PWA works offline
  icons/                PWA icons
sw.template.js          Service worker; the bundle is baked in at build time
```

### Two shapes of code, on purpose

The Trainer is React. Headwind is an imperative controller that queries its own
DOM by id, and it stayed that way: nine of its twelve modules are pure functions
with no DOM at all, and rewriting the three that touch it would have risked a
working app for nothing the rider would ever see. `Headwind.jsx` renders the
markup once and calls `init()`; React never renders inside that subtree again,
so the two models of the DOM never contend for the same nodes.

The parts that had to be shared were shared: the Strava client, the connection
status, and the palette.

---

## Running locally

```bash
npm install
npm run dev
```

GPX upload, forecasts, elevation, alerts and the map all work against the real
services. Strava and the note summariser report themselves unconfigured, because
the functions in `api/` are not running. To exercise those too:

```bash
npx vercel dev
```

Tests:

```bash
npm test
```

---

## Deploying

### 1. Vercel

Import the repo at [vercel.com/new](https://vercel.com/new). It detects Vite;
take the defaults. Note the production URL.

Set a git identity before you push anything, if you have not already:

```bash
git config --global user.email "you@example.com"
```

Vercel refuses to build a commit whose author email it cannot resolve to a
person, and git with no identity configured invents one from the hostname
(`you@Yourmac.lan`). The push succeeds, GitHub shows the commit, and Vercel
silently declines to deploy it, which reads exactly like a broken webhook.

### 2. Environment variables

*Settings → Environment Variables*. The two `VITE_` ones are inlined at build
time, so a change to either needs a redeploy, not just a restart.

| Name | What |
| --- | --- |
| `VITE_GOOGLE_CLIENT_ID` | Google OAuth 2.0 client ID, type "Web application" |
| `VITE_CALENDAR_ID` | The `Training` calendar, not the primary one |
| `STRAVA_CLIENT_ID` | From strava.com/settings/api |
| `STRAVA_CLIENT_SECRET` | From strava.com/settings/api |
| `ANTHROPIC_API_KEY` | Optional, the note summariser. Leave it out and the feature is absent, not broken |
| `ANTHROPIC_MODEL` | Optional, defaults to `claude-opus-5` |
| `PUBLIC_ORIGIN` | Optional, only for a custom domain |

### 3. Strava

At [strava.com/settings/api](https://www.strava.com/settings/api), one
application, with **Authorization Callback Domain** set to the production
hostname, **hostname only**: no `https://`, no path, no trailing slash. Strava
rejects the login silently if it doesn't match.

Use the production hostname, not the `-git-main-` branch alias. Vercel serves the
same project from several hostnames and Strava permits exactly one callback
domain, so OAuth is pinned to `VERCEL_PROJECT_PRODUCTION_URL` and bounces you
there if you started somewhere else. On a custom domain, set `PUBLIC_ORIGIN` and
register that hostname instead.

`localhost` is no longer needed anywhere, and there is no refresh token to mint
by hand.

### 4. Google

In the Google Cloud console, the OAuth client's **Authorized JavaScript
origins** must list the production origin. Miss this and Google refuses to
render the sign-in button with no useful error in the console, it is the single
most common way this deployment appears broken.

---

### The review lives on the calendar

Scoring a week writes it back as an all-day event on that week's Sunday, under
a stable uid so re-running replaces rather than duplicates. Open a past week and
the review is simply there, the scorecard re-rendered from a fenced JSON block,
the prose readable by anyone looking at the calendar itself. Generating the next
week patches the same event to add the outlook.

The narrative is regenerated from the stored scorecard rather than read back as
text, so improving `narrative.js` improves every week already written.

### The weekly review writes itself, without a key

The Review tab scores the week just gone, then generates the next one. Both
halves are explained in prose by `src/trainer/lib/narrative.js`, which is
arithmetic rather than a model call, free, instant, offline, and identical for
the same week every time, which is what makes a pattern across weeks visible.

It leads with the floor and the size of the margin, names which constraint gave
way (group rides first, since somebody else scheduling them is what holds a week
together), draws the Sunday-lights-out to Monday-morning chain when it breaks,
and quotes your own recorded reasons back rather than reinterpreting them. The
outlook does the same for the week ahead: volume against the floor, whatever the
rotation engine decided and why, which rides are load-bearing, and the 80/20
split when the group rides push past it.

### The summariser is optional

`ANTHROPIC_API_KEY` is the only thing here that costs money per use, and it is
now a second opinion rather than the only one. Without it the app asks
`/api/claude` once on load, gets `configured: false`, and leaves the
"Summarise the cause" and "Second read on the week" controls out of the UI.
Notes already summarised stay visible. Everything else is unaffected.

### Stops come off the route

Custom waypoints you dropped in Strava arrive as stops, by name, at the mile you
put them. `export_gpx` carries the track and nothing else, so they come from the
route detail's `waypoints`, each of which gives a title and
`distance_into_route` in metres, no coordinate guessing. A dropped GPX file
gets the same treatment from its `<wpt>` elements, snapped to the nearest point
on the track.

The break length is guessed from what you called it: `COFFEE RYE` is twenty
minutes, `Water fountain` five, `Lunch` twenty-five. Waypoints that mark
something rather than pause for it, "sharp left", "gravel starts", a segment
marker, estimate to zero and are dropped, because a stop that costs no time
isn't a stop and listing it would only teach you to ignore the list.

Everything is editable: rename, move, change the length, remove, or add one of
your own, and the forecast re-runs. Stops are not persisted across routes, the
last route's miles are the wrong miles, and once you have changed them a
button appears to put the route's own back.

This matters more than it looks. Stopped time is usually the largest single
error in the whole forecast: twenty minutes over a coffee at mile 36 moves every
sample point after it twenty minutes later, and on a summer afternoon that is a
different sky.

### Signing in once

The Google access token is held in memory and never written to storage, it is
a bearer credential for a calendar, and an hour of convenience is not worth
leaving one at rest where any script on the origin can read it.

That does not mean pressing Connect on every load. Google already holds the
session and the granted consent, so `prompt: 'none'` mints a fresh token with
no popup: the app does that on startup and again on a timer before the hour is
up. All that is stored locally is a flag saying consent was granted once on
this device, which is what tells startup whether to resume quietly or offer the
button. Signing out clears it, or the button would appear not to work.

### Regenerating a week revises it

Generated events carry a deterministic `iCalUID`, so Google refuses an insert of
one already on the calendar. That refusal used to be read as "already done" and
skipped, which froze any week that existed, changing how a session is generated
had no effect on a week already written. The refusal is now a signal to find
that event and patch it.

What it does not overwrite is what happened. The `[trainer]` block carrying
completion, actuals and notes belongs to the rider rather than the generator, so
it is lifted off the existing event and put back on.

## Security

The Strava client secret and the Anthropic key live only in the deployment's
environment and are read only by functions in `api/`. Strava tokens live in an
httpOnly cookie, which the browser presents and JavaScript cannot read, so no
front-end bug can leak them. The Strava proxy allows six read-only endpoints and
refuses everything else, and `api/claude.js` builds its own prompts from a fixed
shape, so neither can be turned into a general-purpose tunnel by a leaked URL.

## Data sources

| What | Source | Key |
| --- | --- | --- |
| Forecast, 15-min | NOAA HRRR via [Open-Meteo](https://open-meteo.com) | none |
| Forecast, hourly | GFS / ECMWF / ICON via Open-Meteo | none |
| Elevation | Open-Meteo Copernicus DEM | none |
| Alerts | [api.weather.gov](https://www.weather.gov) | none |
| Map tiles | CARTO / OpenStreetMap | none |
| Routes, activities | Strava API v3 | yes |
| Training week | Google Calendar API | yes |
| Note summaries | Anthropic API | optional |
