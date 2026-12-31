/* ===== 09 Tablet (kiosk): device tokens, sync, punches, face enrollment, unrecognised faces ===== */
var KIOSK_APP_MIN = '3.0.0';
var B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

var Devices = (function () {
  function props() { return PropertiesService.getScriptProperties(); }
  function base32(bytes) {
    var bits = 0, val = 0, out = '';
    bytes.forEach(function (b) { val = (val << 8) | (b & 0xff); bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } });
    if (bits > 0) out += B32[(val << (5 - bits)) & 31];
    return out;
  }
  function payload(req) {
    if (typeof req.payload !== 'string') fail('BAD_REQUEST', 'Missing payload');
    try { var d = JSON.parse(req.payload); return d && typeof d === 'object' ? d : {}; } catch (e) { fail('BAD_REQUEST', 'Payload is not JSON'); }
  }
  /** Checks the tablet's HMAC signature, clock and nonce. Returns the device row. */
  function verify(req) {
    var d = req.device || {};
    if (!/^[A-Z]{3}\d{1,3}$/.test(d.id || '') || !/^\d{10,15}$/.test(d.ts || '') || !/^[\d-]{8,60}$/.test(d.nonce || '') || typeof d.sig !== 'string') fail('DEVICE_AUTH', 'Tablet request is not signed');
    var dev = Db.find('Devices', d.id);
    var secret = props().getProperty('DEVICE_SECRET_' + d.id);
    if (!dev || !dev.active || !secret) fail('DEVICE_REVOKED', 'This tablet is not registered. Ask the Admin for a new setup code.');
    if (Math.abs(Number(d.ts) - Clock.nowMs()) > 10 * 60000) fail('CLOCK', 'Tablet time differs from the server by more than 10 minutes');
    var msg = [d.id, d.ts, d.nonce, req.action, req.payload].join('\n');
    var want = bytesToB64(Utilities.computeHmacSha256Signature(msg, secret, Utilities.Charset.UTF_8));
    var diff = want.length ^ d.sig.length;
    for (var i = 0; i < Math.min(want.length, d.sig.length); i++) diff |= want.charCodeAt(i) ^ d.sig.charCodeAt(i);
    if (diff !== 0) fail('DEVICE_AUTH', 'Tablet signature is wrong');
    var cache = CacheService.getScriptCache(), nk = 'n:' + d.id + ':' + d.nonce;
    if (cache.get(nk)) fail('REPLAY', 'Request already used');
    cache.put(nk, '1', 1500);
    touch(dev);
    return dev;
  }
  /** lastSeenAt is written at most every 2 minutes to keep the sheet quiet. */
  function touch(dev) {
    var cache = CacheService.getScriptCache(), k = 'seen:' + dev.deviceId;
    cache.put('seenAt:' + dev.deviceId, Clock.now(), 21600);
    if (cache.get(k)) return;
    cache.put(k, '1', 120);
    try { Db.update('Devices', dev.deviceId, { lastSeenAt: Clock.now() }); } catch (e) { /* ignore */ }
  }
  function lastSeen(dev) { return CacheService.getScriptCache().get('seenAt:' + dev.deviceId) || dev.lastSeenAt; }
  function list() {
    var pinSet = !!props().getProperty('KIOSK_PIN');
    return Db.all('Devices').map(function (d) {
      var seen = lastSeen(d), mins = seen ? (Clock.nowMs() - Date.parse(seen)) / 60000 : null;
      return { deviceId: d.deviceId, name: d.name, active: d.active, createdAt: d.createdAt, createdBy: d.createdBy, lastSeenAt: seen, minutesSinceSeen: mins == null ? null : Math.round(mins),
        online: d.active && mins != null && mins <= Settings.int('tabletSilentAlertMinutes'), appVersion: d.appVersion, battery: d.battery, charging: d.charging,
        queueSize: d.queueSize, cameraOk: d.cameraOk, lastPunchAt: d.lastPunchAt, backend: d.backend, diag: d.diag || null, pinSet: pinSet };
    });
  }
  function create(admin, name) {
    name = OSC.cleanText(name, 40) || 'Lobby tablet';
    var secret = base32(randomBytes(20));
    var id = withLock(function () {
      var n = Db.all('Devices').length + 1, did;
      do { did = 'TAB' + n++; } while (Db.find('Devices', did));
      Db.insert('Devices', { deviceId: did, name: name, active: true, createdAt: Clock.now(), createdBy: admin.username });
      props().setProperty('DEVICE_SECRET_' + did, secret);
      return did;
    });
    Audit.log(admin, 'devices.create', 'Devices', id, name, null, { name: name });
    return { deviceId: id, name: name, setupCode: id + '-' + secret.match(/.{4}/g).join('-') };
  }
  function revoke(admin, deviceId, reason) {
    reason = requireReason(reason);
    if (!Db.find('Devices', deviceId)) fail('NOT_FOUND', 'Tablet not found');
    withLock(function () {
      Db.update('Devices', deviceId, { active: false, revokedAt: Clock.now(), revokedBy: admin.username });
      props().deleteProperty('DEVICE_SECRET_' + deviceId);
    });
    Audit.log(admin, 'devices.revoke', 'Devices', deviceId, reason, null, null);
    return { done: true };
  }
  function heartbeat(dev, h) {
    var patch = { appVersion: OSC.cleanText(h.appVersion, 20), battery: isFinite(h.battery) ? Math.round(h.battery) : '', charging: !!h.charging,
      queueSize: isFinite(h.queueSize) ? Number(h.queueSize) : '', cameraOk: !!h.cameraOk, backend: OSC.cleanText(h.backend, 20), userAgent: OSC.cleanText(h.userAgent, 200), lastSeenAt: Clock.now() };
    if (h.lastPunchAt) patch.lastPunchAt = String(h.lastPunchAt).slice(0, 30);
    if (h.diag && typeof h.diag === 'object') {
      // kiosk 3.1 diagnostics: loop restarts, camera restarts, reloads, recognition speed (shown on the Tablet page)
      var keep = {};
      ['uptimeMin', 'loopStalls', 'camRestarts', 'reloadReason', 'recogMs', 'detectMs', 'tensors', 'faces', 'camRes', 'lastLoopSec', 'reloads', 'punchMs', 'lastPunchMs', 'punches', 'liveness', 'photoQ', 'enrollQ'].forEach(function (k) {
        if (h.diag[k] != null) keep[k] = typeof h.diag[k] === 'number' ? Math.round(h.diag[k] * 10) / 10 : typeof h.diag[k] === 'boolean' ? h.diag[k] : OSC.cleanText(String(h.diag[k]), 60);
      });
      patch.diag = keep;
    }
    Db.update('Devices', dev.deviceId, patch);
    var cache = CacheService.getScriptCache(), k = 'hblog:' + dev.deviceId;
    if (!cache.get(k)) {
      cache.put(k, '1', 1800); // history row at most every 30 minutes
      Db.append('Heartbeats', { at: Clock.now(), deviceId: dev.deviceId, battery: patch.battery, charging: patch.charging, queueSize: patch.queueSize, cameraOk: patch.cameraOk, appVersion: patch.appVersion, note: '' });
    }
    return { ok: true };
  }
  /**
   * v6.3: kiosk PIN for the menu on the tablet (Enrollment, Camera check, Restart app). Not the Android lock PIN.
   * Only a salted hash is stored and sent to the tablet, so the PIN also works while the tablet is offline.
   */
  function setPin(admin, pin) {
    pin = String(pin == null ? '' : pin).trim();
    if (!/^\d{4,8}$/.test(pin)) failFields({ pin: 'Use 4 to 8 digits' });
    if (/^(\d)\1+$/.test(pin) || '01234567890'.indexOf(pin) >= 0 || '09876543210'.indexOf(pin) >= 0) failFields({ pin: 'Too easy to guess. Do not use the same digit repeated, or digits in a row.' });
    props().setProperty('KIOSK_PIN', Auth.hashPassword(pin, 20000));
    Kiosk.bumpFaces(); // tablets pick it up at the next check (about 15 seconds)
    Audit.log(admin, 'devices.setPin', 'Devices', '', 'Kiosk PIN set', null, null);
    return { done: true };
  }
  /** v6.3: asks a tablet to restart its app. The tablet asks for news every 15 seconds; an unanswered request ends after 10 minutes. */
  function restart(user, deviceId) {
    var d = Db.find('Devices', deviceId);
    if (!d || !d.active) fail('NOT_FOUND', 'Tablet not found');
    CacheService.getScriptCache().put('cmd:' + deviceId, JSON.stringify({ id: newId('C'), kind: 'restart' }), 600);
    Audit.log(user, 'devices.restart', 'Devices', deviceId, 'Restart asked from the console', null, null);
    return { done: true };
  }
  /** Waiting command for a tablet, or null. `doneId`: the command the tablet has carried out. */
  function command(dev, doneId) {
    var c = CacheService.getScriptCache(), k = 'cmd:' + dev.deviceId, v = c.get(k);
    if (!v) return null;
    var cmd = JSON.parse(v);
    if (doneId && cmd.id === doneId) { c.remove(k); return null; }
    return cmd;
  }
  return { verify: verify, payload: payload, list: list, create: create, revoke: revoke, heartbeat: heartbeat, base32: base32, setPin: setPin, restart: restart, command: command };
})();

