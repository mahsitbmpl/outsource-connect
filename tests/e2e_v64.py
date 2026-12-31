"""
Browser test (v6.4): "This face is already enrolled" for the wrong person, as seen on 30-Dec-2026.
Look-alike -> compare the photos and save; same person under a second name -> refused; two people too alike at punch time -> tap your name;
Remove face and Allow look-alike in the console. Run: node tools/dev-server.js --demo &   python3 tests/e2e_v64.py /tmp/shots
"""
import asyncio, sys, urllib.request, time
from playwright.async_api import async_playwright
BASE = 'http://localhost:8787'; SHOTS = sys.argv[1] if len(sys.argv) > 1 else '/tmp'
CFG = "window.OSC_CONFIG={apiUrl:'https://script.google.com/macros/s/TEST/exec'};"
def bridge(body): return urllib.request.urlopen(urllib.request.Request(BASE + '/api', data=body.encode())).read().decode()
async def wire(ctx):
    async def h(r):
        try: await r.fulfill(status=200, content_type='application/json', body=bridge(r.request.post_data))
        except Exception: pass
    await ctx.route('https://script.google.com/**', h)
    await ctx.route('**/config.js', lambda r: r.fulfill(status=200, content_type='text/javascript', body=CFG))
# __x(a): a person in front whose face numbers are at place a on a line, so the distance between two people is exactly the difference
HOOKS = """() => { const S = window.__kiosk.S, h = window.__kiosk.face; S.hold.check = () => false; let n = 0;
  window.__x = (a) => { if (a == null) { h.face = () => null; h.desc = null; return; }
    h.desc = () => Array.from({ length: 128 }, (_, i) => (i === 0 ? a : i === 100 + (n % 5) ? (n++, 0.02) : 0));
    h.face = () => ({ raw: {}, box: { x: 200, y: 100, width: 200, height: 220 }, score: 0.95, widthRatio: 0.31, cx: 0.47, cy: 0.33, others: 0, otherRatio: 0, ear: 0.3, yaw: 0, roll: 0 }); };
  window.__x(null); }"""
async def mode(k, m, t=9000): await k.wait_for_function(f"document.body.dataset.mode==='{m}'", timeout=t)
async def enroll(k, sid, a):
    await k.evaluate("window.__x(null); window.__kiosk.station.list()"); await k.click('#fA'); await k.click(f'[data-i="{sid}"]')
    await k.evaluate(f"window.__x({a})"); await mode(k, 'review', 15000)
async def console_dialog(con, sid, button, fields):
    await con.goto(BASE + '/console/#/staff/' + sid); await con.wait_for_selector(f'h2 + .tnum:has-text("{sid}")'); await con.click(button)
    for n, v in fields.items(): await con.fill(f'.dialog [name={n}]', v)
    await con.click('.dialog button[type=submit]')

