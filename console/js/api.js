/* API client for the Apps Script web app.
 * Speed (v6.1, v6.2):
 *  - reads asked for at about the same time travel together in ONE request ("batch"), so Google's start-up wait is paid once;
 *  - pages you have opened are remembered in this browser (also after closing it, and after the session expires) and drawn
 *    at once, then refreshed quietly. They are forgotten on Sign out, or when a different user signs in;
 *  - after you save something, only the pages that save can change wait (up to 2.5 s) for fresh data;
 *  - background loading (prefetch) travels in its own small requests, side by side, and never holds up the page on screen.
 */
const KEY = 'osc.session';

export const session = {
  get() { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { return null; } },
  set(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* private mode */ } },
  clear() { try { localStorage.removeItem(KEY); } catch (e) { /* ignore */ } }
};

/** Last request timing, shown in the user menu: total wait vs. time our server code used. */
export const timing = { last: null };

export class ApiError extends Error {
  constructor(code, message, fields) { super(message); this.code = code; this.fields = fields || null; }
}

let onAuthLost = () => {};
export function setAuthLostHandler(fn) { onAuthLost = fn; }

function apiUrl() {
  const url = (window.OSC_CONFIG || {}).apiUrl;
  if (!url || url.indexOf('script.google.com') < 0) throw new ApiError('CONFIG', 'The server address is not set. Put the Apps Script web app URL in config.js.');
  return url;
}
async function post(body) {
  const url = apiUrl();
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), redirect: 'follow' });
  } catch (e) {
    throw new ApiError('NETWORK', navigator.onLine ? 'Could not reach the server. Check the internet and try again.' : 'You are offline. Connect to the internet and try again.');
  }
  try { return await res.json(); } catch (e) { throw new ApiError('NETWORK', 'The server sent an unexpected reply. If you just deployed, check the web app access is set to "Anyone".'); }
}
function toError(action, e) {
  const err = new ApiError(e.code, e.message, e.fields);
  if (action !== 'auth.login' && action !== 'auth.changePassword') {
    // v6.2: an expired session keeps the remembered pages (Sign out, or another user signing in, clears them)
    if (err.code === 'AUTH') { session.clear(); onAuthLost(err); }
    if (err.code === 'MUST_CHANGE_PASSWORD') onAuthLost(err);
  }
  return err;
}

// actions that only look or download: they change nothing, so no page needs refreshing after them
const NO_CHANGE = ['ping', 'auth.login', 'auth.me', 'auth.logout', 'auth.changePassword', 'meta.bootstrap', 'system.health', 'system.integrity', 'system.speed',
  'jobs.status', 'email.log', 'email.preview', 'face.enrollStatus', 'month.whatIfRules', 'month.file', 'month.compare', 'rules.preview', 'punches.photo', 'face.check', 'face.pics', 'devices.restart'];
// v6.2: which remembered pages a save can change ("x." = every page starting with x.). Anything not listed: all pages.
const AFFECTS = [
  [/^(staff|face)\./, ['staff.', 'face.', 'home.summary', 'dashboard', 'duties.list', 'exceptions.list', 'month.', 'punches.', 'unrecognised.list']],
  [/^(companies|rates)\./, ['companies.', 'staff.', 'home.summary', 'dashboard', 'month.']],
  [/^(decide|fix|exceptions|penalties|deductions|duties)\./, ['exceptions.list', 'duties.list', 'decide.list', 'penalties.list', 'deductions.list', 'dashboard', 'month.', 'punches.', 'unrecognised.list']],
  [/^unrecognised\./, ['unrecognised.list', 'dashboard', 'punches.', 'exceptions.list']],
  [/^month\./, ['month.', 'dashboard']],
  [/^devices\./, ['devices.list', 'dashboard']],
  [/^users\./, ['users.']]
];
export function affectedBy(action) { const a = AFFECTS.find(([re]) => re.test(action)); return a ? a[1] : ['*']; }
function touches(list, readAction) { return list.indexOf('*') >= 0 || list.some((p) => (p.endsWith('.') ? readAction.indexOf(p) === 0 : readAction === p)); }

/** One action, sent on its own (used for every save). */
export async function api(action, data) {
  const s = session.get();
  const t0 = performance.now();
  const body = await post({ action, data: data || {}, token: s ? s.token : undefined });
  timing.last = { action, totalMs: Math.round(performance.now() - t0), serverMs: body.ms || 0, cached: !!body.cached };
  if (body.ok && READS.indexOf(action) < 0 && NO_CHANGE.indexOf(action) < 0) markStale(affectedBy(action)); // something was saved
  if (body.ok) return body.data;
  throw toError(action, body.error);
}

