# Gatishva Map

Hackathon project, built in a 40-minute window. A web page where a Tbilisi resident types a street name (Georgian or Latin letters) and sees current and planned water (GWP) and power (Telasi) outages for that street, on a list and a map.

Why: outage notices are scattered across two utility sites, SMS and Facebook. Telegram bots exist (gatishva-bot, @wutbi_bot); this project's angle is a no-Telegram web page with a map that also works for English speakers.

## Stack
- Node v24 (global `fetch`, no HTTP client library) + Express. `express` is the only dependency.
- Frontend: one `public/index.html` with plain HTML, CSS and JS. No build step, no framework.
- Map: Leaflet from CDN with OpenStreetMap tiles.

## Layout
- `server.js` — Express server, data fetching, cache, snapshot fallback.
- `public/index.html` — the whole UI.
- `snapshot.json` — last good API result, written by the server. Committed so the demo works offline.

## Run
```bash
npm install
node server.js   # http://localhost:3000
```

## Data sources
- GWP water, emergency: `GET https://www.gwp.ge/api/Disconnect`
- GWP water, planned: `GET https://www.gwp.ge/api/Disconnect/ListPlanAsync`
- Telasi power: `POST https://app.telasi.ge/api/view/telasi/getPoweroutages` with header `lang: ka`
- Geocoding: `https://nominatim.openstreetmap.org/search?q=<street>, Tbilisi&format=json&limit=1`

Known quirks:
- GWP date fields come back as `0001-01-01`. Real dates are only in the notice text, so show the text as-is.
- gwp.ge often times out from hosts outside Georgia. Run from a Georgian connection.
- Telasi notices are hand-written Georgian HTML. Strip tags before display or search.
- Exact JSON field names have not been confirmed yet. Inspect one real response from each endpoint before writing the mapping.

## Server rules
- `GET /api/outages` fetches all three sources in parallel with `Promise.allSettled`, so one failing source does not break the others.
- Normalise each item to `{ source: "water" | "power", type: "emergency" | "planned", text, published }`.
- Cache in memory for 5 minutes. Do not hit the utility APIs on every page load.
- After each successful fetch, write `snapshot.json`. If every live fetch fails, serve the snapshot with `stale: true`, and the page shows a "cached data" notice.

## Frontend rules
- Stat line at the top: number of active outages, split into water and power.
- Search converts Latin input to Georgian with a small letter map (digraphs first: `ch`, `sh`, `ts`, `dz`, `kh`, `zh`, `gh`). The conversion is approximate (ჭ/ჩ, კ/ქ, ტ/თ, პ/ფ, წ/ც), so match all variants.
- Result: a green "no outage found" message, or red cards showing an icon (💧 water, ⚡ power), a type badge and the full notice text.
- Map: geocode only the searched street (one Nominatim request per search, per its usage policy) and drop a red or green pin.
- Filter chips: All / Water / Power. KA/EN toggle covers UI labels only; notice text stays as the utility wrote it.

## Scope
If time runs short, cut in this order: language toggle, filter chips, map.

Out of scope (pitch them as next steps): gas outages (Tbilisi Energy blocks scraping), Telegram or push alerts, house-number matching, outage history, crowd reports of unannounced cuts.

## Verify
1. `curl -s localhost:3000/api/outages | head` returns items from both sources.
2. With the network off, the endpoint returns the snapshot with `stale: true`.
3. In a browser, search a street taken from a live notice, once in Latin letters and once in Georgian: both show the red card and a pin. An unrelated street shows the green result.
