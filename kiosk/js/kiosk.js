/* OutSource Connect kiosk: screens, punch flow, enrollment, sync, heartbeat, self-healing. */
import { kv, queue } from './store.js';
import * as net from './net.js';
import * as cam from './face.js';
import { createStation } from './station.js';

const L = window.KioskLogic, OSC = window.OSC;
const VERSION = '3.4.0';
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// English + Hindi shown together
const TXT = {
  look: ['Look at the camera', 'कैमरे की ओर देखें'], blink: ['Please blink once', 'एक बार पलक झपकाएँ'],
  blinkMore: ['Blink, or turn your head a little', 'पलक झपकाएँ या सिर थोड़ा घुमाएँ'], closer: ['Come a little closer', 'थोड़ा पास आएँ'],
  inOk: ['IN accepted', 'IN दर्ज'], outOk: ['OUT recorded', 'OUT दर्ज'], dup: ['Already punched', 'पहले ही दर्ज'],
  notRec: ['Not recognised', 'पहचान नहीं हुई'], tryAgain: ['Please try again', 'पुनः प्रयास करें'],
  welcome: ['Welcome', 'स्वागत है'], thanks: ['Thank you', 'धन्यवाद'], noNeed: ['No need to punch again', 'दोबारा पंच की ज़रूरत नहीं'],
  stepCloser: ['Step closer and look straight at the camera', 'पास आकर सीधे कैमरे में देखें'],
  enrolling: ['Enrolling', 'नामांकन'], straight: ['Look straight at the camera', 'सीधे कैमरे में देखें'], dark: ['Too dark: face the light', 'बहुत अंधेरा है'],
  bright: ['Too bright behind you', 'पीछे बहुत रोशनी है'], blurry: ['Hold still', 'स्थिर रहें'], farther: ['Move back a little', 'थोड़ा पीछे जाएँ'],
  unclear: ['Face not clear', 'चेहरा साफ़ नहीं'], onlyOne: ['Only one person, please', 'कृपया एक ही व्यक्ति'],
  changed: ['Face changed: starting again', 'चेहरा बदला: फिर से शुरू'], goOn: ['Good, keep looking', 'ठीक है, देखते रहें'],
  enrolled: ['Face enrolled', 'चेहरा दर्ज हो गया'], notCounted: ['This is not attendance. Punch later.', 'यह उपस्थिति नहीं है'],
  stepAway: ['Done. Please step away', 'हो गया। कृपया हट जाएँ'],
  whoAreYou: ['Who are you? Tap your name', 'आप कौन हैं? अपना नाम दबाएँ'], notMe: ['Not me', 'मैं नहीं हूँ']
};
const t2 = (k) => `<span>${esc(TXT[k][0])}</span><span class="hi">${esc(TXT[k][1])}</span>`;
const LIMITS = { minFaceRatio: 0.2, maxFaceRatio: 0.65, maxYaw: 0.14, maxRoll: 12, minBright: 55, maxBright: 215, minSharp: 25, minScore: 0.75 };
// after 8 seconds without enough good pictures (evening light, older eyes): a little less strict, still clear enough to recognise
const LIMITS_EASY = { minFaceRatio: 0.18, maxFaceRatio: 0.7, maxYaw: 0.18, maxRoll: 15, minBright: 42, maxBright: 228, minSharp: 12, minScore: 0.65 };

const S = {
  mode: 'loading', people: [], byId: {}, gallery: [], last: {}, config: null, facesVersion: null, enroll: null,
  // v6.3: what the server sent (roster, faces, thumbs), enrollments saved here and not yet on the server (local), refused ones (failed)
  v3: false, roster: [], faces: {}, thumbs: {}, local: {}, failed: {}, doneReq: {}, station: false, hold: L.Hold(5000), gen: 0, resultAt: 0, resultWho: '',
  alike: {}, twins: null, // v3.4: pairs of people with very similar faces (from the server), and the pair being looked at now
  live: L.Liveness(), consensus: L.Consensus(2, 3), presenceAt: 0, lostAt: 0, unknown: 0, lastUnrecAt: 0, cooldown: {},
  resultUntil: 0, camFails: 0, audio: null, wake: null, backend: '', lastPunchAt: '',
  // self-repair (v3.1): the loop and the camera are watched; the app restarts itself quietly when needed
  loopAt: 0, lastFaceAt: 0, stallsInRow: 0, needReload: '', tensorBase: 0, hiddenAt: 0, visibleAt: 0, detectBase: 0,
  who: null, // v3.2: person recognised in this visit, waiting only for the live-face check
  diag: { loopStalls: 0, camRestarts: 0, reloadReason: '', punchMs: 0, punches: 0, lastPunchMs: 0 }
};
try { const r = JSON.parse(localStorage.getItem('osc.k.reload') || 'null'); if (r) S.diag.reloadReason = r.reason + ' at ' + new Date(r.at + 19800000).toISOString().slice(11, 16); } catch (e) { /* none */ }
/** Restarts the app (quick: everything is cached on the tablet) and remembers why, for the Tablet page in the console. */
function restartApp(reason) {
  S.gen++; // whatever is still running must not touch the screen any more
  try { localStorage.setItem('osc.k.reload', JSON.stringify({ reason, at: Date.now() })); } catch (e) { /* ignore */ }
  location.reload();
}