// ---------- reads travel together ----------
const READS = ['staff.list', 'staff.get', 'companies.list', 'companies.get', 'departments.list', 'users.list', 'users.loginLog', 'settings.list',
  'audit.recent', 'punches.byDate', 'punches.range', 'duties.list', 'exceptions.list', 'rules.list', 'dashboard', 'penalties.list', 'deductions.list', 'decide.list',
  'unrecognised.list', 'devices.list', 'home.summary', 'face.thumb', 'face.summary', 'month.status', 'month.preview', 'month.bills', 'month.compare', 'meta.reasonCodes'];
let waiting = [], timer = null;
function read(action, data) {
  return new Promise((resolve, reject) => {
    waiting.push({ action, data: data || {}, resolve, reject });
    if (waiting.length >= 12) sendWaiting();
    else if (!timer) timer = setTimeout(sendWaiting, 15);
  });
}
function sendWaiting() {
  clearTimeout(timer); timer = null;
  const list = waiting; waiting = [];
  if (!list.length) return;
  if (list.length === 1) { const x = list[0]; api(x.action, x.data).then(x.resolve, x.reject); return; }
  sendBatch(list);
}
async function sendBatch(list, quiet) {
  const s = session.get(), t0 = performance.now();
  try {
    const body = await post({ action: 'batch', items: list.map((x) => ({ action: x.action, data: x.data })), token: s ? s.token : undefined });
    if (!quiet) timing.last = { action: list.length + ' pages together', totalMs: Math.round(performance.now() - t0), serverMs: body.ms || 0 };
    if (!body.ok) { const err = toError('batch', body.error); list.forEach((x) => x.reject(err)); return; }
    list.forEach((x, i) => { const r = body.data[i]; if (r && r.ok) x.resolve(r.data); else x.reject(toError(x.action, (r && r.error) || { code: 'INTERNAL', message: 'No answer' })); });
  } catch (e) { list.forEach((x) => x.reject(e)); }
}
/** Empty filters are left out, so "no filter" is the same remembered page however a screen writes it. */
function tidy(data) {
  const o = {};
  Object.keys(data || {}).sort().forEach((k) => { const v = data[k]; if (v !== '' && v != null) o[k] = v; });
  return o;
}

