/* v6.2 speed update: faster kiosk decisions, photos saved outside the lock, one-trip sign-in, pre-warmed answers. */
const test = require('node:test');
const assert = require('node:assert');
const L = require('../kiosk/js/logic.js');

test('kiosk 3.2: a very clear match punches on the first look, a borderline one needs two', () => {
  const c = L.Consensus(2, 3);
  assert.equal(c.push('HK001', true), 'HK001', 'clear match: one look');
  c.reset();
  assert.equal(c.push('HK001', false), null, 'borderline: wait');
  assert.equal(c.push('HK001', false), 'HK001', 'second look agrees');
  assert.equal(L.isStrong({ ok: true, distance: 0.30 }, 0.45, 0.08), true);
  assert.equal(L.isStrong({ ok: true, distance: 0.40 }, 0.45, 0.08), false);
  assert.equal(L.isStrong({ ok: false, distance: 0.20 }, 0.45, 0.08), false, 'ambiguous never strong');
  assert.equal(L.isStrong({ ok: true, distance: 0.10 }, 0.45, 0), false, 'gap 0 in Settings: always look twice');
});

test('kiosk 3.2: live-face check adapts to small eyes and catches a blink seen in one picture', () => {
  // small eyes / glasses: open level about 0.22 (the old fixed check needed > 0.25 and never passed)
  const a = L.Liveness();
  [0.22, 0.23, 0.22, 0.21].forEach((e, i) => assert.equal(a.feed({ ear: e, yaw: 0 }, i * 250), null));
  a.feed({ ear: 0.15, yaw: 0 }, 1000);
  assert.equal(a.feed({ ear: 0.22, yaw: 0 }, 1250), 'blink');
  // the tablet only caught the eyes half closed (a blink is shorter than the gap between pictures)
  const b = L.Liveness();
  b.feed({ ear: 0.29, yaw: 0 }, 0); b.feed({ ear: 0.3, yaw: 0 }, 250);
  b.feed({ ear: 0.21, yaw: 0 }, 500);
  assert.equal(b.feed({ ear: 0.29, yaw: 0 }, 750), 'blink');
  // a small natural head turn
  const c = L.Liveness();
  c.feed({ ear: 0.3, yaw: 0.0 }, 0);
  assert.equal(c.feed({ ear: 0.3, yaw: 0.13 }, 300), 'turn');
  // a printed photo with normal picture noise never passes
  const d = L.Liveness();
  for (let i = 0; i < 40; i++) assert.equal(d.feed({ ear: 0.3 + (i % 3) * 0.01 - 0.01, yaw: 0.02 * ((i % 2) ? 1 : -1) }, i * 200), null);
  // eyes held closed, then reopened late: not a blink; a later real blink still counts
  const e = L.Liveness();
  e.feed({ ear: 0.3, yaw: 0 }, 0); e.feed({ ear: 0.1, yaw: 0 }, 100); e.feed({ ear: 0.1, yaw: 0 }, 1500);
  assert.equal(e.feed({ ear: 0.3, yaw: 0 }, 1700), null);
  e.feed({ ear: 0.1, yaw: 0 }, 2000);
  assert.equal(e.feed({ ear: 0.3, yaw: 0 }, 2200), 'blink');
});

