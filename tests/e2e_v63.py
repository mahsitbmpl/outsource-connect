"""
Browser test (v6.3): the enrollment station on the tablet with a simulated person in front of the camera, while the server is slow.
Covers what went wrong in December: the next person shown as the one just enrolled, two people in front, the app stopping
during an enrollment, reopening the app by hand. Run: node tools/dev-server.js --demo &   python3 tests/e2e_v63.py /tmp/shots
"""
import asyncio, sys, urllib.request, json, time
from playwright.async_api import async_playwright
BASE = 'http://localhost:8787'; SHOTS = sys.argv[1] if len(sys.argv) > 1 else '/tmp'
CFG = "window.OSC_CONFIG={apiUrl:'https://script.google.com/macros/s/TEST/exec'};"
def bridge(body): return urllib.request.urlopen(urllib.request.Request(BASE + '/api', data=body.encode())).read().decode()
NET = {'ms': 0, 'off': False}; CALLS = []
async def kiosk_net(r):
    CALLS.append(json.loads(r.request.post_data).get('action'))
    if NET['off']: return await r.abort()
    if NET['ms']: await asyncio.sleep(NET['ms'] / 1000)
    try: await r.fulfill(status=200, content_type='application/json', body=bridge(r.request.post_data))
    except Exception: pass  # the page was restarted meanwhile
async def wire(ctx, h):
    await ctx.route('https://script.google.com/**', h)
    await ctx.route('**/config.js', lambda r: r.fulfill(status=200, content_type='text/javascript', body=CFG))
async def fast(r): await r.fulfill(status=200, content_type='application/json', body=bridge(r.request.post_data))

HOOKS = """() => {
  const vec = (n) => Array.from({ length: 128 }, (_, i) => (i === n ? 1 : 0));
  window.__p = (n, o) => { const h = window.__kiosk.face; if (n == null) { h.face = () => null; h.desc = null; return; }
    h.desc = () => vec(n); h.face = () => Object.assign({ raw: {}, box: { x: 200, y: 100, width: 200, height: 220 }, score: 0.95, widthRatio: 0.31, cx: 0.47, cy: 0.33, others: 0, otherRatio: 0, ear: 0.3, yaw: 0, roll: 0 }, o || {}); };
  window.__p(null);
}"""
async def mode(k, m, t=8000): await k.wait_for_function(f"document.body.dataset.mode==='{m}'", timeout=t)
async def tap(k, sel): await k.click(sel, timeout=5000)
async def corner(k):
    await k.mouse.move(40, 40); await k.mouse.down(); await k.wait_for_timeout(1400); await k.mouse.up(); await mode(k, 'pin')
async def pin(k, digits):
    for d in digits: await tap(k, f'[data-k="{d}"]')
    await tap(k, '[data-k="OK"]')

async def dump(k):
    print("STATE", await k.evaluate("({m:document.body.dataset.mode, w:window.__kiosk.S.resultWho, t:document.querySelector(\"#app\").innerText.slice(0,200), cd:window.__kiosk.S.cooldown, n:performance.now(), unk:window.__kiosk.S.unknown})"))

