// Waitless: patient booking for a small practice. Patients book, move or cancel appointments,
// get answers to common questions and leave messages for the team, on the website chat or by
// text message. It never gives medical advice, and it points emergencies to real help first.
// Also the staff dashboard's routes, shared by the server and the demo.
import { newId, newSecret, sealer } from './crypto.js';
import { InputError } from './store.js';
import { cleanEmail, cleanPhone } from './contacts.js';
import { local, at, addDays, validZone, label as whenLabel } from './when.js';
import { openSlots, free, checkHours } from './slots.js';
import { turn, hello, menu } from './chat.js';

const clean = (s, max = 200) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const longText = (s, max = 2000) => String(s ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);
const MIN = 6e4, HOUR = 36e5, DAY = 864e5;
const REF = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ACTIVE = ['booked', 'confirmed'];
export const STATUSES = { booked: 'Booked', confirmed: 'Confirmed', arrived: 'Arrived', noshow: 'Didn\'t come', cancelled: 'Cancelled' };
export const KINDS = { urgent: 'Possible emergency', question: 'Health question', message: 'Message', callback: 'Call back' };
const STOP = /^(stop|stopall|unsubscribe|cancel texts|end|quit|optout|opt out)$/i;
const START = /^(start|unstop|yes start)$/i;
const STOPWORDS = new Set('a an and are as at be but by can do does for from have how i if in is it its me my of on or our so that the this to we what when where which who will with you your'.split(' '));
const words = (s) => String(s).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !STOPWORDS.has(w)).map((w) => w.replace(/(ies|es|s)$/, ''));

export class Waitless {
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
export function smsText(r) {
  const opts = (r.options ?? []).map((o, i) => `${i + 1}) ${o.label}`);
  return [r.reply, opts.length ? `Reply with a number:\n${opts.join('\n')}` : ''].filter(Boolean).join('\n\n').slice(0, 1500);
}

/** The dashboard's routes. Returns { status, data } or null for an unknown route. */
export async function dashboard(w, method, path, body = {}) {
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
