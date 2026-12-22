// A made-up dental practice with its schedule, answers and a few days of patients, for the demo
// and the tests. Nothing in it is real and nothing is sent.
import { at } from './when.js';

const TZ = 'America/Chicago';
export const DEMO_NOW = at('2026-12-15', '10:20', TZ);
const t = (date, time) => at(date, time, TZ);

export const SETTINGS = {
  clinic: 'Brightside Family Dental', phone: '(512) 555-0142', address: '2210 South Lamar Blvd, Austin, TX 78704', tz: TZ, country: '1',
  emergency: '911', crisis: '988', staffEmail: 'frontdesk@brightside.example',
  mail: { host: 'smtp.example.com', port: 587, user: 'frontdesk@brightside.example', from: 'Brightside Family Dental <frontdesk@brightside.example>', pass: 'demo-password' },
};
export const SERVICES = [
  { name: 'Check-up and cleaning', minutes: 60 },
  { name: 'New patient exam', minutes: 60, note: 'Please bring your insurance card and a list of any medicines you take.' },
  { name: 'Tooth pain or a broken tooth', minutes: 30, patientLabel: 'Tooth pain or a broken tooth', note: 'If your face or neck is swelling, or you have trouble breathing or swallowing, call 911 instead.' },
  { name: 'Whitening consultation', minutes: 30 },
];
const WEEK = (days, ranges) => Object.fromEntries(days.map((d) => [d, ranges]));
export const PROVIDERS = [
  { name: 'Dr. Ana Patel', services: [0, 1, 2, 3], hours: WEEK([1, 2, 3, 4], [['08:00', '12:00'], ['13:00', '17:00']]) },
  { name: 'Dr. Sam Okafor', services: [1, 2, 3], hours: WEEK([2, 3, 4, 5], [['09:00', '13:00'], ['14:00', '18:00']]) },
  { name: 'Jess Lim, hygienist', services: [0], hours: WEEK([1, 2, 3, 4, 5], [['08:00', '16:00']]) },
];
export const FAQS = [
  { question: 'Where can I park?', answer: 'There\'s free parking behind the building, off Bluebonnet Lane. The spaces marked Brightside are ours.', keywords: 'parking car lot' },
  { question: 'Which insurance do you take?', answer: 'We\'re in network with Delta Dental, Cigna, MetLife and Aetna. With other plans we can still see you as out of network, and we\'ll send the claim for you.', keywords: 'insurance plan network delta cigna metlife aetna coverage' },
  { question: 'What are your opening hours?', answer: 'Monday to Thursday 8 AM to 5 PM, and Friday 9 AM to 6 PM. We\'re closed at weekends.', keywords: 'hours open opening close closing times weekend saturday sunday' },
  { question: 'How much is a new patient exam without insurance?', answer: 'A new patient exam with x-rays is $150 without insurance. We\'ll tell you the cost of anything else before we do it.', keywords: 'cost price how much fee pay without insurance self pay' },
  { question: 'Do you see children?', answer: 'Yes, from age 3. Many families book their check-ups back to back.', keywords: 'kids child children son daughter age' },
  { question: 'What if I need to cancel?', answer: 'Please let us know at least 24 hours ahead, here or by phone, so we can offer the time to someone else.', keywords: 'cancel cancellation policy late fee' },
];

