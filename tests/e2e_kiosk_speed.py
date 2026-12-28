"""
Browser test (kiosk 3.2 speed): the real recognition loop with a simulated person in front of the camera.
- live-face check off + a clear match: punch on the first look (well under a second);
- live-face check on: the person is recognised first, a blink seen in ONE picture passes, then the punch;
- a borderline match needs two looks; an unknown face shows "Not recognised".
Run: node tools/dev-server.js --demo &   python3 tests/e2e_kiosk_speed.py /tmp/shots
"""
import asyncio, sys, urllib.request, time
from playwright.async_api import async_playwright
BASE = 'http://localhost:8787'; SHOTS = sys.argv[1] if len(sys.argv) > 1 else '/tmp'
CFG = "window.OSC_CONFIG={apiUrl:'https://script.google.com/macros/s/TEST/exec'};"
def bridge(body): return urllib.request.urlopen(urllib.request.Request(BASE + '/api', data=body.encode())).read().decode()
async def wire(ctx):
    await ctx.route('https://script.google.com/**', lambda r: r.fulfill(status=200, content_type='application/json', body=bridge(r.request.post_data)))
    await ctx.route('**/config.js', lambda r: r.fulfill(status=200, content_type='text/javascript', body=CFG))

SETUP = """() => {
  const K = window.__kiosk, S = K.S;
  const vec = (k) => Array.from({ length: 128 }, (_, i) => (i === k ? 1 : 0));
  S.byId['HK001'] = { staffId: 'HK001', name: 'Mr. Test One', dept: 'HK', designation: 'Staff' };
  S.byId['HK002'] = { staffId: 'HK002', name: 'Mr. Test Two', dept: 'HK', designation: 'Staff' };
  S.gallery = [{ staffId: 'HK001', descriptors: [vec(0)] }, { staffId: 'HK002', descriptors: [vec(1)] }];
  S.last = {}; S.cooldown = {};
  window.__vec = vec;
  window.__face = (ear) => ({ raw: {}, box: { width: 200 }, score: 0.95, widthRatio: 0.3, others: 0, ear: ear, yaw: 0, roll: 0 });
}"""
async def wait_result(k, timeout=8000):
    await k.wait_for_function("document.body.dataset.mode==='result'", timeout=timeout)
    return await k.evaluate("({ ms: window.__kiosk.S.diag.lastPunchMs, name: document.querySelector('.k-screen') ? document.querySelector('.k-screen').innerText : '' })")
async def away(k):
    await k.evaluate("() => { window.__kiosk.face.face = null; window.__kiosk.face.desc = null; }")
    await k.wait_for_function("document.body.dataset.mode==='idle'", timeout=20000)

async def main():
    temp = urllib.request.urlopen(BASE + '/__admin').read().decode(); errors = []
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
        cctx = await b.new_context(); await wire(cctx); con = await cctx.new_page()
        await con.goto(BASE + '/console/')
        await con.fill('input[name=username]', 'admin'); await con.fill('input[name=password]', temp); await con.click('button[type=submit]')
        await con.wait_for_selector('#cpForm'); await con.fill('input[name=oldPassword]', temp); await con.fill('input[name=newPassword]', 'Hospital2026x'); await con.fill('input[name=confirm]', 'Hospital2026x')
        await con.click('button[type=submit]'); await con.wait_for_selector('.kpi')
        await con.click('a[href="#/tablet"]'); await con.wait_for_selector('#add'); await con.click('#add'); await con.click('.dialog button[type=submit]')
        await con.wait_for_selector('.secret'); code = (await con.inner_text('.secret')).strip(); await con.click('.dialog button[type=submit]')

        kctx = await b.new_context(viewport={'width': 1152, 'height': 720}, permissions=['camera']); await wire(kctx)
        k = await kctx.new_page(); k.on('pageerror', lambda e: errors.append('kiosk: ' + str(e)))
        await k.goto(BASE + '/kiosk/'); await k.wait_for_selector('#code')
        await k.fill('#code', code); await k.click('#setupForm button')
        await k.wait_for_function("document.body.dataset.mode==='idle'", timeout=120000)
        await k.evaluate('window.__kiosk.sync()')  # v3.3 is ready before its first download; let that finish before adding the fake people
        await k.evaluate(SETUP)

        # 1. live-face check off, clear match: first look
        await k.evaluate("() => { window.__kiosk.S.config.liveness = false; const h = window.__kiosk.face; h.desc = window.__vec(0); h.face = () => window.__face(0.3); }")
        r = await wait_result(k); print('liveness off, clear match: face to punch', r['ms'], 'ms'); assert r['ms'] < 800, r
        assert 'Test One' in r['name'], r
        await k.screenshot(path=f'{SHOTS}/ks1_punch.png'); await away(k)

        # 2. live-face check on: recognised, then a blink seen in one picture passes
        await k.evaluate("() => { const S = window.__kiosk.S; S.config.liveness = true; S.cooldown = {}; S.last = {}; window.__ear = 0.3; const h = window.__kiosk.face; h.desc = window.__vec(1); h.face = () => window.__face(window.__ear); }")
        await k.wait_for_function("document.body.dataset.mode==='scan' && /blink/i.test(document.querySelector('#prompt').innerText)", timeout=5000)
        assert await k.evaluate("window.__kiosk.S.who && window.__kiosk.S.who.staffId") == 'HK002', 'recognised before the blink'
        await k.screenshot(path=f'{SHOTS}/ks2_blink.png')
        await k.wait_for_timeout(400)
        await k.evaluate("() => { window.__ear = 0.2; setTimeout(() => { window.__ear = 0.3; }, 120); }")  # one quick blink
        r = await wait_result(k); print('liveness on, after one blink: punched', r); assert 'Test Two' in r['name'], r
        await away(k)

        # 3. borderline match (inside the threshold, not clearly): needs a second look, still quick
        await k.evaluate("() => { const S = window.__kiosk.S; S.config.liveness = false; S.cooldown = {}; S.last = {}; const v = window.__vec(0); v[0] = 0.9; v[5] = 0.4; /* distance 0.41: inside 0.45, not clearly */ window.__n0 = window.__kiosk.S.diag.punches; window.__kiosk.face.desc = v; window.__kiosk.face.face = () => window.__face(0.3); }")
        r = await wait_result(k); print('borderline match: face to punch', r['ms'], 'ms'); assert r['ms'] < 1500 and 'Test One' in r['name'], r
        assert await k.evaluate("window.__kiosk.S.diag.punches") == await k.evaluate("window.__n0") + 1
        await away(k)

        # 4. unknown face: "Not recognised"
        await k.evaluate("() => { const S = window.__kiosk.S; S.cooldown = {}; const v = window.__vec(7); window.__kiosk.face.desc = v; window.__kiosk.face.face = () => window.__face(0.3); }")
        await k.wait_for_function("document.body.dataset.mode==='result' && /Not recognised/.test(document.body.innerText)", timeout=8000)
        print('unknown face: Not recognised shown')
        await away(k)

        assert not errors, errors
        await b.close()
    print('KIOSK SPEED E2E OK')
asyncio.run(main())
