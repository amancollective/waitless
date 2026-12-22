import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demo, talk, NOW } from './helpers.js';
import { openSlots } from '../src/slots.js';
import { urgency, clinical } from '../src/safety.js';
import { pick } from '../src/chat.js';
import { at } from '../src/when.js';

const TZ = 'America/Chicago';
const HOUR = 36e5;
const flush = () => new Promise((r) => setTimeout(r, 5));

test('open times fit inside hours, skip lunch, bookings and blocked time, and give enough notice', async () => {
  const { w, ids } = await demo();
  const [cleaning, , pain] = ids.sv;
  const [patel, okafor, jess] = ids.pv;
  const times = (typeId, providerId, n = 40) => w.slots(typeId, NOW, n, providerId).map((s) => w.label(s.start));
  // Today is Tuesday 10:20 AM; with 2 hours' notice, nothing before 12:20.
  const pt = times(pain, patel);
  assert.equal(pt[0], 'Tue Dec 15, 2:00 PM', 'Dr. Patel: lunch 12 to 1, Tom Fischer at 1:00 for an hour');
  assert.ok(!pt.some((x) => /Tue Dec 15, 12:/.test(x)), 'no lunch-time slots');
  const ok = times(pain, okafor);
  assert.equal(ok[0], 'Tue Dec 15, 12:30 PM', 'fits before lunch at 1');
  assert.ok(!ok.includes('Tue Dec 15, 2:00 PM') && !ok.includes('Tue Dec 15, 12:00 PM'));
  // Jess only does cleanings, 8 to 4, and an hour-long cleaning can't start after 3.
  assert.deepEqual(times(pain, jess), []);
  const js = times(cleaning, jess, 60);
  assert.ok(js.includes('Tue Dec 15, 3:00 PM') && !js.includes('Tue Dec 15, 3:15 PM'));
  // Blocked time for everyone on Wednesday morning.
  w.addBlock({ start: new Date(at('2026-12-16', '08:00', TZ)).toISOString(), end: new Date(at('2026-12-16', '12:00', TZ)).toISOString(), reason: 'Staff training' });
  assert.ok(!w.slots(cleaning, at('2026-12-16', '00:00', TZ), 20).some((s) => Date.parse(s.start) < at('2026-12-16', '12:00', TZ) && Date.parse(s.start) >= at('2026-12-16', '08:00', TZ)));
  // Nothing is offered on a weekend, or past the booking window.
  assert.ok(!w.slots(cleaning, NOW, 200).some((s) => ['Sat', 'Sun'].includes(w.label(s.start).slice(0, 3))));
  assert.ok(w.slots(cleaning, NOW, 2000).every((s) => Date.parse(s.start) <= NOW + 31 * 24 * HOUR));
  assert.deepEqual(openSlots({ now: NOW, settings: w.settings, services: [], providers: [], appointments: [], blocks: [], typeId: 'nope' }), []);
});

