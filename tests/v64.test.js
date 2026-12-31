/* v6.4: fair duplicate check, "different person", look-alikes at punch time, remove face, enrollment pictures, repair after rows were deleted by hand. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { ready, ok, ms } = require('./helpers');
const L = require('../kiosk/js/logic.js');
const OSC = require('../shared/osc-core.js');

const T0 = '2026-12-31T10:00:00+05:30';
const raw = (env, action, data) => {
  const payload = JSON.stringify(data || {}), ts = String(env.ctx.Clock.nowMs()), nonce = crypto.randomInt(1e9) + '-' + crypto.randomInt(1e9) + '-' + Date.now();
  const sig = crypto.createHmac('sha256', env.creds.secret).update([env.creds.deviceId, ts, nonce, action, payload].join('\n')).digest('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  env.ctx.Db.reset();
  return JSON.parse(env.ctx.doPost({ postData: { contents: JSON.stringify({ action, device: { id: env.creds.deviceId, ts, nonce, sig }, payload }) } }).content);
};
// Faces with exact distances: a person is a point; picture j of a person is moved by `own` along its own axis.
const at = (v) => { const a = new Array(128).fill(0); Object.keys(v).forEach((k) => { a[k] = v[k]; }); return a; };
const person = (base, own) => [1, 2, 3, 4, 5].map((j) => at(Object.assign({}, base, { [100 + j]: own == null ? 0.02 : own })));
const JPG = (t) => 'data:image/jpeg;base64,' + Buffer.from(t || 'fake jpeg').toString('base64');
const enrol = (env, staffId, descriptors, extra) => raw(env, 'kiosk.enrollDirect', Object.assign({ id: crypto.randomUUID(), staffId, mode: 'enroll', descriptors, thumb: JPG('face ' + staffId), quality: [], at: env.ctx.Clock.nowMs() }, extra || {}));
const sync = (env, have) => ok(raw(env, 'kiosk.sync', { v3: true, have: have || {} }));
const audit = (env, id) => ok(env.api('audit.recent', { entity: 'Staff', entityId: id }));
const A = { 0: 0 };

test('6.4 the comparison rule: one chance match means nothing, a few mean "compare", most mean "same person"', () => {
  const old = [{ staffId: 'PCA016', descriptors: person(A, 0) }], far = at({ 0: 0.6 });
  const cmp = (list) => OSC.faceCompare(list, old, 0.45, 0.08)[0];
  assert.equal(cmp([at({ 0: 0.43 }), far, far, far, far]), undefined, '1 of 5 weak: this blocked HK027 in 6.3');
  assert.equal(cmp([at({ 0: 0.43 }), at({ 0: 0.44 }), far, far, far]).level, 'doubt');
  assert.equal(cmp([at({ 0: 0.36 }), far, far, far, far]).level, 'doubt', 'one clear match: a human looks');
  assert.equal(cmp([0.41, 0.42, 0.43, 0.4, 0.44].map((x) => at({ 0: x }))).level, 'doubt', 'all weak: still only a look-alike');
  const s = cmp([at({ 0: 0.3 }), at({ 0: 0.36 }), at({ 0: 0.2 }), far, far]);
  assert.deepEqual([s.level, s.clear, s.of, s.distance], ['same', 3, 5, 0.2]);
  assert.equal(OSC.pairKey('PCA016', 'HK027'), 'HK027|PCA016');
});

test('6.4 look-alike: saved, marked when compared on the tablet, audited; the same person under a second name is still refused', () => {
  const env = ready(T0), [a, b] = env.staff;
  assert.equal(ok(enrol(env, a, person(A))).status, 'Done');
  // same person, other name
  const same = ok(enrol(env, b, person({ 0: 0.1 })));
  assert.equal(same.status, 'Failed'); assert.equal(same.duplicateOf, a); assert.match(same.message, /5 of 5 pictures match clearly/);
  // look-alike at 0.42: saved
  assert.equal(ok(enrol(env, b, person({ 0: 0.42 }), { confirmed: [a] })).status, 'Done');
  assert.match(audit(env, b).find((x) => x.action === 'face.lookAlike').reason, new RegExp(a + '.*photos compared on the tablet: different person'));
  assert.equal(sync(env).alike[OSC.pairKey(a, b)], 1);
  const p = ok(env.api('face.check')).pairs[0];
  assert.equal(p.confirmed, true); assert.equal(p.same, true);
  // enrolling a again, without a confirmation (older tablet app): saved too, and the audit log says that nobody compared
  assert.equal(ok(enrol(env, a, person(A))).status, 'Done');
  assert.match(audit(env, a).find((x) => x.action === 'face.lookAlike').reason, /not compared/);
});

test('6.4 twins: only the Admin can allow two people whose faces match clearly', () => {
  const env = ready(T0), [a, b] = env.staff;
  ok(enrol(env, a, person(A)));
  assert.equal(ok(enrol(env, b, person({ 0: 0.2 }))).status, 'Failed');
  assert.ok(env.api('face.allowPair', { staffId: b, otherId: b, reason: 'twins' }).error.fields.otherId);
  assert.ok(env.api('face.allowPair', { staffId: b, otherId: a, reason: '' }).error);
  ok(env.api('face.allowPair', { staffId: b, otherId: a.toLowerCase(), reason: 'Twin sisters, both seen by me' }));
  assert.equal(sync(env).alike[OSC.pairKey(a, b)], 2);
  assert.equal(ok(enrol(env, b, person({ 0: 0.2 }))).status, 'Done');
  assert.equal(sync(env).alike[OSC.pairKey(a, b)], 2, 'not lowered by a normal enrollment');
  assert.ok(env.ctx.ROUTES['face.allowPair'][0] === 'ADMIN' && env.ctx.ROUTES['face.remove'][0] === 'APP');
});

test('6.4 remove face: numbers, photo and pictures go, the tablet forgets, punches stay, enrolling again works', () => {
  const env = ready(T0), [a, b] = env.staff, id = crypto.randomUUID();
  ok(enrol(env, a, person(A), { id })); ok(enrol(env, b, person({ 1: 0.9 })));
  ok(raw(env, 'kiosk.enrollPics', { id, photo: JPG('five') }));
  const punchId = crypto.randomUUID();
  ok(raw(env, 'kiosk.punch', { punches: [{ punchId, staffId: a, type: 'IN', at: env.ctx.Clock.nowMs(), deviceTime: 1, distance: 0.2 }] }));
  const s1 = sync(env), v1 = s1.facesVersion;
  assert.ok(env.api('face.remove', { staffId: a, reason: '' }).error, 'a reason is needed');
  assert.equal(ok(env.api('face.remove', { staffId: a, reason: 'Wrong person was enrolled' })).removed, 1);
  assert.equal(ok(env.api('staff.get', { staffId: a })).faceStatus, 'Not enrolled');
  assert.equal(ok(env.api('face.thumb', { staffId: a })).thumb, '');
  assert.equal(ok(env.api('face.pics', { staffId: a })).length, 0);
  assert.equal(env.sheet('FaceData').rows.length, 2, 'headings and the other person');
  const s2 = sync(env, Object.fromEntries(s1.roster.filter((r) => r.v).map((r) => [r.i, r.v])));
  assert.notEqual(s2.facesVersion, v1, 'the tablet hears about it at its next check');
  assert.equal(s2.roster.find((r) => r.i === a).v, undefined); assert.ok(s2.roster.find((r) => r.i === b).v);
  assert.equal(ok(env.api('punches.range', { from: '2026-12-31', to: '2026-12-31' })).rows.length, 1, 'the punch stays');
  assert.match(audit(env, a).find((x) => x.action === 'face.remove').reason, /Wrong person/);
  // the same upload arriving late once more does not bring the face back
  ok(enrol(env, a, person(A), { id })); assert.equal(sync(env).roster.find((r) => r.i === a).v, undefined);
  assert.equal(ok(enrol(env, a, person(A))).status, 'Done');
});

test('6.4 faces deleted in the Sheet by hand: setup corrects the status and tells the tablet; enrolled people stay enrolled', () => {
  const env = ready(T0), [a, b] = env.staff;
  ok(enrol(env, a, person(A))); ok(enrol(env, b, person({ 1: 0.9 })));
  const v = sync(env).facesVersion, sh = env.sheet('FaceData');
  sh.deleteRow(2); env.ctx.Db.reset();
  assert.equal(ok(env.api('staff.get', { staffId: a })).faceStatus, 'Active', 'the wrong status after deleting by hand');
  env.ctx.Db.reset(); assert.equal(env.ctx.Kiosk.repairStatus(), 1);
  assert.equal(ok(env.api('staff.get', { staffId: a })).faceStatus, 'Not enrolled');
  assert.equal(ok(env.api('staff.get', { staffId: b })).faceStatus, 'Active');
  assert.notEqual(sync(env).facesVersion, v);
  assert.equal(env.ctx.Kiosk.repairStatus(), 0);
});

test('6.4 upgrade: faces enrolled with 6.3 (no column for the 5 pictures) keep working, and the column is added when first needed', () => {
  const env = ready(T0), [a, b] = env.staff;
  ok(enrol(env, a, person(A)));
  const sh = env.sheet('FaceData'), i = sh.rows[0].indexOf('picsFileId');
  assert.ok(i > 0); sh.rows.forEach((r) => r.splice(i, 1)); env.ctx.Db.reset();
  assert.equal(sync(env).faces[a].d.length, 5);
  const id = crypto.randomUUID();
  assert.equal(ok(enrol(env, b, person({ 1: 0.9 }), { id })).status, 'Done');
  ok(raw(env, 'kiosk.enrollPics', { id, photo: JPG('five pictures') })); ok(raw(env, 'kiosk.enrollPics', { id, photo: JPG('five pictures') }));
  const p = ok(env.api('face.pics', { staffId: b }));
  assert.equal(p.length, 1); assert.equal(Buffer.from(p[0].dataUrl.split(',')[1], 'base64').toString(), 'five pictures');
  assert.equal(sync(env).faces[a].d.length, 5, 'nobody has to come again');
});

test('6.4 a name chosen on the tablet is a normal punch with a mark; strange values cannot get into the note', () => {
  const env = ready(T0), [a, b] = env.staff;
  ok(enrol(env, a, person(A)));
  ok(raw(env, 'kiosk.punch', { punches: [{ punchId: crypto.randomUUID(), staffId: a, type: 'IN', at: env.ctx.Clock.nowMs(), distance: 0.4, picked: [b, '=HACK()', a] }] }));
  const p = ok(env.api('punches.range', { from: '2026-12-31', to: '2026-12-31' })).rows[0];
  assert.equal(p.status, 'Accepted'); assert.equal(p.note, 'Name chosen on the tablet; face also like ' + b);
  env.ctx.Db.reset(); assert.equal(env.ctx.Db.verifyChain('Punches_2026').ok !== false, true);
});

test('6.4 when does the tablet ask for the name?', () => {
  const g = [{ staffId: 'X', descriptors: [at({ 0: 0 })] }, { staffId: 'Y', descriptors: [at({ 0: 0.4 })] }];
  const ask = (x, known) => L.lookAlikes(L.bestMatch(at({ 0: x }), g, 0.45, 0.06), known, 0.45, 0.06, 0.08);
  assert.deepEqual(ask(0.19), ['X', 'Y'], 'in the middle');
  assert.equal(ask(0.02), null, 'clearly X');
  assert.equal(ask(0.15), null, 'not known as a pair: 0.15 against 0.25 is clear enough');
  assert.deepEqual(ask(0.15, 1), ['X', 'Y'], 'a known pair is asked earlier');
  const far = [{ staffId: 'X', descriptors: [at({ 0: 0 })] }, { staffId: 'Y', descriptors: [at({ 1: 0.02 })] }];
  assert.equal(L.lookAlikes(L.bestMatch(at({ 2: 0.44 }), far, 0.45, 0.06), 0, 0.45, 0.06, 0.08), null, 'a face just inside the limit may be a stranger: no names are offered');
});

test('6.4 clean-up: unused face files go after 2 days, used ones stay', () => {
  const env = ready(T0), [a, b] = env.staff;
  ok(enrol(env, a, person(A))); ok(enrol(env, b, person({ 1: 0.9 })));
  env.ctx.Db.reset(); env.ctx.Db.deleteWhere('FaceThumbs', (t) => t.staffId === a);
  const real = env.ctx.Clock.nowMs;
  env.ctx.Clock.nowMs = () => Date.now(); assert.equal(env.ctx.Kiosk.trashOrphans(), 0, 'too new');
  env.ctx.Clock.nowMs = () => Date.now() + 3 * 86400000; assert.equal(env.ctx.Kiosk.trashOrphans(), 1, 'the photo nobody uses');
  env.ctx.Clock.nowMs = real;
  assert.ok(ok(env.api('face.thumb', { staffId: b })).thumb);
});
