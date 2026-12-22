import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer, staticFile } from '../server.mjs';
import { signature, validSignature, twiml } from '../src/twilio.js';
import { NOW } from './helpers.js';
import * as sim from '../src/sim.js';

async function start(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'waitless-'));
  const texts = [];
  const server = await createServer({ env: { WAITLESS_PASSWORD: 'correct horse', WAITLESS_PUBLIC_URL: 'https://book.example', WAITLESS_EMBED_ORIGINS: 'https://www.brightside.example', ...env }, dataDir: dir, log: () => {}, now: () => NOW, sender: { email: async () => {} }, texter: async (cfg, to, body) => { texts.push({ cfg, to, body }); } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (method, p, body, headers = {}) => {
    const res = await fetch(base + p, { method, redirect: 'manual', headers: { 'X-Waitless': '1', ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const text = await res.text();
    let data = null; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  };
  const setup = async () => {
    await call('POST', '/api/login', { password: 'correct horse' });
    await call('POST', '/api/settings', { ...sim.SETTINGS, twilio: { sid: 'AC' + 'a'.repeat(32), token: 'twilio-auth-token', from: '+15125550100' } });
    const sv = (await call('POST', '/api/services', sim.SERVICES[0])).data;
    await call('POST', '/api/providers', { ...sim.PROVIDERS[2], services: [sv.id] });
    await call('POST', '/api/faqs', sim.FAQS[0]);
    return sv;
  };
  return { server, base, call, texts, setup, stop: () => new Promise((r) => server.close(r)) };
}

test('the patient chat works without signing in, and the dashboard doesn\'t', async () => {
  const { base, call, setup, stop } = await start();
  try {
    const anon = (p, b) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
    assert.equal((await call('GET', '/api/state')).status, 401);
    const sv = await setup();
    let r = await anon('/api/public/chat', {});
    assert.match(r.reply, /^Hi, this is Brightside Family Dental's booking assistant/);
    r = await anon('/api/public/chat', { id: r.id, choice: 'book' });
    r = await anon('/api/public/chat', { id: r.id, choice: sv.id });
    assert.match(r.options[0].label, /with Jess Lim, hygienist$/);
    // Someone else's conversation id gets a new conversation, not theirs.
    const other = await anon('/api/public/chat', { id: 'x'.repeat(24), text: 'hello' });
    assert.notEqual(other.id, r.id);
    // The staff routes stay shut.
    const st = await fetch(base + '/api/state');
    assert.equal(st.status, 401);
    const chat = await fetch(base + '/chat/');
    assert.match(chat.headers.get('content-security-policy'), /frame-ancestors 'self' https:\/\/www\.brightside\.example/);
    const app = await fetch(base + '/app/');
    assert.match(app.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    const state = (await call('GET', '/api/state')).data;
    assert.equal(state.settings.twilio.token, true);
    assert.ok(!JSON.stringify(state).includes('twilio-auth-token'));
  } finally { await stop(); }
});

test('texts from Twilio are checked with its signature, and get a TwiML reply', async () => {
  const { base, setup, stop } = await start();
  try {
    await setup();
    const params = { From: '+15125550191', To: '+15125550100', Body: 'Where can I park?', MessageSid: 'SM1' };
    const post = (sig) => fetch(base + '/sms', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(sig ? { 'X-Twilio-Signature': sig } : {}) }, body: new URLSearchParams(params).toString() });
    assert.equal((await post()).status, 403);
    assert.equal((await post(signature('wrong-token', 'https://book.example/sms', params))).status, 403);
    const res = await post(signature('twilio-auth-token', 'https://book.example/sms', params));
    assert.equal(res.status, 200);
    const xml = await res.text();
    assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?><Response><Message>There&apos;s free parking behind the building/);
    assert.match(xml, /&apos;/);
  } finally { await stop(); }
});

test('signatures, TwiML, and static files', () => {
  const p = { b: '2', a: '1' };
  const sig = signature('tok', 'https://x.example/sms', p);
  assert.ok(validSignature('tok', 'https://x.example/sms', p, sig));
  assert.ok(!validSignature('tok', 'https://x.example/sms', { ...p, a: '9' }, sig));
  assert.ok(!validSignature('', 'https://x.example/sms', p, sig));
  assert.equal(twiml(''), '<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
  assert.equal(staticFile('/../server.mjs'), null);
  assert.ok(staticFile('/chat/'));
});