var Kiosk = (function () {
  function bumpFaces() { PropertiesService.getScriptProperties().setProperty('FACES_VERSION', String(Math.max(Clock.nowMs(), Number(facesVersion()) + 1))); } // always a new value
  function facesVersion() { return PropertiesService.getScriptProperties().getProperty('FACES_VERSION') || '0'; }
  function config() {
    return {
      orgName: Settings.str('orgName'), languages: Settings.list('kioskLanguages'), threshold: Settings.num('faceMatchThreshold'),
      margin: Settings.num('faceMatchMargin'), strongGap: Settings.num('faceStrongGap'), liveness: Settings.bool('livenessEnabled'), dupWindowMin: Settings.int('duplicateWindowMin'),
      newInAfterHours: Settings.int('kioskNewInAfterHours'), minFacePct: Settings.int('kioskMinFacePct'), reloadTime: Settings.str('kioskReloadTime'),
      minAppVersion: KIOSK_APP_MIN, pin: PropertiesService.getScriptProperties().getProperty('KIOSK_PIN') || ''
    };
  }
  // ----- face photos (v6.3): files in Drive, folder "Faces". The Sheet keeps only the file id. -----
  function facesFolder() {
    var p = PropertiesService.getScriptProperties(), id = p.getProperty('DRIVE_FACES_ID');
    if (id) { try { return DriveApp.getFolderById(id); } catch (e) { /* re-create */ } }
    var f = DriveApp.getFolderById(p.getProperty('DRIVE_ROOT_ID')).createFolder('Faces');
    p.setProperty('DRIVE_FACES_ID', f.getId());
    return f;
  }
  function goodThumb(t) { return typeof t === 'string' && t.indexOf('data:image/jpeg;base64,') === 0 && t.length < 40000; }
  function saveFaceFile(staffId, dataUrl) {
    try { return facesFolder().createFile(Utilities.newBlob(Utilities.base64Decode(dataUrl.slice(23)), 'image/jpeg', staffId + '.jpg')).getId(); }
    catch (e) { console.error('face photo not saved to Drive: ' + e); return ''; }
  }
  function trashFile(id) { if (!id) return; try { DriveApp.getFileById(id).setTrashed(true); } catch (e) { /* already gone */ } }
  /** Links a person to a face photo. Save the Drive file first (saveFaceFile), outside the lock. Without a file the photo stays in the Sheet. */
  function setThumb(staffId, dataUrl, fileId) {
    if (Db.headers('FaceThumbs').indexOf('fileId') < 0) { Db.ensureTable('FaceThumbs'); Db.invalidate('FaceThumbs'); }
    var old = Db.find('FaceThumbs', staffId), rec = { thumb: fileId ? '' : dataUrl, fileId: fileId || '', updatedAt: Clock.now() };
    if (old) Db.update('FaceThumbs', staffId, rec); else { rec.staffId = staffId; Db.insert('FaceThumbs', rec); }
    if (old && old.fileId && old.fileId !== fileId) trashFile(old.fileId);
  }
  function thumbVer(t) { return t && (t.fileId || t.thumb) ? (Date.parse(t.updatedAt) || 1).toString(36) : ''; }
  function readThumb(t) {
    if (!t) return '';
    if (!t.fileId) return t.thumb || '';
    var c = CacheService.getScriptCache(), k = 'fth:' + t.fileId, hit = c.get(k);
    if (hit) return hit;
    try {
      var url = 'data:image/jpeg;base64,' + Utilities.base64Encode(DriveApp.getFileById(t.fileId).getBlob().getBytes());
      if (url.length < 90000) c.put(k, url, 21600);
      return url;
    } catch (e) { return ''; }
  }
  /** Moves face photos saved by older versions out of the Sheet, a few per 5-minute run. */
  function moveThumbs(max) {
    var p = PropertiesService.getScriptProperties();
    if (p.getProperty('THUMBS_MOVED') === '1') return 0;
    if (Db.headers('FaceThumbs').indexOf('fileId') < 0) { Db.ensureTable('FaceThumbs'); Db.invalidate('FaceThumbs'); }
    var todo = Db.all('FaceThumbs').filter(function (t) { return t.thumb && !t.fileId; }), n = 0;
    todo.slice(0, max || 8).forEach(function (t) {
      var id = goodThumb(t.thumb) ? saveFaceFile(t.staffId, t.thumb) : '';
      if (!id) return;
      withLock(function () {
        Db.invalidate('FaceThumbs');
        var cur = Db.find('FaceThumbs', t.staffId);
        if (cur && cur.thumb === t.thumb) { Db.update('FaceThumbs', t.staffId, { thumb: '', fileId: id }); n++; } else trashFile(id); // changed meanwhile
      });
    });
    if (n === todo.length) p.setProperty('THUMBS_MOVED', '1');
    return n;
  }
  /** The tablet fetches face photos separately, a few at a time, after it is ready for punches. */
  function thumbs(dev, d) {
    var ids = Array.isArray(d.ids) ? d.ids.slice(0, 8).map(String) : [], out = {};
    ids.forEach(function (id) { var t = Db.find('FaceThumbs', id); out[id] = { tv: thumbVer(t), thumb: readThumb(t) }; });
    return { thumbs: out };
  }

  function activeStaff() { var m = {}; Db.all('Staff').forEach(function (s) { if (s.status === 'Active') m[s.staffId] = s; }); return m; }
  /**
   * What the tablet needs to work offline: settings, the staff list, face numbers and each person's last punch.
   * v6.3: a kiosk 3.3 tablet says which face versions it already has (d.have = {staffId: version}) and gets only the changed ones.
   */
  function sync(dev, d) {
    if (!d || !d.v3) return syncAll();
    var ver = facesVersion(), have = d.have && typeof d.have === 'object' ? d.have : {}, staff = activeStaff(), dm = {};
    Db.all('Departments').forEach(function (x) { dm[x.code] = x.name; });
    var rows = Db.light('FaceData', ['descriptors', 'quality']).filter(function (f) { return f.status === 'Active' && staff[f.staffId]; });
    var byStaff = {}; rows.forEach(function (f) { (byStaff[f.staffId] = byStaff[f.staffId] || []).push(f); });
    var v = {}, need = [];
    Object.keys(byStaff).forEach(function (id) {
      v[id] = Db.rowHash('', ['k'], [byStaff[id].map(function (f) { return f.faceId; }).join(',')]).slice(0, 10);
      if (have[id] !== v[id]) need = need.concat(byStaff[id]);
    });
    var desc = Db.column('FaceData', 'descriptors', need.map(function (f) { return f._row; })), faces = {};
    need.forEach(function (f) {
      if (!Array.isArray(desc[f._row])) return;
      var o = faces[f.staffId] = faces[f.staffId] || { v: v[f.staffId], d: [] };
      o.d.push.apply(o.d, desc[f._row]);
    });
    var tv = {}; Db.light('FaceThumbs', ['thumb']).forEach(function (t) { tv[t.staffId] = (Date.parse(t.updatedAt) || 1).toString(36); });
    var state = {}; Db.all('StaffState').forEach(function (t) { state[t.staffId] = t; });
    var roster = Object.keys(staff).sort().map(function (id) {
      var s = staff[id], st = state[id], o = { i: id, n: s.title + ' ' + s.fullName, d: dm[s.deptCode] || s.deptCode, g: s.designation, f: s.faceStatus };
      if (v[id]) { o.v = v[id]; if (tv[id]) o.t = tv[id]; }
      if (st && st.lastAt) o.l = [st.lastType, Date.parse(st.lastAt)];
      return o;
    });
    return { v3: true, config: Kiosk.config(), facesVersion: ver, roster: roster, faces: faces,
      alike: pairs() };
  }
  /** Full list for tablets still on kiosk 3.2 or older. */
  function syncAll() {
    var dm = {}; Db.all('Departments').forEach(function (d) { dm[d.code] = d.name; });
    var staff = activeStaff(), faces = {};
    Db.all('FaceData').forEach(function (f) {
      if (f.status !== 'Active' || !staff[f.staffId] || !Array.isArray(f.descriptors)) return;
      (faces[f.staffId] = faces[f.staffId] || []).push.apply(faces[f.staffId], f.descriptors);
    });
    var th = {}; Db.all('FaceThumbs').forEach(function (t) { th[t.staffId] = t.thumb; }); // photos already moved to Drive are left out here: reading 100 files would take too long
    var state = {}; Db.all('StaffState').forEach(function (t) { state[t.staffId] = t; });
    var people = Object.keys(faces).map(function (id) {
      var s = staff[id], st = state[id];
      return { staffId: id, name: s.title + ' ' + s.fullName, dept: dm[s.deptCode] || s.deptCode, designation: s.designation, descriptors: faces[id],
        thumb: th[id] || '', last: st && st.lastAt ? { type: st.lastType, at: Date.parse(st.lastAt), punchId: st.lastPunchId } : null };
    });
    return { config: Kiosk.config(), facesVersion: facesVersion(), people: people };
  }
  function poll(dev, d) {
    var p = pendingRequest();
    return { facesVersion: facesVersion(), enroll: p, deviceName: dev.name, cmd: Devices.command(dev, d && d.done) };
  }

  // ----- punches -----
  /** Is this punch id stored already? Looks in the cache, then in the last n rows (only the id column; `memo` keeps it for a whole batch). */
  function seenPunch(year, id, n, memo) {
    if (CacheService.getScriptCache().get('pid:' + id)) return true;
    var t = punchTable(year), ids = memo && memo[year];
    if (!ids) {
      ids = {};
      var sh = Db.ss().getSheetByName(t), last = sh ? sh.getLastRow() : 0;
      if (last >= 2) { var from = Math.max(2, last - n + 1), ci = Db.headers(t).indexOf('punchId') + 1; sh.getRange(from, ci, last - from + 1, 1).getValues().forEach(function (r) { ids[String(r[0])] = 1; }); }
      if (memo) memo[year] = ids;
    }
    return !!ids[id];
  }
  function photoFolder(kind, ym) {
    var props = PropertiesService.getScriptProperties();
    var key = 'DRIVE_' + kind + '_' + ym;
    var id = props.getProperty(key);
    if (id) { try { return DriveApp.getFolderById(id); } catch (e) { /* re-create */ } }
    var parent = DriveApp.getFolderById(props.getProperty('DRIVE_' + kind + '_ID'));
    var f = parent.createFolder(ym);
    props.setProperty(key, f.getId());
    return f;
  }
  function savePhoto(kind, dataUrl, name, ym) {
    if (typeof dataUrl !== 'string' || dataUrl.indexOf('data:image/jpeg;base64,') !== 0 || dataUrl.length > 400000) return '';
    try {
      var blob = Utilities.newBlob(Utilities.base64Decode(dataUrl.slice(23)), 'image/jpeg', name + '.jpg');
      return photoFolder(kind, ym).createFile(blob).getId();
    } catch (e) { console.error('photo save failed: ' + e); return ''; }
  }
  /** Stores a batch of punches. Safe to repeat: a punch id that already exists is acknowledged, not stored twice. */
  function punch(dev, data) {
    var list = Array.isArray(data.punches) ? data.punches.slice(0, 20) : [];
    var results = [], memo = {};
    list.forEach(function (p) {
      var r = { punchId: String(p.punchId || ''), done: false };
      results.push(r);
      if (!/^[0-9a-f-]{36}$/.test(r.punchId)) { r.done = true; r.status = 'Rejected'; r.reason = 'bad id'; return; }
      var atMs = Number(p.at), s = Db.find('Staff', String(p.staffId || ''));
      if (!isFinite(atMs) || ['IN', 'OUT'].indexOf(p.type) < 0 || !s) { r.done = true; r.status = 'Rejected'; r.reason = 'bad data'; return; }
      var at = OSC.nowISTString(atMs), year = at.slice(0, 4);
      if (seenPunch(year, r.punchId, 3000, memo)) { r.done = true; r.status = 'Exists'; return; }
      // v6.2: the photo goes to Drive BEFORE taking the lock (Drive can take a second; console saves must not wait behind the tablet)
      // v6.3: kiosk 3.3 sends the punch alone; its photo follows in kiosk.photos and is linked in the PunchPhotos tab
      var photoId = p.photoLater && !p.photo ? PHOTO_LATER : savePhoto('PHOTOS', p.photo, at.slice(0, 10) + '_' + s.staffId + '_' + p.type + '_' + r.punchId.slice(0, 8), at.slice(0, 7));
      withLock(function () {
        if (seenPunch(year, r.punchId, 60)) { // the same upload twice at the same moment
          r.status = 'Exists'; r.done = true;
          if (photoId !== PHOTO_LATER) trashFile(photoId);
          return;
        }
        var t = punchTable(year);
        if (!Db.ss().getSheetByName(t)) Db.ensureTable(t);
        var notes = [], nowMs = Clock.nowMs();
        if (atMs > nowMs + 2 * 60000) notes.push('time ahead of server');
        if (nowMs - atMs > 7 * 86400000) notes.push('uploaded more than 7 days late');
        // v6.4: two people too alike; the person tapped the own name on the tablet. Marked, so that somebody can compare the photo.
        var also = Array.isArray(p.picked) ? p.picked.map(String).filter(function (x) { return /^[A-Z0-9]{2,12}$/.test(x) && x !== s.staffId; }).slice(0, 3) : null;
        if (also) notes.push('Name chosen on the tablet' + (also.length ? '; face also like ' + also.join(', ') : ''));
        var st = Db.find('StaffState', s.staffId), status = 'Accepted';
        if (st && st.lastAt && Math.abs(atMs - Date.parse(st.lastAt)) < Settings.int('duplicateWindowMin') * 60000 && st.lastType === p.type) status = 'Duplicate';
        Db.append(t, { punchId: r.punchId, staffId: s.staffId, type: p.type, at: at, deviceTime: isFinite(p.deviceTime) ? OSC.nowISTString(Number(p.deviceTime)) : '',
          receivedAt: Clock.now(), deviceId: dev.deviceId, distance: isFinite(p.distance) ? Number(p.distance) : '', liveness: OSC.cleanText(p.liveness, 10),
          offline: !!p.offline, status: status, photoFileId: photoId, note: notes.join('; ') });
        if (status === 'Accepted' && (!st || !st.lastAt || atMs > Date.parse(st.lastAt))) {
          var rec = { staffId: s.staffId, lastPunchId: r.punchId, lastType: p.type, lastAt: at };
          if (st) Db.update('StaffState', s.staffId, rec); else Db.insert('StaffState', rec);
        }
        CacheService.getScriptCache().put('pid:' + r.punchId, '1', 21600);
        r.status = status; r.done = true;
      });
    });
    return { results: results };
  }
  var PHOTO_LATER = 'LATER';
  function photoRow(punchId, n) {
    if (!Db.ss().getSheetByName('PunchPhotos')) return null;
    return Db.tail('PunchPhotos', n).filter(function (x) { return x.punchId === punchId; })[0] || null;
  }
  /** Photos of punches already sent (a few per request). Safe to repeat. A photo that is not a JPEG is acknowledged and dropped. */
  function photos(dev, data) {
    var list = Array.isArray(data.photos) ? data.photos.slice(0, 4) : [], c = CacheService.getScriptCache(), done = [];
    if (!Db.ss().getSheetByName('PunchPhotos')) Db.ensureTable('PunchPhotos');
    list.forEach(function (p) {
      var id = String(p.punchId || ''), atMs = Number(p.at);
      if (!/^[0-9a-f-]{36}$/.test(id) || !isFinite(atMs) || typeof p.photo !== 'string' || p.photo.indexOf('data:image/jpeg;base64,') !== 0) { done.push(id); return; }
      if (c.get('ph:' + id) || photoRow(id, 400)) { done.push(id); return; }
      var at = OSC.nowISTString(atMs);
      var fileId = savePhoto('PHOTOS', p.photo, at.slice(0, 10) + '_' + OSC.cleanText(p.staffId, 10) + '_' + id.slice(0, 8), at.slice(0, 7));
      if (!fileId) return; // Drive did not answer: the tablet sends it again
      Db.append('PunchPhotos', { punchId: id, at: at, fileId: fileId });
      c.put('ph:' + id, '1', 21600);
      done.push(id);
    });
    return { done: done };
  }
  function unrecognised(dev, data) {
    var id = String(data.id || '');
    if (!/^[0-9a-f-]{36}$/.test(id)) fail('BAD_REQUEST', 'bad id');
    if (Db.find('UnrecognisedFaces', id)) return { done: true };
    var at = OSC.nowISTString(isFinite(data.at) ? Number(data.at) : Clock.nowMs());
    var photo = savePhoto('UNRECOGNISED', data.photo, at.slice(0, 10) + '_' + id.slice(0, 8), at.slice(0, 7));
    withLock(function () {
      if (Db.find('UnrecognisedFaces', id)) return;
      Db.insert('UnrecognisedFaces', { unrecId: id, at: at, deviceId: dev.deviceId, photoFileId: photo, bestStaffId: OSC.cleanText(data.bestStaffId, 10),
        bestDistance: isFinite(data.bestDistance) ? Number(data.bestDistance) : '', status: 'Open', note: '' });
    });
    return { done: true };
  }

  // ----- enrollment -----
  function pendingRequest() {
    var cache = CacheService.getScriptCache(), c = cache.get('enroll:pending');
    if (c !== null) return c ? JSON.parse(c) : null;
    var r = Db.where('EnrollRequests', function (x) { return x.status === 'Requested' || x.status === 'InProgress' || x.status === 'Captured'; })[0] || null;
    var out = null;
    if (r) {
      var s = Db.find('Staff', r.staffId);
      out = { reqId: r.reqId, staffId: r.staffId, mode: r.mode, status: r.status, name: s ? s.title + ' ' + s.fullName : r.staffId };
    }
    cache.put('enroll:pending', out ? JSON.stringify(out) : '', 600);
    return out;
  }
  function clearPending() { CacheService.getScriptCache().remove('enroll:pending'); }
  function setReq(reqId, patch) {
    patch.updatedAt = Clock.now();
    var ch = Db.update('EnrollRequests', reqId, patch);
    clearPending();
    return ch.after;
  }
  function getReq(reqId, statuses) {
    var r = Db.find('EnrollRequests', reqId);
    if (!r) fail('NOT_FOUND', 'Enrollment request not found');
    if (statuses && statuses.indexOf(r.status) < 0) fail('ENROLL_STATE', 'This enrollment is already ' + r.status.toLowerCase());
    return r;
  }
  function requestEnroll(user, data) {
    var s = Db.find('Staff', data.staffId);
    if (!s) fail('NOT_FOUND', 'Staff not found');
    if (s.status !== 'Active') fail('VALIDATION', 'Only active staff can be enrolled');
    var mode = data.mode === 'sample' ? 'sample' : 'enroll';
    if (mode === 'sample' && s.faceStatus !== FACE.ACTIVE) fail('VALIDATION', 'Enroll the face first; extra samples are for people already enrolled');
    if (!Db.where('Devices', function (d) { return d.active; }).length) fail('VALIDATION', 'No tablet is set up yet. The Admin adds one under Tablet.');
    return withLock(function () {
      var busy = pendingRequest();
      if (busy) {
        if (busy.staffId === s.staffId) return getReq(busy.reqId);
        fail('BUSY', 'The tablet is enrolling ' + busy.name + ' (' + busy.staffId + '). Finish or cancel that first.');
      }
      var rec = { reqId: newId('ER'), staffId: s.staffId, mode: mode, status: 'Requested', requestedBy: user.username, requestedAt: Clock.now(), updatedAt: Clock.now(), deviceId: '', message: '' };
      Db.insert('EnrollRequests', rec);
      clearPending();
      Audit.log(user, 'face.requestEnroll', 'Staff', s.staffId, mode, null, { reqId: rec.reqId });
      return rec;
    });
  }
  function enrollStatus(reqId) { var r = getReq(reqId); delete r._row; return r; }
  function cancelEnroll(user, reqId) {
    var r = getReq(reqId, ['Requested', 'InProgress', 'Captured']);
    withLock(function () {
      setReq(reqId, { status: 'Cancelled', message: 'Cancelled by ' + user.username });
      discardPending(r);
    });
    Audit.log(user, 'face.cancelEnroll', 'Staff', r.staffId, '', null, { reqId: reqId });
    return { done: true };
  }
  function enrollStart(dev, data) {
    getReq(data.reqId, ['Requested', 'InProgress']);
    return withLock(function () { return setReq(data.reqId, { status: 'InProgress', deviceId: dev.deviceId, message: 'Tablet is capturing' }); });
  }
  function validDescriptors(list) {
    return Array.isArray(list) && list.length >= 3 && list.length <= 10 && list.every(function (d) {
      return Array.isArray(d) && d.length === 128 && d.every(function (x) { return typeof x === 'number' && isFinite(x) && Math.abs(x) < 2; });
    });
  }
  function distance(a, b) { var s = 0; for (var i = 0; i < 128; i++) { var d = a[i] - b[i]; s += d * d; } return Math.sqrt(s); }
  // ----- look-alikes (v6.4) -----
  // Script property FACE_PAIRS: {"HK027|PCA016": 1 confirmed on the tablet as two people, 2 allowed by the Admin although the faces match clearly}
  function pairs() { try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('FACE_PAIRS') || '{}'); } catch (e) { return {}; } }
  function setPairs(o) { PropertiesService.getScriptProperties().setProperty('FACE_PAIRS', JSON.stringify(o)); }
  /** Other active people this face is like. {block: clear match that is not allowed, or null; doubts: the rest} */
  function similar(staffId, descs) {
    var staff = activeStaff(), by = {}, pr = pairs(), out = { block: null, doubts: [] };
    Db.all('FaceData').forEach(function (f) {
      if (f.status === 'Active' && f.staffId !== staffId && staff[f.staffId] && Array.isArray(f.descriptors)) (by[f.staffId] = by[f.staffId] || []).push.apply(by[f.staffId], f.descriptors);
    });
    OSC.faceCompare(descs, Object.keys(by).map(function (id) { return { staffId: id, descriptors: by[id] }; }), Settings.num('faceMatchThreshold'), Settings.num('faceStrongGap')).forEach(function (r) {
      if (r.level === 'same' && pr[OSC.pairKey(staffId, r.staffId)] !== 2) out.block = out.block || r; else out.doubts.push(r);
    });
    return out;
  }
  /** Admin: these two are really two people (twins, brothers) although their faces match clearly. The tablet then allows both. */
  function allowPair(admin, d) {
    var a = Db.find('Staff', String(d.staffId || '')), b = Db.find('Staff', OSC.cleanText(d.otherId, 12).toUpperCase()), why = requireReason(d.reason);
    if (!a) fail('NOT_FOUND', 'Staff not found');
    if (!b || b.status !== 'Active' || b.staffId === a.staffId) failFields({ otherId: 'Enter the Employee ID of another active person' });
    withLock(function () { var o = pairs(); o[OSC.pairKey(a.staffId, b.staffId)] = 2; setPairs(o); });
    bumpFaces();
    [[a, b], [b, a]].forEach(function (x) { Audit.log(admin, 'face.allowLookAlike', 'Staff', x[0].staffId, why, null, { lookAlikeOf: x[1].staffId }); });
    return { done: true, other: b.title + ' ' + b.fullName };
  }
  /** Removes a person's enrolled face completely: face numbers, photo and enrollment pictures. Punches and duties stay. */
  function removeFace(user, d) {
    var s = Db.find('Staff', String(d.staffId || '')), why = requireReason(d.reason), files = [], n = 0;
    if (!s) fail('NOT_FOUND', 'Staff not found');
    withLock(function () {
      Db.invalidate('FaceData'); Db.invalidate('FaceThumbs');
      Db.where('FaceData', function (f) { return f.staffId === s.staffId; }).forEach(function (f) { if (f.picsFileId) files.push(f.picsFileId); });
      Db.where('FaceThumbs', function (t) { return t.staffId === s.staffId; }).forEach(function (t) { if (t.fileId) files.push(t.fileId); });
      n = Db.deleteWhere('FaceData', function (f) { return f.staffId === s.staffId; });
      Db.deleteWhere('FaceThumbs', function (t) { return t.staffId === s.staffId; });
      Db.update('Staff', s.staffId, { faceStatus: FACE.NONE, updatedAt: Clock.now(), updatedBy: user.username });
      var o = pairs(), ch = false; Object.keys(o).forEach(function (k) { if (k.split('|').indexOf(s.staffId) >= 0 && o[k] === 1) { delete o[k]; ch = true; } }); if (ch) setPairs(o);
    });
    bumpFaces();
    files.forEach(trashFile);
    Audit.log(user, 'face.remove', 'Staff', s.staffId, why, { faceStatus: s.faceStatus, enrollments: n }, { faceStatus: FACE.NONE });
    return { done: true, removed: n };
  }
  /** Makes the face status on the Staff page true again, for example after rows were deleted in the Sheet by hand. Returns how many were wrong. */
  function repairStatus() {
    var has = {}, n = 0;
    Db.light('FaceData', ['descriptors', 'quality']).forEach(function (f) { if (f.status === 'Active') has[f.staffId] = 1; });
    withLock(function () {
      Db.all('Staff').forEach(function (s) {
        var want = has[s.staffId] ? (s.status === 'Active' ? FACE.ACTIVE : s.faceStatus) : (s.faceStatus === FACE.ACTIVE ? FACE.NONE : s.faceStatus);
        if (want !== s.faceStatus) { Db.update('Staff', s.staffId, { faceStatus: want }); n++; }
      });
    });
    if (n) bumpFaces();
    return n;
  }
  /** Face files nobody uses any more (older than 2 days) go to the Drive trash. */
  function trashOrphans() {
    if (!PropertiesService.getScriptProperties().getProperty('DRIVE_FACES_ID')) return 0;
    var used = {}, n = 0, old = Clock.nowMs() - 2 * 86400000, it = facesFolder().getFiles();
    Db.all('FaceThumbs').forEach(function (t) { if (t.fileId) used[t.fileId] = 1; });
    Db.light('FaceData', ['descriptors', 'quality']).forEach(function (f) { if (f.picsFileId) used[f.picsFileId] = 1; });
    while (it.hasNext()) { var f = it.next(); if (!used[f.getId()] && f.getDateCreated().getTime() < old) { f.setTrashed(true); n++; } }
    return n;
  }
  /** The 5 enrollment pictures side by side in one private file, kept so that a better face model can be used later without calling staff again. */
  function enrollPics(dev, data) {
    var key = data.reqId ? String(data.reqId) : 'ET' + data.id;
    if (typeof data.photo !== 'string' || data.photo.indexOf('data:image/jpeg;base64,') !== 0 || data.photo.length > 400000) return { done: true };
    if (Db.headers('FaceData').indexOf('picsFileId') < 0) { Db.ensureTable('FaceData'); Db.invalidate('FaceData'); }
    var row = Db.where('FaceData', function (f) { return f.reqId === key && f.status === 'Active'; })[0];
    if (!row || row.picsFileId) return { done: true }; // removed or enrolled again meanwhile, or sent twice
    var file = saveFaceFile(row.staffId + '_5pictures_' + String(row.activatedAt).slice(0, 10), data.photo);
    if (!file) fail('BUSY', 'Drive did not answer');
    withLock(function () { Db.update('FaceData', row.faceId, { picsFileId: file }); });
    return { done: true };
  }
  function pics(staffId) {
    return Db.where('FaceData', function (f) { return f.staffId === staffId && f.status === 'Active' && f.picsFileId; }).slice(-3).map(function (f) {
      try { return { at: f.activatedAt, dataUrl: 'data:image/jpeg;base64,' + Utilities.base64Encode(DriveApp.getFileById(f.picsFileId).getBlob().getBytes()) }; } catch (e) { return null; }
    }).filter(Boolean);
  }
  function enrollSubmit(dev, data) {
    var r = getReq(data.reqId, ['InProgress', 'Requested']);
    if (!validDescriptors(data.descriptors)) fail('BAD_REQUEST', 'Face samples are not valid');
    var dup = similar(r.staffId, data.descriptors).block;
    if (dup) {
      withLock(function () { setReq(r.reqId, { status: 'Failed', message: 'This face is already enrolled as ' + dup.staffId }); });
      return { status: 'Failed', duplicateOf: dup.staffId, message: 'This face matches ' + dup.staffId + '. Enrollment stopped.' };
    }
    var thumbOk = goodThumb(data.thumb), thumbFile = thumbOk ? saveFaceFile(r.staffId, data.thumb) : '';
    return withLock(function () {
      Db.where('FaceData', function (f) { return f.reqId === r.reqId; }).forEach(function (f) { Db.update('FaceData', f.faceId, { status: 'Disabled', disabledAt: Clock.now(), note: 'replaced by a new capture' }); });
      Db.insert('FaceData', { faceId: newId('FD'), staffId: r.staffId, descriptors: data.descriptors.map(function (d) { return d.map(function (x) { return Math.round(x * 10000) / 10000; }); }),
        samples: data.descriptors.length, quality: data.quality || '', source: r.mode, status: 'Pending', reqId: r.reqId, createdAt: Clock.now() });
      if (thumbOk) setThumb(r.staffId, data.thumb, thumbFile);
      var s = Db.find('Staff', r.staffId);
      if (s.faceStatus !== FACE.ACTIVE) Db.update('Staff', r.staffId, { faceStatus: FACE.PENDING });
      setReq(r.reqId, { status: 'Captured', message: 'Captured. Waiting for the test punch.' });
      return { status: 'Captured' };
    });
  }
  /** The test punch matched: the new samples become active. The test punch is not attendance. */
  function enrollConfirm(dev, data) {
    var r = getReq(data.reqId, ['Captured']);
    return withLock(function () {
      var now = Clock.now();
      Db.where('FaceData', function (f) { return f.staffId === r.staffId; }).forEach(function (f) {
        if (f.reqId === r.reqId && f.status === 'Pending') Db.update('FaceData', f.faceId, { status: 'Active', activatedAt: now });
        else if (r.mode === 'enroll' && f.status === 'Active') Db.update('FaceData', f.faceId, { status: 'Disabled', disabledAt: now, note: 're-enrolled' });
      });
      Db.update('Staff', r.staffId, { faceStatus: FACE.ACTIVE, updatedAt: now, updatedBy: 'tablet ' + dev.deviceId });
      setReq(r.reqId, { status: 'Done', message: 'Test punch matched (distance ' + (isFinite(data.distance) ? Number(data.distance).toFixed(3) : '?') + ')' });
      bumpFaces();
      Audit.log({ username: 'tablet ' + dev.deviceId }, r.mode === 'sample' ? 'face.addSample' : 'face.enroll', 'Staff', r.staffId, 'Enrollment ' + r.reqId, null, { faceStatus: FACE.ACTIVE });
      return { status: 'Done' };
    });
  }
  /**
   * v6.3: one-step enrollment from kiosk 3.3. The tablet has already taken 5 matching pictures of ONE person, checked them against
   * everybody enrolled, and the Ops manager has confirmed the photo and name on the tablet. The face is active at once.
   * Safe to repeat (data.id). With data.reqId it finishes a request started from the console.
   */
  function enrollDirect(dev, data) {
    if (!/^[0-9a-f-]{36}$/.test(String(data.id || ''))) fail('BAD_REQUEST', 'bad id');
    var key = data.reqId ? String(data.reqId) : 'ET' + data.id, req = Db.find('EnrollRequests', key);
    if (data.reqId && !req) fail('NOT_FOUND', 'Enrollment request not found');
    if (req && ['Done', 'Failed', 'Cancelled'].indexOf(req.status) >= 0) return { status: req.status === 'Done' ? 'Done' : 'Failed', message: req.message };
    var staffId = req ? req.staffId : String(data.staffId || ''), s = Db.find('Staff', staffId);
    if (!s || s.status !== 'Active') fail('NOT_FOUND', 'This person is not an active staff member any more');
    if (!validDescriptors(data.descriptors)) fail('BAD_REQUEST', 'Face samples are not valid');
    for (var i = 1; i < data.descriptors.length; i++) if (distance(data.descriptors[0], data.descriptors[i]) > 0.45) fail('BAD_REQUEST', 'The pictures are not of one person');
    var mode = (req ? req.mode : data.mode) === 'sample' && s.faceStatus === FACE.ACTIVE ? 'sample' : 'enroll';
    var who = 'tablet ' + dev.deviceId, now = Clock.now();
    var finish = function (status, message) {
      if (Db.find('EnrollRequests', key)) setReq(key, { status: status, message: message, deviceId: dev.deviceId });
      else Db.insert('EnrollRequests', { reqId: key, staffId: staffId, mode: mode, status: status, requestedBy: who, requestedAt: now, updatedAt: now, deviceId: dev.deviceId, message: message });
    };
    var sim = similar(staffId, data.descriptors), dup = sim.block;
    if (dup) {
      var o = Db.find('Staff', dup.staffId), msg = 'This face is already enrolled as ' + dup.staffId + (o ? ' ' + o.fullName : '') + ' (' + dup.clear + ' of ' + dup.of + ' pictures match clearly)';
      withLock(function () { finish('Failed', msg); });
      Audit.log({ username: who }, 'face.enrollRefused', 'Staff', staffId, msg, null, { distance: dup.distance });
      return { status: 'Failed', duplicateOf: dup.staffId, message: msg };
    }
    // look-alikes: who compared the photos? (kiosk 3.4 sends the ids the Ops manager confirmed as different people)
    var confirmed = Array.isArray(data.confirmed) ? data.confirmed.slice(0, 10).map(String) : [];
    var like = sim.doubts.map(function (x) { return x.staffId + ' (distance ' + x.distance.toFixed(2) + (confirmed.indexOf(x.staffId) >= 0 ? ', photos compared on the tablet: different person)' : ', not compared)'); });
    var thumbOk = goodThumb(data.thumb), thumbFile = thumbOk ? saveFaceFile(staffId, data.thumb) : '', oldPics = [];
    var result = withLock(function () {
      var faceId = newId('FD');
      if (mode === 'enroll') Db.where('FaceData', function (f) { return f.staffId === staffId && (f.status === 'Active' || f.status === 'Pending'); })
        .forEach(function (f) { if (f.picsFileId) oldPics.push(f.picsFileId); Db.update('FaceData', f.faceId, { status: 'Disabled', disabledAt: now, note: 're-enrolled', picsFileId: '' }); });
      Db.insert('FaceData', { faceId: faceId, staffId: staffId, descriptors: data.descriptors.map(function (d) { return d.map(function (x) { return Math.round(x * 10000) / 10000; }); }),
        samples: data.descriptors.length, quality: data.quality || '', source: mode, status: 'Active', reqId: key, createdAt: isFinite(data.at) ? OSC.nowISTString(Number(data.at)) : now, activatedAt: now });
      if (thumbOk) setThumb(staffId, data.thumb, thumbFile);
      Db.update('Staff', staffId, { faceStatus: FACE.ACTIVE, updatedAt: now, updatedBy: who });
      finish('Done', 'Enrolled on the tablet; photo and name confirmed');
      bumpFaces();
      Audit.log({ username: who }, mode === 'sample' ? 'face.addSample' : 'face.enroll', 'Staff', staffId, data.reqId ? 'Asked from the console, confirmed on the tablet' : 'Enrollment station (kiosk PIN)', null, { faceStatus: FACE.ACTIVE, faceId: faceId });
      if (like.length) {
        var o = pairs(); sim.doubts.forEach(function (x) { var k = OSC.pairKey(staffId, x.staffId); if (confirmed.indexOf(x.staffId) >= 0 && !o[k]) o[k] = 1; }); setPairs(o);
        Audit.log({ username: who }, 'face.lookAlike', 'Staff', staffId, 'Face is like ' + like.join('; '), null, null);
      }
      return { status: 'Done' };
    });
    oldPics.forEach(trashFile);
    return result;
  }
  /**
   * v6.3: checks all enrolled faces for mix-ups. pairs: two people whose faces are too alike (perhaps one person enrolled under two names);
   * mixed: one person whose own pictures differ (perhaps two people); early: punches within 2 minutes after enrolling (perhaps accidental).
   */
  function check() {
    var staff = activeStaff(), thr = Settings.num('faceMatchThreshold'), warn = Math.max(thr + 0.05, 0.5), by = {}, act = {};
    Db.all('FaceData').forEach(function (f) {
      if (f.status !== 'Active' || !staff[f.staffId] || !Array.isArray(f.descriptors)) return;
      (by[f.staffId] = by[f.staffId] || []).push.apply(by[f.staffId], f.descriptors);
      if (f.activatedAt) act[f.staffId] = (act[f.staffId] || []).concat(f.activatedAt);
    });
    var ids = Object.keys(by).sort(), found = [], mixed = [], early = [], known = pairs();
    var who = function (id) { var s = staff[id]; return { staffId: id, name: s.title + ' ' + s.fullName, deptCode: s.deptCode }; };
    var near = function (A, B) { var m = 9; A.forEach(function (a) { B.forEach(function (b) { var x = distance(a, b); if (x < m) m = x; }); }); return m; };
    var r3 = function (x) { return Math.round(x * 1000) / 1000; };
    ids.forEach(function (a, i) {
      for (var j = i + 1; j < ids.length; j++) { var m = near(by[a], by[ids[j]]); if (m < warn) found.push({ a: who(a), b: who(ids[j]), distance: r3(m), same: m < thr, confirmed: !!known[OSC.pairKey(a, ids[j])] }); }
      var far = 0; by[a].forEach(function (x, k) { for (var n = k + 1; n < by[a].length; n++) far = Math.max(far, distance(x, by[a][n])); });
      if (far > 0.55) mixed.push({ a: who(a), distance: r3(far) });
    });
    found.sort(function (x, y) { return x.distance - y.distance; });
    var today = Clock.today();
    Extras.punchRange({ from: OSC.addDays(today, -35), to: today }).rows.forEach(function (p) {
      if (p.status !== 'Accepted' || p.deviceId === 'MANUAL' || !act[p.staffId]) return;
      var t = Date.parse(p.at);
      if (act[p.staffId].some(function (x) { var d = t - Date.parse(x); return d >= 0 && d <= 120000; })) early.push({ a: who(p.staffId), type: p.type, at: p.at, punchId: p.punchId });
    });
    return { people: ids.length, threshold: thr, pairs: found.slice(0, 40), mixed: mixed, early: early.slice(0, 100), checkedAt: Clock.now() };
  }
  function discardPending(r) {
    Db.where('FaceData', function (f) { return f.reqId === r.reqId && f.status === 'Pending'; }).forEach(function (f) { Db.update('FaceData', f.faceId, { status: 'Disabled', disabledAt: Clock.now(), note: 'enrollment not completed' }); });
    var s = Db.find('Staff', r.staffId);
    if (s && s.faceStatus === FACE.PENDING) {
      var any = Db.where('FaceData', function (f) { return f.staffId === r.staffId && f.status === 'Active'; }).length;
      Db.update('Staff', r.staffId, { faceStatus: any ? FACE.ACTIVE : FACE.NONE });
    }
  }
  function enrollFail(dev, data) {
    var r = getReq(data.reqId, ['Requested', 'InProgress', 'Captured']);
    return withLock(function () {
      setReq(r.reqId, { status: 'Failed', message: OSC.cleanText(data.message, 200) || 'Failed on tablet' });
      discardPending(r);
      return { status: 'Failed' };
    });
  }
  /** Called when staff exit: face data stops working at once (deleted later by the retention job). */
  function disableFaces(staffId, why) {
    withLock(function () {
      Db.where('FaceData', function (f) { return f.staffId === staffId && (f.status === 'Active' || f.status === 'Pending'); })
        .forEach(function (f) { Db.update('FaceData', f.faceId, { status: 'Disabled', disabledAt: Clock.now(), note: why }); });
    });
    bumpFaces();
  }

  // ----- console views -----
  function recentPunches(dateIso) {
    var d = OSC.parseDate(dateIso) || Clock.today(), t = punchTable(d.slice(0, 4));
    if (!Db.ss().getSheetByName(t)) return [];
    var staff = {}; Db.all('Staff').forEach(function (s) { staff[s.staffId] = s; });
    return BlockTable(t, 4000, d + 'T00:00', 'at', d).rows().filter(function (p) { return p.at.slice(0, 10) === d; }).map(function (p) {
      var s = staff[p.staffId] || {};
      return { punchId: p.punchId, staffId: p.staffId, name: s.title ? s.title + ' ' + s.fullName : p.staffId, deptCode: s.deptCode, type: p.type, at: p.at,
        receivedAt: p.receivedAt, offline: p.offline, status: p.status, distance: p.distance, liveness: p.liveness, hasPhoto: !!p.photoFileId, note: p.note };
    });
  }
  function photo(data) {
    var fileId = '';
    if (data.unrecId) { var u = Db.find('UnrecognisedFaces', data.unrecId); fileId = u ? u.photoFileId : ''; }
    else if (data.punchId && data.date) {
      var t = punchTable(String(data.date).slice(0, 4));
      var p = Db.ss().getSheetByName(t) ? Db.tail(t, 4000).filter(function (x) { return x.punchId === data.punchId; })[0] : null;
      fileId = p ? p.photoFileId : '';
      if (fileId === PHOTO_LATER) {
        var pr = photoRow(data.punchId, 6000);
        if (!pr) fail('NOT_FOUND', String(data.date) < OSC.addDays(Clock.today(), -Settings.int('photoRetentionDays')) ? 'This photo was removed after the photo retention period' : 'The photo has not arrived from the tablet yet. Punches are sent first and photos follow. Try again in a few minutes.');
        fileId = pr.fileId;
      }
    }
    if (!fileId) fail('NOT_FOUND', 'No photo for this record');
    var bytes;
    try { bytes = DriveApp.getFileById(fileId).getBlob().getBytes(); } catch (e) { fail('NOT_FOUND', 'This photo was removed after the photo retention period (Settings: photoRetentionDays)'); }
    return { dataUrl: 'data:image/jpeg;base64,' + Utilities.base64Encode(bytes) };
  }
  function unrecList(status, from, to) {
    from = OSC.parseDate(from); to = OSC.parseDate(to);
    return Db.all('UnrecognisedFaces').filter(function (u) {
      var day = String(u.at).slice(0, 10);
      return (!status || status === 'All' || u.status === status) && (!from || day >= from) && (!to || day <= to);
    }).sort(function (a, b) { return a.at < b.at ? 1 : -1; }).slice(0, 500).map(function (u) { var o = {}; Object.keys(u).forEach(function (k) { if (k !== '_row') o[k] = u[k]; }); return o; });
  }
  function unrecDismiss(user, unrecId, reason) {
    reason = requireReason(reason);
    var u = Db.find('UnrecognisedFaces', unrecId);
    if (!u) fail('NOT_FOUND', 'Not found');
    if (u.status !== 'Open') fail('VALIDATION', 'Already ' + u.status.toLowerCase());
    withLock(function () { Db.update('UnrecognisedFaces', unrecId, { status: 'Dismissed', resolvedBy: user.username, resolvedAt: Clock.now(), note: reason }); });
    Audit.log(user, 'unrecognised.dismiss', 'UnrecognisedFaces', unrecId, reason, null, null);
    return { done: true };
  }
  function thumb(staffId) { return { thumb: readThumb(Db.find('FaceThumbs', staffId)) }; }
  function faceSummary(staffId) {
    var rows = Db.where('FaceData', function (f) { return f.staffId === staffId; });
    return { active: rows.filter(function (f) { return f.status === 'Active'; }).length, samples: rows.filter(function (f) { return f.status === 'Active'; }).reduce(function (a, f) { return a + (f.samples || 0); }, 0),
      lastEnrolledAt: rows.filter(function (f) { return f.activatedAt; }).map(function (f) { return f.activatedAt; }).sort().pop() || '' };
  }

  return { sync: sync, poll: poll, punch: punch, unrecognised: unrecognised, requestEnroll: requestEnroll, enrollStatus: enrollStatus, cancelEnroll: cancelEnroll,
    enrollStart: enrollStart, enrollSubmit: enrollSubmit, enrollConfirm: enrollConfirm, enrollFail: enrollFail, disableFaces: disableFaces, bumpFaces: bumpFaces,
    recentPunches: recentPunches, photo: photo, unrecList: unrecList, unrecDismiss: unrecDismiss, thumb: thumb, faceSummary: faceSummary, config: config,
    enrollDirect: enrollDirect, photos: photos, thumbs: thumbs, moveThumbs: moveThumbs, trashFile: trashFile, check: check,
    allowPair: allowPair, removeFace: removeFace, repairStatus: repairStatus, trashOrphans: trashOrphans, enrollPics: enrollPics, pics: pics };
})();

