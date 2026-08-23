import { accessTokenFor, isConfigured, readSession } from './_lib.js';

const API = 'https://www.strava.com/api/v3';

// Only the endpoints this app actually needs. The proxy holds a live access
// token, so it must not become a general-purpose tunnel into the athlete's
// account — an allowlist keeps a front-end bug from turning into a way to
// write to Strava.
const ALLOWED = [
  /^\/athlete$/,
  /^\/athlete\/routes$/,
  /^\/athlete\/activities$/,
  /^\/athletes\/\d+\/routes$/,
  /^\/routes\/\d+$/,
  /^\/routes\/\d+\/export_gpx$/,
];

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  if (!isConfigured()) {
    res.status(503).json({ error: 'Strava is not configured on this deployment.' });
    return;
  }

  const session = readSession(req);
  if (!session) {
    res.status(401).json({ error: 'Not connected to Strava.' });
    return;
  }

  const { path = '', ...rest } = req.query;
  let target = String(path);

  // `/athlete/routes` is not a real Strava endpoint; the documented one is
  // keyed by athlete id, which we know from the session.
  if (target === '/athlete/routes') {
    if (!session.athlete_id) {
      res.status(400).json({ error: 'No athlete id in session; reconnect Strava.' });
      return;
    }
    target = `/athletes/${session.athlete_id}/routes`;
  }

  if (!ALLOWED.some((re) => re.test(target))) {
    res.status(400).json({ error: `Endpoint not allowed: ${target}` });
    return;
  }

  let token;
  try {
    token = await accessTokenFor(req, res);
  } catch (e) {
    res.status(401).json({ error: `Strava session expired: ${e.message}` });
    return;
  }
  if (!token) {
    res.status(401).json({ error: 'Not connected to Strava.' });
    return;
  }

  const qs = new URLSearchParams(rest).toString();
  const url = `${API}${target}${qs ? `?${qs}` : ''}`;

  const upstream = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });

  // Pass Strava's rate-limit headers through so the UI can explain a 429
  // rather than just failing.
  for (const h of ['x-ratelimit-limit', 'x-ratelimit-usage']) {
    const v = upstream.headers.get(h);
    if (v) res.setHeader(h, v);
  }
  res.setHeader('Cache-Control', 'no-store');

  const type = upstream.headers.get('content-type') || 'application/json';
  const body = await upstream.text();
  res.status(upstream.status).setHeader('Content-Type', type).send(body);
}