// ---------- screens ----------
const app = () => $('#app');
const PUNCHING = ['idle', 'scan', 'result'];
function setMode(m) {
  // from the punch screens to the menu or enrollment, and back: a camera round still on its way must not draw over the new screen
  if ((PUNCHING.indexOf(m) >= 0) !== (PUNCHING.indexOf(S.mode) >= 0) || (m === 'enroll') !== (S.mode === 'enroll')) S.gen++;
  S.mode = m; document.body.dataset.mode = m;
}
function clockParts() {
  const ms = net.serverNow(), d = new Date(ms + 19800000);
  const date = OSC.fmtDate(OSC.todayIST(ms));
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()];
  return { time: OSC.fmtTime12(d.getUTCHours(), d.getUTCMinutes()), short: OSC.pad(d.getUTCHours() % 12 || 12) + ':' + OSC.pad(d.getUTCMinutes()), date: wd + ', ' + date };
}
function topBar(sub) {
  const c = clockParts();
  return `<header class="k-top"><div class="k-logo"><img src="img/logo.png" alt="Marengo Asia Hospitals"></div><div class="k-clock"><b data-clock>${c.time}</b><span>${esc(sub || c.date)}</span></div></header>`;
}
function statusChip() {
  const on = navigator.onLine;
  return `<span class="k-chip" data-net>${on ? '● Online' : '○ Offline · punches saved on tablet'}</span>`;
}
function showIdle() {
  setMode('idle');
  app().innerHTML = `<div class="k-idle"><i class="k-corner" aria-hidden="true">≡</i><div class="k-idle-c" id="drift"><b data-clockshort>${clockParts().short}</b><span>${esc(TXT.look[0])} · <span class="hi">${esc(TXT.look[1])}</span></span></div>
    <div class="k-idle-dot">${S.audio && S.audio.state !== 'running' ? '<span>Tap screen once to turn on sound</span>' : ''}<span data-q></span><span>${navigator.onLine ? 'online' : 'offline'}</span><span>v${VERSION}</span></div></div>`;
  driftClock();
}
function showScan(promptKey) {
  if (S.mode !== 'scan') {
    setMode('scan');
    app().innerHTML = `<div class="k-screen k-scan">${topBar()}<div class="k-stage"><div class="k-ring"></div><div class="k-prompt" id="prompt">${t2(promptKey || 'look')}</div></div><footer class="k-foot"><span>${esc(S.config ? S.config.orgName : '')}</span>${statusChip()}</footer></div>`;
  } else if (promptKey) { const p = $('#prompt'); if (p && p.dataset.k !== promptKey) { p.dataset.k = promptKey; p.innerHTML = t2(promptKey); } }
}
function photoBox(staffId, cls) {
  const p = staffId && S.byId[staffId];
  return `<div class="k-photo ${cls || ''}">${p && p.thumb ? `<img src="${esc(p.thumb)}" alt="">` : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2"><circle cx="12" cy="9" r="5"/><path d="M3 22c1.5-5 5-7 9-7s7.5 2 9 7"/></svg>'}</div>`;
}
function showResult(kind, o) {
  setMode('result');
  S.resultAt = performance.now(); S.resultWho = ['IN', 'OUT', 'DUP'].indexOf(kind) >= 0 ? o.staffId : '';
  S.resultUntil = performance.now() + (kind === 'bad' ? 3500 : 4500);
  const cls = { IN: 'in', OUT: 'out', DUP: 'dup', bad: 'bad', ok: 'in', fail: 'bad' }[kind];
  const icon = { IN: '✓', OUT: '⇥', DUP: '⧉', bad: '✕', ok: '✓', fail: '✕' }[kind];
  app().innerHTML = `<div class="k-screen k-res ${cls}">${topBar()}
    <div class="k-body">${photoBox(o.staffId, kind === 'bad' ? 'dashed' : '')}
      <div class="k-text"><span class="k-status"><i aria-hidden="true">${icon}</i>${o.status}</span>
        <div class="k-name">${esc(o.name)}</div><div class="k-meta">${esc(o.meta || '')}</div>
        ${o.time ? `<div class="k-time">${esc(o.time)}</div>` : ''}${o.sub ? `<div class="k-sub">${o.sub}</div>` : ''}</div></div>
    <footer class="k-foot"><span class="langs">${o.foot || ''}</span>${o.chip || statusChip()}</footer></div>`;
  beep(kind);
}
function showSetup(msg) {
  setMode('setup');
  app().innerHTML = `<div class="k-setup"><div class="k-logo big"><img src="img/logo.png" alt="Marengo Asia Hospitals"></div>
    <h1>OutSource Connect · Tablet setup</h1><p>Enter the setup code from the console (Admin, then Tablet, then Add tablet).</p>
    <form id="setupForm" autocomplete="off"><input id="code" placeholder="TAB1-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX" autocapitalize="characters" spellcheck="false" aria-label="Setup code">
    <button type="submit">Connect</button></form><p class="err" id="setupErr">${esc(msg || '')}</p><p class="ver">Version ${VERSION}</p></div>`;
  $('#setupForm').onsubmit = async (e) => {
    e.preventDefault();
    unlockAudio();
    const c = L.parseSetupCode($('#code').value);
    if (!c) { $('#setupErr').textContent = 'That code is not complete. Check every group of 4 characters.'; return; }
    $('#setupErr').textContent = 'Connecting…';
    await net.saveCreds(c);
    try { await loadSaved(); await sync(true); start(); }
    catch (err) { await net.clearCreds(); $('#setupErr').textContent = err.code === 'NETWORK' ? 'No internet. Connect the tablet to Wi-Fi and try again.' : err.message; }
  };
}
function showLoading(step, total, msg) {
  setMode('loading');
  app().innerHTML = `<div class="k-setup"><div class="k-logo big"><img src="img/logo.png" alt=""></div><h1>Starting…</h1><div class="k-bar"><i style="width:${Math.round(step / total * 100)}%"></i></div><p>${esc(msg || '')}</p></div>`;
}
function showFatal(msg) {
  setMode('error');
  app().innerHTML = `<div class="k-setup"><div class="k-logo big"><img src="img/logo.png" alt=""></div><h1>Tablet problem</h1><p class="err">${esc(msg)}</p><p>Retrying in 30 seconds…</p></div>`;
  setTimeout(() => location.reload(), 30000);
}

// ---------- sound ----------
function unlockAudio() {
  try { if (!S.audio) S.audio = new (window.AudioContext || window.webkitAudioContext)(); if (S.audio.state !== 'running') S.audio.resume(); } catch (e) { /* no audio */ }
}
function beep(kind) {
  if (!S.audio || S.audio.state !== 'running') return;
  const seq = { IN: [[880, 0.12], [1320, 0.16]], ok: [[880, 0.12], [1320, 0.16]], OUT: [[660, 0.22]], DUP: [[600, 0.1], [600, 0.1]], bad: [[220, 0.35]], fail: [[220, 0.35]] }[kind] || [];
  let tt = S.audio.currentTime;
  seq.forEach(([f, d]) => {
    const o = S.audio.createOscillator(), g = S.audio.createGain();
    o.frequency.value = f; o.type = 'sine'; g.gain.setValueAtTime(0.25, tt); g.gain.exponentialRampToValueAtTime(0.001, tt + d);
    o.connect(g).connect(S.audio.destination); o.start(tt); o.stop(tt + d); tt += d + 0.05;
  });
}

