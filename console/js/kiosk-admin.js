/* Phase 2 console pages: face enrollment, tablets, punches, unrecognised faces. */
import { api, apiFast, forceFresh } from './api.js';
import { esc, icon, toast, dialog, field, formData, skeleton, emptyState, setTitle, toCSV, download, $, $$ } from './ui.js';
import { state, isAdmin, today } from './state.js';

const OSC = window.OSC;
const timeOf = (iso) => OSC.fmtDateTime(iso).slice(12);

// ---------- enrollment (opened from the staff page) ----------
const STEP_TEXT = {
  Requested: 'Waiting for the tablet to pick it up (up to 15 seconds). The tablet must show its clock screen…',
  InProgress: 'The tablet is taking 5 pictures. Then somebody at the tablet compares the photo with the name and presses "Yes, save".',
  Captured: 'Photos taken. Test punch: the person looks at the camera once more.',
  Done: 'Face enrolled. This was not counted as attendance.',
  Failed: 'Enrollment stopped.', Cancelled: 'Cancelled.'
};
export async function startEnroll(staff, mode, onDone) {
  let req;
  try { req = await api('face.requestEnroll', { staffId: staff.staffId, mode }); }
  catch (e) { toast(e.message, 'bad'); return; }
  let timer = null, finished = false;
  const render = (r) => {
    const box = document.getElementById('enrSt'); if (!box) return;
    const end = ['Done', 'Failed', 'Cancelled'].includes(r.status);
    box.innerHTML = `<div class="note ${r.status === 'Done' ? '' : r.status === 'Failed' || r.status === 'Cancelled' ? 'bad' : 'warn'}">${icon(r.status === 'Done' ? 'circle-check' : r.status === 'Failed' ? 'circle-x' : 'scan-face')}
      <span><b>${esc(r.status)}</b> · ${esc(STEP_TEXT[r.status] || '')}${r.message && r.status !== 'InProgress' ? '<br>' + esc(r.message) : ''}</span></div>`;
    const cancel = document.getElementById('enrCancel'); if (cancel) cancel.hidden = end;
    if (end) { finished = true; clearInterval(timer); }
  };
  dialog({
    title: (mode === 'sample' ? 'Add another sample · ' : 'Enroll face · ') + staff.displayName, submitLabel: 'Close', noCancel: true,
    body: `<p>The tablet now shows <b>"Enrolling: ${esc(staff.displayName)}, ${esc(staff.staffId)}"</b>. The person stands in front of it, without cap or mask, and looks straight at the camera. Nobody else stands close.</p>
      <p style="color:var(--muted);font-size:12px">For many people, use the tablet itself: hold the top-left corner for a second, enter the kiosk PIN, then Enroll faces. It is much faster.</p>
      <div id="enrSt" style="margin-top:12px"></div><button type="button" class="btn ghost" id="enrCancel" style="margin-top:10px">${icon('circle-x')}Cancel enrollment</button>`,
    onOpen: (form) => {
      render(req);
      $('#enrCancel', form).onclick = async () => { try { await api('face.cancelEnroll', { reqId: req.reqId }); } catch (e) { toast(e.message, 'bad'); } };
      timer = setInterval(async () => { try { render(await api('face.enrollStatus', { reqId: req.reqId })); } catch (e) { /* keep trying */ } }, 3000);
    }
  }).then(() => { clearInterval(timer); if (onDone) onDone(finished); });
}