/** Builds the demo's week: bookings made by chat, by text and by the front desk, and messages. */
export async function demoSetup(w, clock) {
  const go = (ms) => { clock.t = ms; };
  go(t('2026-12-10', '09:00'));
  await w.saveSettings(SETTINGS);
  const sv = SERVICES.map((s) => w.saveService(s).id);
  const pv = PROVIDERS.map((p) => w.saveProvider({ ...p, services: p.services.map((i) => sv[i]) }).id);
  FAQS.forEach((f) => w.saveFaq(f));
  const staff = (date, time, i, p, name, phone, status = 'booked') => { const a = w.staffBook({ typeId: sv[i], providerId: pv[p], start: new Date(t(date, time)).toISOString(), name, phone }); a.status = status; return a; };
  staff('2026-12-15', '08:00', 0, 2, 'Rosa Delgado', '+15125550117', 'arrived');
  staff('2026-12-15', '09:00', 0, 2, 'Ben Carter', '+15125550123', 'arrived');
  staff('2026-12-15', '10:30', 1, 1, 'Priya Nair', '+15125550161', 'confirmed');
  staff('2026-12-15', '13:00', 0, 0, 'Tom Fischer', '+15125550188');
  staff('2026-12-15', '14:00', 3, 1, 'Grace Kim', '+15125550109');
  staff('2026-12-16', '08:00', 0, 2, 'Luis Romero', '+15125550174');
  staff('2026-12-16', '09:00', 1, 0, 'Hannah Moore', '+15125550152');
  staff('2026-12-17', '13:00', 0, 0, 'Owen Price', '+15125550137');

  // Maria books a cleaning on the website chat on Saturday night.
  go(t('2026-12-12', '21:40'));
  let r = await w.chat({});
  r = await w.chat({ id: r.id, choice: 'book' });
  r = await w.chat({ id: r.id, choice: sv[0] });
  const find = (res, label) => res.options.findIndex((o) => o.label.startsWith(label.split(',')[0]) && o.label.includes(label.split(' ').pop()));
  for (let i = 0; i < 12 && find(r, 'Tue Dec 15, PM') < 0; i++) r = await w.chat({ id: r.id, choice: 'later' });
  r = await w.chat({ id: r.id, choice: r.options[find(r, 'Tue Dec 15, PM')].id });
  r = await w.chat({ id: r.id, text: 'Maria Gonzalez' });
  r = await w.chat({ id: r.id, text: '512 555 0199' });
  r = await w.chat({ id: r.id, text: 'maria.g@example.com' });
  r = await w.chat({ id: r.id, choice: 'yes' });
  // A question about parking, and one about her health, which goes to the team.
  r = await w.chat({ id: r.id, choice: 'menu' });
  r = await w.chat({ id: r.id, text: 'where do I park?' });

  go(t('2026-12-13', '08:15'));
  let q = await w.chat({});
  q = await w.chat({ id: q.id, text: 'Is it normal for my gums to bleed when I floss?' });
  q = await w.chat({ id: q.id, choice: 'message' });
  q = await w.chat({ id: q.id, text: 'Daniel Reyes' });
  q = await w.chat({ id: q.id, text: '(512) 555-0145' });

  // Kofi books by text on Sunday afternoon.
  go(t('2026-12-13', '16:02'));
  await w.sms('+15125550166', 'Hi, can I book an appointment? I chipped a tooth');
  await w.sms('+15125550166', '3');
  const kofi = () => w.data.conversations.find((c) => c.phone === '+15125550166');
  for (let i = 0; i < 12 && kofi().options.findIndex((o) => o.label.startsWith('Tue Dec 15') && o.label.includes('PM')) < 0; i++) await w.sms('+15125550166', String(kofi().options.findIndex((o) => o.id === 'later') + 1));
  let last = await w.sms('+15125550166', String(kofi().options.findIndex((o) => o.label.startsWith('Tue Dec 15') && o.label.includes('PM')) + 1));
  await w.sms('+15125550166', 'Kofi Mensah');
  await w.sms('+15125550166', '1');
  last = await w.sms('+15125550166', '1');

  go(t('2026-12-14', '17:45'));
  const m = await w.chat({});
  await w.chat({ id: m.id, choice: 'message' });
  await w.chat({ id: m.id, text: 'Could you send my x-rays to my new orthodontist, Dr. Lee at Hill Country Orthodontics?' });
  await w.chat({ id: m.id, text: 'Ellie Turner' });
  await w.chat({ id: m.id, text: '5125550110' });

  go(t('2026-12-14', '11:00'));
  await w.tick();
  go(DEMO_NOW);
  return { sv, pv, last };
}
