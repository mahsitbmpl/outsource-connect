/**
 * Version 5.1 screens: Daily Estimate sheet and Discharge TAT sheet.
 */
(function () {
  'use strict';
  var I = window.ICC, h = I.h, S = I.State;
  var Views = window.Views = window.Views || {};
  var IST = 5.5 * 3600000;

  function today() { return new Date(Date.now() + IST).toISOString().slice(0, 10); }
  function dmy(day) { return day ? day.slice(8, 10) + '-' + day.slice(5, 7) + '-' + day.slice(0, 4) : ''; }
  function istDay(ms) { return ms ? new Date(Number(ms) + IST).toISOString().slice(0, 10) : ''; }
  function istHM(ms) { return ms ? new Date(Number(ms) + IST).toISOString().slice(11, 16) : ''; }
  function fromParts(day, hm) { return day && hm ? Date.parse(day + 'T' + hm + ':00Z') - IST : ''; }
  function loading(box) { I.clear(box).appendChild(h('div', { class: 'muted' }, h('span', { class: 'spin' }), ' Loading…')); }
  function fail(box, e) { I.clear(box).appendChild(h('div', { class: 'msg err' }, I.errText(e))); }
  function rupees(v) { return v === '' || v === undefined || v === null ? '' : Number(v).toLocaleString('en-IN'); }
  function xlsxReady() {
    if (window.XLSX) return true;
    I.toast('The Excel library did not load. Check the internet connection and reload.', true);
    return false;
  }

  /* ================= DAILY ESTIMATE SHEET ================= */

  Views.estimate = function (main) {
    var sub = h('div', { class: 'sub' }, 'Loading…');
    var dl = h('button', { class: 'btn' }, I.icon('file', 16), 'Download Excel');
    main.appendChild(h('div', { class: 'pagehead' }, h('div', null, h('h1', null, 'Estimate sheet'), sub), dl));
    var q = h('input', { type: 'search', placeholder: 'Search by bed, name or IP no', 'aria-label': 'Search' });
    var pendingOnly = sessionStorage.getItem('icc.estp') === '1';
    var chip = h('button', { class: 'chip' + (pendingOnly ? ' on' : '') }, 'Estimation not filled');
    main.appendChild(h('div', { class: 'toolbar' }, h('div', { class: 'searchbox grow' }, I.icon('search', 16), q), chip));
    var box = h('div');
    main.appendChild(box);
    var data = null, dirty = {};
    loading(box);

    function load() {
      return I.swr('estimateSheet', {}, function (d) {
        if (I.route().page !== 'estimate') return;
        if (Object.keys(dirty).length && data) return;           // never redraw over typing
        data = d; draw();
      }).catch(function (e) { fail(box, e); });
    }
    function matches(r) {
      var s = q.value.trim().toLowerCase();
      if (pendingOnly && r.estimation && !/^pending$/i.test(r.estimation)) return false;
      if (!s) return true;
      return [r.bed, r.name, r.admn_no, r.umr_no].join(' ').toLowerCase().indexOf(s) >= 0;
    }
    function head() {
      var filled = data.rows.filter(function (r) { return r.estimation && !/^pending$/i.test(r.estimation); }).length;
      sub.textContent = data.rows.length + ' staying · ' + filled + ' with an estimate' +
        (data.bedOccAt ? ' · Bed Occupancy upload of ' + data.bedOccAt : ' · no Bed Occupancy upload yet');
    }
    function draw() {
      I.clear(box);
      head();
      var list = data.rows.filter(matches);
      if (!list.length) { box.appendChild(h('div', { class: 'card' }, h('p', { class: 'muted' }, data.rows.length ? 'Nothing matches.' : 'No patients staying. Upload today\'s HIS files first.'))); return; }
      var dlist = h('datalist', { id: 'est-cats' }, (data.categories || []).map(function (c) { return h('option', { value: c }); }));
      box.appendChild(dlist);
      var floor = null, card = null;
      list.forEach(function (r) {
        if (r.floor !== floor) {
          floor = r.floor;
          card = h('div', { class: 'card estcard' }, h('h2', null, floor || 'No floor'));
          box.appendChild(card);
        }
        card.appendChild(row(r));
      });
    }
    function row(r) {
      var st = h('span', { class: 'small muted estst' }, r.updated ? 'Saved by ' + r.updated : '');
      function inp(key, attrs) {
        var el = h('input', Object.assign({ type: 'text', value: r[key] === '' || r[key] === undefined ? '' : (key === 'net_bill' || key === 'deposit' ? rupees(r[key]) : r[key]) }, attrs));
        el.addEventListener('input', function () { dirty[r.admn_no] = true; st.textContent = 'Not saved yet'; });
        el.addEventListener('change', save);
        return el;
      }
      var cat = inp('actual_category', { list: 'est-cats', 'aria-label': 'Actual category of ' + r.name });
      var est = inp('estimation', { placeholder: 'e.g. 1,75,000 to 2,00,000/- or pending', 'aria-label': 'Estimation for ' + r.name });
      var bill = inp('net_bill', { inputmode: 'decimal', 'aria-label': 'Net Bill of ' + r.name });
      var dep = inp('deposit', { inputmode: 'decimal', 'aria-label': 'Deposit of ' + r.name });
      var timer = null;
      function save() {
        clearTimeout(timer);
        timer = setTimeout(function () {
          st.textContent = 'Saving…';
          I.Api.call('saveEstimate', { admn_no: r.admn_no, actual_category: cat.value, estimation: est.value, net_bill: bill.value, deposit: dep.value })
            .then(function (d) {
              delete dirty[r.admn_no];
              Object.assign(r, d);
              bill.value = rupees(d.net_bill); dep.value = rupees(d.deposit);
              st.textContent = 'Saved';
              head();
            }).catch(function (e) { st.textContent = ''; st.appendChild(h('span', { class: 'bad' }, 'Not saved: ' + I.errText(e))); });
        }, 300);
      }
      var over = r.net_bill !== '' && r.deposit !== '' && Number(r.net_bill) > Number(r.deposit);
      return h('div', { class: 'estrow' },
        h('div', { class: 'esthead' }, h('span', { class: 'bed' }, r.bed || '—'),
          h('div', null, h('b', null, r.name), h('div', { class: 'small muted' },
            [r.admn_no, [r.age, r.gender].filter(String).join(' '), 'admitted ' + r.admn_f, r.ward, r.organisation, r.consultant].filter(String).join(' · ')))),
        h('div', { class: 'estgrid' },
          h('label', { class: 'f' }, h('span', null, 'Actual category'), cat),
          h('label', { class: 'f wide2' }, h('span', null, 'Estimation'), est),
          h('label', { class: 'f' }, h('span', null, 'Net Bill (₹)'), bill),
          h('label', { class: 'f' }, h('span', null, 'Deposit (₹)'), dep)),
        h('div', { class: 'estfoot' }, over ? h('span', { class: 'badge warn' }, 'Bill is above the deposit') : null, st));
    }
    q.addEventListener('input', function () { if (data) draw(); });
    chip.addEventListener('click', function () {
      pendingOnly = !pendingOnly;
      sessionStorage.setItem('icc.estp', pendingOnly ? '1' : '');
      chip.classList.toggle('on', pendingOnly);
      if (data) draw();
    });
    dl.addEventListener('click', function () {
      if (!xlsxReady()) return;
      dl.disabled = true;
      I.Api.call('estimateSheet', { excel: true }).then(function (d) {
        window.XLSX.writeFile(window.XlsxExport.buildEstimate(d), 'Daily Estimate Sheet ' + d.today + (S.boot.branch ? ' - ' + S.boot.branch.name : '') + '.xlsx');
      }).catch(function (e) { I.toast(I.errText(e), true); }).then(function () { dl.disabled = false; });
    });
    load();
  };

  /* ================= DISCHARGE TAT ================= */

  /** [key, label, filled from HIS, N/A allowed, short label on the list] */
  var TIME_ROWS = [
    ['t_order', 'Order given for discharge by consultant', '', false, 'Order'],
    ['t_summary', 'Discharge summary uploaded by RMO', '', false, 'RMO'],
    ['t_clinical', 'Clinically discharged by nursing', 'HIS', false, 'Nursing'],
    ['t_lab', 'Lab discharge', 'HIS', false, 'Lab'],
    ['t_pharmacy', 'Pharmacy discharge', 'HIS', false, 'Pharmacy'],
    ['t_billing', 'Billing discharge', 'HIS', false, 'Billing'],
    ['t_tpa_mail', 'TPA mail sent', '', true, 'TPA mail'],
    ['t_final', 'Final approval done', '', true, 'Approval'],
    ['t_physical', 'Physically discharged', 'HIS', false, 'Physical']
  ];

  function dur(min) {
    if (min === 'N/A') return 'N/A';
    if (min === '' || min === undefined || min === null) return '—';
    var neg = min < 0, m = Math.abs(min);
    return (neg ? '−' : '') + Math.floor(m / 60) + ':' + ('0' + (m % 60)).slice(-2);
  }
  function hm(v, day) {
    if (v === 'N/A') return 'N/A';
    if (!v) return '—';
    return (istDay(v) === day ? '' : dmy(istDay(v)).slice(0, 5) + ' ') + istHM(v);
  }
  /** Standard TAT typed like "4Hrs", "2 hrs", "1:30" -> minutes ('' if not readable). */
  function stdMin(s) {
    var t = String(s || '').toLowerCase(), m;
    if ((m = t.match(/^(\d+):(\d{2})/))) return Number(m[1]) * 60 + Number(m[2]);
    if ((m = t.match(/(\d+(?:\.\d+)?)\s*h/))) return Math.round(Number(m[1]) * 60);
    if ((m = t.match(/^(\d+(?:\.\d+)?)$/))) return Math.round(Number(m[1]) * 60);
    return '';
  }

  Views.tat = function (main, arg) {
    var day = /^\d{4}-\d{2}-\d{2}$/.test(arg || '') ? arg : today();
    var sub = h('div', { class: 'sub' }, 'Loading…');
    main.appendChild(h('div', { class: 'pagehead' }, h('div', null, h('h1', null, 'Discharge TAT'), sub)));
    var dayIn = h('input', { type: 'date', value: day, max: today(), 'aria-label': 'Discharge date' });
    var file = h('input', { type: 'file', accept: '.csv,.txt,.xls,.xlsx', class: 'visually-hidden', id: 'tatfile' });
    var dl = h('button', { class: 'btn' }, I.icon('file', 16), 'Download month Excel');
    var out = h('div');
    main.appendChild(h('div', { class: 'toolbar' },
      h('label', { class: 'f inline' }, h('span', null, 'Discharge date'), dayIn),
      h('label', { class: 'btn primary', for: 'tatfile' }, I.icon('upload', 16), 'Upload HIS TAT report'), file, dl));
    main.appendChild(out);
    var box = h('div');
    main.appendChild(box);
    main.appendChild(h('p', { class: 'small muted' }, 'From the HIS TAT report: nursing, lab, pharmacy, billing and physical discharge times. ' +
      'Rows without an IPD No (day care) are skipped. Every time can be changed; a time changed by hand is kept when the report is uploaded again.'));
    var data = null;

    function load() {
      loading(box);
      return I.swr('tatDay', { day: day }, function (d) { if (I.route().page === 'tat') { data = d; draw(); } })
        .catch(function (e) { fail(box, e); });
    }
    function draw() {
      I.clear(box);
      var rows = data.rows;
      var withStd = rows.filter(function (r) { return stdMin(r.std_tat) !== '' && typeof r.actual_tat === 'number'; });
      var over = withStd.filter(function (r) { return r.actual_tat > stdMin(r.std_tat); }).length;
      sub.textContent = dmy(day) + ' · ' + rows.length + ' discharge' + (rows.length === 1 ? '' : 's') +
        (withStd.length ? ' · ' + over + ' over the standard TAT' : '');
      if (!rows.length) { box.appendChild(h('div', { class: 'card' }, h('p', { class: 'muted' }, 'No discharges on this day yet. Upload the HIS TAT report, or the HIS discharge file.'))); return; }
      var ul = h('ul', { class: 'list tatlist' });
      rows.forEach(function (r) { ul.appendChild(tatRow(r)); });
      box.appendChild(h('div', { class: 'card' }, ul));
    }
    function tatRow(r) {
      var std = stdMin(r.std_tat);
      var late = std !== '' && typeof r.actual_tat === 'number' && r.actual_tat > std;
      var steps = h('div', { class: 'tatsteps' }, TIME_ROWS.map(function (t) {
        return h('span', { class: 'tatstep' + (r[t[0]] && r[t[0]] !== 'N/A' ? ' on' : '') + (r.hand.indexOf(t[0]) >= 0 ? ' hand' : '') },
          h('small', null, t[4]),
          h('b', null, hm(r[t[0]], day)));
      }));
      return h('li', { tabindex: 0, onclick: function () { editTat(r, data, load); },
        onkeydown: function (e) { if (e.key === 'Enter') editTat(r, data, load); } },
        h('div', { class: 'pt-row' }, h('span', { class: 'bed' }, r.bed || '—'),
          h('div', null, h('div', { class: 'nm' }, r.name || r.admn_no),
            h('div', { class: 'small muted' }, [r.admn_no, r.consultant, r.payment_mode, r.plan_type].filter(String).join(' · ')),
            steps,
            h('div', { class: 'small tatsum' },
              h('span', null, 'Lab ' + dur(r.lab_tat)), h('span', null, 'Pharmacy ' + dur(r.pharmacy_tat)),
              h('span', null, 'Billing ' + dur(r.billing_tat)), h('span', null, 'TPA ' + dur(r.tpa_tat)),
              h('span', { class: 'badge ' + (late ? 'bad' : typeof r.actual_tat === 'number' ? 'ok' : 'grey') },
                'Actual ' + dur(r.actual_tat) + (r.std_tat ? ' / std ' + r.std_tat : '')),
              r.avoidable ? h('span', { class: 'badge grey' }, r.avoidable) : null),
            r.remarks ? h('div', { class: 'small preline' }, r.remarks) : null)));
    }
    dayIn.addEventListener('change', function () { if (dayIn.value) I.go('tat/' + dayIn.value); });
    file.addEventListener('change', function () {
      var f = file.files[0];
      if (!f) return;
      if (!xlsxReady()) { file.value = ''; return; }
      I.clear(out).appendChild(h('div', { class: 'muted' }, h('span', { class: 'spin' }), ' Reading ' + f.name + '…'));
      f.arrayBuffer().then(function (buf) {
        var parsed = window.HisParse.parseTat(window.XLSX, new Uint8Array(buf));
        if (!parsed.rows.length) throw new Error('The file has no rows with an IPD No.');
        I.clear(out).appendChild(h('div', { class: 'muted' }, h('span', { class: 'spin' }), ' Uploading ' + parsed.rows.length + ' rows…'));
        return I.Api.call('uploadTat', { fileName: f.name, rows: parsed.rows }).then(function (d) {
          var s = d.summary;
          I.clear(out).appendChild(h('div', { class: 'msg ok' }, s.added + ' new discharges, ' + s.updated + ' updated, ' + s.unchanged + ' unchanged. ' +
            (s.notStarted ? s.notStarted + ' not discharged yet (left out). ' : '') +
            (parsed.meta.skippedNoIpd ? parsed.meta.skippedNoIpd + ' rows without an IPD No (day care) left out. ' : '') +
            (s.handKept ? s.handKept + ' rows kept times changed by hand. ' : '') +
            (parsed.meta.missing.length ? 'Columns not found: ' + parsed.meta.missing.join(', ') + '.' : '')));
          load();
        });
      }).catch(function (e) { I.clear(out).appendChild(h('div', { class: 'msg err' }, I.errText(e))); })
        .then(function () { file.value = ''; });
    });
    dl.addEventListener('click', function () {
      if (!xlsxReady()) return;
      dl.disabled = true;
      var month = day.slice(0, 7);
      I.Api.call('tatMonth', { month: month }).then(function (d) {
        var title = 'Discharge Excel Sheet ' + dmy(day).slice(3).replace('-', '.');
        window.XLSX.writeFile(window.XlsxExport.buildTat(d, title), 'Discharge TAT ' + dmy(month + '-01').slice(3) + (S.boot.branch ? ' - ' + S.boot.branch.name : '') + '.xlsx');
      }).catch(function (e) { I.toast(I.errText(e), true); }).then(function () { dl.disabled = false; });
    });
    load();
  };

  function editTat(r, data, reload) {
    var day = r.dis_day;
    var body = h('div', { class: 'form' });
    body.appendChild(h('div', { class: 'formpt' }, h('b', null, r.name || r.admn_no), ' · bed ' + (r.bed || '—') + ' · IP ' + r.admn_no));
    var err = h('div');
    body.appendChild(err);
    var top = h('div', { class: 'formgrid' });
    var pay = h('input', { type: 'text', value: r.payment_mode || '' });
    var plan = h('select', null, [h('option', { value: '' }, '—')].concat(data.planTypes.map(function (p) { return h('option', { value: p, selected: r.plan_type === p }, p); })));
    var std = h('input', { type: 'text', value: r.std_tat || '', placeholder: 'e.g. 4Hrs' });
    var avoid = h('select', null, [h('option', { value: '' }, '—')].concat(data.avoidable.map(function (p) { return h('option', { value: p, selected: r.avoidable === p }, p); })));
    top.appendChild(h('label', { class: 'f' }, h('span', null, 'Payment mode'), pay));
    top.appendChild(h('label', { class: 'f' }, h('span', null, 'Planned / unplanned'), plan));
    top.appendChild(h('label', { class: 'f' }, h('span', null, 'Standard TAT'), std));
    top.appendChild(h('label', { class: 'f' }, h('span', null, 'Avoidable / not avoidable'), avoid));
    body.appendChild(top);
    var grid = h('div', { class: 'tatedit' });
    grid.appendChild(h('div', { class: 'tathead' }, h('span', null, 'Step'), h('span', null, 'Date'), h('span', null, 'Time'), h('span', null, '')));
    var inputs = {};
    TIME_ROWS.forEach(function (t) {
      var v = r[t[0]];
      var na = v === 'N/A';
      var d = h('input', { type: 'date', value: v && !na ? istDay(v) : day, 'aria-label': t[1] + ' date' });
      var tm = h('input', { type: 'time', value: v && !na ? istHM(v) : '', 'aria-label': t[1] + ' time' });
      var naBox = t[3] ? h('input', { type: 'checkbox', checked: na, 'aria-label': t[1] + ' not applicable' }) : null;
      function sync() { d.disabled = tm.disabled = !!(naBox && naBox.checked); }
      if (naBox) { naBox.addEventListener('change', sync); sync(); }
      inputs[t[0]] = { d: d, tm: tm, na: naBox };
      grid.appendChild(h('div', { class: 'tatline' },
        h('span', null, t[1], t[2] ? h('span', { class: 'badge ' + (r.hand.indexOf(t[0]) >= 0 ? 'warn' : 'grey') }, r.hand.indexOf(t[0]) >= 0 ? 'changed by hand' : 'from HIS') : null),
        d, tm, naBox ? h('label', { class: 'small' }, naBox, ' N/A') : h('span')));
    });
    body.appendChild(grid);
    var rem = h('textarea', { rows: 2 }, r.remarks || '');
    body.appendChild(h('label', { class: 'f' }, h('span', null, 'Remarks'), rem));
    if (r.updated) body.appendChild(h('p', { class: 'small muted' }, 'Last saved by ' + r.updated));
    var m = I.modal('Discharge TAT', body, [
      { label: 'Cancel' },
      { label: 'Save', primary: true, onClick: function () {
        var dataOut = { payment_mode: pay.value, plan_type: plan.value, std_tat: std.value, avoidable: avoid.value, remarks: rem.value };
        Object.keys(inputs).forEach(function (k) {
          var x = inputs[k];
          dataOut[k] = x.na && x.na.checked ? 'N/A' : fromParts(x.d.value, x.tm.value);
        });
        return I.Api.call('saveTat', { admn_no: r.admn_no, data: dataOut }).then(function () {
          I.toast('Saved'); reload(); return true;
        }).catch(function (e) { I.clear(err).appendChild(h('div', { class: 'msg err' }, I.errText(e))); return false; });
      } }
    ]);
    m.box.classList.add('wide');
  }
})();
