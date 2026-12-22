// The conversation with a patient, the same on the website chat and by text message. It's a set
// of steps with buttons (or numbered replies by text): book, change or cancel, ask a question, or
// leave a message for the team. Free text is checked for emergencies first, every time.
// Open times come only from the schedule, and answers only from the practice's own answers.
import { urgency, urgentReply, clinical, NO_ADVICE } from './safety.js';
import { cleanEmail, cleanPhone } from './contacts.js';

const MENU = [['book', 'Book an appointment'], ['change', 'Change or cancel a booking'], ['question', 'Ask a question'], ['message', 'Leave a message for the team']];
const opt = (pairs) => pairs.map(([id, label]) => ({ id, label }));
const clean = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** Up to 5 times to offer: the first morning and the first afternoon time of each day, so a few choices cover a few days. */
export function spread(w, slots) {
  const out = [], seen = new Set();
  for (const x of slots) {
    const key = `${w.dayOf(x.start)} ${w.hourOf(x.start) < 12 ? 'am' : 'pm'}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(x);
    if (out.length >= 5) break;
  }
  return out;
}

/** Turns a typed reply into one of the options: its number, or words that match its label. */
export function pick(text, options) {
  const t = clean(text, 200).toLowerCase().replace(/[.!)]+$/, '');
  if (!t || !options?.length) return null;
  if (/^\d{1,2}$/.test(t)) return options[Number(t) - 1]?.id ?? null;
  const exact = options.find((o) => o.label.toLowerCase() === t || o.id === t);
  if (exact) return exact.id;
  const words = t.split(/\s+/).filter((w) => w.length > 2);
  if (!words.length || words.length > 4) return null;
  const hits = options.filter((o) => words.every((w) => o.label.toLowerCase().includes(w)));
  return hits.length === 1 ? hits[0].id : null;
}

/**
 * One turn. input: { text } or { choice }. Returns { reply, options, ask } where ask is what kind
 * of typed answer the step wants ('text', 'phone', 'email', 'code' or '').
 */
export async function turn(w, c, input = {}) {
  const s = w.settings;
  let text = clean(input.text, 1000);
  let choice = input.choice ?? null;
  if (text) {
    w.note(c, 'patient', text);
    const u = urgency(text);
    if (u) {
      w.request({ kind: 'urgent', name: c.data.name, phone: c.phone || c.data.phone, text, convo: c.id });
      return w.say(c, urgentReply(u, s), c.options ?? opt(MENU));
    }
    if (/^(menu|start( over)?|restart|back to (the )?(start|menu)|hi|hello|hey)$/i.test(text)) { c.step = 'menu'; choice = null; text = ''; return menu(w, c, 'How can I help?'); }
    if (!choice) choice = pick(text, c.options);
    if (choice) text = '';
  } else if (choice) {
    const o = (c.options ?? []).find((x) => x.id === choice);
    if (!o) return menu(w, c, 'Sorry, that choice has gone. Here\'s where we can start again.');
    w.note(c, 'patient', o.label);
  }
  if (choice === 'menu') return menu(w, c, 'How can I help?');
  const step = STEPS[c.step] ?? STEPS.menu;
  return step(w, c, { text, choice });
}

export function menu(w, c, lead) {
  c.step = 'menu';
  c.data = { name: c.data?.name ?? '', phone: c.data?.phone ?? '', email: c.data?.email ?? '' };
  return w.say(c, lead, opt(MENU));
}
export function hello(w, c) {
  const s = w.settings;
  const g = s.greeting || `Hi, this is ${s.clinic}'s booking assistant. I can book you in, change or cancel a booking, answer common questions, or pass a message to the team.`;
  return menu(w, c, `${g} If this is an emergency, call ${s.emergency}.`);
}

async function chooseType(w, c, lead) {
  c.step = 'type';
  const list = w.data.services.filter((x) => x.active !== false);
  if (!list.length) return menu(w, c, `Booking online isn't open yet. Please call us${w.settings.phone ? ` at ${w.settings.phone}` : ''}.`);
  return w.say(c, lead ?? 'What would you like to book?', opt([...list.map((x) => [x.id, x.patientLabel || x.name]), ['menu', 'Something else']]));
}
async function offerTimes(w, c, { later = false } = {}) {
  const prev = later && c.offered?.length ? c.offered : [];
  const from = prev.length ? w.nextDay(prev[prev.length - 1].start) : w.now();
  const slots = spread(w, w.slots(c.data.typeId, from, 600));
  c.step = 'slot';
  if (!slots.length) {
    return w.say(c, later ? 'There are no more open times online in the next few weeks. You can leave a message and the team will find you a time.' : `There are no open times online for that in the next ${w.settings.maxDays} days. You can leave a message and the team will find you a time.`, opt([['message', 'Leave a message'], ['menu', 'Back to the start']]));
  }
  c.offered = slots;
  const svc = w.service(c.data.typeId);
  return w.say(c, `${later ? 'The next' : 'The first'} open times for ${svc.name.toLowerCase()} (${svc.minutes} minutes):`, opt([...slots.map((x, i) => [`s${i}`, `${w.label(x.start)} with ${w.provider(x.providerId).name}`]), ['later', 'Later times'], ['menu', 'Back to the start']]));
}
function askName(w, c) { c.step = 'name'; return w.say(c, c.data.name ? `Is the booking for ${c.data.name}? If not, type the patient's full name.` : 'What\'s the patient\'s full name?', c.data.name ? opt([['same', `Yes, ${c.data.name}`]]) : [], 'text'); }
function askPhone(w, c) { c.step = 'phone'; return w.say(c, 'What\'s the best mobile number for a reminder text?', [], 'phone'); }
function askEmail(w, c) { c.step = 'email'; return w.say(c, 'And an email for the confirmation? You can skip this.', opt([['skip', 'Skip']]), 'email'); }
function confirm(w, c) {
  c.step = 'confirm';
  const x = c.data.slot, svc = w.service(c.data.typeId);
  const lines = [`${svc.name} on ${w.label(x.start, true)} with ${w.provider(x.providerId).name}`, `For ${c.data.name}, ${c.data.phone}${c.data.email ? `, ${c.data.email}` : ''}`];
  if (svc.note) lines.push(svc.note);
  return w.say(c, `${c.data.moving ? 'Move your booking to this time?' : 'Shall I book this?'}\n${lines.join('\n')}`, opt([['yes', c.data.moving ? 'Yes, move it' : 'Yes, book it'], ['other', 'Pick another time'], ['menu', 'Start again']]));
}

const STEPS = {
  async menu(w, c, { text, choice }) {
    if (choice === 'book') { c.data.moving = null; return chooseType(w, c); }
    if (choice === 'change') return startChange(w, c);
    if (choice === 'question') { c.step = 'question'; return w.say(c, 'What would you like to know? For anything about your health, I\'ll pass you to the team.', [], 'text'); }
    if (choice === 'message') return startMessage(w, c);
    if (text && !clinical(text) && /\b(cancel|reschedul\w*|move|change) (my|the|an?|our)\b/i.test(text)) return startChange(w, c);
    if (text && !clinical(text) && /\b(book|booking|appointment|schedul\w*|make an? app\w*|get in|come in)\b/i.test(text)) { c.data.moving = null; return chooseType(w, c, 'Happy to help you book. What would you like to come in for?'); }
    if (text) return STEPS.question(w, c, { text });
    return menu(w, c, 'How can I help?');
  },
  async type(w, c, { choice }) {
    if (choice && w.service(choice)) { c.data.typeId = choice; return offerTimes(w, c); }
    return chooseType(w, c, 'Please pick one of these.');
  },
  async slot(w, c, { choice }) {
    if (choice === 'later') return offerTimes(w, c, { later: true });
    if (choice === 'message') return startMessage(w, c);
    const i = /^s(\d)$/.exec(choice ?? '')?.[1];
    if (i === undefined || !c.offered?.[i]) return offerTimes(w, c);
    c.data.slot = c.offered[i];
    if (c.data.moving) return confirm(w, c);
    return askName(w, c);
  },
  async name(w, c, { text, choice }) {
    if (choice !== 'same') {
      const n = clean(text, 80);
      if (n.length < 2 || /\d{3}/.test(n)) return w.say(c, 'Please type the patient\'s full name.', [], 'text');
      c.data.name = n;
    }
    if (c.channel === 'sms' && c.phone) { c.data.phone = c.phone; return askEmail(w, c); }
    return c.data.phone ? askEmail(w, c) : askPhone(w, c);
  },
  async phone(w, c, { text }) {
    const p = cleanPhone(text, w.settings.country);
    if (!p) return w.say(c, 'That doesn\'t look like a phone number. Please type it with the area code.', [], 'phone');
    c.data.phone = p;
    return askEmail(w, c);
  },
  async email(w, c, { text, choice }) {
    if (choice !== 'skip') {
      const e = cleanEmail(text);
      if (!e) return w.say(c, 'That doesn\'t look like an email address. Type it again, or skip.', opt([['skip', 'Skip']]), 'email');
      c.data.email = e;
    }
    return confirm(w, c);
  },
  async confirm(w, c, { choice }) {
    if (choice === 'other') return offerTimes(w, c);
    if (choice !== 'yes') return confirm(w, c);
    const r = c.data.moving ? w.move(c.data.moving, c.data.slot, c) : w.book({ ...c.data, source: c.channel }, c);
    if (!r.ok) { const again = await offerTimes(w, c); again.reply = `Sorry, that time was just taken. ${again.reply}`; return again; }
    const a = r.appointment;
    c.step = 'menu';
    c.data.moving = null;
    const tail = c.channel === 'sms' ? 'We\'ll text you a reminder the day before.' : `Your booking code is ${a.ref}. Keep it to change or cancel here.`;
    return w.say(c, `You're booked: ${w.service(a.typeId).name} on ${w.label(a.start, true)} with ${w.provider(a.providerId).name}. ${tail}${w.settings.address ? ` We're at ${w.settings.address}.` : ''}`, opt([['menu', 'Something else']]));
  },
  async code(w, c, { text }) {
    const code = clean(text, 12).toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!/^[A-Z0-9]{6}$/.test(code)) return w.say(c, 'Your booking code has 6 letters and numbers. It\'s in your confirmation.', opt([['menu', 'Back to the start']]), 'code');
    c.data.code = code;
    c.step = 'codePhone';
    return w.say(c, 'And the phone number on the booking?', [], 'phone');
  },
  async codePhone(w, c, { text }) {
    const p = cleanPhone(text, w.settings.country);
    const found = p ? w.upcoming({ phone: p }).filter((a) => a.ref === c.data.code) : [];
    if (!found.length) {
      w.misses(c);
      return menu(w, c, `I couldn't find an upcoming booking with that code and number. Check your confirmation, or call us${w.settings.phone ? ` at ${w.settings.phone}` : ''}.`);
    }
    return chooseChange(w, c, found[0]);
  },
  async which(w, c, { choice }) {
    const a = w.data.appointments.find((x) => x.id === choice && (c.allowed ?? []).includes(x.id));
    return a ? chooseChange(w, c, a) : startChange(w, c);
  },
  async changeWhat(w, c, { choice }) {
    const a = w.data.appointments.find((x) => x.id === c.data.appointmentId);
    if (!a || !['booked', 'confirmed'].includes(a.status)) return menu(w, c, 'That booking has changed. Let\'s start again.');
    if (choice === 'move') { c.data.moving = a.id; c.data.typeId = a.typeId; return offerTimes(w, c); }
    if (choice === 'cancel') { c.step = 'cancelSure'; return w.say(c, `Cancel ${w.service(a.typeId).name.toLowerCase()} on ${w.label(a.start, true)}?`, opt([['yes', 'Yes, cancel it'], ['menu', 'No, keep it']])); }
    return chooseChange(w, c, a);
  },
  async cancelSure(w, c, { choice }) {
    if (choice !== 'yes') return menu(w, c, 'Your booking stays as it is. Anything else?');
    w.cancel(c.data.appointmentId, 'by the patient');
    return menu(w, c, 'That\'s cancelled. Thanks for letting us know. Anything else?');
  },
  async question(w, c, { text }) {
    if (!text) { c.step = 'question'; return w.say(c, 'What would you like to know?', [], 'text'); }
    if (clinical(text)) { c.step = 'menu'; c.data.question = text; return w.say(c, NO_ADVICE, opt([['message', 'Ask the team to call me'], ['book', 'Book an appointment'], ['menu', 'Something else']])); }
    const a = await w.answer(text);
    c.step = 'menu';
    if (a?.clinical) { c.data.question = text; return w.say(c, NO_ADVICE, opt([['message', 'Ask the team to call me'], ['book', 'Book an appointment'], ['menu', 'Something else']])); }
    if (a?.faq) return w.say(c, a.faq.answer, opt([['question', 'Ask something else'], ['book', 'Book an appointment'], ['menu', 'Back to the start']]));
    c.data.question = text;
    return w.say(c, 'I don\'t have an answer to that. I can pass your question to the team.', opt([['message', 'Pass it to the team'], ['menu', 'Back to the start']]));
  },
  async msgText(w, c, { text }) {
    const t = clean(text, 600);
    if (t.length < 2) return w.say(c, 'What would you like the team to know?', [], 'text');
    c.data.message = t;
    return askMsgName(w, c);
  },
  async msgName(w, c, { text, choice }) {
    if (choice !== 'same') { const n = clean(text, 80); if (n.length < 2) return askMsgName(w, c); c.data.name = n; }
    if (c.channel === 'sms' && c.phone) { c.data.phone = c.phone; return sendMessage(w, c); }
    c.step = 'msgPhone';
    return w.say(c, 'What number should they call?', [], 'phone');
  },
  async msgPhone(w, c, { text }) {
    const p = cleanPhone(text, w.settings.country);
    if (!p) return w.say(c, 'That doesn\'t look like a phone number. Please type it with the area code.', [], 'phone');
    c.data.phone = p;
    return sendMessage(w, c);
  },
};

function startChange(w, c) {
  if (c.channel === 'sms' && c.phone) {
    const list = w.upcoming({ phone: c.phone });
    if (!list.length) return menu(w, c, `I can't find an upcoming booking for this number. If it's under another number, call us${w.settings.phone ? ` at ${w.settings.phone}` : ''}.`);
    if (list.length === 1) return chooseChange(w, c, list[0]);
    c.step = 'which';
    c.allowed = list.map((a) => a.id);
    return w.say(c, 'Which booking?', opt([...list.map((a) => [a.id, `${w.service(a.typeId).name}, ${w.label(a.start)}`]), ['menu', 'Back to the start']]));
  }
  if (w.locked(c)) return menu(w, c, `For your security, please call us${w.settings.phone ? ` at ${w.settings.phone}` : ''} to change this booking.`);
  c.step = 'code';
  return w.say(c, 'What\'s your booking code? It has 6 letters and numbers, and it\'s in your confirmation.', opt([['menu', 'Back to the start']]), 'code');
}
function chooseChange(w, c, a) {
  c.step = 'changeWhat';
  c.data.appointmentId = a.id;
  c.data.name = a.name; c.data.phone = a.phone; c.data.email = a.email;
  return w.say(c, `${w.service(a.typeId).name} on ${w.label(a.start, true)} with ${w.provider(a.providerId).name}. What would you like to do?`, opt([['move', 'Move it'], ['cancel', 'Cancel it'], ['menu', 'Nothing, thanks']]));
}
function startMessage(w, c) {
  if (c.data.question) { c.data.message = c.data.question; return askMsgName(w, c); }
  c.step = 'msgText';
  return w.say(c, 'What would you like the team to know? Keep health details short; they\'ll talk them through with you when they call.', [], 'text');
}
function askMsgName(w, c) { c.step = 'msgName'; return w.say(c, c.data.name ? `Is this from ${c.data.name}? If not, type your name.` : 'What\'s your name?', c.data.name ? opt([['same', `Yes, ${c.data.name}`]]) : [], 'text'); }
function sendMessage(w, c) {
  w.request({ kind: c.data.question ? 'question' : 'message', name: c.data.name, phone: c.data.phone, text: c.data.message, convo: c.id });
  c.data.question = null;
  return menu(w, c, `Thanks, ${c.data.name.split(' ')[0]}. The team will get back to you${w.settings.phone ? '' : ''} during opening hours. Anything else?`);
}
