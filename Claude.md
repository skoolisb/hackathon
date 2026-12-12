# Gatishva Map

Hackathon project. A web page where a Tbilisi resident types a street or district name (Georgian or Latin letters) and sees current and planned water (GWP) and power (Telasi) outages for it, as a verdict, the notices and a map pin. Signed-in users get email alerts for their district and streets.

Why: outage notices are scattered across two utility sites, SMS and Facebook. Telegram bots exist (gatishva-bot, @wutbi_bot); this project's angle is a no-Telegram web page with a map that also works for English speakers. Product context: `PRODUCT.md`.

## Stack
- Node 24 or newer (global `fetch`, built-in `node:sqlite`) + Express. `express` is the only dependency; do not add others.
- Frontend: plain HTML, CSS and JS in `public/`. No build step, no framework.
- Map: Leaflet from CDN with OpenStreetMap tiles.
- Storage: SQLite file via `node:sqlite` (no MongoDB or other database server).
- Email: Resend HTTP API via `fetch`. Sign-in: email magic link and Google OAuth, both hand-written (no client libraries).

## Layout
- `server.js` — Express server, outage fetching, 5-minute cache, snapshot fallback, 5-minute refresh timer.
- `alerts.js` — accounts, sessions, magic links, Google sign-in, subscriptions, alert emails, demo outbox.
- `public/index.html` — search page (search, autocomplete, verdict, cards, map, sources).
- `public/account.html` — sign-in and alert settings page.
- `public/match.js` — street matching shared by the page and the server, so alerts match exactly what search shows.
- `snapshot.json` — last good API result. Committed so the demo works offline.
- `data/` — SQLite database (`gatishva.db`) and generated `secret`. Gitignored. Location set by `DATA_DIR`.
- `.env` — secrets, gitignored. `.env.example` lists every variable.

## Run
```bash
npm install
cp .env.example .env   # then fill it in
npm run dev            # http://localhost:3001, restarts on server file changes
```
`npm start` runs on `PORT` (default 3000). Restart after editing `.env`; values load only at start.

## Environment variables
- `BASE_URL` — public address, used in email links and the Google redirect. Local: `http://localhost:3001`.
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` — OAuth client "Gatishva Map (local)" in Google Cloud project `gym-application-510511`. If empty, the Google button is hidden.
- `RESEND_API_KEY`, `MAIL_FROM` — real email. If the key is empty, demo mode: emails appear at `/outbox` instead of being sent.
- `DATA_DIR` — where the database lives. Default `./data`; on a host, a persistent volume (e.g. `/data`).
- `APP_SECRET` — optional; signs unsubscribe links. If unset, one is generated into `DATA_DIR/secret`.

Never commit `.env` or `data/`. Never paste secret values into code, docs or chat.

## Data sources
- GWP water: `GET https://www.gwp.ge/api/Disconnect` and `GET https://www.gwp.ge/api/Disconnect/ListPlanAsync`. Fields: `district`, `status`, `type` (`გეგმიური` = planned, `არაგეგმიური` = emergency), `code`, `emailText` (the notice).
- Telasi power: `POST https://app.telasi.ge/api/view/telasi/getPoweroutages` with header `lang: ka` and body `{}`. List at `content.list`; fields `id`, `date` (Tbilisi time), `title`, `editor` (notice HTML). Title containing `არაგეგმ` = emergency, else planned. Returns history: only emergency notices under 48 h and planned notices under 7 days count as active.
- Street suggestions: Photon `https://photon.komoot.io/api/?lang=default&bbox=44.65,41.62,45.05,41.85&layer=street&...`, debounced. Its coordinates also place the pin.
- Geocoding fallback: Nominatim, one request per search, cached in `localStorage`. Never use Nominatim for autocomplete (its usage policy forbids it).
- Overpass (OSM bulk download) is not usable: the main instance banned this network.

