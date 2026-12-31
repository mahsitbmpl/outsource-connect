/* Kiosk 3.4: the menu behind the kiosk PIN — enrollment station, camera check, restart.
 * Everything here works from data on the tablet; nothing on these screens waits for the server. */
const L = window.KioskLogic;
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PIN_KEY = 'osc.k.pin';

/** k: what the main app offers: S, setMode, showIdle, topBar, t2, restartApp, beginEnroll, saveEnroll, photoOf, waiting */
export function createStation(k) {
  const S = k.S, app = () => document.querySelector('#app'), $ = (s) => app().querySelector(s);
  const F = { dept: '', q: '', all: false };
  let touchedAt = 0;
  // how long each screen may stay open without a touch before the clock comes back
  const LIMIT = { pin: 30000, menu: 60000, list: 180000, choose: 60000, review: 60000, saved: 120000, check: 180000 };
  const touch = () => { touchedAt = performance.now(); };
  document.addEventListener('pointerdown', touch, { passive: true });
  document.addEventListener('input', touch, { passive: true });
  function screen(mode, html) { touch(); k.setMode(mode); app().innerHTML = html; }
  const on = (sel, fn) => { const el = $(sel); if (el) el.onclick = fn; };

  /** Called every 5 seconds: a forgotten screen goes back to the clock, so punching is never blocked for long. */
  function idleCheck() {
    const max = LIMIT[S.mode];
    if (max && performance.now() - touchedAt > max) close();
  }
  function close() { S.enroll = null; S.station = false; k.showIdle(); }

  // ---------- PIN ----------
  const tries = () => { try { return JSON.parse(localStorage.getItem(PIN_KEY) || 'null') || { n: 0, until: 0 }; } catch (e) { return { n: 0, until: 0 }; } };
  const setTries = (t) => { try { localStorage.setItem(PIN_KEY, JSON.stringify(t)); } catch (e) { /* ignore */ } };
  function openPin() {
    S.enroll = null;
    const hash = S.config && S.config.pin;
    if (!hash) {
      screen('pin', `<div class="k-panel"><h1>Tablet menu</h1><p>No kiosk PIN is set yet. The Admin sets it in the console: <b>Tablet → Set kiosk PIN</b>.</p>
        <div class="k-btns"><button class="kb" id="rs">Restart app</button><button class="kb main" id="cl">Close</button></div></div>`);
      on('#rs', () => k.restartApp('restarted on the tablet')); on('#cl', close);
      return;
    }
    let pin = '';
    screen('pin', `<div class="k-panel k-pin"><h1>Kiosk PIN</h1><div class="k-dots" id="dots"></div><p class="k-err" id="pe"></p>
      <div class="k-keys">${[1, 2, 3, 4, 5, 6, 7, 8, 9, '⌫', 0, 'OK'].map((x) => `<button class="kk${x === 'OK' ? ' main' : ''}" data-k="${x}"${x === '⌫' ? ' aria-label="Delete"' : ''}>${x}</button>`).join('')}</div>
      <button class="kb" id="cl">Cancel</button></div>`);
    const draw = () => { $('#dots').innerHTML = pin ? '<i></i>'.repeat(pin.length) : '<span>4 to 8 digits</span>'; };
    const say = (m) => { const e = $('#pe'); if (e) e.textContent = m; };
    draw(); on('#cl', close);
    let busy = false;
    const ok = async () => {
      if (busy) return;
      const t = tries(), left = t.until - Date.now();
      if (left > 0) { pin = ''; draw(); return say('Too many wrong PINs. Try again in ' + Math.ceil(left / 60000) + ' minute' + (left > 60000 ? 's' : '') + '.'); }
      busy = true;
      const good = await L.checkPin(pin, hash, crypto.subtle).catch(() => false);
      busy = false;
      if (S.mode !== 'pin') return;
      if (good) { setTries({ n: 0, until: 0 }); return menu(); }
      t.n++; if (t.n >= 5) t.until = Date.now() + Math.min(60, 2 * Math.pow(2, t.n - 5)) * 60000; // 2, 4, 8 … 60 minutes
      setTries(t); pin = ''; draw(); say(t.n >= 5 ? 'Wrong PIN. The menu is locked for a few minutes.' : 'Wrong PIN');
    };
    app().querySelectorAll('[data-k]').forEach((b) => { b.onclick = () => {
      const x = b.dataset.k; say('');
      if (x === 'OK') { if (pin.length >= 4) ok(); return; }
      if (x === '⌫') pin = pin.slice(0, -1); else if (pin.length < 8) pin += x;
      draw();
    }; });
  }

  // ---------- menu ----------
  function menu() {
    S.enroll = null; S.station = false;
    const left = S.roster.filter((r) => !isDone(r)).length;
    screen('menu', `<div class="k-panel"><h1>Tablet menu</h1><div class="k-tiles">
      <button class="kt" id="en"><b>Enroll faces</b><span>${left ? left + ' not enrolled yet' : 'Everyone is enrolled'}</span></button>
      <button class="kt" id="cc"><b>Camera check</b><span>Light, distance, speed</span></button>
      <button class="kt" id="rs"><b>Restart app</b><span>Ready again in a few seconds</span></button></div>
      <button class="kb main" id="cl">Close</button></div>`);
    on('#en', list); on('#cc', check); on('#rs', () => k.restartApp('restarted on the tablet')); on('#cl', close);
  }

  // ---------- who to enroll ----------
  const isDone = (r) => !!S.byId[r.i];
  const status = (r) => S.local[r.i] && S.local[r.i].status === 'waiting' ? ['wait', 'Saved · uploading'] : S.failed[r.i] ? ['bad', 'Not saved: ' + S.failed[r.i]] : isDone(r) ? ['ok', 'Enrolled'] : ['', 'Not enrolled'];
  function filtered() {
    const q = F.q.trim().toLowerCase();
    return S.roster.filter((r) => (F.all || q || !isDone(r) || S.failed[r.i]) && (!F.dept || r.d === F.dept) && (!q || r.n.toLowerCase().includes(q) || r.i.toLowerCase().includes(q)));
  }
  function list() {
    S.enroll = null; S.station = true;
    if (!S.v3) {
      screen('list', `<div class="k-panel"><h1>Enroll faces</h1><p>The server is still on an older version, or the tablet has not reached it yet. Install version 6.3 on the server first, then try again.</p><button class="kb main" id="cl">Close</button></div>`);
      return on('#cl', close);
    }
    const depts = [...new Set(S.roster.map((r) => r.d))].sort(), done = S.roster.filter(isDone).length, left = S.roster.length - done;
    if (F.dept && depts.indexOf(F.dept) < 0) F.dept = '';
    screen('list', `<div class="k-list"><header><h1>Enroll faces</h1><span>${done} of ${S.roster.length} enrolled</span><input id="q" type="search" placeholder="Name or ID" value="${esc(F.q)}" autocomplete="off"><button class="kb main" id="cl">Finish</button></header>
      <nav><button class="kc${F.all ? '' : ' on'}" id="fN">Not enrolled (${left})</button><button class="kc${F.all ? ' on' : ''}" id="fA">Everyone (${S.roster.length})</button><i></i>
        <button class="kc${F.dept ? '' : ' on'}" data-d="">All departments</button>${depts.map((d) => `<button class="kc${F.dept === d ? ' on' : ''}" data-d="${esc(d)}">${esc(d)}</button>`).join('')}</nav>
      <div class="k-people" id="pp"></div></div>`);
    const draw = () => {
      const l = filtered();
      $('#pp').innerHTML = l.length ? l.map((r) => { const s = status(r); return `<button class="kp" data-i="${esc(r.i)}"><b>${esc(r.n)}</b><span>${esc(r.i)} · ${esc(r.d)}</span><em class="${s[0]}">${esc(s[1])}</em></button>`; }).join('')
        : `<p class="k-none">${F.q ? 'Nobody found. New staff must first be added in the console.' : 'Everyone here is enrolled.'}</p>`;
      app().querySelectorAll('[data-i]').forEach((b) => { b.onclick = () => pick(b.dataset.i); });
    };
    draw();
    $('#q').oninput = (e) => { F.q = e.target.value; draw(); };
    on('#cl', close); on('#fN', () => { F.all = false; list(); }); on('#fA', () => { F.all = true; list(); });
    app().querySelectorAll('[data-d]').forEach((b) => { b.onclick = () => { F.dept = b.dataset.d; list(); }; });
  }
  const rosterOf = (id) => S.roster.find((r) => r.i === id);
  const begin = (r, mode) => k.beginEnroll({ staffId: r.i, name: r.n, dept: r.d, mode, source: 'station' });
  function pick(id) {
    const r = rosterOf(id); if (!r) return list();
    if (!isDone(r)) return begin(r, 'enroll');
    screen('choose', `<div class="k-panel"><h1>${esc(r.n)}</h1><p>${esc(r.i)} · ${esc(r.d)} is already enrolled.</p><div class="k-photo mid">${k.photoOf(id)}</div>
      <div class="k-btns"><button class="kb" id="sa">Add more pictures<small>Keeps the old ones. For someone the tablet often misses.</small></button><button class="kb" id="re">Enroll again<small>Replaces the old pictures. If the photo is wrong.</small></button><button class="kb main" id="bk">Back</button></div></div>`);
    on('#sa', () => begin(r, 'sample')); on('#re', () => begin(r, 'enroll')); on('#bk', list);
  }

  // ---------- after the 5 pictures ----------
  /**
   * The Ops manager compares the photo with the name. Nothing is saved before "save".
   * Three cases: normal; e.doubts = a little like somebody else (compare two photos, then save); e.same = clearly somebody else's face (not saved).
   */
  function review() {
    const e = S.enroll; if (!e) return close();
    e.phase = 'review';
    const q = e.req, x = e.same || e.doubts[0], o = x && S.byId[x.staffId], back = q.source === 'console' ? 'Cancel' : 'Back to list';
    if (!o) {
      screen('review', `<div class="k-review"><div class="k-photo big"><img src="${esc(e.thumb)}" alt=""></div><div>
        <h2>Is this the right person?</h2><div class="k-name">${esc(q.name)}</div><div class="k-meta">${esc(q.staffId)}${q.dept ? ' · ' + esc(q.dept) : ''}${q.mode === 'sample' ? ' · more pictures' : ''}</div>
        <div class="k-btns"><button class="kb main xl" id="sv">Yes, save</button><button class="kb" id="ag">Take again</button><button class="kb" id="ca">${back}</button></div></div></div>`);
    } else {
      const more = e.same ? [] : e.doubts.slice(1, 3).map((d) => S.byId[d.staffId]).filter(Boolean);
      const card = (photo, small, name, id) => `<figure><div class="k-photo cmp">${photo}</div><figcaption><small>${small}</small><b>${esc(name)}</b><span>${esc(id)}</span></figcaption></figure>`;
      screen('review', `<div class="k-compare${e.same ? ' bad' : ''}"><h2>${e.same ? 'This face is already enrolled' : 'Compare the two photos'}</h2>
        <div class="k-pair">${card(`<img src="${esc(e.thumb)}" alt="">`, 'In front of the tablet now', q.name, q.staffId)}${card(k.photoOf(o.staffId), 'Already enrolled', o.name, o.staffId)}${more.map((m) => card(k.photoOf(m.staffId), 'Already enrolled', m.name, m.staffId)).join('')}</div>
        <p>${e.same ? `${x.clear} of ${x.of} pictures match ${esc(o.name)} clearly, so this is not saved. Check who is standing here. If they really are two people (for example twins), the Admin can allow it in the console: Staff, ${esc(q.name)}, "Allow look-alike".`
          : 'The faces are a little alike. Look at the person, not only at the photo.'}</p>
        <div class="k-btns">${e.same ? '' : '<button class="kb main xl" id="sv">Different person, save</button>'}<button class="kb" id="ag">Take again</button><button class="kb" id="ca">${e.same ? back : 'Same person, do not save'}</button></div></div>`);
    }
    on('#sv', async () => { $('#sv').disabled = true; await k.saveEnroll(e); saved(q); });
    on('#ag', () => k.beginEnroll(q));
    on('#ca', () => { S.enroll = null; if (q.source === 'console') { k.failConsole(q, o ? 'This face is already enrolled as ' + o.staffId : 'Cancelled on the tablet'); close(); } else list(); });
  }
  function saved(q) {
    S.enroll = null;
    if (q.source === 'console') return k.showEnrolled(q);
    const next = filtered().find((r) => r.i !== q.staffId && !isDone(r));
    screen('saved', `<div class="k-panel ok"><h1>✓ Saved: ${esc(q.name)}</h1><p>${k.t2('stepAway')}</p>
      ${next ? `<button class="kb main xl" id="nx">Next: ${esc(next.n)}<small>${esc(next.i)} · ${esc(next.d)}</small></button>` : '<p>Everyone in this list is enrolled.</p>'}
      <div class="k-btns"><button class="kb" id="ls">Choose another person</button><button class="kb" id="cl">Finish</button></div></div>`);
    if (next) on('#nx', () => begin(next, 'enroll'));
    on('#ls', list); on('#cl', close);
  }
  /** Capture took too long or was cancelled. */
  function captureStopped(message) {
    const q = S.enroll && S.enroll.req; S.enroll = null;
    if (!q) return close();
    if (q.source === 'console') { k.failConsole(q, message); S.station = false; return k.showStopped(q, message); }
    screen('choose', `<div class="k-panel"><h1>Not enough clear pictures</h1><p>${esc(q.name)} (${esc(q.staffId)}): ${esc(message)}</p><p>Light should fall on the face, not come from behind. No cap or mask.</p>
      <div class="k-btns"><button class="kb main" id="ag">Try again</button><button class="kb" id="ls">Back to list</button></div></div>`);
    on('#ag', () => k.beginEnroll(q)); on('#ls', list);
  }

  // ---------- camera check ----------
  function check() {
    S.enroll = null; S.station = true;
    screen('check', `<div class="k-screen k-enroll">${k.topBar('Camera check')}<div class="k-en"><div class="k-stage small"><div class="k-ring"></div></div><dl class="k-dl" id="cv"><dt>Face</dt><dd>Looking…</dd></dl></div>
      <footer class="k-foot"><button class="kb" id="bk">Back</button><button class="kb main" id="cl">Close</button></footer></div>`);
    on('#bk', menu); on('#cl', close);
  }
  function checkValues(rows) { const el = $('#cv'); if (el) el.innerHTML = rows.map((r) => `<dt>${esc(r[0])}</dt><dd class="${r[2] || ''}">${esc(r[1])}</dd>`).join(''); }

  // ---------- long press in the top-left corner opens the menu ----------
  let press = null;
  const drop = () => { clearTimeout(press); press = null; };
  document.addEventListener('pointerdown', (e) => {
    drop();
    if (e.clientX > innerWidth * 0.16 || e.clientY > innerHeight * 0.18 || ['idle', 'scan', 'result', 'error'].indexOf(S.mode) < 0) return;
    press = setTimeout(openPin, 1200);
  }, { passive: true });
  ['pointerup', 'pointercancel'].forEach((n) => document.addEventListener(n, drop, { passive: true }));

  return { openPin, menu, list, review, captureStopped, check, checkValues, idleCheck, close };
}