// ---------- data ----------
/** Reply of an older server, or data saved by kiosk 3.2: same shape as the new one. */
function fromOld(d) {
  const faces = {};
  const roster = d.people.map((p) => { faces[p.staffId] = { v: 'old', d: p.descriptors }; if (p.thumb) S.thumbs[p.staffId] = { t: 'old', thumb: p.thumb }; return { i: p.staffId, n: p.name, d: p.dept, g: p.designation, f: 'Active', v: 'old', t: 'old', l: p.last ? [p.last.type, p.last.at] : undefined }; });
  return { v3: false, config: d.config, facesVersion: d.facesVersion, roster, faces };
}
/** Joins the server's list with the enrollments made here, so a person can punch before the upload is finished. */
function rebuild() {
  S.byId = {}; S.gallery = [];
  S.roster.forEach((r) => {
    const mine = S.local[r.i], f = mine || S.faces[r.i];
    if (!f || !f.d || !f.d.length) return;
    S.byId[r.i] = { staffId: r.i, name: r.n, dept: r.d, designation: r.g, thumb: (mine && mine.thumb) || (S.thumbs[r.i] || {}).thumb || '' };
    S.gallery.push({ staffId: r.i, descriptors: f.d });
  });
  S.people = Object.values(S.byId);
}
function applySync(d, startedAt) {
  if (!d.roster) d = fromOld(d);
  S.alike = d.alike || {}; S.v3 = d.v3 !== false; S.config = d.config; S.facesVersion = d.facesVersion;
  const old = S.faces; S.roster = d.roster; S.faces = {};
  d.roster.forEach((r) => {
    const f = d.faces[r.i] || (old[r.i] && old[r.i].v === r.v ? old[r.i] : null); // only changed faces are sent
    if (r.v && f) S.faces[r.i] = f;
    const mine = S.last[r.i];
    if (r.l && (!mine || r.l[1] >= mine.at)) S.last[r.i] = { type: r.l[0], at: r.l[1] };
    const loc = S.local[r.i];
    if (loc && loc.status === 'done' && startedAt > loc.doneAt) { // the server has it now (or it was removed in the console: then it goes here too)
      if (loc.thumb && r.t) { S.thumbs[r.i] = { t: r.t, thumb: loc.thumb }; kv.set('thumbs', S.thumbs); }
      delete S.local[r.i]; kv.set('local', S.local);
    }
  });
  rebuild();
}
let syncing = null;
async function sync(throwErrors) {
  if (!syncing) syncing = doSync().finally(() => { syncing = null; });
  try { return await syncing; } catch (e) { handleNetError(e); if (throwErrors) throw e; return null; }
}
async function doSync() {
  const have = {}; Object.keys(S.faces).forEach((id) => { have[id] = S.faces[id].v; });
  const t = performance.now(), d = await net.call('kiosk.sync', { v3: true, have }, 60000);
  applySync(d, t);
  await kv.set('srv', { v3: S.v3, config: S.config, facesVersion: S.facesVersion, roster: S.roster, faces: S.faces, alike: S.alike }); await kv.set('last', S.last);
  loadThumbs();
  return d;
}
let thumbing = false;
/** Face photos come later, a few at a time, while nobody is in front. Punching never waits for them. */
async function loadThumbs() {
  if (thumbing || !S.v3) return; thumbing = true;
  try {
    const known = {}; S.roster.forEach((r) => { known[r.i] = r.t; });
    Object.keys(S.thumbs).forEach((id) => { if (!known[id]) delete S.thumbs[id]; });
    for (;;) {
      const want = S.roster.filter((r) => r.t && !S.local[r.i] && (S.thumbs[r.i] || {}).t !== r.t).slice(0, 6).map((r) => r.i);
      if (!want.length) break;
      while (S.mode !== 'idle' && S.mode !== 'list') await sleep(2000);
      const r = await net.call('kiosk.thumbs', { ids: want }, 60000), vers = {}; S.roster.forEach((x) => { vers[x.i] = x.t; });
      want.forEach((id) => { const x = r.thumbs[id] || {}; S.thumbs[id] = { t: vers[id], thumb: x.thumb || '' }; if (S.byId[id] && x.thumb) S.byId[id].thumb = x.thumb; });
      await kv.set('thumbs', S.thumbs);
      await sleep(500);
    }
  } catch (e) { /* next sync tries again */ } finally { thumbing = false; }
}
function handleNetError(e) {
  if (e && (e.code === 'DEVICE_REVOKED' || e.code === 'DEVICE_AUTH')) { net.clearCreds().then(() => showSetup(e.message)); }
}

// ---------- recognition loop ----------
function resetPresence() { S.live.reset(); S.consensus.reset(); S.unknown = 0; S.who = null; S.twins = null; S.presenceAt = performance.now(); }

/*
 * One round of the face loop (v3.2, faster):
 *  - the first picture of a new face is used at once (no wasted round);
 *  - who it is and the live-face check run on the same pictures;
 *  - a very clear match punches on the first look; a borderline one needs 2 of 3 looks;
 *  - once the person is known, only the live-face check runs (quicker rounds), then one last look confirms the same face.
 */
