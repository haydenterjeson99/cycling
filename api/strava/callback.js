import { exchangeCode, writeSession, isConfigured } from './_lib.js';

export default async function handler(req, res) {
  if (!isConfigured()) {
    res.status(503).send('Strava is not configured on this deployment.');
    return;
  }
  const { code, error, state } = req.query;
  // Echoed back by Strava untouched, so re-validate rather than trust it.
  const from = ['trainer', 'headwind'].includes(state) ? `&from=${state}` : '';
  if (error || !code) {
    res.redirect(302, `/?strava_error=${encodeURIComponent(error || 'no_code')}${from}`);
    return;
  }
  try {
    const token = await exchangeCode(code);
    writeSession(res, {
      access_token: token.access_token,
      refresh_token: token.refresh_token,
      expires_at: token.expires_at,
      athlete_id: token.athlete && token.athlete.id,
    });
    res.redirect(302, `/?strava=connected${from}`);
  } catch (e) {
    res.redirect(302, `/?strava_error=${encodeURIComponent(e.message)}${from}`);
  }
}