const crypto = require('crypto');
const { ready, ok, ms } = require('./helpers');
const signedPunch = (env, punches) => {
  const payload = JSON.stringify({ punches }), ts = String(env.ctx.Clock.nowMs()), nonce = crypto.randomBytes(4).readUInt32BE(0) + '-' + Date.now() + '-' + Math.floor(Math.random() * 1e6);
  const sig = crypto.createHmac('sha256', env.creds.secret).update([env.creds.deviceId, ts, nonce, 'kiosk.punch', payload].join('\n')).digest('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  env.ctx.Db.reset();
  return JSON.parse(env.ctx.doPost({ postData: { contents: JSON.stringify({ action: 'kiosk.punch', device: { id: env.creds.deviceId, ts, nonce, sig }, payload }) } }).content);
};
const PHOTO = 'data:image/jpeg;base64,' + Buffer.from('fake jpeg bytes').toString('base64');

test('server 6.2: a tablet punch keeps duty/exception pages remembered; only raw-punch pages are worked out again', () => {
  const env = ready('2026-11-20T10:00:00+05:30');
  env.punch(env.staff[0], 'IN', '2026-11-20 08:00');
  env.process();
  env.api('exceptions.list', { status: 'Open' }); env.api('duties.list', { from: '2026-11-20', to: '2026-11-20' });
  env.api('punches.byDate', { date: '2026-11-20' }); env.api('dashboard', {});
  const ver = env.ctx.CacheService.getScriptCache().get('DATA_VER');
  env.punch(env.staff[1], 'IN', '2026-11-20 08:05'); // the tablet sends a new punch
  assert.equal(env.ctx.CacheService.getScriptCache().get('DATA_VER'), ver, 'a punch changes only the intake version');
  assert.equal(env.api('exceptions.list', { status: 'Open' }).cached, true, 'exceptions still remembered');
  assert.equal(env.api('duties.list', { from: '2026-11-20', to: '2026-11-20' }).cached, true, 'duties still remembered');
  const pb = env.api('punches.byDate', { date: '2026-11-20' });
  assert.ok(!pb.cached); assert.equal(pb.data.length, 2, 'the punch list shows the new punch at once');
  assert.ok(!env.api('dashboard', {}).cached, 'dashboard shows the new punch at once');
  // once the 5-minute job turns it into a duty, duty pages are fresh again
  env.process();
  assert.ok(!env.api('duties.list', { from: '2026-11-20', to: '2026-11-20' }).cached, 'duty pages fresh after the job');
});

test('server 6.2: punch photo is saved (outside the lock) and linked; a repeated upload makes no second photo', () => {
  const env = ready('2026-11-20T10:00:00+05:30');
  const p = { punchId: crypto.randomUUID(), staffId: env.staff[0], type: 'IN', at: ms('2026-11-20 08:00'), deviceTime: ms('2026-11-20 08:00'), distance: 0.3, liveness: 'off', photo: PHOTO };
  assert.equal(ok(signedPunch(env, [p])).results[0].status, 'Accepted');
  const row = ok(env.api('punches.byDate', { date: '2026-11-20' }))[0];
  assert.equal(row.hasPhoto, true);
  const photo = ok(env.api('punches.photo', { date: '2026-11-20', punchId: p.punchId }));
  assert.ok(photo && (photo.dataUrl || photo.photo || photo.b64), 'photo can be opened');
  assert.equal(ok(signedPunch(env, [p])).results[0].status, 'Exists');
});

test('server 6.2: sign-in also returns the start-up data and the dashboard (one trip instead of three)', () => {
  const env = ready('2026-11-20T10:00:00+05:30');
  const r = ok(env.call('auth.login', { username: 'admin', password: 'Hospital2026x' }));
  assert.ok(r.token);
  assert.equal(r.boot.user.username, 'admin');
  assert.ok(Array.isArray(r.boot.departments));
  assert.equal(r.boot.menu.parallelRun, true);
  assert.ok('onDuty' in r.first.dashboard);
  // a user who must change the password gets only the sign-in
  const u = ok(env.api('users.create', { username: 'opsone', fullName: 'Ops One', role: 'OPS' }));
  const temp = u.tempPassword || u.password;
  const r2 = ok(env.call('auth.login', { username: 'opsone', password: temp }));
  assert.equal(r2.user.mustChange, true); assert.equal(r2.boot, undefined); assert.equal(r2.first, undefined);
  // the Parallel run menu switch
  ok(env.api('settings.update', { key: 'showParallelRun', value: 'false', reason: 'Parallel month finished' }));
  assert.equal(ok(env.api('meta.bootstrap', {})).menu.parallelRun, false);
});

test('server 6.2: the 5-minute job prepares again the pages opened recently, so the next click is remembered', () => {
  const env = ready('2026-11-20T10:00:00+05:30');
  env.punch(env.staff[0], 'IN', '2026-11-20 08:00');
  env.process();
  env.api('exceptions.list', { status: 'Open' });           // opened by the Ops manager
  env.api('duties.list', { from: '2026-11-01', to: '2026-11-20' });
  env.punch(env.staff[0], 'OUT', '2026-11-20 09:00');
  env.newRequest(); env.ctx.processPunchesJob();             // the job makes duties (data changes) and then prepares the pages
  const e = env.api('exceptions.list', { status: 'Open' });
  assert.equal(e.cached, true, 'answered from memory after the job');
  assert.equal(env.api('duties.list', { from: '2026-11-01', to: '2026-11-20' }).cached, true);
  // a page nobody opened is not prepared
  assert.ok(!env.api('penalties.list', { month: '2026-11' }).cached);
});