const LOOKING = ['idle', 'scan', 'result', 'enroll', 'check']; // on every other screen the camera loop rests
async function tick() {
  const g = S.gen; // v3.3: a round that was given up as stuck must not act when it wakes up later
  if (LOOKING.indexOf(S.mode) < 0) return;
  if (S.mode === 'enroll') return S.enroll ? enrollTick(g) : showIdle();
  if (S.mode === 'check') return checkTick(g);
  if (S.mode === 'result') {
    if (performance.now() < S.resultUntil) return nextPerson(g);
    resetPresence(); showScan('look');
  }
  const f = await cam.closestFace(S.mode === 'idle');
  if (g !== S.gen) return;
  const now = performance.now();
  if (f) S.lastFaceAt = now;
  const minRatio = (S.config ? S.config.minFacePct : 16) / 100;
  if (!f || f.widthRatio < minRatio * 0.6) {
    if (S.mode === 'scan') { if (!S.lostAt) S.lostAt = now; if (now - S.lostAt > 1500) showIdle(); }
    return;
  }
  S.lostAt = 0;
  if (S.mode !== 'scan') { showScan('look'); resetPresence(); } // and carry on with this same picture
  if (f.widthRatio < minRatio) { showScan('closer'); return; }
  const cfg = S.config || {};
  if (!S.gallery.length) { showScan('look'); return; }
  const thr = cfg.threshold || 0.45, margin = cfg.margin || 0.06;
  if (cfg.liveness) S.live.feed({ ear: f.ear, yaw: f.yaw }, now);
  // 1. who is it?
  if (!S.who) {
    const desc = await cam.describe(f);
    if (g !== S.gen) return;
    const m = L.bestMatch(desc, S.gallery, thr, margin);
    const two = L.lookAlikes(m, S.alike[OSC.pairKey(m.staffId || '', m.secondId || '')], thr, margin, cfg.strongGap || 0.08);
    if (two) return askWho(two, m, f);
    if (m.ok && S.hold.check(m.staffId, performance.now())) { showScan('stepAway'); return; } // just enrolled: no punch by accident
    const pr = $('#prompt'); if (pr && pr.dataset.k === 'stepAway') showScan('look');
    if (m.ok && (S.cooldown[m.staffId] || 0) > performance.now()) return; // just punched: ignore quietly
    const winner = S.consensus.push(m.ok ? m.staffId : null, L.isStrong(m, thr, cfg.strongGap));
    if (!winner) {
      if (!m.ok && ++S.unknown >= 6) { S.unknown = 0; S.consensus.reset(); notRecognised(m); }
      return;
    }
    S.who = { staffId: winner, m, at: now, liveBefore: !cfg.liveness || !!S.live.passed() };
  }
  // 2. live-face check (only when switched on in Settings)
  if (cfg.liveness && !S.live.passed()) {
    showScan(now - S.presenceAt > 6000 ? 'blinkMore' : 'blink');
    if (now - S.who.at > 15000) resetPresence(); // start again
    return;
  }
  // 3. the check passed after the person was recognised: one last look must still be the same person
  let m = S.who.m;
  if (!S.who.liveBefore) {
    const m2 = L.bestMatch(await cam.describe(f), S.gallery, thr, margin);
    if (g !== S.gen) return;
    if (!m2.ok || m2.staffId !== S.who.staffId) { resetPresence(); return; }
    m = m2;
  }
  return punch(S.who.staffId, m, f);
}
/** v3.4: two people too alike (brothers, similar looks). After 3 such looks the tablet asks, instead of guessing or refusing. */
function askWho(two, m, f) {
  const now = performance.now(), cfg = S.config || {}, key = OSC.pairKey(two[0], two[1]);
  if (two.some((id) => S.hold.check(id, now))) return showScan('stepAway');
  if (two.some((id) => (S.cooldown[id] || 0) > now)) return; // one of them has just punched
  S.consensus.push(null, false);
  if (!S.twins || S.twins.key !== key) S.twins = { key, n: 0 };
  if (++S.twins.n < 3) return;
  if (cfg.liveness && !S.live.passed()) return showScan('blink');
  const photo = cam.thumbnail(f, 240, 0.8, 0.6), live = S.live.passed();
  setMode('who');
  app().innerHTML = `<div class="k-screen k-who">${topBar()}<h1>${t2('whoAreYou')}</h1><div class="k-two">${two.slice().sort().map((id) => { const p = S.byId[id]; return `<button data-w="${esc(id)}">${photoBox(id, 'mid')}<b>${esc(p.name)}</b><span>${esc(id)} · ${esc(p.dept)}</span></button>`; }).join('')}</div>
    <footer class="k-foot"><button class="kb" id="nm">${t2('notMe')}</button><span></span></footer></div>`;
  const g = S.gen, mine = () => S.mode === 'who' && S.gen === g;
  document.querySelectorAll('[data-w]').forEach((b) => { b.onclick = () => { if (mine()) { const id = b.dataset.w, other = two.find((x) => x !== id);
    punch(id, { staffId: id, distance: id === m.staffId ? m.distance : m.secondDistance }, f, { picked: [other], photo, live }); S.cooldown[other] = performance.now() + 15000; } }; });
  $('#nm').onclick = () => { if (mine()) { resetPresence(); notRecognised(m, photo); } };
  setTimeout(() => { if (mine()) { resetPresence(); showIdle(); } }, 12000); // nobody tapped
}
/** While a result is shown: the next person in the queue is served at once instead of looking at somebody else's screen. */
async function nextPerson(g) {
  if (!S.resultWho || performance.now() - S.resultAt < 1200 || !S.gallery.length) return;
  const cfg = S.config || {}, f = await cam.closestFace();
  if (g !== S.gen || !f || f.widthRatio < (cfg.minFacePct || 16) / 100) return;
  const m = L.bestMatch(await cam.describe(f), S.gallery, cfg.threshold || 0.45, cfg.margin || 0.06);
  if (g !== S.gen || S.mode !== 'result' || !m.ok || m.staffId === S.resultWho || (S.cooldown[m.staffId] || 0) > performance.now()) return;
  resetPresence(); showScan('look');
}