// ---------- tablets ----------
const ago = (m) => m == null ? 'never' : m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' days ago';
export async function tabletView(c) {
  setTitle('Tablet');
  c.innerHTML = skeleton(4);
  const list = await apiFast('devices.list');
  const active = list.filter((d) => d.active);
  c.innerHTML = `<div class="row"><span style="color:var(--muted)">Status is sent by the tablet every 3 minutes.</span><span class="sp"></span>
      <button class="btn ghost" id="rf">${icon('history')}Refresh</button><button class="btn ghost" id="fchk">${icon('scan-face')}Check enrolled faces</button>${isAdmin() ? `<button class="btn ghost" id="pin">${icon('key-round')}Set kiosk PIN</button>` : ''}${isAdmin() ? `<button class="btn primary" id="add">${icon('plus')}Add tablet</button>` : ''}</div>
    ${active.length ? `<div class="note${active[0].pinSet ? '' : ' warn'}">${icon('scan-face')}<span>${active[0].pinSet ? '<b>On the tablet:</b> hold the top-left corner of the clock screen for a second, then enter the kiosk PIN. The menu has Enroll faces, Camera check and Restart app. The Android lock PIN is not needed for these.'
      : '<b>No kiosk PIN is set.</b> ' + (isAdmin() ? 'Set one now with "Set kiosk PIN"' : 'Ask the Admin to set one') + ': it opens the tablet menu (Enroll faces, Camera check, Restart app).'}</span></div><div id="fres"></div>` : ''}
    ${active.length ? `<div class="grid g2">${active.map((d) => `<div class="card"><div class="row"><b style="font-size:16px">${esc(d.name)}</b><span class="pill neu">${esc(d.deviceId)}</span><span class="sp"></span>
        ${d.online ? '<span class="pill ok">Online</span>' : `<span class="pill bad">${icon('triangle-alert')}Silent</span>`}</div>
        <dl class="kv" style="margin-top:12px"><dt>Last seen</dt><dd>${esc(ago(d.minutesSinceSeen))}</dd>
        <dt>Battery</dt><dd>${d.battery == null || d.battery === '' ? '—' : esc(d.battery) + '%'} ${d.charging ? '<span class="pill ok">Charging</span>' : d.battery !== '' && d.battery < 20 ? '<span class="pill bad">Low, not charging</span>' : ''}</dd>
        <dt>Waiting to sync</dt><dd>${esc(d.queueSize === '' || d.queueSize == null ? '—' : d.queueSize)}</dd>
        <dt>Camera</dt><dd>${d.cameraOk ? 'Working' : '<span class="pill bad">Problem</span>'}</dd>
        <dt>Last punch</dt><dd class="tnum">${esc(d.lastPunchAt ? OSC.fmtDateTime(d.lastPunchAt) : '—')}</dd>
        <dt>App version</dt><dd>${esc(d.appVersion || '—')} ${d.backend ? '· ' + esc(d.backend) : ''}</dd></dl>
        ${d.diag ? `<div class="diag"><b>Health of the face app</b> (since it last started)<br>Running ${esc(d.diag.uptimeMin != null ? Math.round(d.diag.uptimeMin) + ' min' : '—')} · recognition ${esc(d.diag.recogMs != null ? Math.round(d.diag.recogMs) + ' ms' : '—')} · detection ${esc(d.diag.detectMs != null ? Math.round(d.diag.detectMs) + ' ms' : '—')} · camera ${esc(d.diag.camRes || '—')}<br>
          ${d.diag.punches ? `Face to punch: ${esc((d.diag.punchMs / 1000).toFixed(1))} s on average (last ${esc((d.diag.lastPunchMs / 1000).toFixed(1))} s, ${esc(d.diag.punches)} punches) · live-face check ${d.diag.liveness ? 'on' : 'off'}<br>` : ''}
          ${d.diag.photoQ || d.diag.enrollQ ? `Still uploading: ${esc(d.diag.photoQ || 0)} photos, ${esc(d.diag.enrollQ || 0)} enrollments<br>` : ''}
          Self-repairs: ${esc(d.diag.loopStalls || 0)} stuck loop, ${esc(d.diag.camRestarts || 0)} camera restart${d.diag.reloadReason ? ' · last restart: ' + esc(d.diag.reloadReason) : ''}</div>` : ''}
        <div class="formbar"><button class="btn ghost sm" data-restart="${esc(d.deviceId)}">${icon('refresh-cw')}Restart tablet app</button>${isAdmin() ? `<button class="btn ghost sm" data-revoke="${esc(d.deviceId)}">${icon('ban')}Remove tablet</button>` : ''}</div></div>`).join('')}</div>`
      : `<div class="card">${emptyState('tablet-smartphone', 'No tablet is set up yet.' + (isAdmin() ? ' Click "Add tablet" to get a setup code.' : ' Ask the Admin to add one.'))}</div>`}
    ${list.some((d) => !d.active) ? `<div class="card"><h3>Removed tablets</h3>${list.filter((d) => !d.active).map((d) => `<div>${esc(d.deviceId)} · ${esc(d.name)}</div>`).join('')}</div>` : ''}`;
  $('#rf').onclick = () => { forceFresh(['devices.list']); tabletView(c); };
  $('#fchk').onclick = () => faceCheck();
  const pin = $('#pin');
  if (pin) pin.onclick = async () => {
    const r = await dialog({ title: 'Set kiosk PIN', submitLabel: 'Save PIN',
      body: `<p>This PIN opens the menu on the tablet (Enroll faces, Camera check, Restart app). Give it to the Ops manager. It is <b>not</b> the Android lock PIN, so choose a different one. It works for all tablets, about 15 seconds after saving.</p>
        <div class="form" style="margin-top:12px">${field('pin', 'New PIN (4 to 8 digits)', { type: 'password', required: true, attrs: 'inputmode="numeric" maxlength="8" autocomplete="new-password"' })}${field('pin2', 'The same PIN again', { type: 'password', required: true, attrs: 'inputmode="numeric" maxlength="8" autocomplete="new-password"' })}</div>`,
      onSubmit: (form) => { const d = formData(form); if (d.pin !== d.pin2) throw new Error('The two PINs are not the same'); return api('devices.setPin', { pin: d.pin }); } });
    if (r) { toast('Kiosk PIN saved'); tabletView(c); }
  };
  $$('[data-restart]', c).forEach((b) => {
    b.onclick = async () => {
      const r = await dialog({ title: 'Restart the tablet app?', submitLabel: 'Restart',
        body: '<p>The app on the tablet restarts within about 15 seconds and is ready again a few seconds later. Punches waiting on the tablet are kept.</p><p style="color:var(--muted);font-size:12px">This works while the app is open and online. If the tablet shows as Silent, or the app is closed, it must be opened at the tablet.</p>',
        onSubmit: () => api('devices.restart', { deviceId: b.dataset.restart }) });
      if (r) toast('Restart sent to the tablet');
    };
  });
  const add = $('#add');
  if (add) add.onclick = async () => {
    const r = await dialog({ title: 'Add tablet', submitLabel: 'Create setup code', body: `<div class="form">${field('name', 'Tablet name', { value: 'Lobby tablet', required: true })}</div>`,
      onSubmit: (form) => api('devices.create', formData(form)) });
    if (!r) return;
    await dialog({ title: 'Setup code for ' + r.name, submitLabel: 'I have entered it', noCancel: true,
      body: `<p>On the tablet, open the kiosk address. Type this code on the setup screen. It is shown <b>only once</b>. If it is lost, remove this tablet and add it again.</p>
        <div class="secret" style="margin-top:12px;font-size:18px;word-break:break-all">${esc(r.setupCode)}</div>` });
    tabletView(c);
  };
  $$('[data-revoke]', c).forEach((b) => {
    b.onclick = async () => {
      const ok = await dialog({ title: 'Remove tablet ' + b.dataset.revoke + '?', submitLabel: 'Remove', danger: true,
        body: `<p>The tablet stops working at once. Punches already saved on it but not yet sent will be lost. Check "Waiting to sync" is 0 first.</p><div class="form" style="margin-top:12px">${field('reason', 'Reason', { type: 'textarea', required: true, wide: true })}</div>`,
        onSubmit: (form) => api('devices.revoke', { deviceId: b.dataset.revoke, reason: formData(form).reason }) });
      if (ok) { toast('Tablet removed'); tabletView(c); }
    };
  });
}

