/* v6.3: enrollment on the tablet, photos sent after the punch, changed-only downloads, remote restart, kiosk PIN, face photos in Drive, mix-up check. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { ready, ok, ms } = require('./helpers');
const L = require('../kiosk/js/logic.js');

const T0 = '2026-12-29T10:00:00+05:30';
const raw = (env, action, data) => {
  const payload = JSON.stringify(data || {}), ts = String(env.ctx.Clock.nowMs()), nonce = crypto.randomBytes(8).readUInt32BE(0) + '-' + crypto.randomBytes(8).readUInt32BE(0) + '-' + Date.now();
  const sig = crypto.createHmac('sha256', env.creds.secret).update([env.creds.deviceId, ts, nonce, action, payload].join('\n')).digest('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  env.ctx.Db.reset();
  return JSON.parse(env.ctx.doPost({ postData: { contents: JSON.stringify({ action, device: { id: env.creds.deviceId, ts, nonce, sig }, payload }) } }).content);
};
const face = (seed, j) => { const r = (n) => { const x = Math.sin(seed * 9301 + n * 49297) * 10000; return x - Math.floor(x); }; return Array.from({ length: 128 }, (_, i) => Math.round(((r(i) - 0.5) * 0.18 + (j ? (r(i + 500 + j) - 0.5) * 0.01 : 0)) * 10000) / 10000); };
const five = (seed) => [1, 2, 3, 4, 5].map((j) => face(seed, j));
const JPG = (t) => 'data:image/jpeg;base64,' + Buffer.from(t || 'fake jpeg').toString('base64');
const enrol = (env, staffId, seed, extra) => raw(env, 'kiosk.enrollDirect', Object.assign({ id: crypto.randomUUID(), staffId, mode: 'enroll', descriptors: five(seed), thumb: JPG('face ' + staffId), quality: [], at: env.ctx.Clock.nowMs() }, extra || {}));
const sync = (env, have) => ok(raw(env, 'kiosk.sync', { v3: true, have: have || {} }));
const versions = (s) => Object.fromEntries(s.roster.filter((r) => r.v).map((r) => [r.i, r.v]));

test('6.3 enrollment on the tablet: active in one step, audited, safe to repeat; another person with the same face is refused', () => {
  const env = ready(T0), [a, b] = env.staff;
  const id = crypto.randomUUID();
  assert.equal(ok(enrol(env, a, 1, { id })).status, 'Done');
  assert.equal(ok(enrol(env, a, 1, { id })).status, 'Done', 'the same upload again changes nothing');
  assert.equal(env.sheet('FaceData').rows.length, 2, 'one face row');
  assert.equal(ok(env.api('staff.get', { staffId: a })).faceStatus, 'Active');
  const au = ok(env.api('audit.recent', { entity: 'Staff', entityId: a })).find((x) => x.action === 'face.enroll');
  assert.equal(au.username, 'tablet TAB1');
  const r = ok(enrol(env, b, 1));
  assert.equal(r.status, 'Failed'); assert.equal(r.duplicateOf, a); assert.match(r.message, /already enrolled as HK001/);
  assert.equal(ok(env.api('staff.get', { staffId: b })).faceStatus, 'Not enrolled');
  // pictures of two different people in one enrollment are refused, and so are people who left
  assert.equal(enrol(env, b, 2, { descriptors: [face(2, 1), face(2, 2), face(3, 1), face(3, 2), face(3, 3)] }).error.code, 'BAD_REQUEST');
  ok(env.api('staff.exit', { staffId: b, exitDate: '2026-12-29', exitReason: 'Resigned' }));
  assert.equal(enrol(env, b, 2).error.code, 'NOT_FOUND');
  // enrolling again replaces the old face, a sample adds to it
  ok(enrol(env, a, 1, { mode: 'sample', descriptors: [6, 7, 8].map((j) => face(1, j)) }));
  assert.equal(sync(env).faces[a].d.length, 8);
  ok(enrol(env, a, 1));
  assert.equal(sync(env).faces[a].d.length, 5);
});

test('6.3 a request from the console is finished by the same one-step upload; a cancelled one is not', () => {
  const env = ready(T0), [a, b] = env.staff;
  let q = ok(env.api('face.requestEnroll', { staffId: a }));
  assert.equal(ok(raw(env, 'kiosk.poll', {})).enroll.reqId, q.reqId);
  ok(raw(env, 'kiosk.enrollStart', { reqId: q.reqId }));
  assert.equal(ok(enrol(env, 'HK999', 1, { reqId: q.reqId })).status, 'Done', 'the person comes from the request, not from the tablet');
  assert.equal(ok(env.api('face.enrollStatus', { reqId: q.reqId })).status, 'Done');
  assert.equal(ok(raw(env, 'kiosk.poll', {})).enroll, null);
  assert.equal(ok(env.api('staff.get', { staffId: a })).faceStatus, 'Active');
  q = ok(env.api('face.requestEnroll', { staffId: b }));
  ok(env.api('face.cancelEnroll', { reqId: q.reqId }));
  assert.equal(ok(enrol(env, b, 2, { reqId: q.reqId })).status, 'Failed');
  assert.equal(ok(env.api('staff.get', { staffId: b })).faceStatus, 'Not enrolled');
});

test('6.3 the tablet downloads only what changed; the list has everybody active, with no private details', () => {
  const env = ready(T0), [a, b, c, d] = env.staff;
  [a, b, c].forEach((id, i) => ok(enrol(env, id, i + 1)));
  const s1 = sync(env);
  assert.deepEqual(Object.keys(s1.faces).sort(), [a, b, c]);
  assert.deepEqual(s1.roster.map((r) => r.i), [a, b, c, d], 'also people not enrolled yet');
  assert.equal(s1.roster[3].f, 'Not enrolled'); assert.equal(s1.roster[0].n, 'Mr. Worker A');
  assert.ok(!JSON.stringify(s1).includes('981000001'), 'no mobile numbers on the tablet');
  assert.deepEqual(sync(env, versions(s1)).faces, {}, 'nothing changed: no faces sent');
  ok(enrol(env, d, 4));
  const s2 = sync(env, versions(s1));
  assert.deepEqual(Object.keys(s2.faces), [d], 'only the new person');
  assert.equal(s2.faces[d].d.length, 5);
  ok(env.api('staff.exit', { staffId: b, exitDate: '2026-12-29', exitReason: 'Resigned' }));
  const s3 = sync(env, versions(s2));
  assert.ok(!s3.roster.some((r) => r.i === b), 'gone from the list'); assert.deepEqual(s3.faces, {});
  // new staff and tablet settings reach the tablet without waiting half an hour
  const v = ok(raw(env, 'kiosk.poll', {})).facesVersion;
  ok(env.api('settings.update', { key: 'livenessEnabled', value: 'false', reason: 'Trial result' }));
  assert.notEqual(ok(raw(env, 'kiosk.poll', {})).facesVersion, v);
  // a tablet still on 3.2 keeps getting the full list
  assert.equal(ok(raw(env, 'kiosk.sync', {})).people.length, 3);
});

test('6.3 many people: the face numbers are read for changed people only', () => {
  const env = ready(T0);
  env.staff.forEach((id, i) => ok(enrol(env, id, i + 1)));
  const have = versions(sync(env));
  env.resetStats(); sync(env, have); const quiet = env.stats.readCells;
  env.resetStats(); sync(env, {}); const full = env.stats.readCells;
  assert.ok(quiet < full, quiet + ' < ' + full);
});

test('6.3 punch first, photo later: the punch is stored at once, the photo is linked when it arrives', () => {
  const env = ready(T0), id = crypto.randomUUID(), at = ms('2026-12-29 08:01');
  const p = { punchId: id, staffId: env.staff[0], type: 'IN', at, deviceTime: at, distance: 0.3, liveness: 'off', photoLater: true };
  assert.equal(ok(raw(env, 'kiosk.punch', { punches: [p] })).results[0].status, 'Accepted');
  const files = env.files.size;
  assert.equal(ok(env.api('punches.range', { from: '2026-12-29' })).rows[0].hasPhoto, true);
  assert.match(env.api('punches.photo', { punchId: id, date: '2026-12-29' }).error.message, /not arrived/);
  const hash = JSON.stringify(env.sheet('Punches_2026').rows[1]);
  assert.deepEqual(ok(raw(env, 'kiosk.photos', { photos: [{ punchId: id, staffId: env.staff[0], at, photo: JPG('me') }, { punchId: crypto.randomUUID(), at, photo: 'nonsense' }] })).done.length, 2, 'a broken photo is acknowledged and dropped');
  assert.deepEqual(ok(raw(env, 'kiosk.photos', { photos: [{ punchId: id, at, photo: JPG('me') }] })).done, [id]);
  env.cacheStore.clear();
  ok(raw(env, 'kiosk.photos', { photos: [{ punchId: id, at, photo: JPG('me') }] }));
  assert.equal(env.files.size, files + 1, 'one file however often it is sent');
  assert.equal(ok(env.api('punches.photo', { punchId: id, date: '2026-12-29' })).dataUrl, JPG('me'));
  assert.equal(JSON.stringify(env.sheet('Punches_2026').rows[1]), hash, 'the punch row is never edited');
  assert.equal(ok(env.api('system.integrity', {})).ok, true, 'tamper check still fine');
  // links older than the retention period are removed
  env.setNow('2027-09-01T03:10:00+05:30'); env.newRequest(); env.ctx.Jobs.list.find((j) => j.id === 'retention').run();
  assert.equal(env.sheet('PunchPhotos').getLastRow(), 1);
});

test('6.3 face photos live in Drive; old ones are moved out of the Sheet; removed with the person', () => {
  const env = ready(T0), [a, b] = env.staff;
  ok(enrol(env, a, 1));
  let row = env.ctx.Db.find('FaceThumbs', a);
  assert.equal(row.thumb, ''); assert.ok(row.fileId);
  assert.equal(ok(env.api('face.thumb', { staffId: a })).thumb, JPG('face ' + a));
  assert.equal(ok(raw(env, 'kiosk.thumbs', { ids: [a, b] })).thumbs[a].thumb, JPG('face ' + a));
  const old = row.fileId;
  ok(enrol(env, a, 1, { thumb: JPG('newer') }));
  assert.equal(env.fileObjs.get(old).trashed, true, 'the replaced photo is removed');
  // a photo saved by version 6.2
  env.newRequest(); env.ctx.Db.insert('FaceThumbs', { staffId: b, thumb: JPG('old b'), updatedAt: '2026-12-01T10:00:00+05:30' });
  env.newRequest(); env.ctx.processPunchesJob(); env.newRequest();
  row = env.ctx.Db.find('FaceThumbs', b);
  assert.equal(row.thumb, ''); assert.ok(row.fileId); assert.equal(row.updatedAt, '2026-12-01T10:00:00+05:30', 'not downloaded again by the tablet');
  assert.equal(ok(env.api('face.thumb', { staffId: b })).thumb, JPG('old b'));
  assert.equal(env.props.get('THUMBS_MOVED'), '1');
  ok(env.api('staff.exit', { staffId: b, exitDate: '2026-12-29', exitReason: 'Resigned' }));
  env.setNow('2027-06-01T03:10:00+05:30'); env.newRequest(); env.ctx.Jobs.list.find((j) => j.id === 'retention').run();
  assert.equal(env.fileObjs.get(row.fileId).trashed, true); env.newRequest(); assert.equal(env.ctx.Db.find('FaceThumbs', b), null);
});

test('6.3 restart from the console: Ops manager may ask, the tablet gets it once', () => {
  const env = ready(T0);
  const u = ok(env.api('users.create', { username: 'ops.one', fullName: 'Ops One' }));
  let t = ok(env.call('auth.login', { username: 'ops.one', password: u.tempPassword })).token;
  env.call('auth.changePassword', { oldPassword: u.tempPassword, newPassword: 'Opsmanager2026' }, t);
  t = ok(env.call('auth.login', { username: 'ops.one', password: 'Opsmanager2026' })).token;
  assert.equal(ok(raw(env, 'kiosk.poll', {})).cmd, null);
  ok(env.call('devices.restart', { deviceId: 'TAB1' }, t));
  const cmd = ok(raw(env, 'kiosk.poll', {})).cmd;
  assert.equal(cmd.kind, 'restart');
  assert.equal(ok(raw(env, 'kiosk.poll', { done: 'other' })).cmd.id, cmd.id, 'still waiting until the tablet confirms');
  assert.equal(ok(raw(env, 'kiosk.poll', { done: cmd.id })).cmd, null);
  assert.equal(ok(raw(env, 'kiosk.poll', {})).cmd, null);
  assert.equal(env.call('devices.restart', { deviceId: 'TAB9' }, t).error.code, 'NOT_FOUND');
  assert.equal(env.call('devices.setPin', { pin: '4826' }, t).error.code, 'FORBIDDEN', 'only the Admin sets the PIN');
});

test('6.3 kiosk PIN: weak ones refused; only a salted hash reaches the tablet, which can check it offline', async () => {
  const env = ready(T0);
  assert.equal(ok(env.api('devices.list', {}))[0].pinSet, false);
  ['123', '1111', '1234', '4321', 'abcd', '123456789'].forEach((p) => assert.ok(env.api('devices.setPin', { pin: p }).error.fields.pin, p));
  ok(env.api('devices.setPin', { pin: '4826' }));
  assert.equal(ok(env.api('devices.list', {}))[0].pinSet, true);
  const pin = sync(env).config.pin;
  assert.ok(!pin.includes('4826'));
  assert.equal(await L.checkPin('4826', pin, crypto.webcrypto.subtle), true);
  assert.equal(await L.checkPin('4827', pin, crypto.webcrypto.subtle), false);
  assert.equal(await L.checkPin('', '', crypto.webcrypto.subtle), false);
  assert.ok(!JSON.stringify(ok(env.api('audit.recent', {}))).includes('4826'), 'PIN is not in the log');
});

test('6.3 mix-up check finds look-alike faces and punches right after enrolling', () => {
  const env = ready(T0), [a, b, c] = env.staff;
  ok(enrol(env, a, 1)); ok(enrol(env, b, 2)); ok(enrol(env, c, 3));
  let r = ok(env.api('face.check', {}));
  assert.equal(r.people, 3); assert.equal(r.early.length, 0);
  const base = r.pairs.length;
  // one person enrolled under two names (as could happen before 6.3)
  env.newRequest(); env.ctx.Db.update('FaceData', env.ctx.Db.where('FaceData', (f) => f.staffId === b)[0].faceId, { descriptors: five(1) });
  env.punch(a, 'IN', '2026-12-29 10:01');
  r = ok(env.api('face.check', {}));
  assert.ok(r.pairs.length >= base);
  assert.deepEqual([r.pairs[0].a.staffId, r.pairs[0].b.staffId, r.pairs[0].same], [a, b, true]);
  assert.deepEqual(r.early.map((x) => x.a.staffId), [a]);
});