async function punch(staffId, m, face, chosen) {
  const p = S.byId[staffId], cfg = S.config, live = S.live.passed();
  if (!p) return showIdle(); // removed in the console a moment ago
  const now = Math.round(net.serverNow());
  const d = L.decideType(S.last[staffId], now, cfg.dupWindowMin, cfg.newInAfterHours);
  const took = performance.now() - S.presenceAt; // face seen -> punch, for the Tablet page
  S.diag.punches++;
  if (!chosen) { S.diag.lastPunchMs = Math.round(took); S.diag.punchMs = Math.round(S.diag.punchMs ? S.diag.punchMs * 0.8 + took * 0.2 : took); }
  S.cooldown[staffId] = performance.now() + 15000;
  resetPresence();
  const timeOf = (ms) => { const x = new Date(ms + 19800000); return OSC.fmtTime12(x.getUTCHours(), x.getUTCMinutes()); };
  const meta = `${staffId} · ${p.dept} · ${p.designation}`;
  if (d.kind === 'DUP') {
    showResult('DUP', { staffId, name: p.name, status: t2('dup'), meta: `${staffId} · ${d.last.type} was recorded`, time: timeOf(d.last.at), sub: t2('noNeed'), foot: t2('dup') });
    return;
  }
  const rec = { punchId: L.uuid(), staffId, type: d.kind, at: now, deviceTime: Date.now(), distance: m.distance, liveness: (chosen ? chosen.live : live) || (cfg.liveness ? 'none' : 'off'),
    offline: !navigator.onLine };
  if (chosen) rec.picked = chosen.picked; // the server marks this punch, so that somebody can compare the photo
  // v3.3: the punch goes alone (tiny, instant); its photo (face and shoulders) follows when there is time
  const photo = chosen ? chosen.photo : cam.thumbnail(face, 240, 0.8, 0.6);
  if (S.v3) rec.photoLater = true; else rec.photo = photo;
  S.last[staffId] = { type: d.kind, at: now };
  S.lastPunchAt = OSC.nowISTString(now);
  await queue.add({ id: rec.punchId, kind: 'punch', at: now, payload: rec });
  if (S.v3) queue.add({ id: 'ph-' + rec.punchId, kind: 'photo', at: now, payload: { punchId: rec.punchId, staffId, at: now, photo } });
  kv.set('last', S.last);
  const chip = navigator.onLine ? statusChip() : '<span class="k-chip">○ Saved on tablet · will sync</span>';
  if (d.kind === 'IN') showResult('IN', { staffId, name: p.name, status: t2('inOk'), meta, time: timeOf(now), foot: t2('welcome'), chip });
  else {
    // hours under the attendance rules (same engine as the server); the final figure can still change after review
    let hrs = L.elapsedText(now - d.last.at);
    if (cfg.rules && window.OSCRules) { const r = window.OSCRules.computeDuty(d.last.at, now, window.OSCRules.normalise(cfg.rules).rules); if (r.hours != null) hrs = r.hours.toFixed(2) + ' hrs'; }
    showResult('OUT', { staffId, name: p.name, status: t2('outOk'), meta, time: timeOf(now), sub: `This duty: ${hrs} · IN ${timeOf(d.last.at)}`, foot: t2('thanks'), chip });
  }
  flushSoon();
}

function notRecognised(m, photo) {
  showResult('bad', { name: TXT.tryAgain[0], status: t2('notRec'), meta: TXT.stepCloser[0], sub: `<span class="hi">${esc(TXT.tryAgain[1])}</span>`, foot: 'Photo saved for review' });
  const now = Date.now();
  if (now - S.lastUnrecAt < 60000) return; // at most one photo a minute
  S.lastUnrecAt = now;
  const id = L.uuid();
  queue.add({ id, kind: 'unrec', at: now, payload: { id, at: Math.round(net.serverNow()), photo: photo || cam.snapshot(360, 0.6), bestStaffId: m.staffId || '', bestDistance: m.distance } }).then(flushSoon);
}