// ----- routes -----
ROUTES['kiosk.sync'] = ['DEVICE', function (dev, d) { return Kiosk.sync(dev, d); }];
ROUTES['kiosk.poll'] = ['DEVICE', function (dev, d) { return Kiosk.poll(dev, d); }];
ROUTES['kiosk.heartbeat'] = ['DEVICE', function (dev, d) { return Devices.heartbeat(dev, d); }];
ROUTES['kiosk.punch'] = ['DEVICE', function (dev, d) { return Kiosk.punch(dev, d); }];
ROUTES['kiosk.unrecognised'] = ['DEVICE', function (dev, d) { return Kiosk.unrecognised(dev, d); }];
ROUTES['kiosk.photos'] = ['DEVICE', function (dev, d) { return Kiosk.photos(dev, d); }];
ROUTES['kiosk.thumbs'] = ['DEVICE', function (dev, d) { return Kiosk.thumbs(dev, d); }];
ROUTES['kiosk.enrollDirect'] = ['DEVICE', function (dev, d) { return Kiosk.enrollDirect(dev, d); }];
ROUTES['kiosk.enrollPics'] = ['DEVICE', function (dev, d) { return Kiosk.enrollPics(dev, d); }];
ROUTES['kiosk.enrollStart'] = ['DEVICE', function (dev, d) { return Kiosk.enrollStart(dev, d); }];
ROUTES['kiosk.enrollSubmit'] = ['DEVICE', function (dev, d) { return Kiosk.enrollSubmit(dev, d); }];
ROUTES['kiosk.enrollConfirm'] = ['DEVICE', function (dev, d) { return Kiosk.enrollConfirm(dev, d); }];
ROUTES['kiosk.enrollFail'] = ['DEVICE', function (dev, d) { return Kiosk.enrollFail(dev, d); }];

