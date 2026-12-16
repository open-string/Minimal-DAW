#!/usr/bin/env python3
"""Browser acceptance for live audition of an OpenSound VST3 instrument: the musical keyboard reports the
native path, pressing a key starts the track's helper, and the piano roll key strip previews through it.
Skips when Playwright or the OpenSound bundles are missing."""
import json, os, pathlib, subprocess, sys, tempfile, time
import shutil
try:
    from playwright.sync_api import sync_playwright
except ImportError:
    print('SKIP OpenSound UI test: python playwright not installed'); sys.exit(0)
from studio_server import server_url

ROOT = pathlib.Path(__file__).resolve().parents[1]
VST3 = pathlib.Path(os.environ.get('OPENSOUND_VST3_DIR', pathlib.Path.home() / 'Library/Audio/Plug-Ins/VST3'))
bundles = sorted(str(p) for p in VST3.glob('OpenSound *.vst3')) if VST3.exists() else []
if not bundles:
    print(f'SKIP OpenSound UI test: no bundles in {VST3}'); sys.exit(0)
(ROOT / '.runtime').mkdir(exist_ok=True)
WORK = pathlib.Path(tempfile.mkdtemp(prefix='opensound-ui-', dir=ROOT / '.runtime'))
SHOTS = ROOT / '.runtime' / 'ui-shots'; SHOTS.mkdir(exist_ok=True)
PORT = int(os.environ.get('SOUNDFRAMES_TEST_PORT', '0'))
installed = pathlib.Path(os.environ.get('SOUNDFRAMES_HOME', pathlib.Path.home() / '.minimal-daw')) / 'bin/soundframes-host'
env = dict(os.environ, SOUNDFRAMES_HOME=str(WORK / 'home'), SOUNDFRAMES_PROJECTS=str(WORK / 'projects'),
           SOUNDFRAMES_LIVE_CAPTURE=str(WORK / 'live'))
if not (ROOT / '.runtime/soundframes-host').is_file() and installed.is_file():
    env.setdefault('SOUNDFRAMES_HOST', str(installed))
checks = []
def check(name, ok=True):
    assert ok, name
    checks.append(name); print('PASS', name, flush=True)
