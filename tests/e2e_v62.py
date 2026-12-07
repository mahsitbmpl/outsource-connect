"""Browser test (v6.2 speed): one-trip sign-in, background loading in small groups after the first page, pages drawn at once
while the server is slow, saves refresh only the pages they change, remembered pages survive an expired session,
app files served from this computer, Parallel run menu switch. (node tools/dev-server.js --demo --month)"""
import asyncio, sys, urllib.request, time, json
from playwright.async_api import async_playwright
BASE = 'http://localhost:8787'; SHOTS = sys.argv[1] if len(sys.argv) > 1 else '/tmp'
CFG = "window.OSC_CONFIG={apiUrl:'https://script.google.com/macros/s/TEST/exec'};"
def bridge(body): return urllib.request.urlopen(urllib.request.Request(BASE + '/api', data=body.encode())).read().decode()
SLOW = {'ms': 0}; CALLS = []
async def handler(r):
    body = r.request.post_data; j = json.loads(body); a = j.get('action')
    CALLS.append(a if a != 'batch' else 'batch:' + ','.join(i['action'] for i in j.get('items', [])))
    if SLOW['ms']: await asyncio.sleep(SLOW['ms'] / 1000)
    await r.fulfill(status=200, content_type='application/json', body=bridge(body))

async def timed_open(pg, href, sel, limit_ms, label):
    t0 = time.time(); await pg.click(f'a[href="{href}"]'); await pg.wait_for_selector(sel); ms = (time.time() - t0) * 1000
    print(f'{label}: {ms:.0f} ms'); assert ms < limit_ms, f'{label} took {ms:.0f} ms'
    return ms