// ---------- enrollment (v3.3: everything happens on the tablet, nothing waits for the server) ----------
/** req: {staffId, name, dept, mode: 'enroll'|'sample', source: 'station'|'console', reqId?} */
function beginEnroll(req) {
  S.enroll = { req, phase: 'capture', cap: L.Capture(5), thumb: '', shots: [], startedAt: performance.now(), lastShot: 0, hint: '', hintAt: 0, same: null, doubts: [] };
  if (req.source === 'console' && !req.told) { req.told = true; net.call('kiosk.enrollStart', { reqId: req.reqId }).catch(() => {}); }
  setMode('enroll');
  app().innerHTML = `<div class="k-screen k-enroll">${topBar('Enrollment')}
    <div class="k-en"><div class="k-stage small"><div class="k-ring"></div></div>
      <div><h3>${t2('enrolling')}</h3><div class="k-name">${esc(req.name)}</div><div class="k-meta">${esc(req.staffId)}${req.mode === 'sample' ? ' · more pictures' : ''}</div>
      <div class="k-frames">${'<i></i>'.repeat(5)}</div><div class="k-hint" id="hint"></div></div></div>
    <footer class="k-foot"><span>One person in front of the tablet. Others wait 2 metres away.</span><button class="kb" id="enc">Cancel</button></footer></div>`;
  $('#enc').onclick = () => station.captureStopped('Cancelled');
  enrollHint('straight');
}
/** Changes only the small texts, so the Cancel button always reacts. A message stays at least 0.7 s, to be readable. */
function enrollHint(key, important) {
  const e = S.enroll, el = $('#hint'); if (!e || !el) return;
  const now = performance.now();
  if (e.hint !== key && (important || now - e.hintAt > 700)) { e.hint = key; e.hintAt = important ? now + 900 : now; el.innerHTML = t2(key); }
  const n = e.cap.count(); document.querySelectorAll('.k-frames i').forEach((x, i) => { x.className = i < n ? 'f' : ''; });
}
async function enrollTick(g) {
  const e = S.enroll, cfg = S.config || {}, age = performance.now() - e.startedAt;
  if (age > 60000) return station.captureStopped(e.hint && TXT[e.hint] ? TXT[e.hint][0] + '.' : 'No clear face in one minute.');
  const f = await cam.closestFace(), now = performance.now();
  if (g !== S.gen || S.enroll !== e) return;
  if (!e.cap.see(f, now)) { e.shots = []; if (f) return enrollHint('changed', true); }
  if (!f) return enrollHint('straight');
  if (f.otherRatio > 0.4) return enrollHint('onlyOne', true); // a second person close to the camera: wait
  const lim = age > 8000 ? LIMITS_EASY : LIMITS;
  const q = Object.assign({ faceWidthRatio: f.widthRatio, score: f.score, yaw: f.yaw, roll: f.roll }, cam.quality(f));
  const problem = L.enrollProblem(q, lim);
  if (problem) return enrollHint(problem);
  if (now - e.lastShot < 220) return;
  e.lastShot = now;
  const thumb = cam.thumbnail(f, 160), pic = cam.thumbnail(f, 240, 0.35, 0.82); // the photos and the face numbers come from the same moment
  const desc = L.packDescriptor(await cam.describe(f));
  if (g !== S.gen || S.enroll !== e) return;
  const shot = { desc, sharp: q.sharpness, thumb, pic, q: { b: Math.round(q.brightness), s: Math.round(q.sharpness), w: L.round4(q.faceWidthRatio) } };
  const r = e.cap.add(shot);
  if (r === 'changed') { e.shots = [shot]; return enrollHint('changed', true); }
  e.shots.push(shot);
  enrollHint('goOn');
  if (r !== 'full') return;
  e.thumb = e.shots[e.cap.best()].thumb;
  // already enrolled under another name? Same rule as on the server (OSC.faceCompare): most pictures must match clearly.
  const found = OSC.faceCompare(e.cap.samples(), S.gallery.filter((x) => x.staffId !== e.req.staffId), cfg.threshold || 0.45, cfg.strongGap || 0.08);
  e.same = found.find((x) => x.level === 'same' && S.alike[OSC.pairKey(e.req.staffId, x.staffId)] !== 2) || null;
  e.doubts = found.filter((x) => x !== e.same).slice(0, 3);
  station.review();
}
/** "Yes, save": active on this tablet at once, uploaded in the background. */
async function saveEnroll(e) {
  const q = e.req, id = L.uuid(), samples = e.cap.samples(), at = Math.round(net.serverNow());
  const rec = { id, staffId: q.staffId, mode: q.mode, descriptors: samples, thumb: e.thumb, quality: e.shots.map((x) => x.q), at };
  if (e.doubts.length) { rec.confirmed = e.doubts.map((x) => x.staffId); rec.confirmed.forEach((x) => { const k = OSC.pairKey(q.staffId, x); S.alike[k] = S.alike[k] || 1; }); }
  if (q.reqId) { rec.reqId = q.reqId; S.doneReq[q.reqId] = 1; }
  const cur = q.mode === 'sample' ? ((S.local[q.staffId] || S.faces[q.staffId] || {}).d || []) : [];
  S.local[q.staffId] = { id, d: cur.concat(samples), thumb: e.thumb, status: 'waiting' };
  delete S.failed[q.staffId];
  S.hold.add(q.staffId, performance.now() + 60000); // no punch for 60 s and until the person has stepped away
  rebuild();
  await queue.add({ id, kind: 'enroll', at, payload: rec });
  await kv.set('local', S.local); kv.set('failed', S.failed);
  flushSoon();
  // the 5 pictures follow later, like punch photos: kept so that another face model can be used one day without calling staff again
  joinPics(e.shots.map((x) => x.pic)).then((photo) => queue.add({ id: 'pc-' + id, kind: 'pics', at, payload: { id, reqId: q.reqId, photo } })).catch(() => {});
}
async function joinPics(list) {
  const c = document.createElement('canvas'), s = 240; c.width = s * list.length; c.height = s;
  for (let i = 0; i < list.length; i++) { const im = new Image(); im.src = list[i]; await im.decode(); c.getContext('2d').drawImage(im, i * s, 0, s, s); }
  return c.toDataURL('image/jpeg', 0.82);
}
/** The server's answer to an enrollment. */
async function onEnroll(item, res) {
  const id = item.payload.staffId, loc = S.local[id];
  if (loc && loc.id === item.id) {
    if (res.status === 'Done') { loc.status = 'done'; loc.doneAt = performance.now(); }
    else { delete S.local[id]; S.failed[id] = res.message || 'refused by the server'; }
  }
  await kv.set('local', S.local); await kv.set('failed', S.failed);
  rebuild();
  sync();
}
function failConsole(q, message) { S.doneReq[q.reqId] = 1; const id = L.uuid(); queue.add({ id, kind: 'enrollFail', at: Date.now(), payload: { reqId: q.reqId, message } }).then(flushSoon); }
function showEnrolled(q) { showResult('ok', { staffId: q.staffId, name: q.name, status: t2('enrolled'), meta: q.staffId, sub: t2('notCounted'), foot: t2('stepAway') }); }
function showStopped(q, message) { showResult('fail', { staffId: q.staffId, name: q.name, status: 'Enrollment stopped', meta: message, foot: 'It can be started again from the console' }); }
async function checkTick(g) {
  const cfg = S.config || {}, f = await cam.closestFace();
  if (g !== S.gen || S.mode !== 'check') return;
  const rows = [];
  if (!f) rows.push(['Face', 'No face found', 'bad']);
  else {
    const q = Object.assign({ faceWidthRatio: f.widthRatio, score: f.score, yaw: f.yaw, roll: f.roll }, cam.quality(f)), p = L.enrollProblem(q, LIMITS);
    const m = S.gallery.length ? L.bestMatch(await cam.describe(f), S.gallery, cfg.threshold || 0.45, cfg.margin || 0.06) : null;
    if (g !== S.gen || S.mode !== 'check') return;
    rows.push(['Picture', p ? TXT[p][0] : 'Good', p ? 'warn' : 'ok'], ['Face size', Math.round(f.widthRatio * 100) + '% of the picture'], ['Light on the face', Math.round(q.brightness) + ' (good: 55 to 215)'], ['Sharpness', Math.round(q.sharpness) + ' (good: over 25)']);
    if (m) rows.push(['Closest person', m.staffId + ' ' + (S.byId[m.staffId] || {}).name + ' · distance ' + m.distance.toFixed(2) + (m.ok ? '' : m.reason === 'far' ? ' (too far: not recognised)' : ' (two people too alike)'), m.ok ? 'ok' : 'warn']);
  }
  const n = S.counts || { main: 0, photos: 0 };
  rows.push(['Speed', 'finding ' + Math.round(cam.stats.detectMs) + ' ms · recognising ' + Math.round(cam.stats.recogMs) + ' ms · ' + S.backend], ['Camera', cam.stats.camRes], ['Internet', navigator.onLine ? 'Online' : 'Offline', navigator.onLine ? 'ok' : 'warn'],
    ['Waiting to upload', n.main + ' punches and enrollments, ' + n.photos + ' photos'], ['App', 'v' + VERSION + ' · ' + S.gallery.length + ' faces' + (S.diag.reloadReason ? ' · last restart: ' + S.diag.reloadReason : '')]);
  station.checkValues(rows);
}
const station = createStation({ S, setMode, showIdle, topBar, t2, restartApp, beginEnroll, saveEnroll, failConsole, showEnrolled, showStopped,
  photoOf: (id) => { const p = S.byId[id]; return p && p.thumb ? `<img src="${esc(p.thumb)}" alt="">` : '<span>No photo here yet</span>'; } });

