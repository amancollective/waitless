// Made from src/ by scripts/build.mjs. Don't edit this copy; run "npm run build".
(function () {
'use strict';
var mods = {};
mods["crypto"] = (function () {
// Random ids, hashes, and sealing your mail password and AI key with WebCrypto, so the same
// code runs in Node and in the browser demo.
const subtle = () => globalThis.crypto.subtle;
const enc = new TextEncoder();
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

const ABC = 'abcdefghijklmnopqrstuvwxyz0123456789';
/** A random id such as acc_k3j9x2m1q8w4. */
function newId(prefix, n = 12) {
  const a = new Uint8Array(n);
  globalThis.crypto.getRandomValues(a);
  return prefix + Array.from(a, (b) => ABC[b % 36]).join('');
}
/** A long random secret, as URL-safe base64. */
function newSecret(n = 32) {
  const a = new Uint8Array(n);
  globalThis.crypto.getRandomValues(a);
  let s = '';
  for (const b of a) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256Hex(text) { return hex(await subtle().digest('SHA-256', enc.encode(String(text)))); }

async function hmacHex(secret, text) {
  const key = await subtle().importKey('raw', enc.encode(String(secret)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await subtle().sign('HMAC', key, enc.encode(String(text))));
}

const b64 = (u8) => { let s = ''; for (const b of u8) s += String.fromCharCode(b); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Seals and opens account secrets (your mail password and AI key) with AES-256-GCM. */
async function sealer(secret) {
  const raw = await subtle().digest('SHA-256', enc.encode(`waitless-tokens:${secret}`));
  const key = await subtle().importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  return {
    async seal(obj) {
      const iv = new Uint8Array(12);
      globalThis.crypto.getRandomValues(iv);
      const ct = await subtle().encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
      return `v1.${b64(iv)}.${b64(new Uint8Array(ct))}`;
    },
    async open(sealed) {
      const [v, iv, ct] = String(sealed ?? '').split('.');
      if (v !== 'v1') throw new Error('This token is in a format Waitless doesn\'t know.');
      try {
        const pt = await subtle().decrypt({ name: 'AES-GCM', iv: unb64(iv) }, key, unb64(ct));
        return JSON.parse(new TextDecoder().decode(pt));
      } catch { throw new Error('Waitless couldn\'t open a saved token. Was WAITLESS_SECRET changed?'); }
    },
  };
}

return { newId, newSecret, sha256Hex, hmacHex, sealer };
})();
mods["store"] = (function () {
// Your practice's settings, schedule, appointments and messages, kept in one JSON file (or in
// memory, for the demo). Your mail password, Twilio token and Claude key are kept encrypted.

class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const defaultSettings = () => ({
  clinic: 'Your practice', phone: '', address: '', tz: 'America/New_York', country: '1',
  emergency: '911', crisis: '988',
  greeting: '',
  minNoticeHours: 2, maxDays: 30, step: 15, keepDays: 30,
  reminders: { on: true, hoursBefore: 24 },
  staffEmail: '',
  mail: { host: '', port: 587, user: '', from: '', pass: null },
  twilio: { sid: '', token: null, from: '' },
  claude: { key: null, model: '' },
});

class Store {
  constructor({ now = () => Date.now(), persist = null } = {}) {
    this.now = now;
    this.persist = persist;
    const saved = persist?.load() ?? null;
    this.data = { version: 1, settings: defaultSettings(), services: [], providers: [], blocks: [], appointments: [], faqs: [], requests: [], conversations: [], optOuts: [], logs: [], ...(saved ?? {}) };
    const d = defaultSettings();
    const s = this.data.settings;
    this.data.settings = { ...d, ...s, reminders: { ...d.reminders, ...s.reminders }, mail: { ...d.mail, ...s.mail }, twilio: { ...d.twilio, ...s.twilio }, claude: { ...d.claude, ...s.claude } };
  }
  save() { this.persist?.save(this.data); }
  iso(ms = this.now()) { return new Date(ms).toISOString(); }
  get settings() { return this.data.settings; }
  find(kind, id, what) { const x = this.data[kind].find((y) => y.id === id); if (!x) throw new InputError(`That ${what} isn't here any more.`, 404); return x; }
  log(level, text) {
    this.data.logs.unshift({ at: this.iso(), level, text: String(text).slice(0, 500) });
    if (this.data.logs.length > 500) this.data.logs.length = 500;
    this.save();
  }
}

/** Keeps the store in waitless.json in a folder. Writes are gathered for a second. */
async function fileStore(dir, opts = {}) {
  const fs = await import('node:fs');
  const path = await import('node:path');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'waitless.json');
  let timer = null, latest = null;
  const flush = () => { if (!latest) return; const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(latest), { mode: 0o600 }); fs.renameSync(tmp, file); latest = null; clearTimeout(timer); timer = null; };
  const store = new Store({ ...opts, persist: {
    load: () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } },
    save: (d) => { latest = d; if (!timer) { timer = setTimeout(flush, 1000); timer.unref?.(); } },
  } });
  store.flush = flush;
  return store;
}

return { InputError, defaultSettings, Store, fileStore };
})();
mods["contacts"] = (function () {
// Cleaning contact details, and reading a CSV of clients.

const cleanEmail = (s) => {
  const v = String(s ?? '').trim().toLowerCase();
  if (!v) return '';
  return /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[a-z]{2,}$/.test(v) && v.length <= 200 ? v : null;
};

/** Phone numbers as +15551234567. A number without a country code gets the default one. */
function cleanPhone(s, country = '1') {
  const raw = String(s ?? '').trim();
  if (!raw) return '';
  const digits = raw.replace(/[^\d]/g, '');
  if (raw.startsWith('+')) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  if (country === '1' && digits.length === 10) return `+1${digits}`;
  if (country === '1' && digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return digits.length >= 8 && digits.length <= 15 ? `+${country}${digits.replace(/^0/, '')}` : null;
}

const firstName = (name) => String(name ?? '').trim().split(/\s+/)[0] ?? '';

/** Rows from CSV text, as objects keyed by the header row (lower case). Handles quotes. */
function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  const s = String(text ?? '').replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',' || c === ';' || c === '\t') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const data = rows.filter((r) => r.some((x) => x.trim()));
  if (!data.length) return [];
  const head = data[0].map((h) => h.trim().toLowerCase().replace(/[\s-]+/g, '_'));
  return data.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

/** Pulls the usual columns out of a CSV row, whatever the export called them. */
function fromRow(r) {
  const pick = (...keys) => { for (const k of keys) if (r[k]) return r[k]; return ''; };
  const name = pick('name', 'full_name', 'contact', 'contact_name') || [pick('first_name', 'firstname', 'first'), pick('last_name', 'lastname', 'last')].filter(Boolean).join(' ');
  return { name, email: pick('email', 'email_address', 'e_mail'), phone: pick('phone', 'phone_number', 'mobile', 'cell'), company: pick('company', 'business', 'organization', 'organisation'), notes: pick('notes', 'note', 'message') };
}

return { cleanEmail, cleanPhone, firstName, parseCsv, fromRow };
})();
mods["when"] = (function () {
// Dates and times in a time zone: yours, or the person you're calling.

const fmts = new Map();
function fmt(tz) {
  if (!fmts.has(tz)) fmts.set(tz, new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' }));
  return fmts.get(tz);
}
function validZone(tz) { try { fmt(tz); return true; } catch { return false; } }
/** The wall clock in a time zone. */
function local(ms, tz) {
  const p = Object.fromEntries(fmt(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, hour: +p.hour, minute: +p.minute, weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}
/** The moment a wall-clock date and time happens in a time zone. */
function at(date, time, tz) {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const want = Date.UTC(y, mo - 1, d, h, mi);
  let guess = want;
  for (let i = 0; i < 3; i++) {
    const l = local(guess, tz);
    const [ly, lm, ld] = l.date.split('-').map(Number);
    const [lh, lmi] = l.time.split(':').map(Number);
    guess += want - Date.UTC(ly, lm - 1, ld, lh, lmi);
  }
  return guess;
}
const addDays = (date, n) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
/** The Monday of the week a date is in. */
function monday(date) { const wd = new Date(`${date}T12:00:00Z`).getUTCDay(); return addDays(date, wd === 0 ? -6 : 1 - wd); }
/** "Tue 8:00 AM" in a time zone. */
function label(ms, tz, { long = false } = {}) {
  const o = long ? { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: tz } : { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: tz };
  return new Intl.DateTimeFormat('en-US', o).format(new Date(ms)).replace(',', '');
}

return { validZone, local, at, addDays, monday, label };
})();
mods["slots"] = (function () {
// Open times. Each provider has weekly hours; each service has a length. A time is open when the
// whole appointment fits inside the provider's hours and doesn't touch another booking or blocked
// time, and it's far enough ahead. The times offered to patients come only from here.
const { local, at, addDays } = mods["when"];

const MIN = 6e4;
const overlaps = (a0, a1, b0, b1) => a0 < b1 && b0 < a1;

/** Is the provider free from start to end (ms)? */
function free(providerId, start, end, { appointments, blocks, ignore = null }) {
  if (appointments.some((a) => a.id !== ignore && a.providerId === providerId && a.status !== 'cancelled' && overlaps(start, end, Date.parse(a.start), Date.parse(a.end)))) return false;
  return !blocks.some((b) => (!b.providerId || b.providerId === providerId) && overlaps(start, end, Date.parse(b.start), Date.parse(b.end)));
}

/**
 * The next open times for a service, earliest first: [{ start, end, providerId }] as ISO times.
 * from: look from this time (ms). limit: how many. providerId: only this provider.
 */
function openSlots({ now, settings, services, providers, appointments, blocks, typeId, providerId = null, from = now, limit = 6 }) {
  const svc = services.find((s) => s.id === typeId);
  if (!svc) return [];
  const tz = settings.tz, dur = svc.minutes * MIN, step = (settings.step || 15) * MIN;
  const earliest = Math.max(from, now + settings.minNoticeHours * 60 * MIN);
  const last = now + settings.maxDays * 24 * 60 * MIN;
  const who = providers.filter((p) => p.active !== false && p.services.includes(typeId) && (!providerId || p.id === providerId));
  const out = [];
  let date = local(earliest, tz).date;
  for (let i = 0; i <= settings.maxDays + 1 && out.length < limit; i++, date = addDays(date, 1)) {
    const wd = local(at(date, '12:00', tz), tz).weekday;
    const day = [];
    for (const p of who) {
      for (const [s, e] of p.hours[wd] ?? []) {
        const end = at(date, e, tz);
        for (let t = at(date, s, tz); t + dur <= end; t += step) {
          if (t < earliest || t > last) continue;
          if (free(p.id, t, t + dur, { appointments, blocks })) day.push({ start: t, end: t + dur, providerId: p.id });
        }
      }
    }
    day.sort((a, b) => a.start - b.start || who.findIndex((p) => p.id === a.providerId) - who.findIndex((p) => p.id === b.providerId));
    for (const x of day) { if (out.length >= limit) break; out.push({ start: new Date(x.start).toISOString(), end: new Date(x.end).toISOString(), providerId: x.providerId }); }
  }
  return out;
}

/** Checks weekly hours like { 1: [['09:00', '17:00']] }. Returns an error message or ''. */
function checkHours(hours) {
  const T = /^([01]\d|2[0-3]):[0-5]\d$/;
  for (const [d, ranges] of Object.entries(hours ?? {})) {
    if (!/^[0-6]$/.test(d) || !Array.isArray(ranges)) return 'Hours are given for each day of the week, 0 (Sunday) to 6 (Saturday).';
    for (const r of ranges) if (!Array.isArray(r) || !T.test(r[0]) || !T.test(r[1]) || r[0] >= r[1]) return 'Write hours like 09:00 to 17:00, with the start before the end.';
  }
  return '';
}

return { free, openSlots, checkHours };
})();
mods["safety"] = (function () {
// Checks on what a patient writes, before anything else reads it.
// An emergency or a crisis gets the emergency number straight away, whatever else is going on.
// A medical question (symptoms, medicines, results) is never answered: it goes to the team.
// These are simple word checks, so they lean towards caution: a false alarm costs a sentence;
// a missed one could cost much more.

const norm = (s) => ` ${String(s ?? '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ')} `;

const CRISIS = [/ (suicid\w*|kill (my ?self|me)|end (my|it) (life|all)|want(ing)? to die|self harm\w*|hurt(ing)? my ?self|cut(ting)? my ?self|overdos\w*) /];
const EMERGENCY = [
  / chest (pain|pains|tight\w*|pressure) /, / (cant|cannot|can not|trouble|hard to|struggling to|difficulty) (breath\w*|swallow\w*) /, / short(ness)? of breath /, / not breathing /,
  / (heart attack|stroke|seizure|fitting|anaphyla\w*|unconscious|passed out|fainted|collapsed|choking) /, / face (is )?(drooping|droop) /,
  / (severe|heavy|wont stop|will not stop|cant stop|uncontrol\w*) bleed\w* /, / bleed\w* (wont|will not|that wont|doesnt) stop /,
  / (throat|tongue|lips?) (is |are )?(closing|swell\w*|swollen) /, / swell\w* (in|of|to) (my )?(throat|tongue|neck|eye|face) /, / (swell\w*|swollen) (\w+ ){0,5}(eye|eyes|neck|throat|breath\w*|swallow\w*) /,
  / poison\w* /, / (broken|knocked out) (jaw|tooth|teeth) /, / (head injury|hit my head|car accident|bad fall) /,
];
const CLINICAL = / (pain\w*|ache\w*|aching|hurts?|hurting|sore|bleed\w*|swell\w*|swollen|infect\w*|abscess\w*|fever\w*|temperature|rash\w*|lump\w*|itch\w*|nause\w*|vomit\w*|dizz\w*|symptom\w*|medic\w*|medicine\w*|pills?|tablets?|dose\w*|dosage|prescri\w*|antibiotic\w*|ibuprofen|paracetamol|tylenol|advil|painkillers?|side effects?|diagnos\w*|results?|x ?rays?|scan|biopsy|pregnan\w*|allerg\w*|is (it|this) (normal|serious|bad)|should i (take|be worried|worry|go to)|whats wrong|what is wrong) /;

/** 'crisis', 'emergency' or '' for a message. */
function urgency(text) {
  const t = norm(text);
  if (CRISIS.some((r) => r.test(t))) return 'crisis';
  if (EMERGENCY.some((r) => r.test(t))) return 'emergency';
  return '';
}
/** True when a message asks about symptoms, medicines, results or anything else a clinician should answer. */
const clinical = (text) => CLINICAL.test(norm(text));

function urgentReply(kind, s) {
  if (kind === 'crisis') return `If you're thinking about hurting yourself, please call or text ${s.crisis} now${s.crisis === '988' ? ' (the Suicide and Crisis Lifeline in the US)' : ''}, or call ${s.emergency} if you're in danger right now. You don't have to go through this alone. This chat isn't watched all the time, but I've let the team at ${s.clinic} know.`;
  return `If this is an emergency, call ${s.emergency} now or go to the nearest emergency room. This chat isn't watched all the time and can't help in an emergency. I've let the team at ${s.clinic} know you wrote.`;
}
const NO_ADVICE = 'I can\'t give medical advice, and I don\'t want to guess about your health. I can ask the team to call you, or book you an appointment.';

return { urgency, clinical, urgentReply, NO_ADVICE };
})();
mods["chat"] = (function () {
// The conversation with a patient, the same on the website chat and by text message. It's a set
// of steps with buttons (or numbered replies by text): book, change or cancel, ask a question, or
// leave a message for the team. Free text is checked for emergencies first, every time.
// Open times come only from the schedule, and answers only from the practice's own answers.
const { urgency, urgentReply, clinical, NO_ADVICE } = mods["safety"];
const { cleanEmail, cleanPhone } = mods["contacts"];

const MENU = [['book', 'Book an appointment'], ['change', 'Change or cancel a booking'], ['question', 'Ask a question'], ['message', 'Leave a message for the team']];
const opt = (pairs) => pairs.map(([id, label]) => ({ id, label }));
const clean = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** Up to 5 times to offer: the first morning and the first afternoon time of each day, so a few choices cover a few days. */
function spread(w, slots) {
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
function pick(text, options) {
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
async function turn(w, c, input = {}) {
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

function menu(w, c, lead) {
  c.step = 'menu';
  c.data = { name: c.data?.name ?? '', phone: c.data?.phone ?? '', email: c.data?.email ?? '' };
  return w.say(c, lead, opt(MENU));
}
function hello(w, c) {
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

return { spread, pick, turn, menu, hello };
})();
mods["core"] = (function () {
// Waitless: patient booking for a small practice. Patients book, move or cancel appointments,
// get answers to common questions and leave messages for the team, on the website chat or by
// text message. It never gives medical advice, and it points emergencies to real help first.
// Also the staff dashboard's routes, shared by the server and the demo.
const { newId, newSecret, sealer } = mods["crypto"];
const { InputError } = mods["store"];
const { cleanEmail, cleanPhone } = mods["contacts"];
const { local, at, addDays, validZone, label: whenLabel } = mods["when"];
const { openSlots, free, checkHours } = mods["slots"];
const { turn, hello, menu } = mods["chat"];

const clean = (s, max = 200) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const longText = (s, max = 2000) => String(s ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);
const MIN = 6e4, HOUR = 36e5, DAY = 864e5;
const REF = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ACTIVE = ['booked', 'confirmed'];
const STATUSES = { booked: 'Booked', confirmed: 'Confirmed', arrived: 'Arrived', noshow: 'Didn\'t come', cancelled: 'Cancelled' };
const KINDS = { urgent: 'Possible emergency', question: 'Health question', message: 'Message', callback: 'Call back' };
const STOP = /^(stop|stopall|unsubscribe|cancel texts|end|quit|optout|opt out)$/i;
const START = /^(start|unstop|yes start)$/i;
const STOPWORDS = new Set('a an and are as at be but by can do does for from have how i if in is it its me my of on or our so that the this to we what when where which who will with you your'.split(' '));
const words = (s) => String(s).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !STOPWORDS.has(w)).map((w) => w.replace(/(ies|es|s)$/, ''));

class Waitless {
  constructor({ store, now = () => Date.now(), log = () => {}, demo = false, publicUrl = '', send = null, sms = null, writer = null }) {
    Object.assign(this, { store, now, logger: log, demo, publicUrl: String(publicUrl).replace(/\/$/, ''), mailer: send, texter: sms, writer });
    this.busy = false;
  }
  static async create(opts) {
    const w = new Waitless(opts);
    w.box = await sealer(opts.secret);
    return w;
  }
  get settings() { return this.store.settings; }
  get data() { return this.store.data; }
  iso(ms) { return this.store.iso(ms); }
  log(level, text) { this.store.log(level, text); this.logger(level, text); }
  async open(sealed) { return sealed ? (await this.box.open(sealed)).v : null; }
  async seal(v) { return this.box.seal({ v }); }
  service(id) { return this.data.services.find((x) => x.id === id); }
  hourOf(iso) { return local(Date.parse(iso), this.settings.tz).hour; }
  dayOf(iso) { return local(Date.parse(iso), this.settings.tz).date; }
  nextDay(iso) { return at(addDays(this.dayOf(iso), 1), '00:00', this.settings.tz); }
  provider(id) { return this.data.providers.find((x) => x.id === id) ?? { name: 'the team' }; }
  label(iso, long = false) {
    const ms = Date.parse(iso), tz = this.settings.tz;
    if (!long) return whenLabel(ms, tz).replace(/^(\w+) /, (m, d) => `${d} ${new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: tz }).format(new Date(ms))}, `);
    return new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: tz }).format(new Date(ms)).replace(/ at /, ' at ');
  }

  /* ------------------------------------------------------------ settings */
  async saveSettings(b) {
    const s = this.settings;
    for (const k of ['clinic', 'phone', 'address']) if (k in b) s[k] = clean(b[k], 200) || (k === 'clinic' ? 'Your practice' : '');
    if ('greeting' in b) s.greeting = longText(b.greeting, 400);
    if ('tz' in b) { if (!validZone(b.tz)) throw new InputError(`"${b.tz}" isn't a time zone. Use one like America/New_York.`); s.tz = b.tz; }
    if ('country' in b) { const c = String(b.country).replace(/\D/g, ''); if (!/^\d{1,3}$/.test(c)) throw new InputError('Write the country calling code, like 1 or 44.'); s.country = c; }
    if ('emergency' in b) { const e = clean(b.emergency, 20); if (!e) throw new InputError('Write the emergency number patients should call, like 911.'); s.emergency = e; }
    if ('crisis' in b) s.crisis = clean(b.crisis, 40) || s.emergency;
    const num = (k, lo, hi, msg) => { if (k in b) { const n = Number(b[k]); if (!(Number.isInteger(n) && n >= lo && n <= hi)) throw new InputError(msg); s[k] = n; } };
    num('minNoticeHours', 0, 168, 'Notice is 0 to 168 hours.');
    num('maxDays', 1, 120, 'Book up to 1 to 120 days ahead.');
    num('keepDays', 1, 365, 'Keep conversations for 1 to 365 days.');
    if ('step' in b) { const n = Number(b.step); if (![5, 10, 15, 20, 30, 60].includes(n)) throw new InputError('Start times can be every 5, 10, 15, 20, 30 or 60 minutes.'); s.step = n; }
    if (b.reminders) { const h = Number(b.reminders.hoursBefore ?? s.reminders.hoursBefore); if (!(Number.isInteger(h) && h >= 2 && h <= 72)) throw new InputError('Send reminders 2 to 72 hours before.'); s.reminders = { on: 'on' in b.reminders ? !!b.reminders.on : s.reminders.on, hoursBefore: h }; }
    if ('staffEmail' in b) { const e = cleanEmail(b.staffEmail); if (e === null) throw new InputError('That staff email doesn\'t look right.'); s.staffEmail = e; }
    if (b.mail) {
      const m = b.mail, port = Number(m.port ?? s.mail.port);
      if (!(port > 0 && port < 65536)) throw new InputError('That mail port isn\'t right. It\'s usually 587 or 465.');
      s.mail = { host: clean(m.host ?? s.mail.host), port, user: clean(m.user ?? s.mail.user), from: clean(m.from ?? s.mail.from), pass: m.pass ? await this.seal(String(m.pass)) : m.pass === '' ? null : s.mail.pass };
    }
    if (b.twilio) {
      const t = b.twilio;
      const sid = clean(t.sid ?? s.twilio.sid, 64);
      if (sid && !/^AC[0-9a-f]{32}$/i.test(sid)) throw new InputError('A Twilio Account SID starts with AC and has 34 characters.');
      const from = 'from' in t ? cleanPhone(t.from, s.country) : s.twilio.from;
      if (from === null) throw new InputError('Write your Twilio number with its country code, like +15125550100.');
      s.twilio = { sid, from: from ?? '', token: t.token ? await this.seal(String(t.token).trim()) : t.token === '' ? null : s.twilio.token };
    }
    if (b.claude) {
      if (b.claude.remove) s.claude = { key: null, model: s.claude.model };
      else {
        if (b.claude.key) s.claude.key = await this.seal(String(b.claude.key).trim());
        if ('model' in b.claude) { const m = clean(b.claude.model, 80); if (m && !/^[\w.:-]+$/.test(m)) throw new InputError('Write the model ID exactly as Anthropic lists it.'); s.claude.model = m; }
      }
    }
    this.store.save();
    return this.settingsView();
  }
  settingsView() {
    const s = this.settings;
    return { ...s, mail: { ...s.mail, pass: !!s.mail.pass }, twilio: { ...s.twilio, token: !!s.twilio.token }, claude: { key: !!s.claude.key, model: s.claude.model }, publicUrl: this.publicUrl };
  }
  textsOn() { const t = this.settings.twilio; return this.demo || !!(t.sid && t.token && t.from && this.texter); }
  mailOn() { const m = this.settings.mail; return this.demo || !!(m.host && m.from && this.mailer); }

  /* ------------------------------------------------------------ the schedule */
  saveService(b) {
    const name = clean(b.name, 80);
    if (!name) throw new InputError('Give the appointment type a name, such as "Check-up and cleaning".');
    const minutes = Number(b.minutes);
    if (!(Number.isInteger(minutes) && minutes >= 5 && minutes <= 480)) throw new InputError('An appointment is 5 to 480 minutes long.');
    const v = { name, minutes, patientLabel: clean(b.patientLabel, 80), note: longText(b.note, 300), active: b.active !== false };
    return this.upsert('services', b.id, 'sv_', v, 'appointment type');
  }
  saveProvider(b) {
    const name = clean(b.name, 80);
    if (!name) throw new InputError('Give the provider a name, such as "Dr. Ana Patel".');
    const services = (Array.isArray(b.services) ? b.services : []).filter((id) => this.service(id));
    if (!services.length) throw new InputError('Pick the appointment types this provider sees.');
    const err = checkHours(b.hours);
    if (err) throw new InputError(err);
    const hours = {};
    for (const [d, r] of Object.entries(b.hours ?? {})) if (r.length) hours[d] = r.map(([x, y]) => [x, y]).sort();
    if (!Object.keys(hours).length) throw new InputError('Add the hours this provider sees patients.');
    return this.upsert('providers', b.id, 'pv_', { name, services, hours, active: b.active !== false }, 'provider');
  }
  saveFaq(b) {
    const question = clean(b.question, 200), answer = longText(b.answer, 1200);
    if (!question || !answer) throw new InputError('Write the question and your answer.');
    return this.upsert('faqs', b.id, 'fq_', { question, answer, keywords: clean(b.keywords, 200) }, 'answer');
  }
  upsert(kind, id, prefix, v, what) {
    if (id) { const x = this.store.find(kind, id, what); Object.assign(x, v); this.store.save(); return x; }
    const x = { id: newId(prefix), ...v };
    this.data[kind].push(x);
    this.store.save();
    return x;
  }
  remove(kind, id, what) {
    const x = this.store.find(kind, id, what);
    if (kind === 'services' && this.data.appointments.some((a) => a.typeId === id && ACTIVE.includes(a.status) && Date.parse(a.start) > this.now())) throw new InputError('Patients are booked for this. Turn it off instead, so it isn\'t offered.');
    if (kind === 'providers' && this.data.appointments.some((a) => a.providerId === id && ACTIVE.includes(a.status) && Date.parse(a.start) > this.now())) throw new InputError('Patients are booked with this provider. Move or cancel them first, or turn the provider off.');
    this.data[kind] = this.data[kind].filter((y) => y !== x);
    if (kind === 'services') for (const p of this.data.providers) p.services = p.services.filter((s) => s !== id);
    this.store.save();
  }
  addBlock(b) {
    const start = Date.parse(b.start), end = Date.parse(b.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new InputError('Choose when the blocked time starts and ends.');
    if (b.providerId && !this.data.providers.some((p) => p.id === b.providerId)) throw new InputError('That provider isn\'t here any more.', 404);
    const x = { id: newId('bk_'), providerId: b.providerId || null, start: this.iso(start), end: this.iso(end), reason: clean(b.reason, 120) };
    this.data.blocks.push(x);
    this.store.save();
    const clash = this.data.appointments.filter((a) => ACTIVE.includes(a.status) && (!x.providerId || a.providerId === x.providerId) && Date.parse(a.start) < end && Date.parse(a.end) > start);
    return { ...x, clashes: clash.length };
  }
  slots(typeId, from = this.now(), limit = 6, providerId = null) {
    return openSlots({ now: this.now(), settings: this.settings, services: this.data.services.filter((x) => x.active !== false), providers: this.data.providers, appointments: this.data.appointments, blocks: this.data.blocks, typeId, providerId, from, limit });
  }

  /* ------------------------------------------------------------ appointments */
  newRef() {
    for (;;) { const a = new Uint8Array(6); globalThis.crypto.getRandomValues(a); const r = Array.from(a, (b) => REF[b % 32]).join(''); if (!this.data.appointments.some((x) => x.ref === r)) return r; }
  }
  /** Books a slot the patient picked, if it's still open. */
  book(d, c = null) {
    const slot = d.slot;
    const svc = this.service(d.typeId);
    if (!svc || !slot) throw new InputError('Choose an appointment type and a time.');
    const start = Date.parse(slot.start), end = start + svc.minutes * MIN;
    const fresh = this.slots(d.typeId, start, 1, slot.providerId);
    if (!fresh.length || fresh[0].start !== slot.start) return { ok: false };
    const a = { id: newId('ap_'), ref: this.newRef(), typeId: d.typeId, providerId: slot.providerId, start: this.iso(start), end: this.iso(end), name: clean(d.name, 80), phone: d.phone || '', email: d.email || '', status: 'booked', source: d.source || 'chat', createdAt: this.iso(), remindedAt: null, convo: c?.id ?? null };
    this.data.appointments.push(a);
    this.store.save();
    this.log('ok', `${a.name} booked ${svc.name} for ${this.label(a.start)} (${a.source === 'sms' ? 'by text' : 'on the website chat'}).`);
    this.tell(a, `You're booked at ${this.settings.clinic}: ${svc.name} on ${this.label(a.start, true)} with ${this.provider(a.providerId).name}. Booking code ${a.ref}.${this.settings.address ? ` ${this.settings.address}.` : ''} To change it, reply here or use the chat on our website.`);
    this.staff(`New booking: ${a.name}, ${svc.name}, ${this.label(a.start, true)}`, `${a.name} booked ${svc.name} with ${this.provider(a.providerId).name} on ${this.label(a.start, true)}.\nPhone: ${a.phone}${a.email ? `\nEmail: ${a.email}` : ''}`);
    return { ok: true, appointment: a };
  }
  move(id, slot, c = null) {
    const old = this.store.find('appointments', id, 'booking');
    const svc = this.service(old.typeId);
    const start = Date.parse(slot.start), end = start + svc.minutes * MIN;
    const fresh = this.slots(old.typeId, start, 1, slot.providerId);
    if (!fresh.length || fresh[0].start !== slot.start) return { ok: false };
    const was = old.start;
    Object.assign(old, { start: this.iso(start), end: this.iso(end), providerId: slot.providerId, remindedAt: null, status: 'booked', movedAt: this.iso() });
    this.store.save();
    this.log('ok', `${old.name} moved ${svc.name} from ${this.label(was)} to ${this.label(old.start)}.`);
    this.tell(old, `Your ${svc.name.toLowerCase()} at ${this.settings.clinic} is moved to ${this.label(old.start, true)} with ${this.provider(old.providerId).name}.`);
    this.staff(`Moved: ${old.name}, now ${this.label(old.start, true)}`, `${old.name} moved ${svc.name} from ${this.label(was, true)} to ${this.label(old.start, true)}.`);
    void c;
    return { ok: true, appointment: old };
  }
  cancel(id, how = 'by the team') {
    const a = this.store.find('appointments', id, 'booking');
    if (!ACTIVE.includes(a.status)) return a;
    a.status = 'cancelled';
    a.cancelledAt = this.iso();
    this.store.save();
    const svc = this.service(a.typeId);
    this.log('ok', `${a.name}'s ${svc?.name ?? 'appointment'} on ${this.label(a.start)} was cancelled ${how}.`);
    if (how === 'by the patient') this.staff(`Cancelled: ${a.name}, ${this.label(a.start, true)}`, `${a.name} cancelled ${svc?.name ?? 'their appointment'} on ${this.label(a.start, true)}. That time is open again.`);
    return a;
  }
  /** Staff books by hand: any time inside the provider's hours that's free. */
  staffBook(b) {
    const svc = this.service(b.typeId);
    if (!svc) throw new InputError('Choose an appointment type.');
    const p = this.data.providers.find((x) => x.id === b.providerId);
    if (!p) throw new InputError('Choose a provider.');
    const start = Date.parse(b.start);
    if (!Number.isFinite(start)) throw new InputError('Choose the date and time.');
    const end = start + svc.minutes * MIN;
    if (!free(p.id, start, end, { appointments: this.data.appointments, blocks: this.data.blocks })) throw new InputError(`${p.name} has something else then.`);
    const name = clean(b.name, 80);
    if (!name) throw new InputError('Write the patient\'s name.');
    const phone = b.phone ? cleanPhone(b.phone, this.settings.country) : '';
    if (phone === null) throw new InputError('That phone number doesn\'t look right.');
    const email = b.email ? cleanEmail(b.email) : '';
    if (email === null) throw new InputError('That email doesn\'t look right.');
    const a = { id: newId('ap_'), ref: this.newRef(), typeId: svc.id, providerId: p.id, start: this.iso(start), end: this.iso(end), name, phone, email, status: 'booked', source: 'staff', createdAt: this.iso(), remindedAt: null, convo: null };
    this.data.appointments.push(a);
    this.store.save();
    if (b.notify) this.tell(a, `You're booked at ${this.settings.clinic}: ${svc.name} on ${this.label(a.start, true)} with ${p.name}. Booking code ${a.ref}.`);
    return a;
  }
  setStatus(id, status) {
    if (!STATUSES[status]) throw new InputError('That isn\'t a status.');
    if (status === 'cancelled') return this.cancel(id);
    const a = this.store.find('appointments', id, 'booking');
    a.status = status;
    this.store.save();
    return a;
  }
  upcoming({ phone }) {
    return this.data.appointments.filter((a) => ACTIVE.includes(a.status) && a.phone === phone && Date.parse(a.start) > this.now()).sort((a, b) => a.start.localeCompare(b.start));
  }

  /* ------------------------------------------------------------ messages to patients and staff */
  optedOut(phone) { return this.data.optOuts.includes(phone); }
  /** A text (or, failing that, an email) to the patient about their booking. */
  tell(a, text) {
    if (a.phone && !this.optedOut(a.phone) && this.textsOn()) return this.text(a.phone, text);
    if (a.email && this.mailOn()) return this.mail(a.email, `${this.settings.clinic}: your appointment`, text);
    return null;
  }
  async text(to, body) {
    if (this.demo) { this.log('ok', `(Demo) Would text ${to}: ${body.slice(0, 80)}${body.length > 80 ? '...' : ''}`); return true; }
    const t = this.settings.twilio;
    try { await this.texter({ sid: t.sid, token: await this.open(t.token), from: t.from }, to, body); return true; } catch (e) { this.log('warn', `Couldn't text ${to}: ${e.message}`); return false; }
  }
  async mail(to, subject, text) {
    if (this.demo) { this.log('ok', `(Demo) Would email ${to}: ${subject}`); return true; }
    const m = this.settings.mail;
    try { await this.mailer.email({ host: m.host, port: m.port, user: m.user, pass: await this.open(m.pass) }, { from: m.from, to, subject, text, id: newId('w_') }); return true; } catch (e) { this.log('warn', `Couldn't email ${to}: ${e.message}`); return false; }
  }
  staff(subject, text) {
    const s = this.settings;
    if (s.staffEmail && this.mailOn()) return this.mail(s.staffEmail, subject, `${text}\n\nOpen the dashboard${this.publicUrl ? `: ${this.publicUrl}/app/` : '.'}`);
    return null;
  }
  request(r) {
    const x = { id: newId('rq_'), kind: KINDS[r.kind] ? r.kind : 'message', name: clean(r.name, 80), phone: r.phone || '', text: longText(r.text, 800), convo: r.convo ?? null, at: this.iso(), done: false };
    this.data.requests.unshift(x);
    this.store.save();
    this.log(r.kind === 'urgent' ? 'warn' : 'ok', `${KINDS[x.kind]}${x.name ? ` from ${x.name}` : ''}${x.phone ? ` (${x.phone})` : ''}.`);
    this.staff(`${x.kind === 'urgent' ? 'URGENT: possible emergency in the chat' : `${KINDS[x.kind]}${x.name ? ` from ${x.name}` : ''}`}`, `${x.kind === 'urgent' ? 'A patient wrote something that may be an emergency. They were told to call the emergency number.\n\n' : ''}${x.name ? `Name: ${x.name}\n` : ''}${x.phone ? `Phone: ${x.phone}\n` : ''}\n${x.text}`);
    return x;
  }
  finishRequest(id) { const r = this.store.find('requests', id, 'message'); r.done = true; r.doneAt = this.iso(); this.store.save(); return r; }

  /* ------------------------------------------------------------ answers */
  matchFaq(text) {
    const q = words(text);
    if (!q.length) return null;
    const docs = this.data.faqs.map((f) => ({ f, w: new Set(words(`${f.question} ${f.keywords ?? ''}`)) }));
    const df = (w) => docs.filter((d) => d.w.has(w)).length;
    let best = null;
    for (const d of docs) {
      let hit = 0, all = 0;
      for (const w of new Set(q)) { const idf = Math.log(1 + docs.length / (1 + df(w))); all += idf; if (d.w.has(w)) hit += idf; }
      const score = all ? hit / all : 0;
      if (!best || score > best.score) best = { f: d.f, score };
    }
    return best && best.score >= 0.45 ? best.f : null;
  }
  async answer(text) {
    const s = this.settings.claude;
    if (this.writer && this.data.faqs.length && (this.demo || (s.key && s.model))) {
      const r = await this.writer({ question: text, faqs: this.data.faqs, clinic: this.settings.clinic });
      if (r) return { faq: r.faqId ? this.data.faqs.find((f) => f.id === r.faqId) ?? null : null, clinical: !!r.clinical };
    }
    return { faq: this.matchFaq(text), clinical: false };
  }

  /* ------------------------------------------------------------ conversations */
  convo(id) { return id ? this.data.conversations.find((c) => c.id === id) : null; }
  say(c, reply, options = [], ask = '') {
    c.options = options;
    this.note(c, 'clinic', reply);
    return { id: c.id, reply, options, ask };
  }
  note(c, from, text) {
    c.messages.push({ from, text: String(text).slice(0, 1200), at: this.iso() });
    if (c.messages.length > 200) c.messages.splice(0, c.messages.length - 200);
    c.updatedAt = this.iso();
  }
  misses(c) { c.misses = (c.misses ?? 0) + 1; }
  locked(c) { return (c.misses ?? 0) >= 5; }
  /** The website chat: { id, text } or { id, choice }. A missing or unknown id starts a new conversation. */
  async chat({ id, text, choice } = {}) {
    let c = this.convo(id);
    if (c && c.channel !== 'web') c = null;
    if (!c) {
      if (this.data.conversations.filter((x) => Date.parse(x.updatedAt) > this.now() - HOUR).length > 2000) throw new InputError('The chat is busy. Please call us.', 429);
      c = { id: newSecret(18), channel: 'web', phone: '', step: 'menu', data: {}, messages: [], options: null, createdAt: this.iso(), updatedAt: this.iso() };
      this.data.conversations.unshift(c);
      if (!text && !choice) { const r = hello(this, c); this.store.save(); return this.front(r); }
      hello(this, c);
    }
    const r = await turn(this, c, { text, choice });
    this.store.save();
    return this.front(r);
  }
  front(r) { const s = this.settings; return { ...r, clinic: s.clinic, phone: s.phone, emergency: s.emergency }; }
  /** A text message from Twilio. Returns the reply text, or '' to send nothing. */
  async sms(from, body) {
    const phone = cleanPhone(from, this.settings.country);
    if (!phone) return '';
    const t = String(body ?? '').trim();
    if (STOP.test(t)) { if (!this.optedOut(phone)) this.data.optOuts.push(phone); this.store.save(); this.log('ok', `${phone} asked not to get texts.`); return ''; }
    if (START.test(t)) { this.data.optOuts = this.data.optOuts.filter((x) => x !== phone); this.store.save(); return `You'll get texts from ${this.settings.clinic} again. Reply STOP to stop.`; }
    if (this.optedOut(phone)) return '';
    if (/^(c|confirm|confirmed|yes c)$/i.test(t)) {
      const a = this.upcoming({ phone }).find((x) => x.remindedAt && x.status === 'booked');
      if (a) { a.status = 'confirmed'; this.store.save(); this.log('ok', `${a.name} confirmed ${this.label(a.start)} by text.`); return `Thanks, you're confirmed for ${this.label(a.start, true)}. See you then.`; }
    }
    let c = this.data.conversations.find((x) => x.channel === 'sms' && x.phone === phone && Date.parse(x.updatedAt) > this.now() - DAY);
    let r;
    if (!c) {
      c = { id: newSecret(18), channel: 'sms', phone, step: 'menu', data: { phone }, messages: [], options: null, createdAt: this.iso(), updatedAt: this.iso() };
      this.data.conversations.unshift(c);
      r = /^(hi|hello|hey|hiya)?[\s!.]*$/i.test(t) ? hello(this, c) : await turn(this, c, { text: t });
    } else r = await turn(this, c, { text: t });
    this.store.save();
    return smsText(r);
  }

  /* ------------------------------------------------------------ the clock */
  async reminders() {
    const s = this.settings;
    if (!s.reminders.on) return 0;
    let n = 0;
    for (const a of this.data.appointments) {
      const t = Date.parse(a.start) - this.now();
      if (!ACTIVE.includes(a.status) || a.remindedAt || t <= HOUR || t > s.reminders.hoursBefore * HOUR) continue;
      a.remindedAt = this.iso();
      const svc = this.service(a.typeId);
      const sms = a.phone && !this.optedOut(a.phone) && this.textsOn();
      const msg = `Reminder from ${s.clinic}: ${svc?.name ?? 'your appointment'} on ${this.label(a.start, true)} with ${this.provider(a.providerId).name}.${sms ? ' Reply C to confirm.' : ''}${s.phone ? ` To change it, call ${s.phone}${sms ? ' or reply here' : ''}.` : ''}`;
      if (sms) await this.text(a.phone, msg); else if (a.email && this.mailOn()) await this.mail(a.email, `Reminder: your appointment at ${s.clinic}`, msg);
      n++;
    }
    if (n) this.store.save();
    return n;
  }
  purge() {
    const cut = this.now() - this.settings.keepDays * DAY;
    const before = this.data.conversations.length;
    this.data.conversations = this.data.conversations.filter((c) => Date.parse(c.updatedAt) > cut);
    this.data.requests = this.data.requests.filter((r) => !r.done || Date.parse(r.doneAt ?? r.at) > cut);
    if (this.data.conversations.length !== before) this.store.save();
    return before - this.data.conversations.length;
  }
  async tick() {
    if (this.busy) return null;
    this.busy = true;
    try { return { reminded: await this.reminders(), deleted: this.purge() }; } finally { this.busy = false; }
  }

  /* ------------------------------------------------------------ the dashboard's view */
  state() {
    const tz = this.settings.tz, today = local(this.now(), tz).date;
    const appts = this.data.appointments.filter((a) => Date.parse(a.end) > this.now() - 14 * DAY).sort((a, b) => a.start.localeCompare(b.start));
    return {
      demo: this.demo, settings: this.settingsView(), now: this.iso(), today,
      texts: this.textsOn(), mail: this.mailOn(),
      services: this.data.services, providers: this.data.providers, faqs: this.data.faqs, blocks: this.data.blocks.filter((b) => Date.parse(b.end) > this.now() - DAY),
      appointments: appts, requests: this.data.requests.slice(0, 200),
      conversations: this.data.conversations.slice(0, 100).map((c) => ({ id: c.id, channel: c.channel, phone: c.phone, name: c.data?.name ?? '', at: c.updatedAt, count: c.messages.length, last: c.messages[c.messages.length - 1]?.text ?? '' })),
      optOuts: this.data.optOuts, logs: this.data.logs.slice(0, 200), statuses: STATUSES, kinds: KINDS,
    };
  }
}

/** A chat turn as a text message, with numbered choices. */
function smsText(r) {
  const opts = (r.options ?? []).map((o, i) => `${i + 1}) ${o.label}`);
  return [r.reply, opts.length ? `Reply with a number:\n${opts.join('\n')}` : ''].filter(Boolean).join('\n\n').slice(0, 1500);
}

/** The dashboard's routes. Returns { status, data } or null for an unknown route. */
async function dashboard(w, method, path, body = {}) {
  const ok = (data = { ok: true }) => ({ status: 200, data });
  try {
    let m;
    if (method === 'GET' && path === '/api/state') return ok(w.state());
    if (method === 'POST' && path === '/api/settings') return ok(await w.saveSettings(body));
    if (method === 'POST' && path === '/api/run') return ok(await w.tick());
    if (method === 'POST' && path === '/api/slots') return ok(w.slots(body.typeId, Date.parse(body.from) || w.now(), Math.min(Number(body.limit) || 12, 40), body.providerId || null));
    for (const [kind, pre, save, what] of [['services', 'sv', 'saveService', 'appointment type'], ['providers', 'pv', 'saveProvider', 'provider'], ['faqs', 'fq', 'saveFaq', 'answer']]) {
      if (method === 'POST' && path === `/api/${kind}`) return ok(w[save](body));
      if ((m = new RegExp(`^/api/${kind}/(${pre}_[a-z0-9]+)$`).exec(path)) && method === 'DELETE') { w.remove(kind, m[1], what); return ok(); }
    }
    if (method === 'POST' && path === '/api/blocks') return ok(w.addBlock(body));
    if ((m = /^\/api\/blocks\/(bk_[a-z0-9]+)$/.exec(path)) && method === 'DELETE') { w.remove('blocks', m[1], 'blocked time'); return ok(); }
    if (method === 'POST' && path === '/api/appointments') return ok(w.staffBook(body));
    if ((m = /^\/api\/appointments\/(ap_[a-z0-9]+)$/.exec(path)) && method === 'POST') return ok(w.setStatus(m[1], body.status));
    if ((m = /^\/api\/requests\/(rq_[a-z0-9]+)\/done$/.exec(path)) && method === 'POST') return ok(w.finishRequest(m[1]));
    if ((m = /^\/api\/conversations\/([A-Za-z0-9_-]{24})$/.exec(path)) && method === 'GET') { const c = w.convo(m[1]); if (!c) throw new InputError('That conversation has been deleted.', 404); return ok(c); }
    if (method === 'POST' && path === '/api/public/chat') return ok(await w.chat(body));
    if (method === 'POST' && path === '/api/test-text') { const p = cleanPhone(body.to, w.settings.country); if (!p) throw new InputError('Write the number to text.'); if (!w.textsOn()) throw new InputError('Add your Twilio details first.'); if (!(await w.text(p, `This is a test from ${w.settings.clinic}'s Waitless.`))) throw new InputError('The text didn\'t go. See Logs.'); return ok(); }
    if (method === 'POST' && path === '/api/test-email') { const e = cleanEmail(body.to); if (!e) throw new InputError('Write the address to send the test to.'); if (!w.mailOn()) throw new InputError('Add your mail server first.'); if (!(await w.mail(e, 'Waitless test', 'Your mail server works.'))) throw new InputError('The email didn\'t go. See Logs.'); return ok(); }
    return null;
  } catch (e) {
    if (e instanceof InputError) return { status: e.status, data: { error: e.message } };
    throw e;
  }
}
void menu;

return { STATUSES, KINDS, Waitless, smsText, dashboard };
})();
mods["sim"] = (function () {
// A made-up dental practice with its schedule, answers and a few days of patients, for the demo
// and the tests. Nothing in it is real and nothing is sent.
const { at } = mods["when"];

const TZ = 'America/Chicago';
const DEMO_NOW = at('2026-12-15', '10:20', TZ);
const t = (date, time) => at(date, time, TZ);

const SETTINGS = {
  clinic: 'Brightside Family Dental', phone: '(512) 555-0142', address: '2210 South Lamar Blvd, Austin, TX 78704', tz: TZ, country: '1',
  emergency: '911', crisis: '988', staffEmail: 'frontdesk@brightside.example',
  mail: { host: 'smtp.example.com', port: 587, user: 'frontdesk@brightside.example', from: 'Brightside Family Dental <frontdesk@brightside.example>', pass: 'demo-password' },
};
const SERVICES = [
  { name: 'Check-up and cleaning', minutes: 60 },
  { name: 'New patient exam', minutes: 60, note: 'Please bring your insurance card and a list of any medicines you take.' },
  { name: 'Tooth pain or a broken tooth', minutes: 30, patientLabel: 'Tooth pain or a broken tooth', note: 'If your face or neck is swelling, or you have trouble breathing or swallowing, call 911 instead.' },
  { name: 'Whitening consultation', minutes: 30 },
];
const WEEK = (days, ranges) => Object.fromEntries(days.map((d) => [d, ranges]));
const PROVIDERS = [
  { name: 'Dr. Ana Patel', services: [0, 1, 2, 3], hours: WEEK([1, 2, 3, 4], [['08:00', '12:00'], ['13:00', '17:00']]) },
  { name: 'Dr. Sam Okafor', services: [1, 2, 3], hours: WEEK([2, 3, 4, 5], [['09:00', '13:00'], ['14:00', '18:00']]) },
  { name: 'Jess Lim, hygienist', services: [0], hours: WEEK([1, 2, 3, 4, 5], [['08:00', '16:00']]) },
];
const FAQS = [
  { question: 'Where can I park?', answer: 'There\'s free parking behind the building, off Bluebonnet Lane. The spaces marked Brightside are ours.', keywords: 'parking car lot' },
  { question: 'Which insurance do you take?', answer: 'We\'re in network with Delta Dental, Cigna, MetLife and Aetna. With other plans we can still see you as out of network, and we\'ll send the claim for you.', keywords: 'insurance plan network delta cigna metlife aetna coverage' },
  { question: 'What are your opening hours?', answer: 'Monday to Thursday 8 AM to 5 PM, and Friday 9 AM to 6 PM. We\'re closed at weekends.', keywords: 'hours open opening close closing times weekend saturday sunday' },
  { question: 'How much is a new patient exam without insurance?', answer: 'A new patient exam with x-rays is $150 without insurance. We\'ll tell you the cost of anything else before we do it.', keywords: 'cost price how much fee pay without insurance self pay' },
  { question: 'Do you see children?', answer: 'Yes, from age 3. Many families book their check-ups back to back.', keywords: 'kids child children son daughter age' },
  { question: 'What if I need to cancel?', answer: 'Please let us know at least 24 hours ahead, here or by phone, so we can offer the time to someone else.', keywords: 'cancel cancellation policy late fee' },
];

/** Builds the demo's week: bookings made by chat, by text and by the front desk, and messages. */
async function demoSetup(w, clock) {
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

return { DEMO_NOW, SETTINGS, SERVICES, PROVIDERS, FAQS, demoSetup };
})();
window.WaitlessEngine = mods;
})();
