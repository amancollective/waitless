// Text messages through Twilio: sending one, and checking that a message posted to /sms really
// came from Twilio (the X-Twilio-Signature header). Server only.
import crypto from 'node:crypto';

/** Sends one text. Throws with Twilio's own words when it says no. */
export async function sendText({ sid, token, from }, to, body, f = globalThis.fetch) {
  const res = await f(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ To: to, From: from, Body: body }).toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Twilio said: ${res.status}${data.message ? ` ${data.message}` : ''}`);
  return data.sid;
}

/** Twilio's signature: base64 HMAC-SHA1 of the full URL followed by each POST field, sorted, as name then value. */
export function signature(token, url, params) {
  const s = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  return crypto.createHmac('sha1', token).update(s, 'utf8').digest('base64');
}
export function validSignature(token, url, params, given) {
  if (!token || !given) return false;
  const want = Buffer.from(signature(token, url, params));
  const got = Buffer.from(String(given));
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
/** The reply Twilio sends back to the patient (TwiML). */
export const twiml = (text) => `<?xml version="1.0" encoding="UTF-8"?><Response>${text ? `<Message>${esc(text)}</Message>` : ''}</Response>`;