async def main():
    temp = urllib.request.urlopen(BASE + '/__admin').read().decode(); errors = []
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        ctx = await b.new_context(viewport={'width': 1366, 'height': 900})
        await ctx.route('https://script.google.com/**', handler)
        await ctx.route('**/config.js', lambda r: r.fulfill(status=200, content_type='text/javascript', body=CFG))
        pg = await ctx.new_page(); pg.on('pageerror', lambda e: errors.append(str(e))); pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        await pg.goto(BASE + '/console/')
        await pg.fill('input[name=username]', 'admin'); await pg.fill('input[name=password]', temp); await pg.click('button[type=submit]')
        await pg.wait_for_selector('#cpForm'); await pg.fill('input[name=oldPassword]', temp); await pg.fill('input[name=newPassword]', 'Hospital2026x'); await pg.fill('input[name=confirm]', 'Hospital2026x'); await pg.click('#cpForm button[type=submit]')
        await pg.wait_for_selector('#dashRoot'); await pg.wait_for_timeout(2500)

        # ---- 1. sign out and in again with a slow server: ONE request until the dashboard is on screen ----
        await pg.click('#umBtn'); await pg.click('text=Sign out'); await pg.wait_for_selector('input[name=username]')
        assert await pg.evaluate("JSON.parse(localStorage.getItem('osc.rc.index')||'[]').length") == 0, 'sign out forgets remembered pages'
        SLOW['ms'] = 1500; CALLS.clear()
        await pg.fill('input[name=username]', 'admin'); await pg.fill('input[name=password]', 'Hospital2026x')
        t0 = time.time(); await pg.click('button[type=submit]'); await pg.wait_for_selector('#dashRoot .kpi'); ms = (time.time() - t0) * 1000
        print('sign-in to dashboard:', f'{ms:.0f} ms', 'requests:', CALLS[:])
        assert CALLS[0] == 'auth.login' and 'meta.bootstrap' not in CALLS and 'dashboard' not in CALLS, CALLS
        assert ms < 1500 + 1200, 'dashboard drawn after ONE slow trip, not three'
        await pg.wait_for_timeout(1500 + 1500)
        bg = [c for c in CALLS[1:]]
        print('background loading:', bg)
        assert all(c.startswith('batch:') or c in ('meta.reasonCodes', 'duties.list') for c in bg), bg
        assert all(len(c.split(',')) <= 4 for c in bg), 'small groups'
        assert not any('meta.bootstrap' in c for c in CALLS), 'start-up data came with the sign-in'
        assert not any(c.startswith('batch:') and 'dashboard' in c.split(':')[1].split(',') for c in bg), 'dashboard not loaded twice'

        # ---- 2. server still slow (1.5 s): pages open from what the background loading fetched ----
        await timed_open(pg, '#/exceptions', '#xl, .xc, .empty', 700, 'Exceptions')
        await timed_open(pg, '#/punches', '#pTable, table, .empty', 700, 'Punches')
        await timed_open(pg, '#/unrecognised', 'table, .empty', 700, 'Unrecognised faces')
        await timed_open(pg, '#/duties', 'table, .empty', 700, 'Duties')
        await timed_open(pg, '#/tablet', '.card', 700, 'Tablet')
        await timed_open(pg, '#/month', '#mDepts', 900, 'Month-end pack (first open also loads its code)')
        await timed_open(pg, '#/staff', 'table, .empty', 700, 'Staff')

        # ---- 3. a save refreshes only the pages it can change ----
        CALLS.clear()
        tok = await pg.evaluate("JSON.parse(localStorage.getItem('osc.session')).token")
        await pg.evaluate("""async () => { const m = await import('./js/api.js'); await m.api('penalties.add', { date: window.OSC.addDays(new Date(Date.now()+19800000).toISOString().slice(0,10), -1), deptCode: 'HK', amount: 100, reason: 'Late reporting test' }); }""")
        t_staff = await timed_open(pg, '#/companies', '.card, table', 700, 'Companies after a penalty (not changed by it)')
        t0 = time.time(); await pg.click('a[href="#/penalties"]'); await pg.wait_for_selector('text=Late reporting test'); t_pen = (time.time() - t0) * 1000
        print(f'Penalties after the save (waits for fresh data): {t_pen:.0f} ms'); assert t_pen > 1000, 'changed page waited for the fresh answer'

        # ---- 4. session expires: remembered pages survive, next sign-in shows them at once ----
        SLOW['ms'] = 0
        await pg.evaluate("(() => { const s = JSON.parse(localStorage.getItem('osc.session')); s.token = 'expired-token'; localStorage.setItem('osc.session', JSON.stringify(s)); })()")
        await pg.click('a[href="#/dashboard"], a[href="#/home"]'); await pg.wait_for_timeout(300)
        await pg.evaluate("(async () => { const m = await import('./js/api.js'); try { await m.api('auth.me'); } catch (e) {} })()")
        await pg.wait_for_selector('input[name=username]')
        kept = await pg.evaluate("JSON.parse(localStorage.getItem('osc.rc.index')||'[]').length"); print('remembered pages kept after expiry:', kept); assert kept >= 5
        await pg.fill('input[name=username]', 'admin'); await pg.fill('input[name=password]', 'Hospital2026x'); await pg.click('button[type=submit]'); await pg.wait_for_selector('#dashRoot .kpi')
        SLOW['ms'] = 1500; await pg.wait_for_timeout(300)
        await timed_open(pg, '#/staff', 'table, .empty', 700, 'Staff after signing in again')
        await timed_open(pg, '#/tablet', '.card', 700, 'Tablet after signing in again')
        SLOW['ms'] = 0

        # ---- 5. Parallel run page can be hidden ----
        assert await pg.locator('#sideLinks a[href="#/parallel"]').count() == 1
        tok = await pg.evaluate("JSON.parse(localStorage.getItem('osc.session')).token")
        r = json.loads(bridge(json.dumps({'action': 'settings.update', 'token': tok, 'data': {'key': 'showParallelRun', 'value': 'false', 'reason': 'Parallel month finished'}})))
        assert r['ok'], r
        await pg.evaluate("localStorage.removeItem('osc.boot')"); await pg.goto(BASE + '/console/#/home'); await pg.reload(); await pg.wait_for_selector('#dashRoot')
        for _ in range(40):
            if await pg.locator('#sideLinks a[href="#/parallel"]').count() == 0: break
            await pg.wait_for_timeout(200)
        assert await pg.locator('#sideLinks a[href="#/parallel"]').count() == 0
        print('Parallel run hidden from the menu')

        # ---- 6. app files come from this computer (service worker), not downloaded again ----
        await pg.evaluate("navigator.serviceWorker.ready.then(() => true)"); await pg.wait_for_timeout(800)
        await ctx.route('**/console/js/**', lambda r: r.abort())
        await ctx.route('**/console/css/**', lambda r: r.abort())
        await pg.reload(); await pg.wait_for_selector('#dashRoot .kpi', timeout=8000)
        print('app opened with the app files served from this computer')
        await pg.screenshot(path=f'{SHOTS}/v62_dashboard.png')

        bad = [e for e in errors if 'Failed to load resource' not in e and 'net::ERR' not in e and 'expired' not in e.lower() and 'sign in' not in e.lower()]
        assert not bad, bad
        await b.close()
    print('E2E v6.2 OK')
asyncio.run(main())