ROUTES['devices.list'] = ['APP', function () { return Devices.list(); }];
ROUTES['devices.create'] = ['ADMIN', function (u, d) { return Devices.create(u, d.name); }];
ROUTES['devices.revoke'] = ['ADMIN', function (u, d) { return Devices.revoke(u, d.deviceId, d.reason); }];
ROUTES['devices.setPin'] = ['ADMIN', function (u, d) { return Devices.setPin(u, d.pin); }];
ROUTES['devices.restart'] = ['APP', function (u, d) { return Devices.restart(u, d.deviceId); }];
ROUTES['face.check'] = ['APP', function () { return Kiosk.check(); }];
ROUTES['face.remove'] = ['APP', function (u, d) { return Kiosk.removeFace(u, d); }];
ROUTES['face.allowPair'] = ['ADMIN', function (u, d) { return Kiosk.allowPair(u, d); }];
ROUTES['face.pics'] = ['APP', function (u, d) { return Kiosk.pics(d.staffId); }];
ROUTES['face.requestEnroll'] = ['APP', function (u, d) { return Kiosk.requestEnroll(u, d); }];
ROUTES['face.enrollStatus'] = ['APP', function (u, d) { return Kiosk.enrollStatus(d.reqId); }];
ROUTES['face.cancelEnroll'] = ['APP', function (u, d) { return Kiosk.cancelEnroll(u, d.reqId); }];
ROUTES['face.thumb'] = ['APP', function (u, d) { return Kiosk.thumb(d.staffId); }];
ROUTES['face.summary'] = ['APP', function (u, d) { return Kiosk.faceSummary(d.staffId); }];
ROUTES['punches.byDate'] = ['APP', function (u, d) { return Kiosk.recentPunches(d.date); }];
ROUTES['punches.photo'] = ['APP', function (u, d) { return Kiosk.photo(d); }];
ROUTES['unrecognised.list'] = ['APP', function (u, d) { return Kiosk.unrecList(d.status, d.from, d.to); }];
ROUTES['unrecognised.dismiss'] = ['APP', function (u, d) { return Kiosk.unrecDismiss(u, d.unrecId, d.reason); }];

// Staff changes that affect the tablet: names, exits, transfers. Wrap the Phase 1 routes.
// v6.3: also new staff (the enrollment list on the tablet) and settings the tablet uses. With "changed only" downloads this costs little.
['staff.update', 'staff.transfer', 'staff.reactivate', 'staff.create', 'staff.import'].forEach(function (a) {
  var h = ROUTES[a][1];
  ROUTES[a][1] = function (u, d) { var r = h(u, d); Kiosk.bumpFaces(); return r; };
});
(function () {
  var h = ROUTES['staff.exit'][1];
  ROUTES['staff.exit'][1] = function (u, d) { var r = h(u, d); Kiosk.disableFaces(d.staffId, 'staff exited'); return r; };
})();
(function () {
  var h = ROUTES['settings.update'][1], TABLET = /^(orgName|kiosk|face|liveness|duplicateWindow)/;
  ROUTES['settings.update'][1] = function (u, d) { var r = h(u, d); if (TABLET.test(String(d.key))) Kiosk.bumpFaces(); return r; };
})();
