# cycling

The live app: **Trainer** (training week read from / written to the Google "Training" calendar) and **Headwind** (wind along a route), merged into one Vercel deployment so both share a single Strava OAuth connection. See README.md "Why they merged".

- Supersedes `~/Projects/haydens-trainer` and `~/Projects/headwind`. Make new Trainer/Headwind changes **here**, not there.
- Stack: Vite + React (`src/`), Vercel serverless functions (`api/` — Strava OAuth, Claude note summariser). Must be served from a domain root (no Vite `base`).
- Commands: `npm run dev` (frontend only) · `npx vercel dev` (with `api/` functions) · `npm test` (vitest) · `npm run build`.
- Deploy: push to `main` → Vercel builds. Commits must use the GitHub email (h.terjeson12@gmail.com) or Vercel silently skips the deploy.
- Secrets: only in Vercel env vars (STRAVA_CLIENT_ID/SECRET, ANTHROPIC_API_KEY). `.env.local` holds only public VITE_ values. Never commit `.env*`.
- Strava OAuth is pinned to the production hostname (`VERCEL_PROJECT_PRODUCTION_URL`), not branch aliases.
