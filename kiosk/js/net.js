/* Tablet <-> server: signed requests, server clock, queue upload. */
import { kv, queue } from './store.js';

const enc = new TextEncoder();
let creds = null, key = null;
// Server clock: anchored to performance.now(), so changing the tablet's clock cannot move punch times.
let anchor = null; // {serverMs, perfMs}
let lastOffset = 0;

export class NetError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

export async function loadCreds() {
  creds = await kv.get('creds');
  lastOffset = (await kv.get('clockOffset')) || 0;
  if (creds) key = await crypto.subtle.importKey('raw', enc.encode(creds.secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return creds;
}
export async function saveCreds(c) { await kv.set('creds', c); return loadCreds(); }
export async function clearCreds() { await kv.del('creds'); creds = null; key = null; }
export const deviceId = () => (creds ? creds.deviceId : null);

/** Best estimate of the server's current time in ms. */
export function serverNow() {
  if (anchor) return anchor.serverMs + (performance.now() - anchor.perfMs);
  return Date.now() + lastOffset;
}
export const clockSynced = () => !!anchor;
function noteServerTime(iso, t0, t1) {
  const ms = Date.parse(iso);
  if (isNaN(ms)) return;
  const mid = (t0 + t1) / 2;
  anchor = { serverMs: ms + (t1 - t0) / 2, perfMs: t1 };
  lastOffset = Math.round(ms - (Date.now() - (performance.now() - mid)));
  kv.set('clockOffset', lastOffset);
}

function b64url(buf) {
  let s = ''; new Uint8Array(buf).forEach((b) => { s += String.fromCharCode(b); });
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function post(body, limitMs) {
  const url = (window.OSC_CONFIG || {}).apiUrl;
  if (!url || url.indexOf('https://') !== 0) throw new NetError('CONFIG', 'Server address missing in config.js');
  const t0 = performance.now();
  // v6.3: every request has a time limit. Before, one answer that never came blocked all later uploads until the app was reopened.
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), limitMs || 40000);
  let out, t1;
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), redirect: 'follow', cache: 'no-store', signal: stop.signal });
    t1 = performance.now();
    out = await res.json();
  } catch (e) { throw new NetError('NETWORK', stop.signal.aborted ? 'The server did not answer in time' : 'Offline'); }
  finally { clearTimeout(timer); }
  if (out.serverTime) noteServerTime(out.serverTime, t0, t1);
  if (!out.ok) throw new NetError(out.error.code, out.error.message);
  return out.data;
}

/** Unsigned call (only "ping", used to read the server clock before the first signed call). */
export const ping = () => post({ action: 'ping', data: {} });

/** Signed call: HMAC-SHA256 over deviceId, time, nonce, action and the exact payload text. */
export async function call(action, data, limitMs) {
  if (!creds) throw new NetError('NO_DEVICE', 'Tablet not set up');
  if (!anchor) { try { await ping(); } catch (e) { /* use stored offset */ } }
  const payload = JSON.stringify(data || {});
  const ts = String(Math.round(serverNow()));
  const nonce = crypto.getRandomValues(new Uint32Array(4)).join('-');
  const msg = [creds.deviceId, ts, nonce, action, payload].join('\n');
  const sig = b64url(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
  return post({ action, device: { id: creds.deviceId, ts, nonce, sig }, payload }, limitMs);
}

// ---------- queue upload ----------
const TRY_LATER = ['NETWORK', 'BUSY', 'INTERNAL', 'CLOCK', 'REPLAY', 'SETUP', 'NO_DEVICE', 'CONFIG', 'DEVICE_AUTH', 'DEVICE_REVOKED'];
const later = (e) => TRY_LATER.indexOf(e.code) >= 0 || !e.code;
let busyMain = false, busyPhotos = false;
/**
 * Punches first, then enrollments. Safe to repeat: the server ignores ids it already has.
 * onEnroll(item, {status, message}) is called when an enrollment was accepted or refused.
 */
export async function flush(onEnroll) {
  if (busyMain || !creds) return;
  busyMain = true;
  try {
    for (;;) {
      const punches = await queue.some(['punch'], 10);
      if (punches.length) {
        const r = await call('kiosk.punch', { punches: punches.map((p) => p.payload) }, 60000);
        const done = r.results.filter((x) => x.done).map((x) => x.punchId);
        await queue.remove(done);
        if (done.length < punches.length) { await queue.bump(punches.map((p) => p.id).filter((id) => done.indexOf(id) < 0)); break; }
        continue;
      }
      const it = (await queue.some(['enroll', 'enrollFail'], 1))[0];
      if (!it) break;
      let res;
      try { res = await call(it.kind === 'enroll' ? 'kiosk.enrollDirect' : 'kiosk.enrollFail', it.payload, 60000); }
      catch (e) { if (later(e)) throw e; res = { status: 'Failed', message: e.message }; } // refused for good: do not send it for ever
      await queue.remove([it.id]);
      if (it.kind === 'enroll' && onEnroll) await onEnroll(it, res);
    }
  } finally { busyMain = false; }
}
/** Photos: small groups, only while nothing more important waits. mayGo() is asked before each group. */
export async function flushPhotos(mayGo) {
  if (busyPhotos || !creds) return;
  busyPhotos = true;
  try {
    while (!mayGo || mayGo()) {
      const main = await queue.some(['punch', 'enroll'], 1);
      if (main.length) break;
      const items = await queue.some(['photo', 'unrec', 'pics'], 3);
      if (!items.length) break;
      const photos = items.filter((x) => x.kind === 'photo'), other = items.find((x) => x.kind !== 'photo');
      if (photos.length) {
        const r = await call('kiosk.photos', { photos: photos.map((x) => x.payload) }, 60000);
        const done = photos.filter((x) => r.done.indexOf(x.payload.punchId) >= 0).map((x) => x.id);
        await queue.remove(done);
        const rest = photos.filter((x) => done.indexOf(x.id) < 0);
        await queue.remove(rest.filter((x) => x.tries >= 20).map((x) => x.id)); // give up on one photo, never on a punch
        await queue.bump(rest.filter((x) => x.tries < 20).map((x) => x.id));
        if (!done.length) break;
      } else {
        try { await call(other.kind === 'pics' ? 'kiosk.enrollPics' : 'kiosk.unrecognised', other.payload, 60000); } catch (e) { if (later(e)) throw e; }
        await queue.remove([other.id]);
      }
      await new Promise((r) => setTimeout(r, 400));
    }
  } finally { busyPhotos = false; }
}
