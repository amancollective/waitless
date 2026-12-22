/* The patient chat. On your server it talks to /api/public/chat. On GitHub Pages (or with #demo)
   it runs a demo with a made-up practice in this tab: nothing is sent and nobody is booked.
   window.WaitlessChat.mount(element, send) is also used by the dashboard's preview. */
(function () {
  'use strict';
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { var v = attrs[k]; if (v === undefined || v === null || v === false) return; if (k === 'text') n.textContent = v; else if (k === 'class') n.className = v; else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v); else n.setAttribute(k, v === true ? '' : v); });
    (kids || []).forEach(function (c) { if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }
  function mount(root, send, opts) {
    opts = opts || {};
    var id = null, busy = false, last = null;
    try { id = opts.key ? sessionStorage.getItem(opts.key) : null; } catch (e) { /* private mode */ }
    var title = el('b', { text: 'Book an appointment' }), sub = el('span', { class: 'wl-sub', text: '' });
    var log = el('div', { class: 'wl-log', role: 'log', 'aria-live': 'polite', 'aria-label': 'Conversation' });
    var opts_ = el('div', { class: 'wl-opts', role: 'group', 'aria-label': 'Choices' });
    var input = el('input', { type: 'text', 'aria-label': 'Your message', placeholder: 'Type a message', autocomplete: 'off', maxlength: '600' });
    var form = el('form', { class: 'wl-form', onsubmit: function (e) { e.preventDefault(); var t = input.value.trim(); if (!t) return; input.value = ''; go({ text: t }, t); } }, [input, el('button', { type: 'submit', text: 'Send' })]);
    root.textContent = '';
    root.appendChild(el('div', { class: 'wl-head' }, [el('div', {}, [title, sub]), el('button', { type: 'button', text: 'Start again', onclick: function () { id = null; save(); log.textContent = ''; go({}); } })]));
    root.appendChild(log); root.appendChild(opts_); root.appendChild(form);
    root.appendChild(el('p', { class: 'wl-foot' }, ['Not for emergencies. ', el('a', { href: 'https://github.com/amancollective/waitless', target: '_blank', rel: 'noopener noreferrer', text: 'Waitless' })]));
    function save() { try { if (opts.key) { if (id) sessionStorage.setItem(opts.key, id); else sessionStorage.removeItem(opts.key); } } catch (e) { /* private mode */ } }
    function add(from, text, urgent) { var m = el('div', { class: 'wl-msg ' + from + (urgent ? ' urgent' : ''), text: text }); log.appendChild(m); log.scrollTop = log.scrollHeight; }
    async function go(body, shown) {
      if (busy) return;
      busy = true;
      if (shown) add('patient', shown);
      opts_.textContent = '';
      var wait = el('div', { class: 'wl-dots', text: 'Typing...' }); log.appendChild(wait);
      try {
        var r = await send(Object.assign({ id: id }, body));
        wait.remove();
        id = r.id; save();
        title.textContent = r.clinic || 'Book an appointment';
        sub.textContent = r.phone ? 'Or call ' + r.phone : '';
        last = r;
        add('clinic', r.reply, /^If (this is an emergency|you're thinking about hurting)/.test(r.reply));
        (r.options || []).forEach(function (o) { opts_.appendChild(el('button', { type: 'button', text: o.label, onclick: function () { go({ choice: o.id }, o.label); } })); });
        input.type = r.ask === 'phone' ? 'tel' : r.ask === 'email' ? 'email' : 'text';
        input.setAttribute('autocomplete', r.ask === 'phone' ? 'tel' : r.ask === 'email' ? 'email' : r.ask === 'text' && /name/i.test(r.reply) ? 'name' : 'off');
        input.placeholder = r.ask === 'phone' ? 'Phone number' : r.ask === 'email' ? 'Email address' : r.ask === 'code' ? 'Booking code' : 'Type a message';
        if (r.ask) input.focus();
      } catch (e) { wait.remove(); add('clinic', e.message || 'Something went wrong. Please try again, or call us.'); }
      finally { busy = false; }
    }
    go({});
    return { go: go, last: function () { return last; } };
  }
  window.WaitlessChat = { mount: mount };

  var root = document.getElementById('waitless-chat');
  if (!root) return;
  if (location.hash.indexOf('#demo') === 0) { try { sessionStorage.setItem('waitless-demo', '1'); } catch (e) { /* private mode */ } }
  var DEMO = location.hostname.endsWith('github.io') || location.protocol === 'file:' || (function () { try { return sessionStorage.getItem('waitless-demo') === '1'; } catch (e) { return false; } })();
  if (DEMO) {
    var E = window.WaitlessEngine, clock = { t: E.sim.DEMO_NOW };
    var ready = E.core.Waitless.create({ store: new E.store.Store({ now: function () { return clock.t; } }), now: function () { return clock.t; }, secret: 'demo-secret', demo: true }).then(function (w) { return E.sim.demoSetup(w, clock).then(function () { return w; }); });
    mount(root, function (b) { return ready.then(function (w) { return w.chat(b); }).then(function (r) { return JSON.parse(JSON.stringify(r)); }); });
  } else {
    mount(root, async function (b) {
      var res = await fetch('/api/public/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again, or call us.');
      return data;
    }, { key: 'waitless-chat-id' });
  }
})();
