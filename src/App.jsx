import React, { useEffect, useState } from 'react';
import Trainer from './trainer/Trainer.jsx';
import Headwind from './headwind/Headwind.jsx';
import { useStravaStatus } from './lib/useStrava.js';
import { useClaudeStatus } from './lib/useClaude.js';

const TAB_KEY = 'cycling.tab.v1';
const TABS = [
  { id: 'trainer', label: 'Trainer' },
  { id: 'headwind', label: 'Headwind' },
];

// Read once, at module load, before anything gets a chance to tidy the URL.
const landing = new URLSearchParams(window.location.search);

function initialTab() {
  // Coming back from Strava consent lands on `/?strava=connected&from=…`. That
  // round trip started in whichever tab offered the button, so honour it rather
  // than dropping the rider back on the default.
  const from = landing.get('from');
  if (TABS.some((t) => t.id === from)) return from;
  try {
    const saved = localStorage.getItem(TAB_KEY);
    if (TABS.some((t) => t.id === saved)) return saved;
  } catch { /* private mode */ }
  return 'trainer';
}

export default function App() {
  const [tab, setTab] = useState(initialTab);
  const [stravaError, setStravaError] = useState(() => landing.get('strava_error'));
  const strava = useStravaStatus();
  const claude = useClaudeStatus();

  // Headwind builds its DOM imperatively and holds the route, the plan and a
  // Leaflet instance in module state. Unmounting the tab would throw all of
  // that away, so it is mounted on first visit and then only hidden.
  const [headwindMounted, setHeadwindMounted] = useState(() => initialTab() === 'headwind');

  useEffect(() => {
    if (tab === 'headwind') setHeadwindMounted(true);
    try { localStorage.setItem(TAB_KEY, tab); } catch { /* private mode */ }
  }, [tab]);

  // Take the OAuth result out of the address bar once it has been read, so a
  // reload or a bookmark does not replay it.
  useEffect(() => {
    if (landing.has('strava') || landing.has('strava_error') || landing.has('from')) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  return (
    <div className="app">
      <header className="appbar">
        <nav className="apptabs" role="tablist" aria-label="Apps">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              className={tab === t.id ? 'on' : ''}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </nav>
      </header>

      <div className="pane trainer" hidden={tab !== 'trainer'}>
        {stravaError && (
          <div className="shell">
            <p className="error">
              Strava connection failed: {stravaError}
              <button className="btn btn-link" onClick={() => setStravaError(null)}>Dismiss</button>
            </p>
          </div>
        )}
        <Trainer strava={strava} claude={claude} />
      </div>

      {headwindMounted && (
        <div className="pane" hidden={tab !== 'headwind'}>
          <Headwind active={tab === 'headwind'} />
        </div>
      )}
    </div>
  );
}