// ---------- remembered page data (memory + this browser's storage) ----------
const STORE = 'osc.rc:', INDEX = 'osc.rc.index', WROTE = 'osc.rc.wrote', OWNER = 'osc.rc.owner', BUDGET = 3500000;
const memo = new Map(), inflight = new Map();
let onStale = () => {};
export function setStaleHandler(fn) { onStale = fn; }
function who() { const s = session.get(); return s && s.user ? s.user.username : ''; }
const actionOf = (key) => key.split(' ')[1] || '';
function lastSave() { try { return JSON.parse(localStorage.getItem(WROTE) || 'null') || { at: 0, pages: [] }; } catch (e) { return { at: 0, pages: [] }; } }
function markStale(pages) {
  memo.forEach((v, k) => { if (touches(pages, actionOf(k))) v.stale = true; });
  try { localStorage.setItem(WROTE, JSON.stringify({ at: Date.now(), pages })); } catch (e) { /* ignore */ }
}
function stored(key) {
  try {
    const raw = localStorage.getItem(STORE + key); if (!raw) return null;
    const v = JSON.parse(raw);
    // changed by a save in the last minute (e.g. save, then page reload): wait briefly for fresh data
    const w = lastSave();
    v.stale = v.at < w.at && Date.now() - w.at < 60000 && touches(w.pages || ['*'], actionOf(key));
    v.old = Date.now() - v.at > 12 * 3600000; // from yesterday: wait a little for fresh data, then show it anyway
    return v;
  } catch (e) { return null; }
}
function keep(key, data) {
  const v = { at: Date.now(), data };
  memo.set(key, v);
  try {
    const raw = JSON.stringify(v);
    if (raw.length > 600000) return;
    let idx = JSON.parse(localStorage.getItem(INDEX) || '[]').filter((k) => k !== key);
    idx.push(key);
    let total = idx.reduce((a, k) => a + (k === key ? raw.length : (localStorage.getItem(STORE + k) || '').length), 0);
    while (total > BUDGET && idx.length > 1) { const old = idx.shift(); total -= (localStorage.getItem(STORE + old) || '').length; localStorage.removeItem(STORE + old); }
    localStorage.setItem(STORE + key, raw);
    localStorage.setItem(INDEX, JSON.stringify(idx));
  } catch (e) { /* storage full or blocked: memory only */ }
}
export function clearRemembered() {
  memo.clear();
  try { JSON.parse(localStorage.getItem(INDEX) || '[]').forEach((k) => localStorage.removeItem(STORE + k)); localStorage.removeItem(INDEX); localStorage.removeItem(OWNER); } catch (e) { /* ignore */ }
}
/** After a successful sign-in: forget another user's remembered pages on this computer. */
export function rememberOwner(username) {
  try { const o = localStorage.getItem(OWNER); if (o && o !== username) clearRemembered(); localStorage.setItem(OWNER, username); } catch (e) { /* ignore */ }
}
/** Puts an answer that came with another reply (e.g. the dashboard sent with sign-in) into the remembered pages. */
export function seed(action, data, value) { keep(who() + ' ' + action + ' ' + JSON.stringify(tidy(data)), value); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function fetchFresh(key, action, data, hit, send) {
  let fresh = inflight.get(key);
  if (fresh) return fresh;
  fresh = send(action, data).then((d) => {
    const changed = !hit || JSON.stringify(hit.data) !== JSON.stringify(d);
    keep(key, d);
    if (hit && changed && !hit.waited) onStale(action);
    return d;
  }).finally(() => inflight.delete(key));
  inflight.set(key, fresh);
  return fresh;
}
/** A Refresh button: the next opening of these pages waits for the server (no remembered answer). */
export function forceFresh(actions) {
  memo.forEach((v, k) => { if (actions.indexOf(actionOf(k)) >= 0) v.force = true; });
  try { JSON.parse(localStorage.getItem(INDEX) || '[]').forEach((k) => { if (actions.indexOf(actionOf(k)) >= 0) localStorage.removeItem(STORE + k); }); } catch (e) { /* ignore */ }
}
export async function apiFast(action, data) {
  data = tidy(data);
  const key = who() + ' ' + action + ' ' + JSON.stringify(data);
  let hit = memo.get(key) || stored(key);
  if (hit && hit.force) { memo.delete(key); hit = null; }
  // loaded in the last 20 seconds (e.g. by the background loading, or with the sign-in): use it, no new request
  if (hit && !hit.stale && !hit.old && Date.now() - hit.at < 20000) return hit.data;
  // the same page already on its way (e.g. clicked while the background loading runs): share that request
  const fresh = fetchFresh(key, action, data, hit, read);
  if (!hit) return fresh;
  fresh.catch(() => {});
  if (!hit.stale && !hit.old) return hit.data;
  // after a save that changes this page (or data from yesterday): wait a moment for the fresh answer, otherwise show the old one and update when it arrives
  hit.waited = true;
  const r = await Promise.race([fresh.then((d) => ({ d }), () => null), sleep(hit.stale ? 2500 : 1200).then(() => null)]);
  hit.waited = false;
  if (r) return r.d;
  fresh.then(() => onStale(action)).catch(() => {});
  return hit.data;
}
/**
 * Loads pages in the background (after the page on screen is drawn) so the next click is instant.
 * v6.2: sent in small groups side by side (Google answers each group in parallel), never mixed with the page on screen.
 */
export function prefetch(list, groupSize) {
  const todo = [];
  list.forEach(([a, d]) => {
    const data = tidy(d), key = who() + ' ' + a + ' ' + JSON.stringify(data);
    if (inflight.has(key)) return;
    const m = memo.get(key);
    if (m && !m.stale && Date.now() - m.at < 60000) return; // just loaded
    const hit = m || stored(key);
    let resolve, reject;
    const p = new Promise((res, rej) => { resolve = res; reject = rej; });
    fetchFresh(key, a, data, hit, () => p).catch(() => {});
    todo.push({ action: a, data, resolve, reject });
  });
  const n = groupSize || 4;
  for (let i = 0; i < todo.length; i += n) {
    const g = todo.slice(i, i + n);
    if (g.length === 1) api(g[0].action, g[0].data).then(g[0].resolve, g[0].reject);
    else sendBatch(g, true);
  }
}