Known quirks:
- GWP date fields come back as `0001-01-01`. Real dates are only in the notice text, so show the text as-is.
- gwp.ge often times out from hosts outside Georgia. The snapshot covers it.
- Telasi notices are hand-written Georgian HTML. Tags are stripped before display or search.

## Server rules
- `GET /api/outages` fetches all sources in parallel with `Promise.allSettled`, so one failing source does not break the others. Response includes per-source health in `sources`.
- Normalised item: `{ id, source: "water" | "power", type: "emergency" | "planned", title, text, published }`.
- Cache in memory for 5 minutes. Write `snapshot.json` only when every source succeeded. If every live fetch fails, serve the snapshot with `stale: true` and cache that for 1 minute.
- After each fresh fetch, run alerts: each user gets one digest of notices not sent before (table `sent`). Saving settings sends current matches right away.
- Auth: magic-link tokens and session ids are stored only as SHA-256 hashes. Links last 15 minutes and work once. Session cookie `sid` is `HttpOnly`, `SameSite=Lax`, `Secure` on https. Mutating API routes require `Content-Type: application/json`. One sign-in link per email per minute.
- Google sign-in: server-side code flow, `state` checked against a cookie, ID token claims checked (`iss`, `aud`, `exp`, `email_verified`).
- Validation: district must be one of the 10 in `match.js`; at most 20 streets, 100 characters each; at least one of water/power.

## Frontend rules
- Minimal layout: search, a 1–2 sentence intro, then a Sources list (GWP, Telasi, OpenStreetMap) with live counts, online/down status and last update. The Sources list is the stat line.
- Matching (`public/match.js`): Latin is converted to Georgian with digraphs first (`ch`, `sh`, `ts`, `dz`, `kh`, `zh`, `gh`); ambiguous letters match all variants (ჭ/ჩ, კ/ქ/ყ, ტ/თ, პ/ფ, წ/ც). Only the street's last core word is matched, with genitive endings handled. Street-type words (ქუჩა, გამზირი, ჩიხი, street, avenue…) and Roman numerals are ignored.
- Autocomplete: districts instantly, Photon streets as you type; a red chip shows the outage count. Picking a suggestion searches at once. Escape closes the list only.
- Verdict: red (outages), amber (all planned), green only when the street exists on the map, grey "street not found" otherwise. Never show green for an unknown street.
- Cards: icon (💧 water, ⚡ power), type badge, highlighted notice text. Filter chips (All / Water / Power) appear only with results.
- KA/EN toggle covers UI labels only; notice text stays as the utility wrote it.
- Accessibility: 44 px touch targets on touch screens, visible focus, combobox ARIA, verdict as text (not color alone).
- Design hook: Impeccable runs after UI file edits (`.impeccable/config.json`).

## Deploy
- Use a host that runs a long-lived Node process with a persistent disk, e.g. Railway: deploy the GitHub repo, attach a volume at `/data`, set the `.env` variables plus `DATA_DIR=/data` and `BASE_URL=https://<domain>`. Do not set `PORT`.
- Add `https://<domain>/auth/google/callback` as a redirect URI on the Google OAuth client, or Google sign-in fails.
- Vercel is not suitable: no persistent disk (database wiped) and no background timer (alerts stop).
- Resend's test sender only delivers to the Resend account owner's address until a domain is verified.

## Repository
GitHub: https://github.com/skoolisb/hackathon, branch `main`.

## Out of scope
Pitch as next steps: gas outages (Tbilisi Energy blocks scraping), Telegram or push alerts, house-number matching, outage history, crowd reports of unannounced cuts.

## Verify
1. `curl -s localhost:3001/api/outages | head` returns items from both sources.
2. With every source failing, the endpoint returns the snapshot with `stale: true`.
3. Search a street from a live notice in Latin and in Georgian: both show the red verdict and a pin. A misspelled street shows "street not found", not green.
4. On `/account.html`: sign in by email link, save a district and streets, and an alert email arrives (or appears at `/outbox` in demo mode). A second save sends no duplicate.