srv = subprocess.Popen(['node', str(ROOT / 'bin/soundframes-web.mjs'), 'serve', '--port', str(PORT), '--no-open', '--quiet'], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
errors = []
def api(pg, method, route, body=None):
    return pg.evaluate("""async ([m, r, b]) => { const res = await fetch(r, { method: m, headers: { 'Content-Type': 'application/json', 'X-SoundFrames': '1' }, body: b == null ? undefined : JSON.stringify(b) }); const t = await res.text(); if (!res.ok) throw new Error(m + ' ' + r + ' ' + res.status + ' ' + t); return JSON.parse(t); }""", [method, route, body])
def status(pg): return api(pg, 'GET', '/api/status')
def wait_plan(pg, timeout=60):
    t = time.time()
    while time.time() - t < timeout:
        s = status(pg)
        if s['plan'] and s['plan']['revision'] == s['structuralRevision'] and not s['preparing']: return s
        time.sleep(0.15)
    raise AssertionError('plan not ready')
try:
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required'])
        pg = browser.new_page(viewport={'width': 1440, 'height': 900}, locale='zh-CN')  # the assertions read the Chinese interface
        pg.on('console', lambda m: errors.append(f'{m.type}: {m.text}') if m.type == 'error' else None)
        pg.on('pageerror', lambda e: errors.append(f'pageerror: {e}'))
        pg.goto(server_url(srv, env['SOUNDFRAMES_HOME']) + '/?lang=zh')
        pg.wait_for_selector('#welcome:not([hidden])')
        pg.click('text=打开示例'); pg.wait_for_selector('#workspace:not([hidden])'); wait_plan(pg)
        scan = api(pg, 'POST', '/api/vst/scan', {'paths': bundles})
        check('all installed OpenSound bundles scanned successfully', not scan['failures'] and {d['path'] for d in scan['found']} == set(bundles))
        kit = next(d for d in scan['found'] if d['name'] == 'OpenSound KIT-909')
        api(pg, 'POST', '/api/lane/m1/instrument', {'instrument': kit}); pg.wait_for_timeout(500)
        check('OpenSound instrument assigned to the demo instrument track', status(pg)['project']['lanes'][1]['plugins'][0]['name'] == 'OpenSound KIT-909')
        api(pg, 'POST', '/api/ui', {'select': 'm1'}); pg.wait_for_timeout(300)
        pg.keyboard.press('Meta+k'); pg.wait_for_selector('.mk-panel'); pg.wait_for_timeout(300)
        label = pg.locator('.mk-panel .mk-target').inner_text()
        check('musical keyboard announces native live audition of the OpenSound instrument', 'OpenSound KIT-909' in label and '原生实时试听' in label)
        pg.screenshot(path=str(SHOTS / 'opensound-keyboard.png'))
        pg.keyboard.down('a'); pg.wait_for_timeout(500)
        s = status(pg)
        check('pressing a key starts the native helper for the track', s['live']['lanes'].get('m1', {}).get('name') == 'OpenSound KIT-909')
        pg.keyboard.up('a'); pg.wait_for_timeout(200)
        pg.keyboard.press('Escape'); pg.wait_for_timeout(300)
        check('closing the keyboard keeps the helper for the next note', 'm1' in status(pg)['live']['lanes'])
        # piano roll: the key strip previews through the same path
        canvas = pg.locator('.tl-overlay'); box = canvas.bounding_box()
        midi_header = pg.locator('.lane-head[data-lane="m1"]').bounding_box()
        pg.mouse.dblclick(box['x'] + 200, midi_header['y'] + midi_header['height'] / 2); pg.wait_for_timeout(500)
        check('piano roll opens for the OpenSound track', pg.evaluate("document.querySelector('.deck-piano').hidden") is False)
        api(pg, 'POST', '/api/live/stop', {}); pg.wait_for_timeout(300)
        pr = pg.locator('.pr-canvas'); pb = pr.bounding_box()
        pg.mouse.move(pb['x'] + 20, pb['y'] + pb['height'] / 2); pg.mouse.down(); pg.wait_for_timeout(400); pg.mouse.up(); pg.wait_for_timeout(300)
        check('pressing the piano-roll key strip auditions through the helper', 'm1' in status(pg)['live']['lanes'])
        pg.screenshot(path=str(SHOTS / 'opensound-pianoroll.png'))
        api(pg, 'POST', '/api/live/stop', {})
        # Step 11 · the two-column sound browser: groups → subs on the left, classes with their factory presets on the right
        pg.locator('.lib-tabs .seg-item', has_text='乐器').click(); pg.wait_for_timeout(400)
        check('instrument tab opens on the built-in node with the taxonomy groups beside it', pg.locator('.lib-nav-item.is-group', has_text='贝斯').count() == 1 and pg.locator('.lib-nav-item.is-active', has_text='内置乐器').count() == 1)
        pg.locator('.lib-nav-item.is-sub', has_text='Synth Bass').click(); pg.wait_for_timeout(600)
        check('Synth Bass sub lists the OpenSound Synth Bass class and no preset rows', pg.locator('.lib-class .lib-name', has_text='Synth Bass').count() == 1 and pg.locator('.lib-sound').count() == 0)
        pg.locator('.lib-class', has=pg.locator('.lib-name', has_text='Synth Bass')).locator('.lib-action').click(force=True); pg.wait_for_timeout(1500)
        inst = status(pg)['project']['lanes'][1]['plugins'][0]
        check('the class action loads the class on the selected track', inst['name'] == 'OpenSound Synth Bass')
        check('the class row is marked as current', pg.locator('.lib-class .lib-item.is-active').count() == 1)
        pg.screenshot(path=str(SHOTS / 'opensound-library.png'))
        pg.locator('.lib-tabs .seg-item', has_text='效果').click(); pg.wait_for_timeout(400)
        pg.locator('.lib-nav-item.is-sub', has_text='Phaser & Flanger').click(); pg.wait_for_timeout(600)
        pg.locator('.lib-class', has=pg.locator('.lib-name', has_text='Phaser')).locator('.lib-action').click(force=True); pg.wait_for_timeout(1500)
        chain = status(pg)['project']['lanes'][1]['plugins']
        check('the effect action appends the effect to the selected track', len(chain) == 2 and chain[1]['name'] == 'OpenSound Phaser')
        pg.screenshot(path=str(SHOTS / 'opensound-library-effects.png'))
        check('no console errors during live audition and the sound browser', not errors)
        browser.close()
    (ROOT / '.runtime/opensound-ui-results.json').write_text(json.dumps({'passed': True, 'checks': checks, 'workspace': str(WORK)}, indent=2))
    print(f'{len(checks)} OpenSound UI checks passed.')
    shutil.rmtree(WORK, ignore_errors=True)
except Exception:
    (ROOT / '.runtime/opensound-ui-results.json').write_text(json.dumps({'passed': False, 'checks': checks, 'errors': errors, 'workspace': str(WORK)}, indent=2))
    print('errors:', errors)
    raise
finally:
    srv.terminate()
    try: srv.wait(timeout=5)
    except Exception: srv.kill()
