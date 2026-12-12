// Accounts (email magic link), subscriptions and email alerts.
// Storage is Node's built-in SQLite, so express stays the only dependency.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const express = require('express');
const { buildRegex, DISTRICTS, escapeHtml } = require('./public/match.js');

// On a host, point DATA_DIR at a persistent disk (e.g. a Railway volume at /data); locally it is ./data.
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'gatishva.db'));
db.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, district TEXT,
    water INTEGER NOT NULL DEFAULT 1, power INTEGER NOT NULL DEFAULT 1,
    alerts INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE TABLE IF NOT EXISTS streets (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS login_tokens (hash TEXT PRIMARY KEY, email TEXT NOT NULL, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS sent (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, item_id TEXT NOT NULL, PRIMARY KEY (user_id, item_id));
`);

const PORT = process.env.PORT || 3000;
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const RESEND_API_KEY = process.env.RESEND_API_KEY || '';
const MAIL_FROM = process.env.MAIL_FROM || 'Gatishva Map <onboarding@resend.dev>';
const DEMO_MAIL = !RESEND_API_KEY;
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
const GOOGLE_ON = !!(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET);
const GOOGLE_REDIRECT = `${BASE_URL}/auth/google/callback`;
const LOGIN_TTL_MS = 15 * 60 * 1000;
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;
const MAX_STREETS = 20;
const DISTRICT_NAMES = new Set(DISTRICTS.map(([ka]) => ka));

// Secret for unsubscribe links: from env, or generated once and kept in data/ (gitignored).
const SECRET_FILE = path.join(DATA_DIR, 'secret');
const SECRET = process.env.APP_SECRET ||
  (fs.existsSync(SECRET_FILE) ? fs.readFileSync(SECRET_FILE, 'utf8') : (() => {
    const s = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(SECRET_FILE, s, { mode: 0o600 });
    return s;
  })());

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('base64url');
const unsubSig = (id) => crypto.createHmac('sha256', SECRET).update('unsub:' + id).digest('base64url');
const EMAIL_RE = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[a-z]{2,}$/i;

// ---- Email ----
// Demo mode (no RESEND_API_KEY): mail goes to an in-memory outbox shown at /outbox, so the demo needs no account.
const outbox = [];
async function sendMail(to, subject, html) {
  if (DEMO_MAIL) {
    outbox.unshift({ to, subject, html, at: new Date().toISOString() });
    outbox.length = Math.min(outbox.length, 50);
    console.log(`[demo mail] to ${to}: ${subject}  (open ${BASE_URL}/outbox)`);
    return;
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: MAIL_FROM, to, subject, html }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`email send failed: HTTP ${res.status} ${await res.text()}`);
}

const mailLayout = (body) => `<div style="font-family:system-ui,sans-serif;max-width:560px;margin:auto;color:#1c1d1f;line-height:1.5">
  <p style="font-weight:700;font-size:18px;margin:0 0 16px">Gatishva Map</p>${body}</div>`;

// ---- Sessions ----
function readCookie(req, name) {
  const m = (req.headers.cookie || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : null;
}

function currentUser(req) {
  const sid = readCookie(req, 'sid');
  if (!sid) return null;
  const row = db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.hash = ? AND s.expires > ?')
    .get(sha256(sid), Date.now());
  return row || null;
}

function requireUser(req, res, next) {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: 'Not signed in' });
  req.user = user;
  next();
}

// Signs the email in (creating the account on first sign-in) and sets the session cookie.
function startSession(res, email) {
  db.prepare('INSERT OR IGNORE INTO users (email) VALUES (?)').run(email);
  const user = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  const sid = newToken();
  db.prepare('INSERT INTO sessions (hash, user_id, expires) VALUES (?, ?, ?)').run(sha256(sid), user.id, Date.now() + SESSION_TTL_MS);
  const secure = BASE_URL.startsWith('https:') ? '; Secure' : '';
  res.append('Set-Cookie', `sid=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_MS / 1000}${secure}`);
}

// Mutating JSON routes only accept application/json, so a plain cross-site form post cannot reach them.
function requireJson(req, res, next) {
  if (!req.is('application/json')) return res.status(415).json({ error: 'Expected JSON' });
  next();
}

function profile(user) {
  const streets = db.prepare('SELECT name FROM streets WHERE user_id = ? ORDER BY rowid').all(user.id).map((r) => r.name);
  return { email: user.email, district: user.district, water: !!user.water, power: !!user.power, alerts: !!user.alerts, streets };
}

// ---- Matching ----
function matchesUser(item, user, streets) {
  if (item.source === 'water' && !user.water) return null;
  if (item.source === 'power' && !user.power) return null;
  const hay = item.title + ' ' + item.text;
  for (const name of [...streets, ...(user.district ? [user.district] : [])]) {
    const re = buildRegex(name);
    if (re && re.test(hay)) return name;
  }
  return null;
}

// Sends each user one digest with notices they have not been sent before.
async function notify(items, onlyUserId) {
  const users = onlyUserId
    ? db.prepare('SELECT * FROM users WHERE id = ? AND alerts = 1').all(onlyUserId)
    : db.prepare('SELECT * FROM users WHERE alerts = 1').all();
  const wasSent = db.prepare('SELECT 1 FROM sent WHERE user_id = ? AND item_id = ?');
  const markSent = db.prepare('INSERT OR IGNORE INTO sent (user_id, item_id) VALUES (?, ?)');
  for (const user of users) {
    const streets = db.prepare('SELECT name FROM streets WHERE user_id = ?').all(user.id).map((r) => r.name);
    const fresh = items
      .filter((x) => !wasSent.get(user.id, x.id))
      .map((x) => ({ x, hit: matchesUser(x, user, streets) }))
      .filter((m) => m.hit);
    if (!fresh.length) continue;
    const unsub = `${BASE_URL}/unsubscribe?u=${user.id}&s=${unsubSig(user.id)}`;
    const cards = fresh.map(({ x, hit }) => `
      <div style="border:1px solid #e4e2dc;border-radius:10px;padding:12px 14px;margin:0 0 12px">
        <p style="margin:0 0 6px;font-weight:600">${x.source === 'water' ? '💧' : '⚡'} ${escapeHtml(x.title || '')}
          <span style="color:${x.type === 'emergency' ? '#b42e24' : '#8a5a00'};font-size:12px;text-transform:uppercase">${x.type === 'emergency' ? 'ავარიული / emergency' : 'გეგმიური / planned'}</span></p>
        <p style="margin:0 0 8px;white-space:pre-line;font-size:14px">${escapeHtml(x.text.slice(0, 900))}${x.text.length > 900 ? '…' : ''}</p>
        <a href="${BASE_URL}/?q=${encodeURIComponent(hit)}" style="color:#1d6fd1">რუკაზე ნახვა / See on map: ${escapeHtml(hit)}</a>
      </div>`).join('');
    const html = mailLayout(`
      <p>${fresh.length} ახალი გათიშვა თქვენს მისამართებზე. / ${fresh.length} new outage notice${fresh.length > 1 ? 's' : ''} for your places.</p>
      ${cards}
      <p style="font-size:13px;color:#5a5e64"><a href="${BASE_URL}/account.html" style="color:#5a5e64">პარამეტრები / Settings</a> ·
      <a href="${unsub}" style="color:#5a5e64">გამოწერის გაუქმება / Unsubscribe</a></p>`);
    try {
      await sendMail(user.email, `⚠️ ${fresh.length} გათიშვა / outage${fresh.length > 1 ? 's' : ''}: ${fresh.map((m) => m.hit).filter((v, i, a) => a.indexOf(v) === i).join(', ')}`, html);
      for (const { x } of fresh) markSent.run(user.id, x.id);
    } catch (e) {
      console.warn('alert email failed for user', user.id, e.message);
    }
  }
}

// ---- Routes ----
module.exports = function mountAlerts(app, getOutages) {
  const json = express.json({ limit: '10kb' });
  const recentRequests = new Map(); // email -> last request time, to stop link spamming

  app.post('/api/auth/request', json, requireJson, async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'invalid_email' });
    const last = recentRequests.get(email) || 0;
    if (Date.now() - last < 60 * 1000) return res.status(429).json({ error: 'wait' });
    recentRequests.set(email, Date.now());
    const token = newToken();
    db.prepare('DELETE FROM login_tokens WHERE expires < ?').run(Date.now());
    db.prepare('INSERT INTO login_tokens (hash, email, expires) VALUES (?, ?, ?)').run(sha256(token), email, Date.now() + LOGIN_TTL_MS);
    const link = `${BASE_URL}/auth/verify?token=${token}`;
    try {
      await sendMail(email, 'შესვლის ბმული / Your sign-in link', mailLayout(`
        <p>დააჭირეთ ღილაკს შესასვლელად. / Click to sign in.</p>
        <p><a href="${link}" style="display:inline-block;background:#222;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:600">შესვლა / Sign in</a></p>
        <p style="font-size:13px;color:#5a5e64">ბმული მოქმედებს 15 წუთი. თუ თქვენ არ მოითხოვეთ, უგულებელყავით. / The link works for 15 minutes. If you didn't ask for it, ignore this email.</p>`));
    } catch (e) {
      console.error(e.message);
      return res.status(502).json({ error: 'send_failed' });
    }
    res.json({ ok: true, demo: DEMO_MAIL });
  });

  app.get('/auth/verify', (req, res) => {
    const token = String(req.query.token || '');
    const row = token && db.prepare('SELECT * FROM login_tokens WHERE hash = ?').get(sha256(token));
    if (!row || row.expires < Date.now()) return res.redirect('/account.html?error=expired');
    db.prepare('DELETE FROM login_tokens WHERE hash = ?').run(row.hash); // one use only
    startSession(res, row.email);
    res.redirect('/account.html');
  });

  app.get('/api/auth/config', (req, res) => res.json({ google: GOOGLE_ON, demoMail: DEMO_MAIL }));

  // Google sign-in: server-side authorization code flow, no client library.
  app.get('/auth/google', (req, res) => {
    if (!GOOGLE_ON) return res.redirect('/account.html?error=google_off');
    const state = newToken();
    res.append('Set-Cookie', `gstate=${state}; HttpOnly; SameSite=Lax; Path=/auth/google; Max-Age=600`);
    const q = new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID, redirect_uri: GOOGLE_REDIRECT, response_type: 'code',
      scope: 'openid email', state, prompt: 'select_account',
    });
    res.redirect('https://accounts.google.com/o/oauth2/v2/auth?' + q);
  });

  app.get('/auth/google/callback', async (req, res) => {
    const fail = () => res.redirect('/account.html?error=google');
    const state = readCookie(req, 'gstate');
    res.append('Set-Cookie', 'gstate=; HttpOnly; SameSite=Lax; Path=/auth/google; Max-Age=0');
    if (!GOOGLE_ON || !state || state !== req.query.state || !req.query.code) return fail();
    try {
      const r = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code: String(req.query.code), client_id: GOOGLE_CLIENT_ID, client_secret: GOOGLE_CLIENT_SECRET,
          redirect_uri: GOOGLE_REDIRECT, grant_type: 'authorization_code',
        }),
        signal: AbortSignal.timeout(15000),
      });
      const tok = await r.json();
      if (!r.ok || !tok.id_token) throw new Error('token exchange failed: ' + (tok.error || r.status));
      // The ID token came straight from Google's token endpoint over TLS, so its claims are checked, not its signature.
      const claims = JSON.parse(Buffer.from(tok.id_token.split('.')[1], 'base64url').toString());
      const okIss = claims.iss === 'https://accounts.google.com' || claims.iss === 'accounts.google.com';
      if (!okIss || claims.aud !== GOOGLE_CLIENT_ID || claims.exp * 1000 < Date.now() || !claims.email_verified) {
        throw new Error('bad id_token claims');
      }
      startSession(res, String(claims.email).toLowerCase());
      res.redirect('/account.html');
    } catch (e) {
      console.warn('google sign-in failed:', e.message);
      fail();
    }
  });

  app.post('/api/auth/logout', (req, res) => {
    const sid = readCookie(req, 'sid');
    if (sid) db.prepare('DELETE FROM sessions WHERE hash = ?').run(sha256(sid));
    res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
    res.json({ ok: true });
  });

  app.get('/api/me', requireUser, (req, res) => res.json({ ...profile(req.user), demoMail: DEMO_MAIL }));

  app.put('/api/me', json, requireJson, requireUser, async (req, res) => {
    const b = req.body || {};
    const district = b.district ? String(b.district) : null;
    if (district && !DISTRICT_NAMES.has(district)) return res.status(400).json({ error: 'invalid_district' });
    const streets = [...new Set((Array.isArray(b.streets) ? b.streets : []).map((s) => String(s).trim()).filter(Boolean))];
    if (streets.length > MAX_STREETS || streets.some((s) => s.length > 100 || !buildRegex(s))) {
      return res.status(400).json({ error: 'invalid_streets' });
    }
    const water = b.water !== false, power = b.power !== false, alerts = b.alerts !== false;
    if (!water && !power) return res.status(400).json({ error: 'no_source' });
    db.prepare('UPDATE users SET district = ?, water = ?, power = ?, alerts = ? WHERE id = ?')
      .run(district, +water, +power, +alerts, req.user.id);
    db.prepare('DELETE FROM streets WHERE user_id = ?').run(req.user.id);
    const add = db.prepare('INSERT INTO streets (user_id, name) VALUES (?, ?)');
    for (const s of streets) add.run(req.user.id, s);
    // Send current matching outages right away, so a new subscriber sees alerts work.
    try { await notify((await getOutages()).items || [], req.user.id); } catch (e) { console.warn(e.message); }
    res.json({ ok: true, ...profile(db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id)) });
  });

  app.delete('/api/me', requireUser, (req, res) => {
    db.prepare('DELETE FROM users WHERE id = ?').run(req.user.id);
    res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
    res.json({ ok: true });
  });

  app.get('/unsubscribe', (req, res) => {
    const id = Number(req.query.u);
    const sig = String(req.query.s || '');
    const good = Number.isInteger(id) && sig.length && crypto.timingSafeEqual(
      Buffer.from(sha256(sig)), Buffer.from(sha256(unsubSig(id))));
    if (good) db.prepare('UPDATE users SET alerts = 0 WHERE id = ?').run(id);
    res.redirect(`/account.html?${good ? 'unsubscribed=1' : 'error=unsub'}`);
  });

  // shortcut: demo outbox is open to anyone who can reach the server; it disappears once RESEND_API_KEY is set.
  app.get('/outbox', (req, res) => {
    if (!DEMO_MAIL) return res.status(404).end();
    res.send(`<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>Demo outbox · Gatishva Map</title>
      <body style="font-family:system-ui,sans-serif;background:#f6f5f1;margin:0;padding:24px">
      <div style="max-width:640px;margin:auto"><h1 style="font-size:20px">Demo outbox</h1>
      <p style="color:#5a5e64">No email service is set up, so emails appear here instead. Newest first. <a href="/account.html">Back to account</a></p>
      ${outbox.map((m) => `<section style="background:#fff;border:1px solid #e4e2dc;border-radius:12px;padding:16px;margin:0 0 16px">
        <p style="margin:0;color:#5a5e64;font-size:13px">To ${escapeHtml(m.to)} · ${escapeHtml(m.at)}</p>
        <p style="margin:4px 0 12px;font-weight:600">${escapeHtml(m.subject)}</p>${m.html}</section>`).join('') || '<p>Empty.</p>'}
      </div></body>`);
  });

  if (DEMO_MAIL) console.log(`Email demo mode: no RESEND_API_KEY, emails go to ${BASE_URL}/outbox`);
};

module.exports.notify = notify;