// ---------- check for mix-ups ----------
async function faceCheck() {
  const box = $('#fres'); if (!box) return;
  box.innerHTML = `<div class="card">${skeleton(3)}</div>`;
  let r; try { r = await api('face.check', {}); } catch (e) { box.innerHTML = `<div class="note bad">${esc(e.message)}</div>`; return; }
  const who = (p) => `<span class="av sm" data-th="${esc(p.staffId)}">${icon('scan-face')}</span><a href="#/staff/${esc(p.staffId)}"><b>${esc(p.name)}</b></a> <span class="tnum" style="color:var(--muted)">${esc(p.staffId)}</span>`;
  const part = (title, help, rows) => rows.length ? `<h3 style="margin-top:16px">${title} (${rows.length})</h3><p style="color:var(--muted);font-size:12px">${help}</p><div class="tablebox"><table class="t"><tbody>${rows.join('')}</tbody></table></div>` : '';
  box.innerHTML = `<div class="card"><h3>Check of ${esc(r.people)} enrolled people</h3>
    ${r.pairs.length + r.mixed.length + r.early.length ? '' : `<div class="note">${icon('circle-check')}<span>No mix-ups found.</span></div>`}
    ${part('Faces that are too alike', 'Compare the two photos. The same person twice: open the wrong name and press "Remove face". Two different people: nothing to do. When the tablet cannot decide at punch time, it shows both names and the person taps the own name.', r.pairs.map((p) => `<tr><td>${who(p.a)}</td><td>${who(p.b)}</td><td class="n">${esc(p.distance.toFixed(2))}</td><td>${p.confirmed ? '<span class="pill neu">Compared: two people</span>' : p.same ? '<span class="pill bad">Compare the photos</span>' : '<span class="pill warn">Close</span>'}</td></tr>`))}
    ${part('Pictures of one person that differ', 'Perhaps two people were in front of the tablet. Enroll this person again.', r.mixed.map((p) => `<tr><td>${who(p.a)}</td><td class="n">${esc(p.distance.toFixed(2))}</td></tr>`))}
    ${part('Punches right after enrolling', 'Made within 2 minutes after the face was enrolled, probably by accident. If the duty is wrong, correct or ignore it on the Exceptions page.', r.early.map((p) => `<tr><td>${who(p.a)}</td><td>${esc(p.type)}</td><td class="tnum nw">${esc(OSC.fmtDateTime(p.at))}</td></tr>`))}</div>`;
  $$('[data-th]', box).forEach((el) => { apiFast('face.thumb', { staffId: el.dataset.th }).then((t) => { if (t.thumb) el.innerHTML = `<img src="${esc(t.thumb)}" alt="">`; }).catch(() => {}); });
}

