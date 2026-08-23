import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Emit the service worker with the real bundle baked in.
 *
 * Vite content-hashes every asset filename, so the hand-written precache list
 * the two apps shipped with went stale on the first deploy. Building the list
 * from the bundle keeps it honest, and hashing that list into the cache name
 * means a deploy that changes nothing does not evict a warm cache.
 */
function serviceWorker() {
  return {
    name: 'service-worker',
    apply: 'build',
    generateBundle(_options, bundle) {
      const hashed = Object.keys(bundle)
        .filter((f) => /\.(js|css|woff2?|png|svg)$/.test(f))
        .map((f) => `/${f}`);

      const stable = [
        '/',
        '/manifest.webmanifest',
        '/vendor/leaflet.js',
        '/vendor/leaflet.css',
        '/icons/icon.svg',
        '/icons/icon-192.png',
        '/icons/icon-512.png',
        '/icons/apple-touch-icon.png',
      ];

      const precache = [...stable, ...hashed];
      const version = createHash('sha256').update(precache.join('\n')).digest('hex').slice(0, 12);

      const source = readFileSync('sw.template.js', 'utf8')
        .replaceAll('__PRECACHE__', JSON.stringify(precache, null, 2))
        .replaceAll('__CACHE__', `cycling-${version}`);

      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

// Served from the root of its own origin. There is no `base` here on purpose:
// the whole reason the two apps merged is that a single origin means a single
// Strava callback domain, and a sub-path deployment would put the OAuth
// callback somewhere Strava is not registered to return to.
export default defineConfig({
  plugins: [react(), serviceWorker()],
  build: { outDir: 'dist', sourcemap: true },
  test: {
    environment: 'node',
    include: ['test/**/*.test.js'],
  },
});
