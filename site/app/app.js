/* Waitless's staff dashboard: today's patients, messages, the schedule, the patient chat and
   settings. On GitHub Pages (or with #demo) it runs a demo: the same code, with a made-up dental
   practice kept in this tab. Nothing in it is real and no texts or emails are sent. */
(function () {
  'use strict';
  var E = window.WaitlessEngine;
  if (location.hash.indexOf('#demo') === 0) { try { sessionStorage.setItem('waitless-demo', '1'); } catch (e) { /* private mode */ } history.replaceState(null, '', location.pathname + '#/'); }
  var DEMO = location.hostname.endsWith('github.io') || location.protocol === 'file:' || (function () { try { return sessionStorage.getItem('waitless-demo') === '1'; } catch (e) { return false; } })();
  var S = null, D = null, CLOCK = null;
  var ui = { busy: false, day: null, slots: [], slotPick: null, convo: null, editSvc: null, editPv: null, editFaq: null };
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'text') n.textContent = v; else if (k === 'class') n.className = v; else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v);
      else if (k === 'value') n.value = v; else if (k === 'checked' || k === 'disabled' || k === 'selected') n[k] = Boolean(v); else n.setAttribute(k, v === true ? '' : v);
    });
    (kids || []).forEach(function (c) { if (c !== null && c !== undefined && c !== false) n.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c); });
    return n;
  }
  function toast(t) { var x = $('toast'); x.textContent = t; x.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(function () { x.hidden = true; }, 6500); }
  function head(title, acts, sub) { return el('div', { class: 'head' }, [el('div', {}, [el('h1', { text: title }), sub ? el('p', { class: 'meta', text: sub }) : null]), el('div', { class: 'acts' }, acts || [])]); }
  function field(label, input, hint) { return el('label', {}, [label, hint ? el('span', { class: 'hint', text: hint }) : null, input]); }
  function btn(text, onclick, cls, extra) { return el('button', Object.assign({ class: 'btn ' + (cls || ''), type: 'button', text: text, onclick: onclick }, extra || {})); }
  function now() { return DEMO ? CLOCK.t : Date.now(); }
  var tz = function () { return S.settings.tz; };
  function fmt(iso, o) { return new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: tz() }, o)).format(new Date(iso)); }
  function time(iso) { return fmt(iso, { hour: 'numeric', minute: '2-digit' }); }
  function dayKey(iso) { return fmt(iso, { year: 'numeric', month: '2-digit', day: '2-digit' }); }
  function dayName(iso) { return fmt(iso, { weekday: 'long', month: 'long', day: 'numeric' }); }
  function when(iso) { return fmt(iso, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); }
  function ago(iso) { var s = Math.round((now() - Date.parse(iso)) / 1000); if (s < 3600) return Math.max(1, Math.round(s / 60)) + ' min ago'; if (s < 86400) return Math.round(s / 3600) + ' h ago'; var d = Math.round(s / 86400); return d === 1 ? 'yesterday' : d + ' days ago'; }
  function svc(id) { return S.services.find(function (x) { return x.id === id; }) || { name: 'A removed service', minutes: 0 }; }
  function prov(id) { return S.providers.find(function (x) { return x.id === id; }) || { name: 'A removed provider' }; }
  function st(k, label) { return el('span', { class: 'st ' + k, text: label || S.statuses[k] || k }); }
  function copy(text) { navigator.clipboard.writeText(text).then(function () { toast('Copied.'); }, function () { toast('Your browser didn\'t allow copying. Select it instead.'); }); }

  async function call(method, path, body) {
    var r;
    if (DEMO) {
      r = await E.core.dashboard(D, method, path, body || {});
      if (!r) r = { status: 404, data: { error: 'Not found.' } };
      r = JSON.parse(JSON.stringify(r));
    } else {
      var res = await fetch(path, { method: method, credentials: 'same-origin', headers: Object.assign({ 'X-Waitless': '1' }, body !== undefined ? { 'Content-Type': 'application/json' } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
      var data = {};
      try { data = await res.json(); } catch (e) { /* not JSON */ }
      if (res.status === 401) { showLogin(); throw new Error(data.error || 'Please sign in.'); }
      r = { status: res.status, data: data };
    }
    if (r.status >= 400) throw new Error(r.data.error || 'Something went wrong. Try again.');
    return r.data;
  }
  async function act(method, path, body, done) {
    if (ui.busy) return null;
    ui.busy = true;
    try { var r = await call(method, path, body); S = await call('GET', '/api/state'); var msg = typeof done === 'function' ? done(r) : done; if (msg) toast(msg); return r; } catch (e) { toast(e.message); return null; } finally { ui.busy = false; render(); }
  }
  async function demoSetup() {
    CLOCK = { t: E.sim.DEMO_NOW };
    D = await E.core.Waitless.create({ store: new E.store.Store({ now: function () { return CLOCK.t; } }), now: function () { return CLOCK.t; }, secret: 'demo-secret', demo: true });
    await E.sim.demoSetup(D, CLOCK);
    S = await D.state();
  }

  function route() { var h = location.hash.replace(/^#\/?/, ''); return (h || 'today').split('/'); }
  function render() {
    if (!S) return;
    $('shell').hidden = false;
    $('demo-bar').hidden = !DEMO;
    var v = route();
    document.querySelectorAll('[data-nav]').forEach(function (a) { a.classList.toggle('on', a.getAttribute('data-nav') === v[0]); });
    var open = S.requests.filter(function (r) { return !r.done; }).length;
    $('n-msg').textContent = open ? String(open) : ''; $('n-msg').hidden = !open;
    var main = $('main');
    if (v[0] === 'chat' && main.querySelector('#chat-preview')) return;
    var keep = document.activeElement && main.contains(document.activeElement) ? document.activeElement.id : null;
    main.textContent = '';
    var pages = { messages: messagesPage, schedule: schedulePage, chat: chatPage, conversations: conversationsPage, setup: setupPage, settings: settingsPage, logs: logsPage };
    main.appendChild((pages[v[0]] || todayPage)());
    if (keep && $(keep)) $(keep).focus();
  }

  /* -------------------------------------------------------------------- today */
  function apptRow(a) {
    var sel = el('select', { 'aria-label': 'Status for ' + a.name, onchange: function () { var s = sel.value; if (s === 'cancelled' && !confirm('Cancel ' + a.name + '\'s appointment? The time opens up for others.')) { render(); return; } act('POST', '/api/appointments/' + a.id, { status: s }, 'Updated.'); } }, Object.keys(S.statuses).map(function (k) { return el('option', { value: k, text: S.statuses[k], selected: a.status === k }); }));
    var src = { chat: 'booked on the chat', web: 'booked on the chat', sms: 'booked by text', staff: 'booked by the front desk' }[a.source] || '';
    return el('div', { class: 'appt' + (Date.parse(a.end) < now() ? ' past' : '') }, [el('span', { class: 'time', text: time(a.start) }), el('div', { class: 'who' }, [el('b', { text: a.name }), ' ', st(a.status), el('div', { class: 'meta', text: svc(a.typeId).name + ' with ' + prov(a.providerId).name + ' · ' + [a.phone, src, a.remindedAt ? 'reminded' : ''].filter(Boolean).join(' · ') })]), sel]);
  }
  function todayPage() {
    var today = dayKey(new Date(now()).toISOString());
    var list = S.appointments.filter(function (a) { return dayKey(a.start) === today && a.status !== 'cancelled'; });
    var open = S.requests.filter(function (r) { return !r.done; });
    var urgent = open.filter(function (r) { return r.kind === 'urgent'; });
    var newOnes = S.appointments.filter(function (a) { return a.source !== 'staff' && Date.parse(a.createdAt) > now() - 3 * 864e5 && a.status !== 'cancelled'; });
    return el('div', {}, [head('Today', [btn(DEMO ? 'Run reminders now' : 'Run reminders now', function () { act('POST', '/api/run', {}, function (r) { return r.reminded ? 'Sent ' + r.reminded + ' reminder' + (r.reminded === 1 ? '' : 's') + (DEMO ? ' (in the demo, nothing really goes).' : '.') : 'No reminders were due.'; }); })], dayName(new Date(now()).toISOString()) + ': ' + list.length + ' patients.'),
      urgent.length ? el('p', { class: 'urgent-note' }, [urgent.length + ' possible emergency message' + (urgent.length === 1 ? '' : 's') + '. ', el('a', { href: '#/messages', text: 'Read now' })]) : null,
      el('div', { class: 'card' }, [el('h2', { text: 'Patients today' })].concat(list.length ? list.map(apptRow) : [el('p', { class: 'meta', text: 'Nobody is booked today.' })])),
      el('div', { class: 'two-col' }, [
        el('div', { class: 'card' }, [el('h2', { text: 'Booked online lately' })].concat(newOnes.length ? newOnes.map(function (a) { return el('p', {}, [el('b', { text: a.name }), ' · ' + svc(a.typeId).name + ', ' + when(a.start), el('br'), el('span', { class: 'meta', text: (a.source === 'sms' ? 'By text ' : 'On the chat ') + ago(a.createdAt) })]); }) : [el('p', { class: 'meta', text: 'None in the last 3 days.' })])),
        el('div', { class: 'card' }, [el('h2', { text: 'Messages waiting' }), el('p', { text: open.length ? open.length + ' to answer.' : 'All answered.' }), open.length ? el('a', { class: 'btn small', href: '#/messages', text: 'Open messages' }) : null]),
      ]),
    ]);
  }

  /* ----------------------------------------------------------------- messages */
  function messagesPage() {
    var open = S.requests.filter(function (r) { return !r.done; }), done = S.requests.filter(function (r) { return r.done; }).slice(0, 30);
    var row = function (r) {
      return el('div', { class: 'req' + (r.kind === 'urgent' && !r.done ? ' urgent' : '') }, [
        el('div', { class: 'row' }, [el('div', {}, [st(r.kind, S.kinds[r.kind]), ' ', el('b', { text: r.name || 'No name given' }), r.phone ? el('span', {}, [' · ', el('a', { href: 'tel:' + r.phone, text: r.phone })]) : null]), el('span', { class: 'meta', text: ago(r.at) })]),
        el('p', { text: r.text }),
        r.kind === 'urgent' ? el('p', { class: 'meta', text: 'They were told to call ' + S.settings.emergency + '. Call them back as soon as you can.' }) : r.kind === 'question' ? el('p', { class: 'meta', text: 'A health question. Waitless didn\'t answer it; they\'re waiting for a call.' }) : null,
        el('div', { class: 'acts' }, [!r.done ? btn('Done', function () { act('POST', '/api/requests/' + r.id + '/done', {}, 'Marked as done.'); }, 'small primary') : el('span', { class: 'meta', text: 'Done ' + ago(r.doneAt) }), r.convo ? btn('See the conversation', function () { ui.convo = r.convo; location.hash = '#/conversations'; }, 'small') : null]),
      ]);
    };
    return el('div', {}, [head('Messages', [], 'Questions and messages patients left for the team, newest first.'),
      el('div', { class: 'card' }, open.length ? open.map(row) : [el('p', { class: 'meta', text: 'Nothing waiting.' })]),
      done.length ? el('details', { class: 'card' }, [el('summary', { text: 'Done (' + done.length + ')' })].concat(done.map(row))) : null]);
  }

  /* ----------------------------------------------------------------- schedule */
  function schedulePage() {
    var days = {};
    S.appointments.filter(function (a) { return Date.parse(a.end) > now() - 864e5 && a.status !== 'cancelled'; }).forEach(function (a) { var k = dayKey(a.start); (days[k] = days[k] || []).push(a); });
    var typeSel = el('select', { id: 'bk-type' }, S.services.map(function (x) { return el('option', { value: x.id, text: x.name }); }));
    var provSel = el('select', { id: 'bk-prov' }, [el('option', { value: '', text: 'Anyone' })].concat(S.providers.map(function (x) { return el('option', { value: x.id, text: x.name }); })));
    var nm = el('input', { id: 'bk-name' }), ph = el('input', { id: 'bk-phone', type: 'tel' }), em = el('input', { id: 'bk-email', type: 'email' }), notify = el('input', { type: 'checkbox', id: 'bk-notify', checked: true });
    var picks = el('div', { class: 'slotpick' }, ui.slots.map(function (x, i) { return el('button', { type: 'button', class: 'btn small' + (ui.slotPick === i ? ' on' : ''), text: when(x.start) + ', ' + prov(x.providerId).name, onclick: function () { ui.slotPick = i; render(); } }); }));
    var bs = el('input', { id: 'bl-start', type: 'datetime-local' }), be = el('input', { id: 'bl-end', type: 'datetime-local' }), bp = el('select', { id: 'bl-prov' }, [el('option', { value: '', text: 'Everyone' })].concat(S.providers.map(function (x) { return el('option', { value: x.id, text: x.name }); }))), br = el('input', { id: 'bl-reason', placeholder: 'Staff training' });
    var local = function (v) { if (!v) return ''; var guess = Date.parse(v + 'Z'); var off = Date.parse(new Date(guess).toLocaleString('en-US', { timeZone: tz() }) + ' UTC') - guess; return new Date(guess - off).toISOString(); };
    return el('div', {}, [head('Schedule', [], 'Every booking from today on. Open times on the chat come from your providers\' hours, minus these and blocked time.'),
      el('div', { class: 'card daygroup' }, Object.keys(days).length ? Object.keys(days).sort().map(function (k) { return el('div', {}, [el('h3', { text: dayName(days[k][0].start) })].concat(days[k].map(apptRow))); }) : [el('p', { class: 'meta', text: 'Nothing booked yet.' })]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Book a patient' }), el('div', { class: 'inline' }, [field('For', typeSel), field('With', provSel), btn('Find open times', function () { call('POST', '/api/slots', { typeId: typeSel.value, providerId: provSel.value, limit: 12 }).then(function (r) { ui.slots = r; ui.slotPick = null; render(); if (!r.length) toast('No open times in the booking window.'); }, function (e) { toast(e.message); }); })]), picks, el('div', { class: 'inline' }, [field('Name', nm), field('Mobile', ph), field('Email', em)]), el('label', { class: 'check' }, [notify, 'Text or email them the booking']), el('div', {}, [btn('Book', function () { var x = ui.slots[ui.slotPick]; if (!x) return toast('Pick a time first.'); act('POST', '/api/appointments', { typeId: typeSel.value, providerId: x.providerId, start: x.start, name: nm.value, phone: ph.value, email: em.value, notify: notify.checked }, function (a) { ui.slots = []; ui.slotPick = null; return 'Booked ' + a.name + '. Code ' + a.ref + '.'; }); }, 'primary')])]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Block time' }), el('div', { class: 'inline' }, [field('From', bs), field('Until', be), field('For', bp), field('Why', br)]), el('div', {}, [btn('Block it', function () { act('POST', '/api/blocks', { start: local(bs.value), end: local(be.value), providerId: bp.value, reason: br.value }, function (r) { return 'Blocked.' + (r.clashes ? ' ' + r.clashes + ' booking' + (r.clashes === 1 ? ' is' : 's are') + ' already in that time; move them yourself.' : ''); }); })]),
        S.blocks.length ? el('ul', {}, S.blocks.map(function (b) { return el('li', {}, [when(b.start) + ' to ' + when(b.end) + ', ' + (b.providerId ? prov(b.providerId).name : 'everyone') + (b.reason ? ': ' + b.reason : '') + ' ', btn('Remove', function () { act('DELETE', '/api/blocks/' + b.id, undefined, 'Removed.'); }, 'small')]); })) : null]),
    ]);
  }

  /* -------------------------------------------------------------- patient chat */
  function chatPage() {
    var box = el('div', { id: 'chat-preview', class: 'wl-chat preview' });
    var wrap = el('div', {}, [head('Patient chat', [btn('Back to the dashboard', function () { location.hash = '#/today'; render(); })], DEMO ? 'Try it as a patient. Bookings you make here show up on the schedule.' : 'This is the real chat. Bookings and messages made here are real.'), el('div', { class: 'two-col' }, [box, el('div', { class: 'card stack' }, [el('h2', { text: 'Put it on your website' }), el('p', { text: 'Link to it, or show it in a frame. Add your website to WAITLESS_EMBED_ORIGINS so the frame is allowed.' }), el('pre', {}, [el('code', { text: '<iframe src="' + (DEMO ? 'https://book.yourpractice.example' : location.origin) + '/chat/" title="Book an appointment" style="width:100%;max-width:420px;height:620px;border:0"></iframe>' })]), el('p', { class: 'meta', text: 'Try writing "I have chest pain", or ask whether a symptom is normal, to see what patients are told.' })])])]);
    setTimeout(function () {
      window.WaitlessChat.mount(box, function (b) { return call('POST', '/api/public/chat', b).then(function (r) { call('GET', '/api/state').then(function (s) { S = s; var open = S.requests.filter(function (x) { return !x.done; }).length; $('n-msg').textContent = open ? String(open) : ''; $('n-msg').hidden = !open; }); return r; }); });
    }, 0);
    return wrap;
  }

  /* ------------------------------------------------------------ conversations */
  function conversationsPage() {
    var pick = ui.convo;
    var right = el('div', { class: 'card', id: 'transcript' }, [el('p', { class: 'meta', text: 'Pick a conversation.' })]);
    if (pick) call('GET', '/api/conversations/' + pick).then(function (c) { right.textContent = ''; right.appendChild(el('h2', { text: (c.data && c.data.name) || 'Someone' })); right.appendChild(el('p', { class: 'meta', text: (c.channel === 'sms' ? 'By text from ' + c.phone : 'On the website chat') + ', started ' + when(c.createdAt) })); right.appendChild(el('div', { class: 'transcript' }, c.messages.map(function (m) { return el('div', { class: 'm ' + m.from, text: m.text }); }))); }, function (e) { right.textContent = e.message; });
    return el('div', {}, [head('Conversations', [], 'Kept for ' + S.settings.keepDays + ' days, then deleted. Bookings and messages stay.'),
      el('div', { class: 'two-col' }, [el('div', { class: 'card' }, S.conversations.length ? S.conversations.map(function (c) { return el('div', { class: 'req' }, [el('button', { class: 'link', type: 'button', text: (c.name || 'Someone') + (c.channel === 'sms' ? ' (text)' : ' (chat)'), onclick: function () { ui.convo = c.id; render(); } }), el('span', { class: 'meta', text: ago(c.at) + ' · ' + c.last.slice(0, 90) })]); }) : [el('p', { class: 'meta', text: 'None yet.' })]), right])]);
  }

  /* ------------------------------------------------------- services and people */
  function hoursEditor(h) {
    var inputs = {};
    var grid = el('div', { class: 'hours' }, [1, 2, 3, 4, 5, 6, 0].reduce(function (acc, d) { inputs[d] = el('input', { id: 'h-' + d, value: (h[d] || []).map(function (r) { return r[0] + '-' + r[1]; }).join(', '), placeholder: 'Closed' }); return acc.concat([el('span', { text: DAYS[d] }), inputs[d]]); }, []));
    grid.read = function () { var out = {}; Object.keys(inputs).forEach(function (d) { var v = inputs[d].value.trim(); if (!v) return; out[d] = v.split(/\s*,\s*/).map(function (r) { return r.split(/\s*(?:-|to)\s*/).map(function (t) { return /^\d:\d\d$/.test(t) ? '0' + t : t; }); }); }); return out; };
    return grid;
  }
  function setupPage() {
    var es = ui.editSvc, ep = ui.editPv, ef = ui.editFaq;
    var sv = { name: el('input', { id: 'sv-name', value: es ? es.name : '' }), minutes: el('input', { id: 'sv-min', type: 'number', class: 'w90', value: es ? es.minutes : 30 }), label: el('input', { id: 'sv-label', value: es ? es.patientLabel : '', placeholder: 'Optional' }), note: el('input', { id: 'sv-note', value: es ? es.note : '', placeholder: 'Shown before they book' }) };
    var pv = { name: el('input', { id: 'pv-name', value: ep ? ep.name : '' }) };
    var checks = S.services.map(function (x) { return el('input', { type: 'checkbox', id: 'pv-s-' + x.id, checked: ep ? ep.services.indexOf(x.id) >= 0 : false, value: x.id }); });
    var hours = hoursEditor(ep ? ep.hours : {});
    var fq = { q: el('input', { id: 'fq-q', value: ef ? ef.question : '' }), a: el('textarea', { id: 'fq-a', rows: 3, value: ef ? ef.answer : '' }), k: el('input', { id: 'fq-k', value: ef ? ef.keywords : '', placeholder: 'Other words people use, such as: parking car lot' }) };
    return el('div', {}, [head('Services and people', [], 'What patients can book, who sees them and when, and your answers to common questions.'),
      el('div', { class: 'card' }, [el('h2', { text: 'Appointment types' })].concat(S.services.map(function (x) { return el('div', { class: 'row' }, [el('span', {}, [el('b', { text: x.name }), ' · ' + x.minutes + ' minutes' + (x.active === false ? ' · off' : '')]), el('span', { class: 'acts' }, [btn('Edit', function () { ui.editSvc = x; render(); }, 'small'), btn('Remove', function () { if (confirm('Remove ' + x.name + '?')) act('DELETE', '/api/services/' + x.id, undefined, 'Removed.'); }, 'small danger')])]); })).concat([el('form', { class: 'stack wide', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/services', { id: es ? es.id : undefined, name: sv.name.value, minutes: Number(sv.minutes.value), patientLabel: sv.label.value, note: sv.note.value }, function () { ui.editSvc = null; return 'Saved.'; }); } }, [el('h3', { text: es ? 'Edit ' + es.name : 'Add a type' }), el('div', { class: 'inline' }, [field('Name', sv.name), field('Minutes', sv.minutes)]), el('div', { class: 'two-col' }, [field('Name patients see', sv.label), field('Note', sv.note)]), el('div', {}, [el('button', { class: 'btn primary', type: 'submit', text: es ? 'Save' : 'Add' })])])])),
      el('div', { class: 'card' }, [el('h2', { text: 'Providers and hours' })].concat(S.providers.map(function (x) { return el('div', { class: 'row' }, [el('span', {}, [el('b', { text: x.name }), el('span', { class: 'meta', text: ' · ' + x.services.map(function (id) { return svc(id).name; }).join(', ') + ' · ' + Object.keys(x.hours).map(function (d) { return DAYS[d]; }).join(', ') })]), el('span', { class: 'acts' }, [btn('Edit', function () { ui.editPv = x; render(); }, 'small'), btn('Remove', function () { if (confirm('Remove ' + x.name + '?')) act('DELETE', '/api/providers/' + x.id, undefined, 'Removed.'); }, 'small danger')])]); })).concat([el('form', { class: 'stack wide', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/providers', { id: ep ? ep.id : undefined, name: pv.name.value, services: checks.filter(function (c) { return c.checked; }).map(function (c) { return c.value; }), hours: hours.read() }, function () { ui.editPv = null; return 'Saved.'; }); } }, [el('h3', { text: ep ? 'Edit ' + ep.name : 'Add a provider' }), field('Name', pv.name), el('div', { class: 'checks' }, S.services.map(function (x, i) { return el('label', { class: 'check' }, [checks[i], x.name]); })), el('p', { class: 'meta', text: 'Hours for each day, like 08:00-12:00, 13:00-17:00. Leave a day empty when they\'re not in.' }), hours, el('div', {}, [el('button', { class: 'btn primary', type: 'submit', text: ep ? 'Save' : 'Add' })])])])),
      el('div', { class: 'card' }, [el('h2', { text: 'Your answers' }), el('p', { class: 'meta', text: 'The chat answers questions only with these words, never its own. Keep anything about health out: those questions go to your team.' })].concat(S.faqs.map(function (f) { return el('div', { class: 'req' }, [el('div', { class: 'row' }, [el('b', { text: f.question }), el('span', { class: 'acts' }, [btn('Edit', function () { ui.editFaq = f; render(); }, 'small'), btn('Remove', function () { act('DELETE', '/api/faqs/' + f.id, undefined, 'Removed.'); }, 'small danger')])]), el('p', { text: f.answer })]); })).concat([el('form', { class: 'stack wide', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/faqs', { id: ef ? ef.id : undefined, question: fq.q.value, answer: fq.a.value, keywords: fq.k.value }, function () { ui.editFaq = null; return 'Saved.'; }); } }, [el('h3', { text: ef ? 'Edit this answer' : 'Add an answer' }), field('Question', fq.q), field('Answer', fq.a), field('Other words', fq.k), el('div', {}, [el('button', { class: 'btn primary', type: 'submit', text: ef ? 'Save' : 'Add' })])])])),
    ]);
  }

  /* ---------------------------------------------------------- settings, logs */
  function settingsPage() {
    var s = S.settings;
    var inp = function (id, v, extra) { return el('input', Object.assign({ id: id, value: v == null ? '' : String(v) }, extra || {})); };
    var pw = function (id, saved) { return el('input', { id: id, type: 'password', autocomplete: 'off', placeholder: saved ? 'Saved. Type a new one to change it.' : '' }); };
    var f = { clinic: inp('s-clinic', s.clinic), phone: inp('s-phone', s.phone), address: inp('s-addr', s.address), tz: inp('s-tz', s.tz), country: inp('s-cc', s.country, { class: 'w90' }), emergency: inp('s-em', s.emergency, { class: 'w120' }), crisis: inp('s-crisis', s.crisis, { class: 'w120' }), greeting: el('textarea', { id: 's-greet', rows: 2, value: s.greeting, placeholder: 'Hi, this is ' + s.clinic + '\'s booking assistant...' }), notice: inp('s-notice', s.minNoticeHours, { type: 'number', class: 'w90' }), maxDays: inp('s-max', s.maxDays, { type: 'number', class: 'w90' }), step: inp('s-step', s.step, { type: 'number', class: 'w90' }), keep: inp('s-keep', s.keepDays, { type: 'number', class: 'w90' }), remOn: el('input', { type: 'checkbox', id: 's-rem', checked: s.reminders.on }), remH: inp('s-remh', s.reminders.hoursBefore, { type: 'number', class: 'w90' }), staff: inp('s-staff', s.staffEmail, { type: 'email' }), sid: inp('s-sid', s.twilio.sid), from: inp('s-from', s.twilio.from), token: pw('s-token', s.twilio.token), host: inp('s-host', s.mail.host), port: inp('s-port', s.mail.port, { type: 'number', class: 'w90' }), user: inp('s-user', s.mail.user), mfrom: inp('s-mfrom', s.mail.from), pass: pw('s-pass', s.mail.pass), key: pw('s-key', s.claude.key), model: inp('s-model', s.claude.model, { placeholder: 'A model ID from Anthropic\'s models page' }) };
    var testTo = el('input', { id: 's-test', placeholder: 'Your mobile or email' });
    var submit = function (e) {
      e.preventDefault();
      var b = { clinic: f.clinic.value, phone: f.phone.value, address: f.address.value, tz: f.tz.value, country: f.country.value, emergency: f.emergency.value, crisis: f.crisis.value, greeting: f.greeting.value, minNoticeHours: Number(f.notice.value), maxDays: Number(f.maxDays.value), step: Number(f.step.value), keepDays: Number(f.keep.value), reminders: { on: f.remOn.checked, hoursBefore: Number(f.remH.value) }, staffEmail: f.staff.value, twilio: { sid: f.sid.value, from: f.from.value }, mail: { host: f.host.value, port: Number(f.port.value), user: f.user.value, from: f.mfrom.value }, claude: { model: f.model.value } };
      if (!DEMO) { if (f.token.value) b.twilio.token = f.token.value; if (f.pass.value) b.mail.pass = f.pass.value; if (f.key.value) b.claude.key = f.key.value; }
      act('POST', '/api/settings', b, 'Saved.');
    };
    return el('form', { onsubmit: submit }, [head('Settings', [el('button', { class: 'btn primary', type: 'submit', text: 'Save' })]),
      DEMO ? el('p', { class: 'note', text: 'In the demo, texts, email and Claude are pretend, and passwords and keys aren\'t saved.' }) : null,
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Your practice' }), el('div', { class: 'two-col' }, [field('Name', f.clinic), field('Phone', f.phone, 'Patients are told to call this')]), field('Address', f.address), el('div', { class: 'inline' }, [field('Time zone', f.tz), field('Country calling code', f.country)]), field('Greeting', f.greeting, 'The chat\'s first words. Leave empty for the usual one.')]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Safety' }), el('div', { class: 'inline' }, [field('Emergency number', f.emergency), field('Crisis line', f.crisis, 'Call or text, for anyone who may harm themselves. 988 in the US.')]), el('p', { class: 'meta', text: 'Messages that may mean an emergency get this number straight away, and land at the top of Messages. Health questions are never answered by the chat.' })]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Booking' }), el('div', { class: 'inline' }, [field('Notice (hours)', f.notice), field('Up to (days ahead)', f.maxDays), field('Start times every (minutes)', f.step), field('Keep conversations (days)', f.keep)]), el('label', { class: 'check' }, [f.remOn, 'Send reminders']), field('Hours before', f.remH)]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Text messages (Twilio)' }), el('div', { class: 'two-col' }, [field('Account SID', f.sid), field('Auth token', f.token)]), field('Your Twilio number', f.from), el('p', { class: 'meta', text: 'In Twilio, set the number\'s "A message comes in" webhook to ' + (DEMO ? 'https://<your Waitless>' : (S.settings.publicUrl || location.origin)) + '/sms (HTTP POST). Patients can text the number to book, and get reminders from it.' })]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Email' }), el('div', { class: 'inline' }, [field('Mail server (SMTP)', f.host), field('Port', f.port)]), el('div', { class: 'two-col' }, [field('User name', f.user), field('Password', f.pass)]), el('div', { class: 'two-col' }, [field('From', f.mfrom), field('Tell the front desk at', f.staff, 'New bookings, cancellations, messages and possible emergencies')])]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Test' }), el('div', { class: 'inline' }, [field('Send a test to', testTo), btn('Send test', function () { var v = testTo.value; act('POST', v.indexOf('@') >= 0 ? '/api/test-email' : '/api/test-text', { to: v }, 'Sent. Check that it arrived.'); })])]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Claude (optional)' }), el('p', { class: 'meta', text: 'With a key, Claude helps match questions to your answers, and spots health questions word matching misses. It never writes what patients see. A patient\'s question goes to Anthropic\'s API under your account, so check this fits your privacy rules first.' }), el('div', { class: 'two-col' }, [field('API key', f.key), field('Model', f.model)])]),
    ]);
  }
  function logsPage() {
    return el('div', {}, [head('Logs'), el('div', { class: 'card table-wrap' }, [S.logs.length ? el('table', {}, [el('tbody', {}, S.logs.map(function (l) { return el('tr', {}, [el('td', { class: 'meta nowrap', text: when(l.at) }), el('td', { class: l.level === 'warn' ? 'bad-text' : '', text: l.text })]); }))]) : el('p', { class: 'meta', text: 'Nothing yet.' })])]);
  }

  function showLogin() { $('shell').hidden = true; $('login').hidden = false; $('login-password').focus(); }
  $('login-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    var res = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Waitless': '1' }, body: JSON.stringify({ password: $('login-password').value }) });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) { $('login-error').textContent = data.error || 'That didn\'t work.'; return; }
    $('login').hidden = true;
    start();
  });
  window.addEventListener('hashchange', function () { $('main').textContent = ''; render(); $('main').focus(); });
  async function start() {
    try { if (DEMO) await demoSetup(); else S = await call('GET', '/api/state'); render(); } catch (e) { if (!$('login').hidden) return; toast(e.message); }
  }
  start();
})();