async def main():
    temp = urllib.request.urlopen(BASE + '/__admin').read().decode(); errors = []
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
        cctx = await b.new_context(viewport={'width': 1366, 'height': 900}); await wire(cctx, fast); con = await cctx.new_page()
        con.on('pageerror', lambda e: errors.append('console: ' + str(e)))
        await con.goto(BASE + '/console/')
        await con.fill('input[name=username]', 'admin'); await con.fill('input[name=password]', temp); await con.click('button[type=submit]')
        await con.wait_for_selector('#cpForm'); await con.fill('input[name=oldPassword]', temp); await con.fill('input[name=newPassword]', 'Hospital2026x'); await con.fill('input[name=confirm]', 'Hospital2026x')
        await con.click('button[type=submit]'); await con.wait_for_selector('.kpi')
        await con.click('a[href="#/tablet"]'); await con.wait_for_selector('#add'); await con.click('#add'); await con.click('.dialog button[type=submit]')
        await con.wait_for_selector('.secret'); code = (await con.inner_text('.secret')).strip(); await con.click('.dialog button[type=submit]')
        await con.wait_for_selector('text=No kiosk PIN is set')

        kctx = await b.new_context(viewport={'width': 1152, 'height': 720}, permissions=['camera'], has_touch=True); await wire(kctx, kiosk_net)
        k = await kctx.new_page(); k.on('pageerror', lambda e: errors.append('kiosk: ' + str(e)))
        await k.goto(BASE + '/kiosk/'); await k.wait_for_selector('#code'); await k.fill('#code', code); await k.click('#setupForm button')
        await mode(k, 'idle', 120000); await k.evaluate(HOOKS)

        # ---- 1. PIN: set in the console, reaches the tablet by itself; weak and wrong ones refused ----
        await corner(k); assert 'No kiosk PIN' in await k.inner_text('#app'); await tap(k, '#cl'); await mode(k, 'idle')
        await con.click('#pin'); await con.fill('input[name=pin]', '1234'); await con.fill('input[name=pin2]', '1234'); await con.click('.dialog button[type=submit]')
        await con.wait_for_selector('text=Too easy to guess')
        await con.fill('input[name=pin]', '4826'); await con.fill('input[name=pin2]', '4826'); await con.click('.dialog button[type=submit]'); await con.wait_for_selector('text=hold the top-left corner')
        await k.wait_for_function("!!window.__kiosk.S.config.pin", timeout=25000)
        await corner(k); await pin(k, '4827'); await k.wait_for_selector('text=Wrong PIN'); await k.screenshot(path=f'{SHOTS}/s1_pin.png')
        await pin(k, '4826'); await mode(k, 'menu'); await k.screenshot(path=f'{SHOTS}/s2_menu.png')

        # a tablet setting changed in the console arrives within one poll (before: up to 30 minutes)
        await con.evaluate("(async () => { const m = await import('./js/api.js'); await m.api('settings.update', { key: 'livenessEnabled', value: 'false', reason: 'As on the real tablet' }); })()")
        await k.wait_for_function("window.__kiosk.S.config.liveness === false", timeout=25000)

        # ---- 2. enrollment while the server needs 9 seconds per answer (longer than the 8-second stuck check) ----
        NET['ms'] = 9000
        await tap(k, '#en'); await mode(k, 'list'); total = await k.evaluate("window.__kiosk.S.roster.length"); await k.screenshot(path=f'{SHOTS}/s3_list.png')
        assert await k.locator('.kp').count() == total and total >= 5
        await k.evaluate("window.__p(0)"); t0 = time.time(); await tap(k, '.kp[data-i="HK001"]'); await mode(k, 'enroll'); await k.wait_for_timeout(250); await k.screenshot(path=f'{SHOTS}/s4_capture.png')
        await mode(k, 'review'); ms = (time.time() - t0) * 1000; print(f'5 pictures taken in {ms:.0f} ms'); assert ms < 6000
        assert 'HK001' in await k.inner_text('#app'); await k.screenshot(path=f'{SHOTS}/s5_review.png')
        t0 = time.time(); await tap(k, '#sv'); await mode(k, 'saved'); ms = (time.time() - t0) * 1000; print(f'saved on the tablet in {ms:.0f} ms (server slow)'); assert ms < 1500
        await k.screenshot(path=f'{SHOTS}/s6_saved.png')

        # ---- 3. the first person has not stepped away: the tablet refuses to enroll the same face as the next person ----
        await tap(k, '#nx'); await mode(k, 'review'); txt = await k.inner_text('#app'); assert 'already enrolled' in txt and 'HK001' in txt, txt
        assert await k.locator('#sv').count() == 0; await k.screenshot(path=f'{SHOTS}/s7_same_face.png'); await tap(k, '#ca'); await mode(k, 'list')

        # ---- 4. two people in front: waits. Another person steps in halfway: starts again, never mixes ----
        await k.evaluate("window.__p(1, { others: 1, otherRatio: 0.8 })"); await tap(k, '.kp[data-i="HK002"]'); await mode(k, 'enroll'); await k.wait_for_timeout(1500)
        assert await k.evaluate("window.__kiosk.S.enroll.cap.count()") == 0; assert 'Only one person' in await k.inner_text('#hint')
        await k.evaluate("window.__p(1)"); await k.wait_for_function("window.__kiosk.S.enroll.cap.count() >= 2", timeout=5000)
        await k.evaluate("window.__p(2, { cx: 0.5 })"); await k.wait_for_selector('#hint:has-text("Face changed")', timeout=5000); await k.evaluate("window.__p(1)")
        await mode(k, 'review'); assert await k.evaluate("window.__kiosk.S.enroll.cap.samples().every((d) => d[1] === 1)"), 'all five pictures are of one person'
        await tap(k, '#sv'); await mode(k, 'saved'); await tap(k, '#cl'); await mode(k, 'idle')

        # ---- 5. the person just enrolled stays in front: NO punch (this was the "ABC IN" problem) ----
        await k.evaluate("window.__p(0)"); await k.wait_for_function("/step away/.test((document.querySelector('#prompt') || {}).innerText || '')", timeout=8000); await k.wait_for_timeout(2500)
        assert await k.evaluate("window.__kiosk.S.diag.punches") == 0, 'no accidental punch'; await k.screenshot(path=f'{SHOTS}/s8_step_away.png')
        await k.evaluate("window.__p(null)"); await mode(k, 'idle')
        NET['ms'] = 0
        await k.wait_for_function("Object.keys(window.__kiosk.S.local).length === 0", timeout=60000)
        st = await k.evaluate("({ stalls: window.__kiosk.S.diag.loopStalls, reload: window.__kiosk.S.diag.reloadReason, faces: Object.keys(window.__kiosk.S.faces).length, failed: window.__kiosk.S.failed })")
        print('after the slow server:', st); assert st['stalls'] == 0 and st['reload'] == '' and st['faces'] == 2 and not st['failed'], st

        # ---- 6. queue at shift change: the second person is served while the first result is still shown ----
        await k.evaluate("window.__kiosk.S.hold = window.KioskLogic.Hold(5000)")  # as if a minute has passed
        await k.evaluate("window.__p(0)"); await mode(k, 'result'); assert 'IN' in await k.inner_text('.k-status'); t0 = time.time()
        await k.evaluate("window.__p(1)"); 
        try: await k.wait_for_function("document.querySelector('.k-meta') && document.querySelector('.k-meta').innerText.includes('HK002')", timeout=8000)
        except Exception: await dump(k); raise
        ms = (time.time() - t0) * 1000
        print(f'next person served after {ms:.0f} ms (a result stays 4,500 ms)'); assert ms < 3500
        await k.evaluate("window.__p(null)"); await mode(k, 'idle', 10000)
        CALLS.clear(); await k.wait_for_function("window.__kiosk.S.counts && window.__kiosk.S.counts.photos === 0 && window.__kiosk.S.counts.main === 0", timeout=60000)

        # ---- 7. no internet: enroll and punch still work, everything is sent later ----
        NET['off'] = True
        await corner(k); await pin(k, '4826'); await mode(k, 'menu'); await tap(k, '#en'); await k.fill('#q', 'hk003'); assert await k.locator('.kp').count() == 1
        await k.evaluate("window.__p(3)"); await tap(k, '.kp'); await mode(k, 'review'); await tap(k, '#sv'); await mode(k, 'saved'); await tap(k, '#ls'); await mode(k, 'list'); await k.fill('#q', 'hk003')
        assert 'uploading' in await k.inner_text('.kp'); await k.screenshot(path=f'{SHOTS}/s9_waiting.png'); await tap(k, '#cl')
        await k.evaluate("window.__kiosk.S.hold = window.KioskLogic.Hold(5000)"); await mode(k, 'result'); assert 'HK003' in await k.inner_text('.k-meta'); await k.evaluate("window.__p(null)")
        # the tablet is restarted while still offline: nothing is lost
        NET['off'] = False
        await k.evaluate("fetch('js/kiosk.js')")
        await k.reload(); await mode(k, 'idle', 120000); await k.evaluate(HOOKS)
        await k.wait_for_function("window.__kiosk.S.faces['HK003'] && window.__kiosk.S.counts && window.__kiosk.S.counts.main === 0", timeout=60000)
        assert await k.evaluate("!!window.__kiosk.S.byId['HK003'].thumb"), 'photo kept'

        # ---- 8. console: photos of punches, mix-up check, request from the staff page, restart ----
        await con.goto(BASE + '/console/#/punches'); await con.wait_for_selector('table.t', timeout=10000); await con.reload(); await con.wait_for_selector('[data-ph]', timeout=15000)
        assert await con.locator('table.t tbody tr').count() == 3
        await k.wait_for_function("window.__kiosk.S.counts.photos === 0", timeout=60000)
        await con.locator('[data-ph]').first.click(); await con.wait_for_selector('#ph img', timeout=8000); await con.click('.dialog button[type=submit]')
        await con.goto(BASE + '/console/#/staff/HK004'); await con.wait_for_selector('#bEnroll'); await con.click('#bEnroll'); await con.wait_for_selector('#enrSt .note')
        await k.evaluate("window.__p(4)"); await mode(k, 'review', 30000); await tap(k, '#sv'); await mode(k, 'result'); assert 'Face enrolled' in await k.inner_text('.k-status'); await k.evaluate("window.__p(null)")
        await con.locator('#enrSt', has_text='Done').wait_for(timeout=20000); await con.click('.dialog button[type=submit]')
        await k.wait_for_timeout(16000); assert await k.evaluate("document.body.dataset.mode") == 'idle', 'the finished request does not start again'
        await con.goto(BASE + '/console/#/tablet'); await con.wait_for_selector('#fchk'); await con.click('#fchk'); await con.wait_for_selector('text=Check of 4 enrolled people'); await con.wait_for_selector('text=Punches right after enrolling')  # this test punched within 2 minutes on purpose
        assert await con.locator('text=Faces that are too alike').count() == 0
        await con.screenshot(path=f'{SHOTS}/s10_console.png', full_page=True)
        await con.click('[data-restart]'); await con.click('.dialog button[type=submit]')
        await k.wait_for_function("(localStorage.getItem('osc.k.reload') || '').includes('from the console')", timeout=25000); await mode(k, 'idle', 120000)
        started = await k.evaluate("performance.timeOrigin"); await k.wait_for_timeout(18000)
        assert await k.evaluate("performance.timeOrigin") == started, 'restarts once, not again and again'; print('restarted once from the console')

        # a face in front while the menu is opened: the camera round still running must not cover the menu
        await k.evaluate(HOOKS); await k.evaluate("(() => { const h = window.__kiosk.face; h.desc = () => Array.from({ length: 128 }, (_, i) => (i === 9 ? 1 : 0)); h.face = () => new Promise((r) => setTimeout(() => r({ raw: {}, box: { x: 200, y: 100, width: 200, height: 220 }, score: 0.95, widthRatio: 0.31, cx: 0.47, cy: 0.33, others: 0, otherRatio: 0, ear: 0.3, yaw: 0, roll: 0 }), 700)); })()")
        await k.wait_for_timeout(300)
        for _ in range(3): await k.evaluate("window.__kiosk.station.menu()"); await k.wait_for_timeout(1500); assert await k.evaluate("document.body.dataset.mode") == 'menu', 'menu stays'; await k.evaluate("window.__kiosk.station.close()"); await k.wait_for_timeout(300)
        await k.evaluate("window.__p(null)"); await mode(k, 'idle', 12000)

        # ---- 9. camera check, and a forgotten menu closes by itself ----
        await k.evaluate(HOOKS); await corner(k); await pin(k, '4826'); await mode(k, 'menu'); await tap(k, '#cc'); await k.evaluate("window.__p(1)")
        await k.wait_for_selector('#cv:has-text("HK002")', timeout=8000); await k.screenshot(path=f'{SHOTS}/s11_check.png'); await tap(k, '#bk'); await mode(k, 'menu')
        await k.evaluate("window.__p(null)"); await k.evaluate("(() => { const n = performance.now.bind(performance); performance.now = () => n() + 61000; })()"); await mode(k, 'idle', 12000); print('a forgotten menu closes by itself')
        await b.close()
    real = [e for e in errors if 'Failed to fetch' not in e]
    print('JS errors:', real or 'none'); assert not real
    print('E2E v6.3 OK')
asyncio.run(main())
