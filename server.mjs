// Runs Waitless.
//   /app/                        the staff dashboard: today's patients, messages, the schedule, settings
//   /chat/                       the patient chat, to link to or put on your website
//   /api/public/chat             what the patient chat talks to (no sign-in; rate limited)
//   /sms                         where Twilio sends text messages to your number
// Settings:
//   PORT, HOST                   where to listen (default 127.0.0.1:8080; set HOST=0.0.0.0 on a server)
//   WAITLESS_PASSWORD            the dashboard password (needed when not on your own computer)
//   WAITLESS_SECRET              encrypts your passwords and keys, and signs sign-ins
//   WAITLESS_PUBLIC_URL          the https address of this server (needed for texts from Twilio)
//   WAITLESS_EMBED_ORIGINS       websites allowed to show the chat in a frame, such as https://www.yourpractice.com
//   WAITLESS_DATA_DIR            where everything is kept (default ./data)
//   WAITLESS_TRUST_PROXY         set to 1 behind a proxy such as Render's
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { fileStore, InputError } from './src/store.js';
import { Waitless, dashboard } from './src/core.js';
import { claudeMatcher } from './src/claude.js';
import { sendText, validSignature, twiml } from './src/twilio.js';
import * as send from './src/send.js';
import { sameText, loadSecret, sessions, readCookie, sessionCookie, limiter, COOKIE } from './src/auth.js';
const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(here, 'site');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const LOOPBACK = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

export function staticFile(urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return null; }
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || !['app', 'chat', 'shared', 'fonts', 'logo.svg', 'favicon.svg', 'index.html', 'docs.css', 'example.png'].includes(parts[0])) return null;
  if (parts.some((p) => p === '..' || p.startsWith('.'))) return null;
  const file = path.join(SITE, ...parts);
  return file.startsWith(SITE + path.sep) ? file : null;
}