// ---------- photos ----------
const seenPhotos = new Map(); // photos opened since this page was loaded (the last 80); never written to the computer
async function photoUrl(args) {
  const key = args.unrecId || args.punchId;
  if (!seenPhotos.has(key)) { seenPhotos.set(key, (await api('punches.photo', args)).dataUrl); if (seenPhotos.size > 80) seenPhotos.delete(seenPhotos.keys().next().value); }
  return seenPhotos.get(key);
}
async function showPhoto(title, args) {
  dialog({ title, submitLabel: 'Close', noCancel: true, body: '<div id="ph" style="min-height:200px;display:grid;place-items:center">Loading photo…</div>',
    onOpen: async (form) => {
      try { const url = await photoUrl(args); $('#ph', form).innerHTML = `<img src="${esc(url)}" alt="Photo" style="max-width:100%;border-radius:10px">`; }
      catch (e) { $('#ph', form).textContent = e.message; }
    } });
}

// ---------- date presets (Punches, Unrecognised faces) ----------
function presetRange(k) {
  const t = today(), first = t.slice(0, 8) + '01';
  const lastMonthEnd = OSC.addDays(first, -1);
  return { today: [t, t], yesterday: [OSC.addDays(t, -1), OSC.addDays(t, -1)], last7: [OSC.addDays(t, -6), t], thisMonth: [first, t],
    lastMonth: [lastMonthEnd.slice(0, 8) + '01', lastMonthEnd] }[k] || null;
}
const PRESETS = [['today', 'Today'], ['yesterday', 'Yesterday'], ['last7', 'Last 7 days'], ['thisMonth', 'This month'], ['lastMonth', 'Last month']];
function presetBar(cur, from, to, extra) {
  return `<div class="card" style="padding:12px 16px"><div class="row" style="align-items:flex-end;gap:12px">
    <div class="presets">${PRESETS.map(([k, l]) => `<button class="chip${cur === k ? ' on' : ''}" data-pre="${k}">${l}</button>`).join('')}</div>
    <div class="field" style="max-width:160px"><label for="rf1">From</label><input type="date" id="rf1" value="${esc(from)}" max="${esc(today())}"></div>
    <div class="field" style="max-width:160px"><label for="rf2">To</label><input type="date" id="rf2" value="${esc(to)}" max="${esc(today())}"></div>
    ${extra || ''}</div></div>`;
}