// ---------- background jobs ----------
let flushTimer = null, photoTimer = null, polling = false;
const uploadPhotos = () => net.flushPhotos(() => navigator.onLine).catch(handleNetError).finally(updateQueueChip);
function flushSoon() {
  clearTimeout(flushTimer); flushTimer = setTimeout(() => net.flush(onEnroll).catch(handleNetError).finally(updateQueueChip), 200);
  clearTimeout(photoTimer); photoTimer = setTimeout(uploadPhotos, 6000); // photos wait until the rush is over
}
async function updateQueueChip() { S.counts = await queue.counts(); const n = S.counts.main, el = document.querySelector('[data-q]'); if (el) el.textContent = n ? n + ' waiting to sync' : ''; }
const doneCmd = () => { try { return localStorage.getItem('osc.k.cmd') || undefined; } catch (e) { return undefined; } };
async function poll() {
  if (!navigator.onLine || polling) return;
  polling = true;
  try {
    const last = doneCmd(), r = await net.call('kiosk.poll', { done: last });
    if (r.cmd && r.cmd.kind === 'restart' && r.cmd.id !== last) { // "Restart tablet app" in the console
      try { localStorage.setItem('osc.k.cmd', r.cmd.id); } catch (e) { return; } // without this note it would restart again and again
      return restartApp('restart asked from the console');
    }
    if (r.facesVersion !== S.facesVersion) sync();
    const q = r.enroll, free = ['idle', 'scan', 'result'].indexOf(S.mode) >= 0 && !S.enroll;
    if (q && free && !S.doneReq[q.reqId] && ['Requested', 'InProgress'].includes(q.status)) beginEnroll({ staffId: q.staffId, name: q.name, mode: q.mode, reqId: q.reqId, source: 'console' });
    if (S.enroll && S.enroll.req.source === 'console' && (!q || q.reqId !== S.enroll.req.reqId)) station.close(); // cancelled in the console
  } catch (e) { handleNetError(e); } finally { polling = false; }
}
async function heartbeat() {
  let battery = null, charging = null;
  try { if (navigator.getBattery) { const b = await navigator.getBattery(); battery = Math.round(b.level * 100); charging = b.charging; } } catch (e) { /* not available */ }
  try {
    const n = await queue.counts();
    await net.call('kiosk.heartbeat', { battery, charging, queueSize: n.main, cameraOk: cam.cameraOk(), appVersion: VERSION, backend: S.backend,
      lastPunchAt: S.lastPunchAt, userAgent: navigator.userAgent.slice(0, 180),
      diag: { uptimeMin: performance.now() / 60000, loopStalls: S.diag.loopStalls, camRestarts: S.diag.camRestarts, reloadReason: S.diag.reloadReason, recogMs: cam.stats.recogMs,
        detectMs: cam.stats.detectMs, tensors: cam.tensors(), faces: S.gallery.length, camRes: cam.stats.camRes, punchMs: S.diag.punchMs, lastPunchMs: S.diag.lastPunchMs, punches: S.diag.punches, liveness: !!(S.config && S.config.liveness), photoQ: n.photos, enrollQ: n.enroll, lastLoopSec: S.loopAt ? (performance.now() - S.loopAt) / 1000 : null } });
  } catch (e) { handleNetError(e); }
}
async function watchdog() {
  if (document.visibilityState !== 'visible') return; // the screen is off: nothing to check
  const now = performance.now();
  station.idleCheck();
  // 1. the face loop must keep going round (it can get stuck inside the graphics chip after the screen sleeps)
  if (S.loopAt && now - S.loopAt > 20000 && now - S.visibleAt > 20000 && S.mode !== 'setup' && S.mode !== 'error') return restartApp('face loop stopped');
  // 2. the camera must deliver moving pictures
  if (cam.cameraOk()) { S.camFails = 0; return; }
  S.camFails++;
  if (S.camFails >= 2) {
    S.diag.camRestarts++;
    try { await cam.startCamera($('#cam')); } catch (e) { /* retry next time */ }
  }
  if (S.camFails >= 5) restartApp('camera not delivering pictures');
}
function everyMinute() {
  const c = new Date(net.serverNow() + 19800000), hm = OSC.pad(c.getUTCHours()) + ':' + OSC.pad(c.getUTCMinutes());
  const quiet = (S.mode === 'idle' || S.mode === 'scan') && !S.enroll && performance.now() > 120000 && performance.now() - S.lastFaceAt > 120000;
  if (S.config && hm === S.config.reloadTime && quiet) return restartApp('daily refresh');
  // memory slowly filling up inside the face models: refresh when nobody is at the tablet
  const n = cam.tensors();
  if (S.tensorBase && n > S.tensorBase + 400) S.needReload = S.needReload || 'memory clean-up';
  // recognition became much slower than when the app started (graphics chip tired): refresh when nobody is in front
  const det = cam.stats.detectMs;
  if (!S.detectBase && performance.now() > 300000 && det) S.detectBase = det;
  if (S.detectBase && det > Math.max(400, 3 * S.detectBase)) S.needReload = S.needReload || 'recognition slowed down';
  if (S.needReload && quiet) return restartApp(S.needReload);
  driftClock();
  if (++minutes % 60 === 0 && swReg) swReg.update().catch(() => {}); // new app version? (installed when nobody is in front)
}
let minutes = 0, swReg = null;
/** Screen back on, or the app brought to the front again: wake the camera and the loop. */
async function resume(why) {
  if (document.visibilityState !== 'visible' || !started) return;
  keepAwake();
  S.loopAt = performance.now(); S.visibleAt = S.loopAt; S.camFails = 0;
  const hiddenFor = S.hiddenAt ? performance.now() - S.hiddenAt : 0; S.hiddenAt = 0;
  await cam.resumeVideo();
  if (!cam.cameraOk() || hiddenFor > 60000) { S.diag.camRestarts++; try { await cam.startCamera($('#cam')); } catch (e) { /* watchdog retries */ } }
  if (['idle', 'scan', 'result'].indexOf(S.mode) >= 0) { resetPresence(); showIdle(); }
  void why;
}
function driftClock() { const d = $('#drift'); if (d) d.style.transform = `translate(${Math.round((Math.random() - 0.5) * 30)}vw, ${Math.round((Math.random() - 0.5) * 30)}vh)`; }
function tickClock() {
  const c = clockParts();
  document.querySelectorAll('[data-clock]').forEach((el) => { el.textContent = c.time; });
  document.querySelectorAll('[data-clockshort]').forEach((el) => { el.textContent = c.short; });
}
async function keepAwake() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible' && (!S.wake || S.wake.released)) {
      S.wake = await navigator.wakeLock.request('screen');
      S.wake.addEventListener('release', () => { if (document.visibilityState === 'visible') setTimeout(keepAwake, 1000); });
    }
  } catch (e) { /* not allowed now */ }
}