export async function createServer({ env = process.env, dataDir, log = console.log, now = () => Date.now(), fetch: f = globalThis.fetch, sender, texter, writer } = {}) {
  const dir = dataDir ?? env.WAITLESS_DATA_DIR ?? path.join(here, 'data');
  const store = await fileStore(dir, { now });
  const password = env.WAITLESS_PASSWORD || '';
  const trustProxy = env.WAITLESS_TRUST_PROXY === '1';
  const secret = loadSecret(env, dir);
  const auth = sessions(secret, { now });
  const version = crypto.createHash('sha256').update(password).digest('hex').slice(0, 12);
  const loginLimit = limiter({ max: 10, windowMs: 15 * 60e3, now });
  const chatLimit = limiter({ max: 120, windowMs: 10 * 60e3, now });
  const publicUrl = String(env.WAITLESS_PUBLIC_URL || '').replace(/\/$/, '');
  if (publicUrl && !/^https:\/\/[^\s/]+/.test(publicUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(publicUrl)) throw new Error('WAITLESS_PUBLIC_URL has to be an https:// address.');
  const embeds = String(env.WAITLESS_EMBED_ORIGINS || '').split(/[\s,]+/).filter(Boolean);
  for (const o of embeds) if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(o)) throw new Error(`WAITLESS_EMBED_ORIGINS: "${o}" isn't a website address like https://www.yourpractice.com.`);
  const CHAT_CSP = CSP.replace("frame-ancestors 'none'", `frame-ancestors 'self'${embeds.length ? ` ${embeds.join(' ')}` : ''}`);
  let cached = null;
  const match = writer ?? (async (x) => {
    const c = w.settings.claude;
    if (!c.key || !c.model) return null;
    if (!cached || cached.sealed !== c.key || cached.model !== c.model) cached = { sealed: c.key, model: c.model, fn: claudeMatcher({ apiKey: await w.open(c.key), model: c.model, log: (level, text) => w.log(level, text) }) };
    return cached.fn(x);
  });
  const w = await Waitless.create({ store, secret: secret.toString('base64'), now, publicUrl, send: sender ?? { email: send.email }, sms: texter ?? ((cfg, to, body) => sendText(cfg, to, body, f)), writer: match, log: (level, text) => { if (level !== 'ok') log(text); } });
  const sample = store.data.settings.mail.pass ?? store.data.settings.twilio.token ?? store.data.settings.claude.key;
  if (sample) { try { await w.open(sample); } catch { throw new Error('Waitless can\'t read its saved passwords with this WAITLESS_SECRET. Use the secret they were saved with, or enter your passwords and keys again.'); } }
  const json = (res, status, data, extra = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(JSON.stringify(data));
  };
  const remoteOf = (req) => (trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress : req.socket.remoteAddress);
  const signedIn = (req) => {
    const ses = auth.read(readCookie(req.headers.cookie, COOKIE));
    if (ses?.who === 'owner' && password && ses.version === version) return true;
    return !password && LOOPBACK(remoteOf(req)) && !(req.headers['x-forwarded-for'] && !trustProxy);
  };
  async function readRaw(req, max) {
    const chunks = [];
    let total = 0;
    for await (const c of req) { total += c.length; if (total > max) throw new InputError('That\'s too big.', 413); chunks.push(c); }
    return Buffer.concat(chunks);
  }
  const readJson = async (req, max = 3e6) => { const t = (await readRaw(req, max)).toString('utf8'); try { return JSON.parse(t || '{}'); } catch { throw new InputError("The request isn't valid JSON."); } };

  /** The patient chat. */
  async function publicChat(req, res) {
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); return res.end(); }
    if (!chatLimit.take(remoteOf(req))) return json(res, 429, { error: 'Too many messages. Please wait a few minutes, or call us.' });
    const b = await readJson(req, 4000);
    return json(res, 200, await w.chat({ id: typeof b.id === 'string' ? b.id.slice(0, 40) : undefined, text: typeof b.text === 'string' ? b.text : undefined, choice: typeof b.choice === 'string' ? b.choice.slice(0, 40) : undefined }));
  }
  /** Texts from Twilio, checked against your Twilio auth token. */
  async function sms(req, res) {
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); return res.end(); }
    const params = Object.fromEntries(new URLSearchParams((await readRaw(req, 20000)).toString('utf8')));
    const t = w.settings.twilio;
    const token = t.token ? await w.open(t.token) : '';
    if (!publicUrl || !validSignature(token, `${publicUrl}/sms`, params, req.headers['x-twilio-signature'])) { res.writeHead(403, { 'Content-Type': 'text/plain' }); return res.end('Forbidden'); }
    const reply = await w.sms(params.From, params.Body);
    res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(twiml(reply));
  }

  async function dash(req, res, url) {
    const method = req.method;
    const route = url.pathname.replace(/\/+$/, '');
    if (route === '/api/login' && method === 'POST') {
      if (req.headers['x-waitless'] !== '1') return json(res, 403, { error: 'Sign in from the dashboard.' });
      if (!loginLimit.take(remoteOf(req))) return json(res, 429, { error: 'Too many tries. Wait 15 minutes and try again.' });
      const b = await readJson(req, 10000);
      if (!password || !sameText(String(b.password ?? ''), password)) return json(res, 401, { error: password ? 'That password isn\'t right.' : 'Set WAITLESS_PASSWORD to sign in from another device.' });
      return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(auth.make('owner', version), { secure: trustProxy || req.socket.encrypted, days: 14 }) });
    }
    if (route === '/api/logout' && method === 'POST') return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', {}) });
    if (!signedIn(req)) return json(res, 401, { error: 'Please sign in.' });
    if (method !== 'GET' && req.headers['x-waitless'] !== '1') return json(res, 403, { error: 'Changes must come from the dashboard.' });
    const body = method === 'GET' ? {} : await readJson(req, 1e6);
    const r = await dashboard(w, method, route, body);
    if (r) return json(res, r.status, r.data);
    return json(res, 404, { error: 'Not found.' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/health') return json(res, 200, { ok: true });
      if (url.pathname === '/api/public/chat') return await publicChat(req, res);
      if (url.pathname === '/sms') return await sms(req, res);
      if (url.pathname.startsWith('/api/')) return await dash(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }
      if (url.pathname === '/' || url.pathname === '/app') { res.writeHead(302, { Location: '/app/' }); return res.end(); }
      if (url.pathname === '/chat') { res.writeHead(302, { Location: '/chat/' }); return res.end(); }
      const file = staticFile(url.pathname);
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found.'); }
      const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
      if (file.endsWith('.html')) headers['Content-Security-Policy'] = url.pathname.startsWith('/chat/') ? CHAT_CSP : CSP;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      const status = e instanceof InputError ? e.status : 500;
      if (status === 500) log(e);
      if (res.headersSent) return res.end();
      json(res, status, { error: status === 500 ? 'Something went wrong.' : e.message });
    }
  });
  server.on('close', () => store.flush());
  Object.assign(server, { store, w, password, publicUrl });
  // Every 5 minutes: reminders that are due, and deleting old conversations.
  const timer = setInterval(() => w.tick().catch((e) => log(e)), 5 * 60e3);
  timer.unref();
  server.on('close', () => clearInterval(timer));
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8080;
  let server;
  try { server = await createServer(); } catch (e) { console.error(e.message); process.exit(1); }
  server.listen(port, process.env.HOST || '127.0.0.1', () => {
    console.log(`Waitless is running at http://localhost:${port}/app/ (patient chat: /chat/)`);
    if (!server.password) console.log('  No WAITLESS_PASSWORD set, so the dashboard only works from this computer.');
    if (!server.publicUrl) console.log('  No WAITLESS_PUBLIC_URL set, so texts from Twilio will be turned away.');
  });
  const stop = () => { server.store.flush(); process.exit(0); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