// ---------- punches ----------
const P = { pre: 'today', from: null, to: null, type: '', dept: '', q: '', chosen: false };
const wasChosen = (p) => /^Name chosen on the tablet/.test(p.note || ''); // two people too alike: the person tapped the own name
export async function punchesView(c) {
  setTitle('Punches');
  if (!P.from) { [P.from, P.to] = presetRange('today'); }
  const depts = (state.boot.departments || []).filter((d) => d.active);
  c.innerHTML = presetBar(P.pre, P.from, P.to, `
      <div class="field" style="max-width:120px"><label for="pt">Type</label><select id="pt"><option value="">All</option><option${P.type === 'IN' ? ' selected' : ''}>IN</option><option${P.type === 'OUT' ? ' selected' : ''}>OUT</option></select></div>
      <div class="field" style="max-width:170px"><label for="pdp">Department</label><select id="pdp"><option value="">All</option>${depts.map((d) => `<option value="${esc(d.code)}"${P.dept === d.code ? ' selected' : ''}>${esc(d.name)}</option>`).join('')}</select></div>
      <div class="field" style="max-width:220px"><label for="pq">Name or ID</label><input id="pq" value="${esc(P.q)}" placeholder="Search" autocomplete="off"></div>`) +
    `<p style="color:var(--muted);font-size:12px;margin:0 0 10px">Punches exactly as received from the tablet (manual corrections show device MANUAL). They are never edited or deleted. Up to 62 days at a time.</p><div id="pl">${skeleton(6)}</div>`;
  let data = null;
  const draw = () => {
    const q = P.q.trim().toLowerCase();
    const chosenN = data.rows.filter(wasChosen).length; if (!chosenN) P.chosen = false;
    const list = data.rows.filter((p) => (!P.chosen || wasChosen(p)) && (!q || (p.name || '').toLowerCase().includes(q) || p.staffId.toLowerCase().includes(q)));
    const acc = list.filter((p) => p.status === 'Accepted'), ins = acc.filter((p) => p.type === 'IN').length, outs = acc.filter((p) => p.type === 'OUT').length;
    const multiDay = P.from !== P.to;
    $('#pl').innerHTML = list.length ? `<div class="chips" style="margin-bottom:12px"><span class="chip">IN <span class="ct">${ins}</span></span><span class="chip">OUT <span class="ct">${outs}</span></span><span class="chip">Shown <span class="ct">${list.length}</span></span>${chosenN ? `<button class="chip${P.chosen ? ' on' : ''}" id="pch" title="Two people look alike and the person tapped the own name on the tablet. Compare the photo.">Name chosen: check photo <span class="ct">${chosenN}</span></button>` : ''}
        ${data.truncated ? `<span class="pill warn">Showing the newest 5,000 of ${data.total}. Choose fewer days.</span>` : ''}<span class="sp"></span><button class="btn ghost sm" id="pcsv">${icon('download')}CSV</button></div>
      <div class="tablebox"><table class="t"><thead><tr><th>${multiDay ? 'Date and time' : 'Time'}</th><th>Employee</th><th>Type</th><th>Status</th><th class="n">Match</th><th>Liveness</th><th>Received</th><th>Note</th><th></th></tr></thead><tbody>
      ${list.slice(0, 1500).map((p) => `<tr><td class="tnum nw"><b>${esc(multiDay ? OSC.fmtDateTime(p.at) : timeOf(p.at))}</b></td><td><div class="who"><b>${esc(p.name)}</b><span>${esc(p.staffId)} · ${esc(p.deptCode || '')}</span></div></td>
        <td>${p.type === 'IN' ? `<span class="pill ok">${icon('circle-check')}IN</span>` : `<span class="pill out">${icon('log-out')}OUT</span>`}</td>
        <td>${p.status === 'Accepted' ? (p.deviceId === 'MANUAL' ? '<span class="pill neu">Manual</span>' : 'Accepted') : `<span class="pill warn">${esc(p.status)}</span>`}</td><td class="n">${p.distance === '' || p.distance == null ? '—' : esc(Number(p.distance).toFixed(2))}</td>
        <td>${esc(p.liveness || '—')}</td><td class="tnum nw">${esc(timeOf(p.receivedAt))}${p.offline ? ' <span class="pill neu">offline</span>' : ''}</td><td>${wasChosen(p) ? '<span class="pill warn">Check photo</span> ' : ''}${esc(p.note || '')}</td>
        <td>${p.hasPhoto ? `<button class="btn link sm" data-ph="${esc(p.punchId)}" data-d="${esc(String(p.at).slice(0, 10))}">Photo</button>` : ''}</td></tr>`).join('')}</tbody></table></div>
      ${list.length > 1500 ? '<p style="color:var(--muted);font-size:12px">The table shows 1,500 rows; the CSV has all of them.</p>' : ''}`
      : `<div class="card">${emptyState('clock', 'No punches for this choice.')}</div>`;
    $$('[data-ph]', c).forEach((b) => { b.onclick = () => showPhoto('Punch photo', { punchId: b.dataset.ph, date: b.dataset.d }); });
    const ch = $('#pch'); if (ch) ch.onclick = () => { P.chosen = !P.chosen; draw(); };
    const csv = $('#pcsv');
    if (csv) csv.onclick = () => download('punches_' + P.from + '_' + P.to + '.csv', toCSV(list, [{ label: 'Date time', key: 'at' }, { label: 'Employee ID', key: 'staffId' }, { label: 'Name', key: 'name' },
      { label: 'Department', key: 'deptCode' }, { label: 'Type', key: 'type' }, { label: 'Status', key: 'status' }, { label: 'Device', key: 'deviceId' }, { label: 'Match distance', key: 'distance' }, { label: 'Received', key: 'receivedAt' }, { label: 'Note', key: 'note' }]));
  };
  const load = async () => {
    $('#pl').innerHTML = skeleton(6);
    try { data = await apiFast('punches.range', { from: P.from, to: P.to, type: P.type, deptCode: P.dept }); draw(); }
    catch (er) { $('#pl').innerHTML = `<div class="note bad">${esc(er.message)}</div>`; }
  };
  $$('[data-pre]', c).forEach((b) => { b.onclick = () => { P.pre = b.dataset.pre; [P.from, P.to] = presetRange(P.pre); punchesView(c); }; });
  const range = () => { P.pre = ''; P.from = $('#rf1').value || today(); P.to = $('#rf2').value || P.from; if (P.to < P.from) P.to = P.from; $$('[data-pre]', c).forEach((x) => x.classList.remove('on')); load(); };
  $('#rf1').onchange = range; $('#rf2').onchange = range;
  $('#pt').onchange = (e) => { P.type = e.target.value; load(); };
  $('#pdp').onchange = (e) => { P.dept = e.target.value; load(); };
  $('#pq').oninput = (e) => { P.q = e.target.value; if (data) draw(); };
  await load();
}