async def main():
    temp = urllib.request.urlopen(BASE + '/__admin').read().decode(); errors = []
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'])
        cctx = await b.new_context(viewport={'width': 1366, 'height': 900}); await wire(cctx); con = await cctx.new_page(); con.on('pageerror', lambda e: errors.append('console: ' + str(e)))
        await con.goto(BASE + '/console/')
        await con.fill('input[name=username]', 'admin'); await con.fill('input[name=password]', temp); await con.click('button[type=submit]')
        await con.wait_for_selector('#cpForm'); await con.fill('input[name=oldPassword]', temp); await con.fill('input[name=newPassword]', 'Hospital2026x'); await con.fill('input[name=confirm]', 'Hospital2026x')
        await con.click('button[type=submit]'); await con.wait_for_selector('.kpi')
        await con.click('a[href="#/tablet"]'); await con.wait_for_selector('#add'); await con.click('#add'); await con.click('.dialog button[type=submit]')
        await con.wait_for_selector('.secret'); code = (await con.inner_text('.secret')).strip(); await con.click('.dialog button[type=submit]')
        await con.evaluate("import('/console/js/api.js').then((m) => m.api('settings.update', { key: 'livenessEnabled', value: 'false', reason: 'As on the real tablet' }))")
        kctx = await b.new_context(viewport={'width': 1152, 'height': 720}, permissions=['camera'], has_touch=True); await wire(kctx)
        k = await kctx.new_page(); k.on('pageerror', lambda e: errors.append('kiosk: ' + str(e)))
        await k.goto(BASE + '/kiosk/'); await k.wait_for_selector('#code'); await k.fill('#code', code); await k.click('#setupForm button')
        await mode(k, 'idle', 120000); await k.evaluate(HOOKS)
        A, B, C = await k.evaluate("window.__kiosk.S.roster.slice(0,3).map((r) => r.i)")
        name = lambda i: k.evaluate(f"window.__kiosk.S.roster.find((r) => r.i==='{i}').n")

        # 1. first person: the normal question
        await enroll(k, A, 0); assert 'Is this the right person?' in await k.inner_text('#app'); await k.click('#sv'); await mode(k, 'saved')
        # 2. a look-alike: two photos next to each other, and it can be saved
        await enroll(k, B, 0.42); t = await k.inner_text('#app')
        assert 'Compare the two photos' in t and await name(A) in t and await name(B) in t and 'Different person, save' in t and 'Same person, do not save' in t, t
        assert await k.locator('.k-pair img').count() == 2, 'both photos are visible'
        await k.screenshot(path=SHOTS + '/v64_compare.png'); await k.click('#sv'); await mode(k, 'saved')
        # 3. really the same person under another name: not saved
        await enroll(k, C, 0.03); t = await k.inner_text('#app')
        assert 'already enrolled' in t and '5 of 5 pictures' in t and await k.locator('#sv').count() == 0, t
        await k.screenshot(path=SHOTS + '/v64_same.png'); await k.click('#ca'); await mode(k, 'list'); assert not await k.evaluate(f"!!window.__kiosk.S.byId['{C}']")
        print('look-alike saved after comparing; the same person under a second name refused')
        await k.wait_for_function("window.__kiosk.S.counts && window.__kiosk.S.counts.main===0", timeout=15000)

        # 4. punch: too alike -> the tablet asks
        await k.click('#cl'); await mode(k, 'idle'); await k.evaluate("window.__kiosk.S.cooldown={}; window.__x(0.21)"); await mode(k, 'who')
        t = await k.inner_text('#app'); assert await name(A) in t and await name(B) in t and 'Tap your name' in t
        await k.screenshot(path=SHOTS + '/v64_who.png')
        await k.evaluate("window.__x(null)"); await mode(k, 'idle', 15000); print('nobody tapped: back to the clock')
        await k.evaluate("window.__x(0.21)"); await mode(k, 'who'); await k.click('#nm'); await mode(k, 'result'); assert 'Not recognised' in await k.inner_text('#app')
        await mode(k, 'who', 15000); await k.click(f'[data-w="{B}"]'); await mode(k, 'result'); t = await k.inner_text('#app')
        assert 'IN accepted' in t and await name(B) in t, t
        await k.wait_for_timeout(7000); assert await k.evaluate("document.body.dataset.mode") != 'who', 'not asked again directly after the punch'
        # a clear face is never asked
        await k.evaluate("window.__x(null)"); await mode(k, 'idle'); await k.evaluate("window.__kiosk.S.cooldown={}; window.__x(-0.05)"); await mode(k, 'result'); assert await name(A) in await k.inner_text('#app')
        await k.evaluate("window.__x(null)"); print('two people too alike: the person taps the name; a clear face punches at once')

        # 5. console: the marked punch, then remove face
        await con.goto(BASE + '/console/#/punches'); await con.wait_for_selector('#pch', timeout=20000); await con.click('#pch'); t = await con.inner_text('#pl')
        assert 'Check photo' in t and B in t and 'face also like ' + A in t and t.count('IN\n') <= 3, t
        await con.screenshot(path=SHOTS + '/v64_punches.png')
        await con.goto(BASE + '/console/#/staff/' + A); await con.wait_for_selector('#bNoFace'); await con.click('#bNoFace'); await con.wait_for_selector('.dialog'); await con.screenshot(path=SHOTS + '/v64_remove.png')
        await con.click('.dialog button[type=submit]'); await con.wait_for_selector('.dialog >> text=Enter a reason'); await con.fill('.dialog [name=reason]', 'Wrong person was enrolled'); await con.click('.dialog button[type=submit]')
        await con.wait_for_selector('#bEnroll:has-text("Enroll face")'); assert await con.locator('#bNoFace').count() == 0
        t0 = time.time(); await k.wait_for_function(f"!window.__kiosk.S.byId['{A}'] && !window.__kiosk.S.local['{A}']", timeout=25000); print('removed in the console; gone from the tablet after %.0f s' % (time.time() - t0))
        assert await k.evaluate(f"!!window.__kiosk.S.byId['{B}']")
        # 6. twins: refused, allowed by the Admin, then compared and saved
        await enroll(k, C, 0.3); assert await k.locator('#sv').count() == 0; await k.click('#ca')
        await console_dialog(con, C, '#bAlike', {'otherId': B, 'reason': 'Twins, both seen'}); await con.wait_for_selector('text=can both be enrolled now')
        await k.wait_for_function("Object.values(window.__kiosk.S.alike).includes(2)", timeout=25000)
        await enroll(k, C, 0.3); await k.click('#sv'); await mode(k, 'saved'); await k.evaluate("window.__x(null)"); await k.click('#cl')
        # 7. the 5 pictures arrive in the background
        for _ in range(60):
            pics = await con.evaluate(f"import('/console/js/api.js').then((m) => m.api('face.pics', {{ staffId: '{C}' }}))")
            if pics: break
            await k.wait_for_timeout(1000)
        assert pics, await k.evaluate("window.__kiosk.queue.all().then((q) => q.map((x) => [x.kind, x.tries]))")
        w = await con.evaluate("(u) => { const i = new Image(); i.src = u; return i.decode().then(() => i.width + 'x' + i.height); }", pics[0]['dataUrl']); assert w == '1200x240', w
        print('twins allowed by the Admin; the 5 pictures are in Drive:', w)
        print('JS errors:', errors or 'none'); assert not errors; print('V64 E2E OK')
        await b.close()
asyncio.run(main())
