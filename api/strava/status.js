import { isConfigured, readSession } from './_lib.js';

// Lets the front-end decide what to offer without guessing: whether this
// deployment has Strava credentials at all, and whether this browser is
// already connected.
export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    configured: isConfigured(),
    connected: Boolean(readSession(req)),
  });
}
