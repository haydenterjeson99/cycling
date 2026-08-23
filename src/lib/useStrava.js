import { useCallback, useEffect, useState } from 'react';
import * as strava from './strava.js';

/**
 * Whether this deployment has Strava credentials at all, and whether this
 * browser holds a session. Both tabs read the same answer, because there is now
 * only one connection to hold.
 *
 * `configured: false` means the functions are not deployed or the client
 * id/secret are missing — an offer to connect would 503, so the UI should say
 * so instead of pretending.
 */
export function useStravaStatus() {
  const [state, setState] = useState({ configured: false, connected: false, loading: true });

  const refresh = useCallback(async () => {
    const s = await strava.status();
    setState({ ...s, loading: false });
    return s;
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  // Coming back from the Strava consent screen is a full page load, so the
  // initial fetch covers it. Re-checking on focus catches a disconnect done in
  // another tab.
  useEffect(() => {
    const onFocus = () => { refresh(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh]);

  return { ...state, refresh };
}
