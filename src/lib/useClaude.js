import { useEffect, useState } from 'react';

/**
 * Whether this deployment can summarise notes.
 *
 * The summariser is the one feature here that costs money per use, so it is
 * optional by design. Everything else — the week view, the scorecard, the
 * rotation engine, all of Headwind — works without it. When there is no key the
 * feature is left out of the UI rather than offered and then failing, because a
 * button that always errors is worse than a button that isn't there.
 */
export function useClaudeStatus() {
  const [configured, setConfigured] = useState(false);

  useEffect(() => {
    let live = true;
    fetch('/api/claude', { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : { configured: false }))
      .then((d) => { if (live) setConfigured(Boolean(d.configured)); })
      .catch(() => { /* no backend: treat as absent */ });
    return () => { live = false; };
  }, []);

  return { configured };
}
