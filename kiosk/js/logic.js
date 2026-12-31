/*
 * OutSource Connect kiosk — pure logic (no camera, no DOM), shared by the tablet and the Node tests.
 * Matching, IN/OUT decision, duplicate filter, liveness (blink / head turn), image quality.
 */
var KioskLogic = (function () {
  'use strict';

  function dist(a, b) {
    var s = 0;
    for (var i = 0; i < a.length; i++) { var d = a[i] - b[i]; s += d * d; }
    return Math.sqrt(s);
  }

  /**
   * gallery: [{staffId, descriptors: [[128 floats], ...]}]
   * Best person = smallest distance over that person's samples.
   * ok only if best < threshold AND the next different person is at least `margin` further away.
   */
  function bestMatch(desc, gallery, threshold, margin) {
    var best = null, second = null;
    for (var i = 0; i < gallery.length; i++) {
      var g = gallery[i], d = Infinity;
      for (var j = 0; j < g.descriptors.length; j++) { var x = dist(desc, g.descriptors[j]); if (x < d) d = x; }
      if (!best || d < best.distance) { second = best; best = { staffId: g.staffId, distance: d }; }
      else if (!second || d < second.distance) second = { staffId: g.staffId, distance: d };
    }
    if (!best) return { ok: false, reason: 'empty', staffId: null, distance: null };
    var r = { staffId: best.staffId, distance: round4(best.distance), secondId: second ? second.staffId : null, secondDistance: second ? round4(second.distance) : null };
    if (best.distance >= threshold) { r.ok = false; r.reason = 'far'; return r; }
    if (second && second.distance - best.distance < margin) { r.ok = false; r.reason = 'ambiguous'; return r; }
    r.ok = true;
    return r;
  }

  /**
   * v6.4: two enrolled people too alike to decide between. Returns [idA, idB] when the tablet should ask "Who are you?", else null.
   * m: result of bestMatch; known: is this pair already known as look-alikes (then ask earlier, before a wrong name is possible)?
   * A face that is only just inside the limit may be a stranger: no names are offered, the normal "try again" follows.
   */
  function lookAlikes(m, known, threshold, margin, gap) {
    if (!m || !m.secondId || m.distance == null || m.distance >= threshold) return null;
    var diff = m.secondDistance - m.distance;
    if (known ? diff < 2 * margin && m.secondDistance < threshold + margin : diff < margin && m.distance <= threshold - gap / 2) return [m.staffId, m.secondId];
    return null;
  }

  /**
   * Same person must win `need` of the last `of` recognitions before a punch is made.
   * v3.2: a very clear match (`strong`) is accepted on the first look.
   */
  function Consensus(need, of) {
    var hist = [];
    return {
      push: function (staffId, strong) {
        hist.push(staffId); if (hist.length > of) hist.shift();
        if (!staffId) return null;
        if (strong) return staffId;
        var n = hist.filter(function (x) { return x === staffId; }).length;
        return n >= need ? staffId : null;
      },
      reset: function () { hist = []; }
    };
  }

  /** A match so clear that one look is enough: inside the threshold by at least `gap` (default 0.08; 0 = never, always look twice). */
  function isStrong(m, threshold, gap) {
    if (gap == null) gap = 0.08;
    if (!m || !m.ok || m.distance == null || !(gap > 0)) return false;
    return m.distance <= threshold - gap;
  }

  /**
   * Decide IN/OUT from this person's own last punch.
   * last: {type:'IN'|'OUT', at: ms} or null. Returns {kind:'IN'|'OUT'|'DUP', last}
   * - within dupWindowMin of the last punch -> DUP (ignored)
   * - last IN still open and younger than newInAfterHours -> OUT
   * - otherwise IN (an IN older than newInAfterHours is treated as a forgotten OUT; the server flags it)
   */
  function decideType(last, nowMs, dupWindowMin, newInAfterHours) {
    if (last && nowMs - last.at < dupWindowMin * 60000 && nowMs >= last.at) return { kind: 'DUP', last: last };
    if (last && last.type === 'IN' && nowMs - last.at < newInAfterHours * 3600000) return { kind: 'OUT', last: last };
    return { kind: 'IN', last: last };
  }

  // ---------- liveness ----------
  function pdist(p, q) { return Math.hypot(p.x - q.x, p.y - q.y); }
  /** Eye aspect ratio from the 6 eye points of the 68-point model. Open ~0.3, closed < 0.2. */
  function ear(e) { return (pdist(e[1], e[5]) + pdist(e[2], e[4])) / (2 * pdist(e[0], e[3])); }
  /** pts: 68 landmark points. Returns {ear, yaw, roll, eyeDist} */
  function pose(pts) {
    var le = pts.slice(36, 42), re = pts.slice(42, 48), nose = pts[30];
    var lc = centre(le), rc = centre(re), mid = { x: (lc.x + rc.x) / 2, y: (lc.y + rc.y) / 2 };
    var eyeDist = pdist(lc, rc);
    return {
      ear: (ear(le) + ear(re)) / 2,
      yaw: (nose.x - mid.x) / eyeDist,                         // 0 = straight, +/- = turned
      roll: Math.atan2(rc.y - lc.y, rc.x - lc.x) * 180 / Math.PI, // degrees of head tilt
      eyeDist: eyeDist
    };
  }
  function centre(ps) { var x = 0, y = 0; ps.forEach(function (p) { x += p.x; y += p.y; }); return { x: x / ps.length, y: y / ps.length }; }

  /**
   * Live-face check (v3.2, adapts to each person): passes on a blink or a small head turn. A printed photo does neither.
   * - The open-eye level is learnt from this person's own frames (small eyes and glasses work too).
   * - A blink = eyes drop below 78% of that level, then reopen above 90% within 1.2 s. One closed frame is enough,
   *   because the tablet looks only a few times a second and a blink is shorter than that.
   * - A head turn = yaw moves 0.12 from where it started.
   */
  function Liveness(opts) {
    opts = opts || {};
    var closeF = opts.closeFactor || 0.78, openF = opts.openFactor || 0.9, turnT = opts.turn || 0.12, maxMs = opts.maxBlinkMs || 1200;
    var base = null, closedAt = 0, needOpen = false, baseYaw = null, passed = null;
    return {
      feed: function (p, tMs) {
        if (passed) return passed;
        if (!p || !isFinite(p.ear)) return null;
        if (baseYaw === null && isFinite(p.yaw)) baseYaw = p.yaw;
        if (isFinite(p.yaw) && Math.abs(p.yaw - baseYaw) >= turnT) { passed = 'turn'; return passed; }
        if (base === null) { base = p.ear; return null; }
        if (closedAt) {
          if (p.ear >= base * openF) {
            if (tMs - closedAt <= maxMs) { passed = 'blink'; return passed; }
            closedAt = 0; // eyes were closed too long: not a blink
          } else if (tMs - closedAt > maxMs) { closedAt = 0; needOpen = true; }
          return null;
        }
        if (!needOpen && p.ear < base * closeF) { closedAt = tMs; return null; }
        if (p.ear >= base * openF) needOpen = false;
        // learn the open-eye level from open-looking frames (rises quickly, falls slowly)
        if (p.ear >= base * closeF) base = p.ear > base ? base * 0.5 + p.ear * 0.5 : base * 0.9 + p.ear * 0.1;
        return null;
      },
      passed: function () { return passed; },
      reset: function () { base = null; closedAt = 0; needOpen = false; baseYaw = null; passed = null; }
    };
  }

  // ---------- image quality (face crop as grey pixels) ----------
  function toGrey(rgba) {
    var g = new Float32Array(rgba.length / 4);
    for (var i = 0, j = 0; i < rgba.length; i += 4, j++) g[j] = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
    return g;
  }
  function brightness(grey) { var s = 0; for (var i = 0; i < grey.length; i++) s += grey[i]; return s / grey.length; }
  /** Variance of the Laplacian: low = blurry. */
  function sharpness(grey, w, h) {
    var vals = [], s = 0;
    for (var y = 1; y < h - 1; y++) for (var x = 1; x < w - 1; x++) {
      var i = y * w + x;
      var l = grey[i - w] + grey[i + w] + grey[i - 1] + grey[i + 1] - 4 * grey[i];
      vals.push(l); s += l;
    }
    var m = s / vals.length, v = 0;
    for (var k = 0; k < vals.length; k++) v += (vals[k] - m) * (vals[k] - m);
    return v / vals.length;
  }
  /**
   * q: {faceWidthRatio, score, yaw, roll, brightness, sharpness}; limits from settings.
   * Returns the first problem as a key, or null when the frame is good for enrollment.
   */
  function enrollProblem(q, lim) {
    if (q.faceWidthRatio < lim.minFaceRatio) return 'closer';
    if (q.faceWidthRatio > lim.maxFaceRatio) return 'farther';
    if (Math.abs(q.yaw) > lim.maxYaw || Math.abs(q.roll) > lim.maxRoll) return 'straight';
    if (q.brightness < lim.minBright) return 'dark';
    if (q.brightness > lim.maxBright) return 'bright';
    if (q.sharpness < lim.minSharp) return 'blurry';
    if (q.score < lim.minScore) return 'unclear';
    return null;
  }
  /** Enrollment samples must agree with each other (same person, steady). */
  function samplesConsistent(descs, maxPair) {
    for (var i = 0; i < descs.length; i++) for (var j = i + 1; j < descs.length; j++) if (dist(descs[i], descs[j]) > maxPair) return false;
    return descs.length > 0;
  }

  /**
   * v6.3 / kiosk 3.3: takes `need` pictures of ONE person. Starts again when another face appears, when the face jumps to another place
   * or is lost for a moment (somebody else may have stepped in), and pauses while two people are close to the camera.
   * add(sample) with {desc, cx, cy, w, sharp} (centre and width as a share of the picture width) -> 'ok' | 'changed' | 'full'
   */
  function Capture(need, opts) {
    opts = opts || {};
    var maxDist = opts.maxDist || 0.38, maxJump = opts.maxJump || 0.7, maxGapMs = opts.maxGapMs || 1200;
    var list = [], lastSeen = 0, pos = null, best = -1;
    function clear() { list = []; pos = null; best = -1; }
    return {
      /** Call for every picture, with the face position or null. True = the same face is still there. */
      see: function (f, tMs) {
        if (!f) { if (list.length && tMs - lastSeen > maxGapMs) { clear(); return false; } return true; }
        var jumped = pos && (Math.hypot(f.cx - pos.cx, f.cy - pos.cy) > maxJump * Math.max(f.w, pos.w) || (lastSeen && tMs - lastSeen > maxGapMs));
        pos = { cx: f.cx, cy: f.cy, w: f.w }; lastSeen = tMs;
        if (jumped && list.length) { list = []; best = -1; return false; }
        return true;
      },
      add: function (s) {
        if (list.length && list.some(function (x) { return dist(x.desc, s.desc) > maxDist; })) { list = [s]; best = 0; return 'changed'; }
        list.push(s); if (best < 0 || s.sharp > list[best].sharp) best = list.length - 1;
        return list.length >= need ? 'full' : 'ok';
      },
      count: function () { return list.length; },
      /** Index of the sharpest picture (its photo is shown for confirmation). */
      best: function () { return best; },
      samples: function () { return list.map(function (x) { return x.desc; }); },
      reset: function () { clear(); lastSeen = 0; }
    };
  }

  /** People who may not punch for the moment (just enrolled): until the time is over AND they have been out of view for `awayMs`. */
  function Hold(awayMs) {
    var h = {};
    return {
      add: function (id, untilMs) { h[id] = { until: untilMs, seen: untilMs }; },
      /** Call when this person is recognised. True = do not punch. */
      check: function (id, nowMs) {
        var x = h[id]; if (!x) return false;
        if (nowMs < x.until || nowMs - x.seen < awayMs) { x.seen = nowMs; return true; }
        delete h[id]; return false;
      }
    };
  }

  /** Checks the kiosk PIN against the salted hash from the server ('pbkdf2-sha256$rounds$salt$hash'). subtle = crypto.subtle */
  function checkPin(pin, stored, subtle) {
    var p = String(stored || '').split('$');
    if (p.length !== 4 || p[0] !== 'pbkdf2-sha256' || !pin) return Promise.resolve(false);
    var bytes = function (b64) { var t = b64.replace(/-/g, '+').replace(/_/g, '/'); while (t.length % 4) t += '='; var b = atob(t), o = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) o[i] = b.charCodeAt(i); return o; };
    var want = bytes(p[3]);
    return subtle.importKey('raw', new TextEncoder().encode(String(pin)), 'PBKDF2', false, ['deriveBits'])
      .then(function (k) { return subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: bytes(p[2]), iterations: parseInt(p[1], 10) }, k, 256); })
      .then(function (buf) { var got = new Uint8Array(buf), d = got.length ^ want.length; for (var i = 0; i < got.length; i++) d |= got[i] ^ want[i]; return d === 0; });
  }

  function uuid() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
    var b = new Uint8Array(16); crypto.getRandomValues(b); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  function round4(x) { return Math.round(x * 10000) / 10000; }
  function packDescriptor(d) { return Array.prototype.map.call(d, round4); }
  /** "TAB1-ABCD-EFGH-..." -> {deviceId:'TAB1', secret:'ABCDEFGH...'} or null */
  function parseSetupCode(code) {
    var s = String(code || '').toUpperCase().replace(/[^A-Z0-9-]/g, '');
    var m = /^([A-Z]{3}\d{1,3})-?((?:[A-Z2-7]{4}-?){8})$/.exec(s);
    if (!m) return null;
    return { deviceId: m[1], secret: m[2].replace(/-/g, '') };
  }
  function elapsedText(ms) {
    var m = Math.max(0, Math.round(ms / 60000));
    return Math.floor(m / 60) + ' h ' + ('0' + (m % 60)).slice(-2) + ' m';
  }

  return {
    dist: dist, bestMatch: bestMatch, lookAlikes: lookAlikes, Consensus: Consensus, isStrong: isStrong, decideType: decideType, ear: ear, pose: pose, Liveness: Liveness,
    toGrey: toGrey, brightness: brightness, sharpness: sharpness, enrollProblem: enrollProblem, samplesConsistent: samplesConsistent, Capture: Capture, Hold: Hold, checkPin: checkPin,
    uuid: uuid, round4: round4, packDescriptor: packDescriptor, parseSetupCode: parseSetupCode, elapsedText: elapsedText
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = KioskLogic;
