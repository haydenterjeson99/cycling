import { isConfigured, originOf, canonicalOrigin, SCOPES } from './_lib.js';

const TABS = ['trainer', 'headwind'];

export default function handler(req, res) {
  if (!isConfigured()) {
    res.status(503).json({ error: 'Strava is not configured on this deployment.' });
    return;
  }

  // If the visitor arrived on a branch or per-deployment hostname, bounce them
  // to the canonical one first. That keeps redirect_uri, the session cookie
  // and the site they end up on all in agreement.
  // Which tab sent us here. Constrained to a known set: it comes back from
  // Strava and ends up in a redirect, so it must not be free-form.
  const from = TABS.includes(req.query.from) ? req.query.from : '';

  const canonical = canonicalOrigin(req);
  if (canonical !== originOf(req)) {
    const qs = from ? `?from=${encodeURIComponent(from)}` : '';
    res.redirect(302, `${canonical}/api/strava/login${qs}`);
    return;
  }

  const params = new URLSearchParams({
    client_id: process.env.STRAVA_CLIENT_ID,
    redirect_uri: `${canonical}/api/strava/callback`,
    response_type: 'code',
    approval_prompt: 'auto',
    scope: SCOPES,
    state: from,
  });
  res.redirect(302, `https://www.strava.com/oauth/authorize?${params}`);
}