test('booking on the chat, start to finish, with a text and an email to the front desk', async () => {
  const { w, ids, texts, mails } = await demo();
  let r = await talk(w, [{ choice: 'book' }]);
  assert.match(r.reply, /What would you like to book/);
  r = await w.chat({ id: r.id, choice: ids.sv[3] });
  assert.match(r.reply, /The first open times for whitening consultation \(30 minutes\)/);
  const first = r.options[0];
  r = await w.chat({ id: r.id, choice: first.id });
  r = await w.chat({ id: r.id, text: 'Jo Ellis' });
  r = await w.chat({ id: r.id, text: 'not a number' });
  assert.match(r.reply, /doesn't look like a phone number/);
  r = await w.chat({ id: r.id, text: '(512) 555-0177' });
  r = await w.chat({ id: r.id, text: 'skip' });
  assert.match(r.reply, /^Shall I book this\?\nWhitening consultation on Tuesday, December 15 at/);
  r = await w.chat({ id: r.id, text: 'yes, book it' });
  assert.match(r.reply, /^You're booked: Whitening consultation on .* Your booking code is [A-Z2-9]{6}\./);
  const a = w.data.appointments.at(-1);
  assert.deepEqual([a.name, a.phone, a.email, a.status, a.source], ['Jo Ellis', '+15125550177', '', 'booked', 'web']);
  assert.equal(`${w.label(a.start)} with ${w.provider(a.providerId).name}`, first.label);
  await flush();
  assert.match(texts.at(-1).body, new RegExp(`Booking code ${a.ref}`));
  assert.match(mails.at(-1).subject, /^New booking: Jo Ellis, Whitening consultation/);
  // Someone else can't book the same time; they're offered others.
  let s = await talk(w, [{ choice: 'book' }, { choice: ids.sv[3] }]);
  assert.ok(!s.options.some((o) => o.label === first.label));
});

test('if the time is taken while they decide, they\'re offered new times', async () => {
  const { w, ids } = await demo();
  const r = await talk(w, [{ choice: 'book' }, { choice: ids.sv[3] }, { choice: 's0' }, 'Ana Ruiz', '5125550133', 'skip']);
  const x = w.convo(r.id).data.slot;
  w.staffBook({ typeId: ids.sv[3], providerId: x.providerId, start: x.start, name: 'Walk-in' });
  const r2 = await w.chat({ id: r.id, choice: 'yes' });
  assert.match(r2.reply, /^Sorry, that time was just taken\./);
  assert.equal(w.data.appointments.filter((a) => a.name === 'Ana Ruiz').length, 0);
});

test('an emergency or a crisis is answered first, at any step, and the team is told', async () => {
  const { w, ids, mails } = await demo();
  let r = await talk(w, [{ choice: 'book' }, { choice: ids.sv[0] }, { choice: 's0' }]);
  r = await w.chat({ id: r.id, text: 'actually I have chest pain and my left arm is numb' });
  assert.match(r.reply, /^If this is an emergency, call 911 now/);
  assert.equal(w.data.requests[0].kind, 'urgent');
  await flush();
  assert.match(mails.at(-1).subject, /^URGENT/);
  assert.equal(w.convo(r.id).step, 'name', 'the conversation can carry on');
  r = await talk(w, ['I want to kill myself']);
  assert.match(r.reply, /call or text 988 now/);
  assert.equal(urgency('my face is swelling up and it hurts to swallow'), 'emergency');
  assert.equal(urgency('I need a cleaning before my wedding'), '');
});

test('questions are answered only from the practice\'s answers, and never about health', async () => {
  const { w } = await demo();
  let r = await talk(w, [{ choice: 'question' }, 'Do you take Cigna insurance?']);
  assert.match(r.reply, /^We're in network with Delta Dental, Cigna/);
  r = await talk(w, ['where can i park my car']);
  assert.match(r.reply, /free parking behind the building/);
  r = await talk(w, ['Do you do Invisalign?']);
  assert.match(r.reply, /I don't have an answer to that/);
  // A health question gets no answer, even though "insurance" matches.
  r = await talk(w, ['Will my insurance cover antibiotics for my tooth infection?']);
  assert.match(r.reply, /^I can't give medical advice/);
  r = await w.chat({ id: r.id, choice: 'message' });
  r = await w.chat({ id: r.id, text: 'Sam Hill' });
  r = await w.chat({ id: r.id, text: '512-555-0102' });
  assert.match(r.reply, /^Thanks, Sam\./);
  assert.deepEqual([w.data.requests[0].kind, w.data.requests[0].text], ['question', 'Will my insurance cover antibiotics for my tooth infection?']);
  assert.ok(clinical('is it normal for my gums to bleed'));
  // With Claude on, Claude picks the answer, or says it's a health question.
  w.settings.claude = { key: 'sealed', model: 'test-model' };
  w.writer = async ({ question, faqs }) => (/whiten/.test(question) ? { faqId: null, clinical: true } : { faqId: faqs[2].id, clinical: false });
  assert.match((await talk(w, [{ choice: 'question' }, 'when are you around?'])).reply, /^Monday to Thursday/);
  assert.match((await talk(w, [{ choice: 'question' }, 'is whitening safe for me?'])).reply, /^I can't give medical advice/);
});

test('changing or cancelling needs the booking code and phone, and locks after five wrong tries', async () => {
  const { w } = await demo();
  const maria = w.data.appointments.find((a) => a.name === 'Maria Gonzalez');
  let r = await talk(w, [{ choice: 'change' }, maria.ref.toLowerCase(), '555 0199']);
  assert.match(r.reply, /I couldn't find/, 'needs the area code');
  r = await talk(w, [{ choice: 'change' }, maria.ref, '512-555-0199']);
  assert.match(r.reply, /^Check-up and cleaning on Tuesday, December 15 at 12:00 PM with Jess Lim, hygienist/);
  r = await w.chat({ id: r.id, choice: 'move' });
  const to = r.options[1];
  r = await w.chat({ id: r.id, choice: to.id });
  assert.match(r.reply, /^Move your booking to this time\?/);
  r = await w.chat({ id: r.id, choice: 'yes' });
  assert.equal(`${w.label(maria.start)} with ${w.provider(maria.providerId).name}`, to.label);
  r = await talk(w, [{ choice: 'change' }, maria.ref, '5125550199', { choice: 'cancel' }, { choice: 'yes' }]);
  assert.match(r.reply, /^That's cancelled/);
  assert.equal(maria.status, 'cancelled');
  // Guessing.
  const g = await w.chat({});
  for (let i = 0; i < 5; i++) await talk(w, [{ choice: 'change' }, 'ABCDEF', '5125550100'], g.id);
  r = await talk(w, [{ choice: 'change' }], g.id);
  assert.match(r.reply, /For your security, please call us/);
});

test('texts: booking, STOP, START, and C to confirm after a reminder', async () => {
  const { w, clock, texts } = await demo();
  const n = '+15125550191';
  let out = await w.sms(n, 'hello');
  assert.match(out, /Reply with a number:\n1\) Book an appointment/);
  out = await w.sms(n, 'I need to cancel my appointment');
  assert.match(out, /can't find an upcoming booking for this number/);
  await w.sms(n, '1'); await w.sms(n, '1'); await w.sms(n, '1'); await w.sms(n, 'Lee Park');
  out = await w.sms(n, '1');
  assert.match(out, /^Shall I book this\?/);
  out = await w.sms(n, '1');
  assert.match(out, /^You're booked: Check-up and cleaning/);
  const a = w.data.appointments.at(-1);
  assert.equal(a.phone, n);
  // The reminder goes once, about a day before.
  clock.t = Date.parse(a.start) - 23 * HOUR;
  assert.ok((await w.reminders()) >= 1);
  assert.match(texts.at(-1).body, /^Reminder from Brightside Family Dental: Check-up and cleaning .* Reply C to confirm\. To change it, call \(512\) 555-0142 or reply here\.$/);
  const count = texts.length;
  await w.reminders();
  assert.equal(texts.length, count);
  assert.match(await w.sms(n, 'C'), /^Thanks, you're confirmed/);
  assert.equal(a.status, 'confirmed');
  assert.equal(await w.sms(n, 'STOP'), '');
  assert.equal(await w.sms(n, 'hello'), '', 'no replies after STOP');
  w.tell(a, 'x');
  await flush();
  assert.equal(texts.length, count + 0 + 0, 'no texts after STOP');
  assert.match(await w.sms(n, 'START'), /You'll get texts/);
});

test('conversations are deleted after the days you set; appointments stay', async () => {
  const { w, clock } = await demo();
  const n = w.data.conversations.length, appts = w.data.appointments.length;
  assert.ok(n >= 4);
  clock.t = NOW + 31 * 24 * HOUR;
  assert.equal(w.purge(), n);
  assert.equal(w.data.appointments.length, appts);
});

test('the front desk can book by hand, but not on top of someone', async () => {
  const { w, ids } = await demo();
  assert.throws(() => w.staffBook({ typeId: ids.sv[0], providerId: ids.pv[0], start: new Date(at('2026-12-15', '13:30', TZ)).toISOString(), name: 'X' }), /has something else then/);
  const a = w.staffBook({ typeId: ids.sv[2], providerId: ids.pv[0], start: new Date(at('2026-12-15', '16:00', TZ)).toISOString(), name: 'Walk In', phone: '5125550100' });
  assert.equal(a.phone, '+15125550100');
  assert.throws(() => w.remove('providers', ids.pv[0], 'provider'), /Patients are booked/);
  assert.equal(pick('2', [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]), 'b');
  assert.equal(pick('book', [{ id: 'book', label: 'Book an appointment' }, { id: 'change', label: 'Change or cancel a booking' }]), 'book');
});
