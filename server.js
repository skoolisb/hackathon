const express = require('express');
const fs = require('fs');
const path = require('path');
const mountAlerts = require('./alerts');

const PORT = process.env.PORT || 3000;
const SNAPSHOT = path.join(__dirname, 'snapshot.json');
const CACHE_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 15000;
const STALE_RETRY_MS = 60 * 1000;
// Telasi returns a long history; only recent notices count as active.
const POWER_EMERGENCY_MAX_AGE_MS = 48 * 3600 * 1000;
const POWER_PLANNED_MAX_AGE_MS = 7 * 24 * 3600 * 1000;

const app = express();
app.use(express.static(path.join(__dirname, 'public')));

const stripHtml = (html) =>
  String(html || '')
    .replace(/<\/(p|div|li|br|tr)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/[ \t ]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();

async function getJson(url, opts = {}) {
  const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

function mapGwp(list) {
  return (Array.isArray(list) ? list : []).map((x) => ({
    id: 'gwp-' + (x.code || x.id),
    source: 'water',
    // GWP type is Georgian: "გეგმიური" = planned, "არაგეგმიური" = emergency.
    type: x.type === 'გეგმიური' ? 'planned' : 'emergency',
    title: [x.district, x.status].filter(Boolean).join(' · '),
    text: x.emailText || x.smsText || x.address || '',
    published: null, // GWP date fields are always 0001-01-01; real dates live in the text.
  }));
}

function mapTelasi(json) {
  const now = Date.now();
  return (json?.content?.list || [])
    .map((x) => {
      const d = new Date(String(x.date).replace(' ', 'T') + '+04:00'); // Telasi dates are Tbilisi time
      const published = isNaN(d) ? null : d.toISOString();
      const title = stripHtml(x.title);
      return {
        id: 'telasi-' + x.id,
        source: 'power',
        // Unplanned notices say "არაგეგმური"; everything else is scheduled work.
        type: /არაგეგმ/.test(title) ? 'emergency' : 'planned',
        title,
        text: stripHtml(x.editor || x.teaser),
        published,
      };
    })
    .filter((x) => {
      const age = now - new Date(x.published).getTime();
      return age < (x.type === 'planned' ? POWER_PLANNED_MAX_AGE_MS : POWER_EMERGENCY_MAX_AGE_MS);
    });
}

async function fetchAll() {
  const results = await Promise.allSettled([
    getJson('https://www.gwp.ge/api/Disconnect').then(mapGwp),
    getJson('https://www.gwp.ge/api/Disconnect/ListPlanAsync').then(mapGwp),
    getJson('https://app.telasi.ge/api/view/telasi/getPoweroutages', {
      method: 'POST',
      headers: { lang: 'ka', 'Content-Type': 'application/json' },
      body: '{}',
    }).then(mapTelasi),
  ]);
  const names = ['gwp-emergency', 'gwp-planned', 'telasi'];
  const sources = {};
  results.forEach((r, i) => {
    sources[names[i]] = r.status === 'fulfilled' ? 'ok' : 'error';
    if (r.status === 'rejected') console.warn(names[i], 'failed:', r.reason?.message);
  });
  if (results.every((r) => r.status === 'rejected')) return null;

  // Both GWP endpoints can list the same notice; dedupe by id.
  const seen = new Set();
  const items = results
    .flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
    .filter((x) => x.text && !seen.has(x.id) && seen.add(x.id));
  return { items, sources, fetchedAt: new Date().toISOString(), stale: false };
}

let cache = null;
let cacheAt = 0;
let inflight = null;

async function getOutages() {
  if (cache && Date.now() - cacheAt < CACHE_MS) return cache;
  if (!inflight) {
    inflight = fetchAll()
      .then((data) => {
        if (data) {
          cache = data;
          cacheAt = Date.now();
          mountAlerts.notify(data.items).catch((e) => console.warn('alerts failed', e.message));
          // A partial result would drop a whole utility from the offline fallback, so only save complete ones.
          if (Object.values(data.sources).every((s) => s === 'ok')) fs.writeFile(SNAPSHOT, JSON.stringify(data, null, 1), (e) => e && console.warn('snapshot write failed', e.message));
          return data;
        }
        const snap = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8'));
        // Cache the stale answer briefly so an outage does not make every request wait on timeouts.
        cache = { ...snap, stale: true };
        cacheAt = Date.now() - CACHE_MS + STALE_RETRY_MS;
        return cache;
      })
      .finally(() => (inflight = null));
  }
  return inflight;
}

app.get('/api/outages', async (req, res) => {
  try {
    res.json(await getOutages());
  } catch (e) {
    console.error(e);
    res.status(503).json({ error: 'No live data and no snapshot available', items: [], stale: true });
  }
});

mountAlerts(app, getOutages);

// Refresh on a timer too, so alerts go out even when nobody has the page open.
setInterval(() => getOutages().catch((e) => console.warn('refresh failed', e.message)), CACHE_MS + 1000);

app.listen(PORT, () => console.log(`Gatishva Map on http://localhost:${PORT}`));