// ---------- start ----------
let started = false;
async function loadSaved() {
  S.last = (await kv.get('last')) || {}; S.local = (await kv.get('local')) || {}; S.failed = (await kv.get('failed')) || {}; S.thumbs = (await kv.get('thumbs')) || {};
  const open = (await queue.some(['enroll'], 500)).map((x) => x.id);
  Object.keys(S.local).forEach((id) => { // times start again at 0 after a restart; an upload that is no longer waiting is on the server already
    if (S.local[id].status === 'done') S.local[id].doneAt = -1; else if (open.indexOf(S.local[id].id) < 0) delete S.local[id];
  });
  const c = (await kv.get('srv')) || (await kv.get('sync')); // "sync": saved by kiosk 3.2
  if (c) applySync(c, -2);
}
async function start() {
  if (started) { showIdle(); return; } // set up again after the tablet was removed in the console
  started = true;
  const tooLong = setTimeout(() => restartApp('start took too long'), 240000);
  try {
    showLoading(1, 6, 'Loading face models');
    S.backend = await cam.loadModels((n) => showLoading(n + 1, 6, 'Loading face models'));
    showLoading(5, 6, 'Starting camera');
    await cam.startCamera($('#cam'));
    await cam.warmUp();
    S.tensorBase = cam.tensors();
    cam.onGraphicsLost(() => restartApp('graphics reset by the tablet'));
  } catch (e) {
    started = false; clearTimeout(tooLong);
    return showFatal(e && e.name === 'NotAllowedError' ? 'Camera permission is blocked. Allow the camera for this site in Chrome settings.' : 'Could not start: ' + (e.message || e));
  }
  showLoading(6, 6, 'Getting staff list');
  clearTimeout(tooLong);
  if (!S.config) await loadSaved();
  // v3.3: with a saved list the tablet is ready at once and asks the server afterwards; only the very first start waits
  if (S.config) sync(); else await sync();
  if (!S.config) return showFatal('No staff list on this tablet yet and no internet. Connect to Wi-Fi.');
  keepAwake();
  showIdle();
  setInterval(poll, 15000); setInterval(heartbeat, 180000); setInterval(watchdog, 5000); setInterval(everyMinute, 60000);
  setInterval(() => net.flush(onEnroll).catch(handleNetError).then(uploadPhotos), 30000);
  setInterval(tickClock, 1000);
  setInterval(() => { if (S.mode === 'idle') sync(); }, 30 * 60000);
  heartbeat(); flushSoon(); poll();
  for (;;) {
    const t0 = performance.now();
    S.loopAt = t0;
    if (document.visibilityState !== 'visible') { await sleep(1000); continue; } // screen off: rest, resume() wakes the camera
    // one round must not take more than 8 seconds; a stuck round is abandoned (twice in a row = restart the app)
    const r = await Promise.race([tick().then(() => 'ok', (e) => { console.error(e); return 'error'; }), sleep(8000).then(() => 'stuck')]);
    if (r === 'stuck') {
      S.gen++; S.diag.loopStalls++; S.stallsInRow++;
      if (S.stallsInRow >= 2) { restartApp('face loop stuck'); return; }
      try { await cam.startCamera($('#cam')); S.diag.camRestarts++; } catch (e) { /* watchdog retries */ }
      continue;
    }
    S.stallsInRow = 0;
    const wait = S.mode === 'idle' ? 200 : 30; // v3.2: looks for a face 5 times a second while waiting
    await sleep(Math.max(10, wait - (performance.now() - t0)));
  }
}

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') resume('visible'); else S.hiddenAt = performance.now(); });
window.addEventListener('pageshow', (e) => { if (e.persisted) resume('pageshow'); });
window.addEventListener('focus', () => { if (S.loopAt && performance.now() - S.loopAt > 5000) resume('focus'); });
document.addEventListener('pointerdown', unlockAudio, { passive: true });
window.addEventListener('online', () => { flushSoon(); poll(); });
document.addEventListener('contextmenu', (e) => e.preventDefault());
if ('serviceWorker' in navigator) {
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had) S.needReload = S.needReload || 'new app version'; }); // used when nobody is in front
  navigator.serviceWorker.register('sw.js').then((r) => { swReg = r; }).catch(() => {});
}
window.__kiosk = { S, showResult, showIdle, showScan, showSetup, t2, VERSION, face: cam.testHooks, station, sync, poll, rebuild, queue }; // used by the automated screen test

(async function boot() {
  const c = await net.loadCreds();
  if (!c) showSetup(); else start();
})();
