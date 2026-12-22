import { Store } from '../src/store.js';
import { Waitless } from '../src/core.js';
import * as sim from '../src/sim.js';

export const NOW = sim.DEMO_NOW;
/** Waitless with the demo practice and its week. Texts and emails are recorded, not sent. */
export async function demo({ setup = true, now = NOW } = {}) {
  const clock = { t: now };
  const texts = [], mails = [];
  const w = await Waitless.create({ store: new Store({ now: () => clock.t }), now: () => clock.t, secret: 'test', demo: true, publicUrl: 'https://book.example' });
  let ids = {};
  if (setup) ids = await sim.demoSetup(w, clock);
  w.demo = false;
  w.settings.twilio = { sid: 'AC' + '0'.repeat(32), token: await w.seal('tok'), from: '+15125550100' };
  w.texter = async (cfg, to, body) => { texts.push({ to, body }); };
  w.mailer = { email: async (srv, msg) => { mails.push({ to: msg.to, subject: msg.subject, text: msg.text }); } };
  return { w, clock, texts, mails, ids, sim };
}
/** Runs a list of chat steps; strings are typed, { choice } is tapped. Returns the last answer. */
export async function talk(w, steps, id = null) {
  let r = await w.chat(id ? { id } : {});
  for (const s of steps) r = await w.chat(typeof s === 'string' ? { id: r.id, text: s } : { id: r.id, ...s });
  return r;
}
