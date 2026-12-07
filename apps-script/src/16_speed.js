/* ===== 16 Speed: remembered answers for the console's read pages =====
 * A page asked again (by any user) is answered from Google's cache without opening the Sheet, as long as nothing was
 * saved since (the data version changes on every save, see Db.touch). Answers are stored compressed, in pieces.
 */
var Speed = (function () {
  // action -> seconds to keep. Short for pages that show live tablet status.
  var KEEP = {
    'dashboard': 360, 'home.summary': 360, 'staff.list': 900, 'staff.get': 900, 'companies.list': 900, 'companies.get': 900, 'departments.list': 900,
    'exceptions.list': 900, 'duties.list': 900, 'punches.byDate': 900, 'punches.range': 900, 'unrecognised.list': 900, 'rules.list': 900,
    'penalties.list': 900, 'deductions.list': 900, 'decide.list': 900, 'month.status': 900, 'month.preview': 900, 'month.bills': 900,
    'month.compare': 900, 'face.summary': 300, 'face.thumb': 900, 'meta.reasonCodes': 3600
  };
  var PIECE = 90000, MAX_PIECES = 10;
  // v6.2: pages that show raw tablet data also depend on INTAKE_VER (see Db.touch); all others ignore new punches until the 5-minute job turns them into duties
  var INTAKE_READERS = { 'dashboard': 1, 'punches.byDate': 1, 'punches.range': 1, 'unrecognised.list': 1 };
  // v6.2: pages the 5-minute job prepares again after it runs, if somebody opened them in the last 2 hours
  var WARM = { 'dashboard': 1, 'home.summary': 1, 'exceptions.list': 1, 'duties.list': 1, 'punches.range': 1, 'punches.byDate': 1, 'unrecognised.list': 1,
    'month.status': 1, 'month.preview': 1, 'month.bills': 1, 'decide.list': 1, 'penalties.list': 1, 'deductions.list': 1, 'staff.list': 1, 'companies.list': 1, 'face.summary': 1 };
  var RECENT = 'RC_RECENT', RECENT_MAX = 16, RECENT_HOURS = 2;
  function cache() { return CacheService.getScriptCache(); }
  function version() {
    var c = cache(), v = c.get('DATA_VER');
    if (!v) { v = String(Date.now()); c.put('DATA_VER', v, 21600); }
    return v;
  }
  function intakeVersion() {
    var c = cache(), v = c.get('INTAKE_VER');
    if (!v) { v = String(Date.now()); c.put('INTAKE_VER', v, 21600); }
    return v;
  }
  function keyOf(user, action, data) {
    var raw = user.role + '|' + action + '|' + JSON.stringify(data || {});
    var ver = version() + (INTAKE_READERS[action] ? '.' + intakeVersion() : '');
    return 'RC:' + ver + ':' + Db.rowHash('', ['k'], [raw]).slice(0, 40);
  }
  /** Notes a page that had to be worked out, so the 5-minute job can prepare it again (only list-type pages). */
  function noteRecent(user, action, data) {
    if (!WARM[action]) return;
    var c = cache(), list = [];
    try { list = JSON.parse(c.get(RECENT) || '[]'); } catch (e) { list = []; }
    var id = user.role + '|' + action + '|' + JSON.stringify(data || {}), now = Date.now();
    list = list.filter(function (x) { return x.id !== id && now - x.t < RECENT_HOURS * 3600000; });
    list.unshift({ id: id, r: user.role, a: action, d: data || {}, t: now });
    c.put(RECENT, JSON.stringify(list.slice(0, RECENT_MAX)), 21600);
  }
  /**
   * Called at the end of the 5-minute job: works out again the pages people opened recently that are no longer remembered
   * (because the job or a save changed the data), so the next click is answered from memory. Stops after `budgetMs`.
   */
  function warm(budgetMs) {
    var t0 = Date.now(), done = 0, list = [];
    try { list = JSON.parse(cache().get(RECENT) || '[]'); } catch (e) { return 0; }
    for (var i = 0; i < list.length; i++) {
      if (Date.now() - t0 > (budgetMs || 8000)) break;
      var x = list[i];
      if (Date.now() - x.t > RECENT_HOURS * 3600000 || !ROUTES[x.a]) continue;
      try {
        var user = { username: 'system', fullName: 'System', role: x.r, mustChange: false };
        var key = keyOf(user, x.a, x.d);
        if (cache().get(key)) continue; // still remembered
        save(key, ROUTES[x.a][1](user, x.d), KEEP[x.a]);
        done++;
      } catch (e) { /* a page that fails is simply worked out when opened */ }
    }
    return done;
  }
  function load(key) {
    var c = cache(), head = c.get(key);
    if (!head) return undefined;
    var n = parseInt(head, 10); if (!(n > 0)) return undefined;
    var keys = []; for (var i = 0; i < n; i++) keys.push(key + ':' + i);
    var got = c.getAll(keys), parts = [];
    for (var j = 0; j < n; j++) { if (got[keys[j]] == null) return undefined; parts.push(got[keys[j]]); }
    var bytes = Utilities.base64Decode(parts.join(''));
    return JSON.parse(Utilities.ungzip(Utilities.newBlob(bytes, 'application/x-gzip')).getDataAsString());
  }
  function save(key, value, seconds) {
    var json = JSON.stringify(value);
    var b64 = Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(json, 'application/json')).getBytes());
    var n = Math.ceil(b64.length / PIECE); if (n > MAX_PIECES) return false;
    var put = {}; for (var i = 0; i < n; i++) put[key + ':' + i] = b64.slice(i * PIECE, (i + 1) * PIECE);
    cache().putAll(put, seconds); cache().put(key, String(n), seconds);
    return true;
  }
  /** Returns the remembered answer, or computes it and remembers it. Never fails because of the cache. */
  function remembered(user, action, data, compute) {
    var key = null;
    try { key = keyOf(user, action, data); var hit = load(key); if (hit !== undefined) { Speed.lastHit = true; return hit; } } catch (e) { key = key || null; }
    Speed.lastHit = false;
    var value = compute();
    if (key) { try { save(key, value, KEEP[action]); noteRecent(user, action, data); } catch (e) { /* too big or cache full: fine */ } }
    return value;
  }
  return { cacheable: function (a) { return !!KEEP[a]; }, remembered: remembered, version: version, warm: warm, lastHit: false };
})();
