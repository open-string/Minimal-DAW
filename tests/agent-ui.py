#!/usr/bin/env python3
"""Exercise agent CLI -> server -> real Chromium -> acknowledged state, with fake recording devices."""
import json, os, pathlib, subprocess, tempfile, time
from playwright.sync_api import sync_playwright
from studio_server import server_url

ROOT = pathlib.Path(__file__).resolve().parents[1]
(ROOT / '.runtime').mkdir(exist_ok=True)
WORK = pathlib.Path(tempfile.mkdtemp(prefix='agent-ui-', dir=ROOT / '.runtime'))
env = dict(os.environ, SOUNDFRAMES_HOME=str(WORK / 'home'), SOUNDFRAMES_PROJECTS=str(WORK / 'projects'))
log = open(WORK / 'server.log', 'w')
srv = subprocess.Popen(['node', str(ROOT / 'bin/soundframes-web.mjs'), 'serve', '--port', '0', '--no-open', '--quiet'], env=env, stdout=log, stderr=log)
checks = []
def check(name, value):
    assert value, name
    checks.append(name); print('PASS', name, flush=True)
def cli(tool, args=None, success=True):
    r = subprocess.run(['node', str(ROOT / 'bin/soundframes-web.mjs'), '--json', 'call', tool, json.dumps(args or {})], env=env, capture_output=True, text=True, timeout=45)
    data = json.loads(r.stdout)
    if success: assert r.returncode == 0, (tool, r.returncode, data, r.stderr)
    return data
try:
    url = server_url(srv, env['SOUNDFRAMES_HOME'])
    cli('daw_new', {'dir': str(WORK / 'project'), 'bars': 2})
    clip = cli('daw_clip_new', {'lane': 'm1', 'dur': 2, 'notes': [{'at': 0, 'dur': 1, 'key': 60, 'velocity': 90}]})
    cli('daw_wait_ready', {'timeout_ms': 10000})
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=['--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'])
        pg = browser.new_page(viewport={'width': 1440, 'height': 900}, locale='zh-CN')  # the assertions read the Chinese interface
        errors = []
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.goto(url + "?lang=zh"); pg.wait_for_function('window.SF?.S.clientId && window.SF.S.controllerId === window.SF.S.clientId')
        pg.wait_for_timeout(500)
        state = cli('daw_settings_get')
        check('browser reports fresh settings and audio device capabilities', state['executed'] and 'devices' in state['result'] and 'settings' in state['result'])
        r = cli('daw_settings_set', {'settings': {'countIn': 0, 'theme': 'dark', 'quantizeRecord': .25, 'monitor': False}})
        check('settings apply before acknowledgement and persist in browser', r['executed'] and pg.evaluate('window.SF.S.settings.countIn === 0 && document.documentElement.dataset.theme === "dark"'))
        r = cli('daw_ui_set', {'select': clip['id'], 'deck': 'piano', 'zoom': 2, 'snap': .5, 'leftPane': 'preview', 'videoRatio': '9:16', 'videoFit': 'cover', 'libraryWidth': 400})
        check('selection, piano editor, zoom and video preferences apply', r['executed'] and pg.evaluate('window.SF.S.sel.region === "' + clip['id'] + '" && window.SF.S.ui.zoom === 2 && window.SF.S.ui.videoRatio === "9:16"') and pg.locator('#library').bounding_box()['width'] == 400 and pg.locator('.lib-preview').is_visible())
        second = browser.new_page(locale='zh-CN'); second.goto(url); second.wait_for_function('window.SF?.S.clientId'); second.wait_for_timeout(300)
        r = cli('daw_play', {'at': 0})
        check('playback is acknowledged after it starts', r['executed'] and r['playing'])
        check('only the controller browser plays the remote command', pg.evaluate('window.SF.engine.playing') and not second.evaluate('window.SF.engine.playing'))
        r = cli('daw_pause'); check('pause is acknowledged', r['executed'] and not r['playing'])
        cli('daw_stop')
        r = cli('daw_record', {'at': 0, 'track': 'm1'})
        check('MIDI recording starts on the requested track', r['executed'] and r['recording'])
        cli('daw_browser_note', {'lane': 'm1', 'key': 67, 'on': True, 'velocity': 80})
        pg.wait_for_timeout(350)
        cli('daw_browser_note', {'lane': 'm1', 'key': 67, 'on': False})
        r = cli('daw_stop'); project = cli('daw_project')
        take = [r for r in project['regions'] if r['name'].startswith('录音')]
        check('stop acknowledgement waits for the MIDI take to be saved', r['executed'] and take and take[-1]['notes'][0]['key'] == 67)
        cli('daw_browser_panic')
        pg.screenshot(path=str(WORK / 'agent-piano.png'))
        second.close(); pg.close(); browser.close()
        check('no browser JavaScript errors', not errors)
    result = cli('daw_play', success=False)
    check('closed browsers cannot report successful playback', not result['executed'] and result['reason'] == 'NO_BROWSER')
    (WORK / 'report.json').write_text(json.dumps({'checks': checks, 'count': len(checks), 'errors': errors}, indent=2))
    print(f'{len(checks)} agent browser checks passed. {WORK}', flush=True)
finally:
    srv.terminate()
    try: srv.wait(timeout=8)
    except subprocess.TimeoutExpired: srv.kill()
    log.close()