// ---------- unrecognised ----------
const U = { status: 'Open', pre: '', from: '', to: '' };
const DISMISS_REASONS = ['Visitor, not staff', 'Staff punched again successfully', 'Photo unclear', 'Test or practice', 'Other'];
export async function unrecognisedView(c) {
  setTitle('Unrecognised faces');
  c.innerHTML = skeleton(5);
  const list = await apiFast('unrecognised.list', { status: U.status, from: U.from, to: U.to });
  const sel = new Set();
  c.innerHTML = presetBar(U.pre, U.from, U.to, `<div class="field" style="max-width:150px"><label for="us">Status</label><select id="us">${['Open', 'Dismissed', 'Assigned', 'All'].map((x) => `<option${U.status === x ? ' selected' : ''}>${x}</option>`).join('')}</select></div>
      <button class="btn link sm" id="uclr">All dates</button>`) +
    `<div class="note">${icon('scan-face')}<span>When the tablet cannot recognise a face it saves a photo here (at most one a minute). Assign a photo to a person on the Exceptions page. If the same person appears often, use "Add another sample" on their staff page.</span></div>
    ${list.length ? `${U.status === 'Open' || U.status === 'All' ? `<div class="row selbar"><label class="nw" style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="uAll"> Select all shown</label><span id="uN" style="color:var(--muted)">0 selected</span><span class="sp"></span>
        <button class="btn ghost sm" id="uDisSel" disabled>${icon('ban')}Dismiss selected</button><button class="btn ghost sm" id="uDisAll">${icon('ban')}Dismiss all ${list.filter((u) => u.status === 'Open').length} shown</button></div>` : ''}
      <div class="tablebox"><table class="t"><thead><tr><th></th><th>When</th><th>Closest match</th><th class="n">Distance</th><th>Status</th><th>Note</th><th></th></tr></thead><tbody>
    ${list.map((u) => `<tr><td>${u.status === 'Open' ? `<input type="checkbox" class="usel" data-u="${esc(u.unrecId)}" aria-label="Select">` : ''}</td><td class="tnum nw">${esc(OSC.fmtDateTime(u.at))}</td><td>${esc(u.bestStaffId || '—')}</td><td class="n">${u.bestDistance === '' || u.bestDistance == null ? '—' : esc(Number(u.bestDistance).toFixed(2))}</td>
      <td>${u.status === 'Open' ? '<span class="pill warn">Open</span>' : `<span class="pill neu">${esc(u.status)}</span>`}</td><td>${esc(u.note || '')}</td>
      <td class="nw">${u.photoFileId ? `<button class="btn link sm" data-ph="${esc(u.unrecId)}">Photo</button>` : ''}${u.status === 'Open' ? `<button class="btn link sm" data-dis="${esc(u.unrecId)}">Dismiss</button>` : ''}</td></tr>`).join('')}
    </tbody></table></div>` : `<div class="card">${emptyState('scan-face', 'No photos for this choice.')}</div>`}`;
  setTitle('Unrecognised faces', list.filter((u) => u.status === 'Open').length + ' open');
  $$('[data-pre]', c).forEach((b) => { b.onclick = () => { U.pre = b.dataset.pre; [U.from, U.to] = presetRange(U.pre); unrecognisedView(c); }; });
  const range = () => { U.pre = ''; U.from = $('#rf1').value; U.to = $('#rf2').value || U.from; unrecognisedView(c); };
  $('#rf1').onchange = range; $('#rf2').onchange = range;
  $('#uclr').onclick = () => { U.pre = ''; U.from = ''; U.to = ''; unrecognisedView(c); };
  $('#us').onchange = (e) => { U.status = e.target.value; unrecognisedView(c); };
  $$('[data-ph]', c).forEach((b) => { b.onclick = () => showPhoto('Unrecognised face', { unrecId: b.dataset.ph }); });
  const syncU = () => { const n = sel.size; $('#uN') && ($('#uN').textContent = n + ' selected'); const b = $('#uDisSel'); if (b) { b.disabled = !n; b.lastChild.textContent = n ? 'Dismiss ' + n + ' selected' : 'Dismiss selected'; } };
  $$('.usel', c).forEach((cb) => { cb.onchange = () => { if (cb.checked) sel.add(cb.dataset.u); else sel.delete(cb.dataset.u); syncU(); }; });
  const all = $('#uAll');
  if (all) all.onchange = () => { $$('.usel', c).forEach((cb) => { cb.checked = all.checked; if (all.checked) sel.add(cb.dataset.u); else sel.delete(cb.dataset.u); }); syncU(); };
  const dismiss = async (ids, label) => {
    const r = await dialog({ title: label, submitLabel: 'Dismiss', body: `<div class="form">${field('reason', 'Reason', { type: 'select', options: DISMISS_REASONS, required: true })}</div>
        <p style="font-size:12px;color:var(--muted);margin-top:8px">The photos stay in the records (marked Dismissed) until the photo retention period ends.</p>`,
      onSubmit: (form) => api('unrecognised.dismissMany', { ids, reason: formData(form).reason }) });
    if (r) { toast(r.dismissed + ' dismissed'); unrecognisedView(c); }
  };
  $$('[data-dis]', c).forEach((b) => { b.onclick = () => dismiss([b.dataset.dis], 'Dismiss this photo?'); });
  const ds = $('#uDisSel'); if (ds) ds.onclick = () => sel.size && dismiss([...sel], 'Dismiss ' + sel.size + ' photos?');
  const da = $('#uDisAll'); if (da) da.onclick = () => { const ids = list.filter((u) => u.status === 'Open').map((u) => u.unrecId); if (ids.length) dismiss(ids, 'Dismiss all ' + ids.length + ' open photos shown?'); };
}
