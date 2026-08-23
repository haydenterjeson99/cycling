import React, { useState } from 'react';
import * as strava from '../lib/strava.js';

/**
 * One Strava connection, surfaced wherever a tab needs it. Connecting is a full
 * page navigation rather than a popup, because the session it establishes is an
 * httpOnly cookie set by the callback — there is nothing for a popup to hand
 * back.
 */
export default function StravaConnect({ status, from = 'trainer', compact = false }) {
  const [busy, setBusy] = useState(false);

  if (status.loading) return <p className="quiet small">Checking Strava</p>;

  if (!status.configured) {
    return (
      <p className="quiet small">
        Strava is not configured on this deployment. Set STRAVA_CLIENT_ID and
        STRAVA_CLIENT_SECRET, then redeploy.
      </p>
    );
  }

  if (!status.connected) {
    return (
      <div className="strava-connect">
        <a className="btn btn-strava" href={strava.loginUrl(from)}>Connect Strava</a>
        {!compact && (
          <p className="quiet small">
            One connection, shared with Headwind. Actuals come from the cards until you connect.
          </p>
        )}
      </div>
    );
  }

  const disconnect = async () => {
    setBusy(true);
    try {
      await strava.logout();
      await status.refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="strava-connect">
      <span className="quiet small">Strava connected</span>
      <button className="btn btn-link" onClick={disconnect} disabled={busy}>
        {busy ? 'Disconnecting' : 'Disconnect'}
      </button>
    </div>
  );
}
