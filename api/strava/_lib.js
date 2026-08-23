// Shared helpers for the Strava endpoints.
//
// Strava requires a client secret for the token exchange and does not send
// CORS headers, so this half has to run server-side. Tokens are kept in an
// httpOnly cookie: the browser can present it but cannot read it, so a bug in
// the front-end can never leak the athlete's access token.

const COOKIE = 'erw_strava';
const TOKEN_URL = 'https://www.strava.com/oauth/token';

export const SCOPES = 'read,read_all,activity:read_all';

export function isConfigured() {
  return Boolean(process.env.STRAVA_CLIENT_ID && process.env.STRAVA_CLIENT_SECRET);
}

export function readSession(req) {
  const header = req.headers.cookie || '';
  const match = header.split(';').map((s) => s.trim()).find((s) => s.startsWith(`${COOKIE}=`));
  if (!match) return null;
  try {
    const raw = decodeURIComponent(match.slice(COOKIE.length + 1));
    const json = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    return json && json.refresh_token ? json : null;
  } catch {
    return null;
  }
}

export function writeSession(res, session) {
  const value = Buffer.from(JSON.stringify(session), 'utf8').toString('base64url');
  res.setHeader('Set-Cookie', [
    `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${60 * 60 * 24 * 365}`,
  ]);
}

export function clearSession(res) {
  res.setHeader('Set-Cookie', [
    `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
  ]);
}

export function originOf(req) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `${proto}://${host}`;
}

// The one origin OAuth is allowed to happen on.
//
// Vercel serves the same project from several hostnames -- the production
// alias, a per-branch `*-git-*` alias, and a per-deployment hash. Strava
// permits exactly ONE Authorization Callback Domain, so deriving redirect_uri
// from whichever host the visitor happened to land on fails everywhere except
// the registered one. Pin it instead.
//
// PUBLIC_ORIGIN overrides, for a custom domain. Otherwise Vercel's
// VERCEL_PROJECT_PRODUCTION_URL is the production hostname and is set even on
// preview deployments. Falling back to the request host keeps this working on
// other hosts and in local development.
export function canonicalOrigin(req) {
  if (process.env.PUBLIC_ORIGIN) {
    return process.env.PUBLIC_ORIGIN.trim().replace(/\/+$/, '');
  }
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  }
  return originOf(req);
}

export async function exchangeCode(code) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: process.env.STRAVA_CLIENT_ID,
      client_secret: process.env.STRAVA_CLIENT_SECRET,
      code,
      grant_type: 'authorization_code',
    }),
  });
  if (!res.ok) {
    // Strava returns 401 with resource "Application" when the client_id /
    // client_secret pair is wrong -- most often because the secret was
    // regenerated and the deployment still holds the old one. A bad or
    // already-used authorization code returns 400 instead, so the status
    // alone tells us which to blame.
    const body = await res.text().catch(() => '');
    if (res.status === 401) {
      throw new Error(
        'Strava rejected this app\'s credentials. STRAVA_CLIENT_SECRET is ' +
        'probably stale — copy the current one from ' +
        'strava.com/settings/api, update it in the deployment, and redeploy.',
      );
    }
    throw new Error(`Strava token exchange failed (${res.status}) ${body}`.trim());
  }
  return res.json();
}

async function refresh(refreshToken) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: process.env.STRAVA_CLIENT_ID,
      client_secret: process.env.STRAVA_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  if (!res.ok) {
    if (res.status === 401) {
      throw new Error(
        'Strava rejected this app\'s credentials on refresh. Check that ' +
        'STRAVA_CLIENT_SECRET matches the current secret at strava.com/settings/api.',
      );
    }
    throw new Error(`Strava token refresh failed (${res.status})`);
  }
  return res.json();
}

// Returns a valid access token, refreshing (and re-storing) it when the one we
// hold is within a minute of expiring.
export async function accessTokenFor(req, res) {
  const session = readSession(req);
  if (!session) return null;
  const now = Math.floor(Date.now() / 1000);
  if (session.access_token && session.expires_at > now + 60) {
    return session.access_token;
  }
  const fresh = await refresh(session.refresh_token);
  const next = {
    access_token: fresh.access_token,
    refresh_token: fresh.refresh_token || session.refresh_token,
    expires_at: fresh.expires_at,
    athlete_id: session.athlete_id,
  };
  writeSession(res, next);
  return next.access_token;
}
