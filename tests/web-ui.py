#!/usr/bin/env python3
"""Browser acceptance for the web app (Playwright + Chromium): open demo, play, edit notes and clips, shortcuts, export."""
import json, os, pathlib, shutil, signal, subprocess, sys, tempfile, time
try:
    from playwright.sync_api import sync_playwright
except ImportError:
    print('SKIP web UI test: python playwright not installed (pip install playwright && playwright install chromium)')
    sys.exit(0)
from studio_server import server_url

ROOT = pathlib.Path(__file__).resolve().parents[1]
(ROOT / '.runtime').mkdir(exist_ok=True)
WORK = pathlib.Path(tempfile.mkdtemp(prefix='web-ui-', dir=ROOT / '.runtime'))
SHOTS = ROOT / '.runtime' / 'ui-shots'; SHOTS.mkdir(exist_ok=True)
PORT = int(os.environ.get('SOUNDFRAMES_TEST_PORT', '0'))
env = dict(os.environ, SOUNDFRAMES_HOME=str(WORK / 'home'), SOUNDFRAMES_PROJECTS=str(WORK / 'projects'))
checks = []
def check(name, ok=True):
    assert ok, name
    checks.append(name); print('PASS', name, flush=True)
srv = subprocess.Popen(['node', str(ROOT / 'bin/soundframes-web.mjs'), 'serve', '--port', str(PORT), '--no-open', '--quiet'], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
errors = []
def api(pg, method, route, body=None):
    return pg.evaluate("""async ([m, r, b]) => { const res = await fetch(r, { method: m, headers: { 'Content-Type': 'application/json', 'X-SoundFrames': '1' }, body: b == null ? undefined : JSON.stringify(b) }); return await res.json(); }""", [method, route, body])
def status(pg): return api(pg, 'GET', '/api/status')
def wait_plan(pg, timeout=60):
    t = time.time()
    while time.time() - t < timeout:
        s = status(pg)
        if s['plan'] and s['plan']['revision'] == s['structuralRevision'] and not s['preparing']: return s
        time.sleep(0.15)
    raise AssertionError('plan not ready')
try:
    url = server_url(srv, env['SOUNDFRAMES_HOME'])
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'])
        pg = browser.new_page(viewport={'width': 1440, 'height': 900}, locale='zh-CN')  # the assertions read the Chinese interface
        pg.on('console', lambda m: errors.append(f'{m.type}: {m.text}') if m.type == 'error' else None)
        pg.on('pageerror', lambda e: errors.append(f'pageerror: {e}'))
        pg.goto(f'{url}/?lang=zh')
        pg.wait_for_selector('#welcome:not([hidden])')
        pg.screenshot(path=str(SHOTS / 'welcome.png'))
        check('welcome screen shows the demo, new and open actions', pg.locator('text=打开示例').count() == 1 and pg.locator('text=新建项目').count() >= 1)
        # A fresh browser defaults to English even when its OS/browser locale is Chinese.
        en = browser.new_page(viewport={'width': 1200, 'height': 800}, locale='zh-CN')
        en.goto(f'{url}/'); en.wait_for_selector('#welcome:not([hidden])')
        check('fresh Chinese browser defaults to English', en.locator('text=Open the demo').count() == 1 and en.evaluate('document.documentElement.lang') == 'en-US')
        en.evaluate('''() => {
            window.micRequests = 0;
            navigator.mediaDevices.getUserMedia = () => new Promise(resolve => {
                ++window.micRequests;
                window.allowMic = () => resolve({getTracks: () => [{stop: () => { window.micStopped = true; }}]});
            });
        }''')
        en.keyboard.press('Meta+,'); en.wait_for_selector('.settings')
        check('opening settings does not request microphone access', en.evaluate('micRequests === 0'))
        en.get_by_role('button', name='Test microphone').click()
        check('testing the input requests access once', en.evaluate('micRequests === 1'))
        en.keyboard.press('Escape'); en.evaluate('allowMic()')
        en.wait_for_function('window.micStopped', timeout=2000)
        check('late permission grants release the microphone after settings closes')
        en.keyboard.press('Meta+,'); en.wait_for_selector('.settings')
        en.locator('.settings-tab[data-key="ui"]').click()
        language = en.locator('.settings select').filter(has=en.locator('option[value="en"]'))
        check('settings show English as the default choice', language.input_value() == 'en')
        language.select_option('zh'); en.wait_for_function('document.documentElement.lang === "zh-CN"')
        check('language switch persists Chinese and reloads the interface', en.locator('text=打开示例').count() == 1 and en.evaluate('JSON.parse(localStorage.getItem("sf.settings")).language') == 'zh')
        en.reload(); en.wait_for_selector('#welcome:not([hidden])')
        check('saved Chinese preference survives reload', en.evaluate('document.documentElement.lang') == 'zh-CN')
        en.goto(f'{url}/?lang=en'); en.wait_for_selector('#welcome:not([hidden])')
        check('URL override is English without replacing saved Chinese', en.locator('text=Open the demo').count() == 1 and en.evaluate('JSON.parse(localStorage.getItem("sf.settings")).language') == 'zh')
        en.screenshot(path=str(SHOTS / 'welcome-en.png'))
        en.evaluate('localStorage.setItem("sf.settings", JSON.stringify({language:"auto"}))')
        en.goto(f'{url}/'); en.wait_for_selector('#welcome:not([hidden])')
        check('explicit follow-browser preference still follows Chinese', en.evaluate('document.documentElement.lang') == 'zh-CN')
        en.close()
        pg.click('text=打开示例')
        pg.wait_for_selector('#workspace:not([hidden])')
        s = wait_plan(pg)
        check('demo opens with four tracks and prepared sound', len(s['project']['lanes']) == 4 and len(s['plan']['clips']) == 4)
        pg.wait_for_timeout(600)
        pg.screenshot(path=str(SHOTS / 'demo.png'))
        # transport
        pg.keyboard.press('Space'); pg.wait_for_timeout(1200)
        s = status(pg)
        check('space starts playback in the browser and the position advances', s['transport']['playing'] and s['transport']['position'] > 0.5)
        lcd = pg.locator('.lcd-pos .lcd-main').inner_text()
        check('position display counts bars and beats', lcd != '001.1.00')
        pg.keyboard.press('Enter'); pg.wait_for_timeout(300)
        s = status(pg)
        check('enter stops and returns to the start', (not s['transport']['playing']) and s['transport']['position'] == 0)
        pg.keyboard.press('l'); pg.wait_for_timeout(300)
        check('L toggles loop playback', status(pg)['project']['loop']['enabled'] is True)
        pg.keyboard.press('l'); pg.wait_for_timeout(300)
        # select a clip by clicking it on the canvas, then open the piano roll with a double-click
        canvas = pg.locator('.tl-overlay'); box = canvas.bounding_box()
        midi_header = pg.locator('.lane-head[data-lane="m1"]').bounding_box()
        pg.mouse.dblclick(box['x'] + 200, midi_header['y'] + midi_header['height'] / 2)
        pg.wait_for_timeout(500)
        st = pg.evaluate("document.querySelector('.deck-piano').hidden")
        check('double-clicking an instrument clip opens the piano roll', st is False)
        pg.screenshot(path=str(SHOTS / 'piano.png'))
        before = status(pg)
        notes_before = len([r for r in before['project']['regions'] if r['id'] == 'r2'][0]['notes'])
        pg.keyboard.press('v'); pg.wait_for_timeout(100)
        pr = pg.locator('.pr-canvas'); pb = pr.bounding_box()
        pg.mouse.dblclick(pb['x'] + 56 + 300, pb['y'] + pb['height'] / 2 + 3)
        pg.wait_for_timeout(700)
        after = status(pg)
        notes_after = len([r for r in after['project']['regions'] if r['id'] == 'r2'][0]['notes'])
        check('double-click in the piano roll writes a note', notes_after == notes_before + 1)
        pg.keyboard.press('Meta+z'); pg.wait_for_timeout(600)
        check('cmd+z undoes the note', len([r for r in status(pg)['project']['regions'] if r['id'] == 'r2'][0]['notes']) == notes_before)
        pg.keyboard.press('Backspace')
        check('deleting again with no notes selected keeps the MIDI clip', any(r['id'] == 'r2' for r in status(pg)['project']['regions']))
        # Edits queued before the first HTTP response still apply in sequence.
        previous = next(r for r in status(pg)['project']['regions'] if r['id'] == 'r2')
        pg.keyboard.press('Meta+a')
        pg.evaluate('''async () => {
            const piano = await import('/js/pianoroll.js');
            piano.setVelocity(44); piano.setVelocity(82); piano.setVelocity(105);
        }''')
        pg.wait_for_function("SF.S.project.regions.find(r=>r.id==='r2').notes.every(n=>n.velocity===105)", timeout=4000)
        check('rapid piano edits retain the final value', all(n['velocity'] == 105 for n in next(r for r in status(pg)['project']['regions'] if r['id'] == 'r2')['notes']))
        api(pg, 'PUT', '/api/region/r2/notes', {'notes': previous['notes']})
        # drag a clip: shorten the drums clip (it fills the whole project in the demo) then drag it right
        pg.keyboard.press('1'); pg.wait_for_timeout(300)
        api(pg, 'PATCH', '/api/region/r1', {'dur': 4.8}); pg.wait_for_timeout(500)
        box = canvas.bounding_box()
        r1 = [r for r in status(pg)['project']['regions'] if r['id'] == 'r1'][0]
        y = box['y'] + 36 + 50
        r1_revision = status(pg)['revision']
        pg.mouse.click(box['x'] + 120, y)
        pg.keyboard.down('Shift')
        pg.mouse.click(box['x'] + 120, midi_header['y'] + midi_header['height'] / 2)
        pg.mouse.move(box['x'] + 120, y); pg.mouse.down(); pg.mouse.move(box['x'] + 140, y); pg.mouse.up()
        pg.keyboard.up('Shift')
        check('shift deselect keeps the primary clip in the selection', pg.evaluate("SF.S.sel.region === 'r2' && [...SF.S.sel.regions].join() === 'r2'"))
        pg.mouse.move(box['x'] + 120, y); pg.mouse.down(); pg.mouse.move(box['x'] + 170, y)
        pg.keyboard.press('Escape'); pg.mouse.up()
        check('Escape cancels a clip drag without saving a move', status(pg)['revision'] == r1_revision)
        pg.mouse.move(box['x'] + 120, y); pg.mouse.down(); pg.mouse.move(box['x'] + 160, y, steps=5); pg.mouse.move(box['x'] + 260, y, steps=5); pg.mouse.up()
        pg.wait_for_timeout(800)
        r1b = [r for r in status(pg)['project']['regions'] if r['id'] == 'r1'][0]
        check('dragging a clip moves it and snaps to the grid', r1b['at'] > r1['at'] and abs((r1b['at'] / (60 / 100)) * 4 - round((r1b['at'] / (60 / 100)) * 4)) < 1e-6)
        pg.keyboard.press('Meta+z'); pg.wait_for_timeout(500)
        # trim the end of the drums clip by dragging its right edge
        s = status(pg); r1 = [r for r in s['project']['regions'] if r['id'] == 'r1'][0]
        duration = s['project']['bars'] * 240 / s['project']['bpm']
        pps = box['width'] / duration
        edge_x = box['x'] + (r1['at'] + r1['dur']) * pps - 3
        pg.mouse.move(edge_x, y); pg.mouse.down(); pg.mouse.move(edge_x - 60, y, steps=6); pg.mouse.move(edge_x - 120, y, steps=6); pg.mouse.up()
        pg.wait_for_timeout(800)
        r1c = [r for r in status(pg)['project']['regions'] if r['id'] == 'r1'][0]
        check('dragging the clip edge trims its length', r1c['dur'] < r1['dur'])
        pg.keyboard.press('Meta+z'); pg.wait_for_timeout(400)
        # shift-drag on the ruler sets a loop range
        ruler = pg.locator('.tl-ruler'); rb = ruler.bounding_box()
        pg.keyboard.down('Shift'); pg.mouse.move(rb['x'] + 40, rb['y'] + 20); pg.mouse.down(); pg.mouse.move(rb['x'] + 300, rb['y'] + 20, steps=8); pg.mouse.up(); pg.keyboard.up('Shift')
        pg.wait_for_timeout(600)
        lp = status(pg)['project']['loop']
        check('shift-dragging the ruler creates a loop range', lp['enabled'] and lp['end'] > lp['start'])
        pg.screenshot(path=str(SHOTS / 'loop.png'))
        # mixer + master via UI controls
        pg.keyboard.press('3'); pg.wait_for_timeout(400)
        pg.screenshot(path=str(SHOTS / 'mixer.png'))
        pg.locator('.strip[data-lane="a1"] .lane-mute').click(); pg.wait_for_timeout(400)
        check('mixer mute button mutes the track', status(pg)['project']['lanes'][0]['muted'] is True)
        pg.keyboard.press('Meta+z'); pg.wait_for_function('!SF.S.project.lanes[0].muted', timeout=3000)
        check('immediate undo restores both the project and the visible mute button', not status(pg)['project']['lanes'][0]['muted'] and not pg.locator('.strip[data-lane="a1"] .lane-mute.is-on').count())
        pg.locator('.lane-head[data-lane="a1"] .lane-more').click()
        pg.keyboard.press('ArrowDown')
        pg.keyboard.press('Enter')
        pg.wait_for_selector('.dialog input')
        check('menu navigation and Enter open the rename prompt without moving clips', pg.locator('.dialog input').input_value() == status(pg)['project']['lanes'][0]['name'])
        pg.keyboard.press('Escape')
        # add a track from the header corner and rename it
        pg.keyboard.press('i'); pg.wait_for_timeout(600)
        s = status(pg)
        check('I adds an instrument track', len(s['project']['lanes']) == 5 and s['project']['lanes'][-1]['type'] == 'midi')
        # library: drag an effect? (VST optional) — instead use the library to create a clip on the new track
        pg.locator('.lib-item', has_text='Warm Pad').locator('.lib-action').click(force=True); pg.wait_for_timeout(900)
        s = status(pg)
        new_lane = s['project']['lanes'][-1]['id']
        clips = [r for r in s['project']['regions'] if r['lane'] == new_lane]
        check('library action creates a clip with the chosen instrument on the selected track', len(clips) == 1 and clips[0]['instrument'] == 'warm-pad')
        # instrument picker: a two-level, scrollable menu (built-ins / vendors → plugins)
        pg.locator('.deck-tabs .seg-item', has_text='轨道').click(); pg.wait_for_timeout(300)
        pg.click('button[aria-label="乐器"]'); pg.wait_for_timeout(200)
        check('the instrument picker opens a menu with a built-in group', pg.locator('.menu[data-level="0"] .menu-item.has-sub', has_text='内置乐器').count() == 1)
        pg.locator('.menu[data-level="0"] .menu-item', has_text='内置乐器').click(); pg.wait_for_timeout(200)
        check('the group opens a second-level menu beside it', pg.locator('.menu[data-level="1"] .menu-item', has_text='Round Bass').count() == 1)
        pg.locator('.menu[data-level="1"] .menu-item', has_text='Round Bass').click(); pg.wait_for_timeout(600)
        check('choosing from the second level changes the track instrument and closes the menu', status(pg)['project']['lanes'][-1].get('instrument') == 'round-bass' and pg.locator('.menu').count() == 0)
        pg.screenshot(path=str(SHOTS / 'instrument-menu.png'))
        # video: an mp4 import becomes a video track; the first video opens the preview window docked in the editor area
        ffmpeg = shutil.which('ffmpeg') or '/opt/homebrew/bin/ffmpeg'
        mp4 = str(WORK / 'shot.mp4')
        subprocess.run([ffmpeg, '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000:duration=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', mp4], check=True, timeout=60)
        api(pg, 'POST', '/api/import', {'paths': [mp4], 'at': 2.0}); wait_plan(pg); pg.wait_for_timeout(800)
        s = status(pg)
        vr = [r for r in s['project']['regions'] if r['type'] == 'video']
        check('an mp4 import creates a video track with a video clip', len(vr) == 1 and any(l['type'] == 'video' for l in s['project']['lanes']))
        dock = pg.locator('#deck .deck-video-dock:not([hidden])')
        check('the first video opens the docked preview window with a ratio picker', dock.locator('.lib-preview:not([hidden]) video').count() == 1 and dock.locator('.lib-ratio').count() == 1 and pg.locator('.deck-video-btn.is-active').count() == 1)
        subprocess.run(['node', str(ROOT / 'bin/soundframes-web.mjs'), 'seek', '3', '--json'], env=env, capture_output=True, text=True, timeout=30)
        pg.wait_for_timeout(900)
        src = pg.evaluate("document.querySelector('.deck-video-dock video').currentSrc")
        ct = pg.evaluate("document.querySelector('.deck-video-dock video').currentTime")
        pos = status(pg)['transport']['position']
        check('preview loads the clip from the project assets and follows the playhead into it', '/api/asset/' in src and abs(pos - 3.0) < 0.05 and abs(ct - (pos - 2.0)) < 0.25)
        pg.select_option('#deck .lib-ratio', '9:16'); pg.wait_for_timeout(300)
        fr = pg.evaluate("(() => { const f = document.querySelector('.lib-frame'); return f.offsetWidth / f.offsetHeight; })()")
        check('a manual 9:16 ratio reshapes the preview frame', abs(fr - 9 / 16) < 0.05)
        box, deck = dock.bounding_box(), pg.locator('#deck').bounding_box()
        check('the preview window sits in the bottom-right corner of the editor area', abs((box['x'] + box['width']) - (deck['x'] + deck['width'])) < 16 and abs((box['y'] + box['height']) - (deck['y'] + deck['height'])) < 16)
        pg.screenshot(path=str(SHOTS / 'deck-video.png'))
        pg.click('.deck-video-btn'); pg.wait_for_timeout(400)
        check('the 视频预览 button closes the window; the left column never hosts the preview', pg.locator('#deck .deck-video-dock:not([hidden])').count() == 0 and pg.locator('#library .lib-preview, #library .lib-mode').count() == 0)
        pg.locator('.lib-tabs .seg-item', has_text='素材').click(); pg.wait_for_timeout(300)
        check('the media tab lists the video; the foot has Scan VST3 and no new-track buttons', pg.locator('#library .lib-item', has_text=vr[0]['name']).count() >= 1 and pg.locator('#library .lib-foot .lib-scan-btn').count() == 1 and pg.locator('#library .lib-foot button', has_text='新建').count() == 0)
        pg.locator('#library .lib-item', has_text=vr[0]['name']).locator('.lib-action').click(); pg.wait_for_timeout(400)
        check('the 预览 action of a video clip reopens the preview window', pg.locator('#deck .deck-video-dock:not([hidden]) video').count() == 1)
        pg.click('.deck-video-btn'); pg.wait_for_timeout(300)
        api(pg, 'POST', '/api/ui', {'select': vr[0]['lane']})
        pg.wait_for_function("lane => SF.S.sel.lane === lane", arg=vr[0]['lane'])
        pg.locator('.btn-rec').click()
        pg.wait_for_selector('text=请先选择音频轨或乐器轨再录音。', timeout=2000)
        check('video tracks cannot start an unsavable microphone recording', pg.evaluate('!SF.engine.recording && !SF.engine.startingRecording'))
        # tracks: drag the first header's grip below the second track
        heads = pg.locator('.lane-head'); first = heads.nth(0).get_attribute('data-lane'); second = heads.nth(1).get_attribute('data-lane')
        g = heads.nth(0).locator('.lane-ic').bounding_box(); b2 = heads.nth(1).bounding_box()
        pg.mouse.move(g['x'] + g['width'] / 2, g['y'] + g['height'] / 2); pg.mouse.down()
        pg.mouse.move(g['x'] + 6, b2['y'] + b2['height'] - 6, steps=8); pg.mouse.move(g['x'] + 6, b2['y'] + b2['height'] - 3, steps=3); pg.mouse.up(); pg.wait_for_timeout(800)
        order = [l['id'] for l in status(pg)['project']['lanes']]
        check('dragging a track header grip reorders the tracks', order.index(second) < order.index(first))
        # recording: microphone take on an audio track (fake device), then musical typing on an instrument track
        pg.evaluate("localStorage.setItem('sf.settings', JSON.stringify({countIn: 0, clickWhileRecording: false}))")
        pg.reload(); pg.wait_for_selector('#workspace:not([hidden])'); wait_plan(pg); pg.wait_for_timeout(500)
        api(pg, 'POST', '/api/ui', {'select': 'a1'}); pg.wait_for_timeout(300)
        before_regions = len(status(pg)['project']['regions'])
        pg.keyboard.press('r'); pg.wait_for_timeout(600)
        check('R starts recording on the selected audio track', status(pg)['transport'].get('recording') is True)
        pg.wait_for_timeout(1400)
        pg.keyboard.press('Space')
        t0 = time.time()
        while time.time() - t0 < 30:
            s = status(pg)
            if len(s['project']['regions']) > before_regions and not s['transport'].get('recording'): break
            time.sleep(0.2)
        take = [r for r in status(pg)['project']['regions'] if r['name'].startswith('录音')]
        check('the take becomes an audio clip named 录音 with roughly the recorded length', len(take) == 1 and take[0]['lane'] == 'a1' and 0.8 <= take[0]['dur'] <= 3.5)
        pg.screenshot(path=str(SHOTS / 'recorded.png'))
        # musical typing → MIDI take
        api(pg, 'POST', '/api/ui', {'select': 'm1'}); pg.wait_for_timeout(300)
        pg.keyboard.press('Meta+k'); pg.wait_for_timeout(300)
        check('cmd+K opens the musical keyboard', pg.locator('.mk-panel').count() == 1)
        pg.keyboard.press('r'); pg.wait_for_timeout(500)
        pg.keyboard.down('a'); pg.wait_for_timeout(350)
        check('typing plays and lights the key', pg.locator('.mk-key.is-on').count() == 1)
        pg.keyboard.up('a'); pg.wait_for_timeout(150)
        pg.keyboard.down('d'); pg.wait_for_timeout(300); pg.keyboard.up('d'); pg.wait_for_timeout(200)
        pg.keyboard.press('Space')
        t0 = time.time()
        while time.time() - t0 < 30:
            s = status(pg)
            if not s['transport'].get('recording') and any(r['name'].startswith('录音') and r['type'] == 'midi' for r in s['project']['regions']): break
            time.sleep(0.2)
        midi_take = [r for r in status(pg)['project']['regions'] if r['name'].startswith('录音') and r['type'] == 'midi']
        check('typed notes are recorded into an instrument clip', len(midi_take) == 1 and len(midi_take[0]['notes']) == 2 and midi_take[0]['notes'][0]['key'] == 48)
        pg.screenshot(path=str(SHOTS / 'keyboard.png'))
        pg.keyboard.press('Escape'); pg.wait_for_timeout(200)
        check('escape closes the musical keyboard', pg.locator('.mk-panel').count() == 0)
        # piano roll: pencil drag draws a note whose length follows the drag; the velocity lane edits velocity
        pg.wait_for_timeout(300)
        pg.keyboard.press('p'); pg.wait_for_timeout(100)
        pr = pg.locator('.pr-canvas'); pb = pr.bounding_box()
        s = status(pg); clip0 = [r for r in s['project']['regions'] if r['id'] == midi_take[0]['id']][0]
        grid = 60 / s['project']['bpm'] / 4
        step_px = grid / clip0['dur'] * (pb['width'] - 56)
        nb = len(clip0['notes'])
        x0, y0 = pb['x'] + 56 + step_px * 0.5, pb['y'] + pb['height'] / 2 + 3
        pg.mouse.move(x0, y0); pg.mouse.down(); pg.mouse.move(x0 + step_px, y0, steps=4); pg.mouse.move(x0 + step_px * 2.6, y0, steps=4); pg.mouse.up()
        pg.wait_for_timeout(800)
        clip = [r for r in status(pg)['project']['regions'] if r['id'] == midi_take[0]['id']][0]
        drawn = clip['notes'][-1]
        check('pencil drag in the piano roll draws a note whose length follows the drag', len(clip['notes']) == nb + 1 and drawn['dur'] >= grid * 1.5)
        vel0 = drawn['velocity']
        vel = pg.locator('.pr-vel'); vb = vel.bounding_box()
        handle_x = pb['x'] + 56 + (drawn['at'] - clip['offset']) / clip['dur'] * (pb['width'] - 56) + 5
        handle_y = vb['y'] + 80 - 8 - (vel0 - 1) / 126 * 60
        pg.mouse.move(handle_x, handle_y); pg.mouse.down(); pg.mouse.move(handle_x, handle_y - 15, steps=3); pg.mouse.move(handle_x, handle_y - 30, steps=3); pg.mouse.up()
        pg.wait_for_timeout(800)
        clip = [r for r in status(pg)['project']['regions'] if r['id'] == midi_take[0]['id']][0]
        check('dragging a velocity handle upward raises the velocity', clip['notes'][-1]['velocity'] > vel0)
        edge_x = pb['x'] + 56 + (drawn['at'] + drawn['dur'] - clip['offset']) / clip['dur'] * (pb['width'] - 56) - 3
        pg.mouse.move(edge_x, y0); pg.mouse.down(); pg.mouse.move(edge_x - step_px * 0.6, y0, steps=3); pg.mouse.move(edge_x - step_px * 1.4, y0, steps=3); pg.mouse.up()
        pg.wait_for_timeout(800)
        clip = [r for r in status(pg)['project']['regions'] if r['id'] == midi_take[0]['id']][0]
        check('dragging the note end shortens it', clip['notes'][-1]['dur'] < drawn['dur'])
        pg.screenshot(path=str(SHOTS / 'piano-edit.png'))
        # settings dialog
        pg.keyboard.press('Meta+,'); pg.wait_for_timeout(600)
        check('cmd+, opens settings with device lists', pg.locator('.settings select').count() >= 3 and pg.locator('.settings-tab').count() == 4)
        pg.click('.settings-tab[data-key="midi"]'); pg.wait_for_timeout(200)
        check('settings has a MIDI section', pg.locator('.settings-section h3', has_text='MIDI').count() == 1)
        check('MIDI settings detect browser support on the first visit', bool(pg.get_by_role('button', name='启用 MIDI 设备').count()) == pg.evaluate('!!navigator.requestMIDIAccess'))
        pg.keyboard.press('Escape'); pg.wait_for_timeout(200)
        # dark theme + help dialog
        pg.keyboard.press('Meta+,'); pg.wait_for_timeout(400)
        pg.click('.settings-tab[data-key="ui"]'); pg.wait_for_timeout(200)
        pg.locator('.settings-section select').first.select_option('dark'); pg.wait_for_timeout(300)
        check('theme setting switches to dark', pg.evaluate("document.documentElement.dataset.theme") == 'dark')
        pg.keyboard.press('Escape'); pg.wait_for_timeout(200)
        pg.screenshot(path=str(SHOTS / 'dark.png'))
        pg.keyboard.press('?'); pg.wait_for_timeout(300)
        check('help dialog lists shortcuts', pg.locator('.dialog .shortcut').count() > 10)
        pg.keyboard.press('Escape'); pg.wait_for_timeout(200)
        pg.keyboard.press('Meta+,'); pg.wait_for_timeout(300); pg.click('.settings-tab[data-key="ui"]'); pg.locator('.settings-section select').first.select_option('light'); pg.keyboard.press('Escape'); pg.wait_for_timeout(200)
        # export through the UI dialog
        pg.keyboard.press('Shift+Meta+e'); pg.wait_for_timeout(400)
        out = str(WORK / 'ui-mix.wav')
        pg.locator('.dialog input.input').first.fill(out)
        pg.locator('.dialog .btn-primary').click()
        pg.wait_for_selector('text=混音已导出', timeout=120000)
        pg.screenshot(path=str(SHOTS / 'export.png'))
        check('export dialog renders a mix and shows the loudness report', pathlib.Path(out).exists() and pg.locator('.metric').count() == 3)
        pg.keyboard.press('Escape')
        # CLI drives the open browser
        r = subprocess.run(['node', str(ROOT / 'bin/soundframes-web.mjs'), 'play', '--at', '2:1', '--json'], env=env, capture_output=True, text=True, timeout=30)
        j = json.loads(r.stdout)
        check('cli play starts playback in the connected browser', j['clients'] >= 1 and j['transport']['playing'])
        subprocess.run(['node', str(ROOT / 'bin/soundframes-web.mjs'), 'stop', '--json'], env=env, capture_output=True, text=True, timeout=30)
        pg.wait_for_timeout(300)
        check('cli stop halts playback', status(pg)['transport']['playing'] is False)
        browser.close()
    check('no console errors during the session', not errors)
    (ROOT / '.runtime' / 'web-ui-results.json').write_text(json.dumps({'passed': True, 'count': len(checks), 'checks': checks, 'shots': str(SHOTS)}, indent=2))
    print(f'{len(checks)} UI checks passed. Screenshots in {SHOTS}')
    shutil.rmtree(WORK, ignore_errors=True)
except Exception:
    print('console errors:', errors[:10], file=sys.stderr)
    (ROOT / '.runtime' / 'web-ui-results.json').write_text(json.dumps({'passed': False, 'count': len(checks), 'checks': checks}, indent=2))
    raise
finally:
    srv.send_signal(signal.SIGTERM)
    try: srv.wait(timeout=3)
    except Exception: srv.kill()
