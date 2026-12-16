"""Check resizing and tempo edits. --screenshots refreshes only the synthetic demo images."""
import argparse
import os
from pathlib import Path
import subprocess
import tempfile

from playwright.sync_api import sync_playwright

from studio_server import server_url

ROOT = Path(__file__).resolve().parents[1]
MEDIA = ROOT / 'docs/media'
INSTALL_COMMAND = 'node bin/minimal-daw.mjs install --codex'


def open_demo(page, url, lang, screenshots):
    page.goto(url + '?lang=' + lang)
    page.wait_for_function('window.SF?.S.connected')
    if page.locator('#welcome').is_visible():
        assert page.title() == 'Minimal-DAW'
        assert page.locator('.welcome-card h1').inner_text() == 'Minimal-DAW'
        assert 'Codex' in page.locator('.welcome-sub').inner_text()
        page.locator('.score-demo').click()
    page.wait_for_function('window.SF.S.plan?.clips.length === 5 && !window.SF.S.preparing')
    page.wait_for_function("window.SF.engine.clips.length === 5 && !window.SF.engine.loading")
    assert page.locator('.status-text').inner_text() not in ('正在加载声音…', 'Loading sound…')
    page.wait_for_selector('.deck-video-dock:not([hidden]) video')
    assert 'Minimal-DAW' in page.title()
    if screenshots:
        page.wait_for_function("document.querySelector('.deck-video-dock video').readyState >= 2")
    lane = page.locator('.lane-head[data-lane=m1]').bounding_box()
    box = page.locator('.tl-overlay').bounding_box()
    page.mouse.dblclick(box['x'] + 160, lane['y'] + 25)
    page.wait_for_selector('.pr-canvas')
    page.mouse.move(0, 0)
    page.wait_for_function('''() => document.querySelector('.pr-canvas').getBoundingClientRect().right <=
        document.querySelector('.deck-video-dock').getBoundingClientRect().left + 1''')
    page.locator('.score-prompt').click()
    assert ('可选' if lang == 'zh' else 'optional') in page.locator('.dialog-text').inner_text()
    assert page.locator('.dialog .score-setup code').text_content() == INSTALL_COMMAND
    brief = page.locator('.score-brief')
    assert '00:19.20' in brief.input_value() and '100 BPM' in brief.input_value()
    assert 'daw_project_snapshot' in brief.input_value() and 'MIDI' in brief.input_value()
    assert 'Minimal-DAW' in brief.input_value() and 'daw_export_score' in brief.input_value()
    assert 'music_tracks' in brief.input_value()
    assert ('保留原有配器' if lang == 'zh' else 'Keep the instruments') in brief.input_value()
    page.keyboard.press('Escape')


def check_layout(page):
    # Resize in both directions. A stale canvas used to retain the largest width.
    for w, h in [(1512, 920), (1440, 900), (1280, 800), (1152, 700), (1060, 700),
                 (1024, 660), (880, 600), (768, 600), (640, 520), (1366, 768)]:
        page.set_viewport_size({'width': w, 'height': h})
        page.wait_for_function("""() => {
            const $ = selector => document.querySelector(selector).getBoundingClientRect()
            return $('.tb-right button:last-child').right <= innerWidth &&
                $('.tb-right .btn-accent').right <= innerWidth &&
                $('.tl-wrap').height >= 100 && $('.tl-wrap').right <= innerWidth &&
                $('.pr-canvas').right <= innerWidth && $('.pr-canvas').width > 200 &&
                Math.abs($('.pr-canvas').width - $('.pr-scroll').width) <= 1
        }""", timeout=3000)
    print('PASS transport, timeline and piano roll at 10 sizes', page.url.split('?')[-1], flush=True)


def check_tempo(page):
    changes = []
    page.on('request', lambda req: changes.append(req.post_data_json)
            if req.url.endswith('/api/tempo') else None)
    bpm = page.locator('.lcd-input')
    bpm.fill('   ')
    bpm.press('Enter')
    assert bpm.input_value() == '100'
    bpm.fill('96')
    bpm.press('Enter')
    page.wait_for_function('window.SF.S.project.bpm === 96')
    assert changes == [{'bpm': 96}], changes
    print('PASS blank tempo cancels and Enter submits exactly once')


def capture(page, lang, theme):
    # Only the bundled silent picture, generated notes and synthesized instruments.
    page.wait_for_function("!document.querySelector('.toast')")
    page.keyboard.press('Space')
    page.wait_for_function('window.SF.engine.playing && window.SF.engine.position() > 4.2')
    page.wait_for_function("document.querySelector('.lib-video-el').currentTime > 4.0")
    page.screenshot(path=MEDIA / f'studio-{lang}-{theme}.png')
    page.keyboard.press('3')
    page.locator('.deck-video-btn').click()
    page.wait_for_selector('.strip-master')
    page.wait_for_timeout(300)
    first = page.locator('.strip').first.bounding_box()
    last = page.locator('.strip-master').bounding_box()
    page.screenshot(path=MEDIA / f'mixer-{lang}-{theme}.png', clip={
        'x': first['x'] - 10, 'y': first['y'] - 10,
        'width': last['x'] + last['width'] - first['x'] + 20, 'height': first['height'] + 20,
    })
    page.keyboard.press('Enter')
    page.locator('.deck-video-btn').click()
    page.keyboard.press('2')
    page.wait_for_selector('.pr-canvas')


def check_import(browser, url, errors):
    page = browser.new_page(viewport={'width': 1280, 'height': 800})
    page.on('pageerror', lambda error: errors.append(str(error)))
    # Use a fake clipboard to verify the hand-off without touching the user's clipboard.
    page.add_init_script("""Object.defineProperty(navigator, 'clipboard', {
        value: {writeText: async text => { window.lastCopy = text; }}
    });""")
    page.goto(url + '?lang=zh')
    page.wait_for_selector('#welcome:not([hidden])')
    assert page.locator('.welcome-card h1').inner_text() == 'Minimal-DAW'
    assert 'Codex' in page.locator('.welcome-sub').inner_text()
    assert '纯音乐 WAV' in page.locator('.welcome-sub').inner_text()
    page.locator('.welcome-card .score-setup summary').click()
    assert page.locator('.welcome-card .score-setup code').inner_text() == INSTALL_COMMAND
    page.locator('.score-file').set_input_files({
        'name': '湖畔短片.mp4', 'mimeType': 'video/mp4', 'buffer': (MEDIA / 'sunday-sketch.mp4').read_bytes(),
    })
    page.wait_for_selector('.score-prompt')
    assert page.evaluate("SF.S.project.regions[0].type === 'video' && SF.S.project.bars === 8")
    page.locator('.score-prompt').click()
    box = page.locator('.score-brief')
    assert '柔和的电钢琴' in box.input_value() and '00:19.20' in box.input_value()
    assert 'music_tracks' not in box.input_value()
    assert 'daw_export_score' in box.input_value() and '纯音乐 WAV' in box.input_value()
    box.fill('钢琴进入 ')
    page.locator('.score-brief-actions .btn-soft').click()
    assert box.input_value() == '钢琴进入 00:00.00'
    page.locator('.score-brief-actions .btn-primary').click()
    assert page.evaluate('window.lastCopy') == '钢琴进入 00:00.00'
    page.keyboard.press('3')
    page.locator('.deck-video-btn').click()
    page.reload()
    page.wait_for_selector('.score-prompt')
    assert page.evaluate("SF.S.ui.deckTab === 'mixer' && !SF.S.ui.videoDock")
    page.locator('.deck-video-btn').click()
    page.locator('.project-btn').click()
    page.locator('.menu-item', has_text='关闭项目').click()
    page.wait_for_selector('#welcome:not([hidden])')
    assert page.title() == 'Minimal-DAW'
    page.locator('.score-demo').click()
    page.wait_for_function('window.SF.S.project?.lanes.length === 5')
    page.close()
    print('PASS Codex setup, video import, optional prompt copy, close and reopen')


def run(browser, url, screenshots):
    errors = []
    check_import(browser, url, errors)
    for lang in ('en', 'zh'):
        for theme in (('light', 'dark') if screenshots else ('light',)):
            page = browser.new_page(viewport={'width': 1560, 'height': 980},
                                    color_scheme=theme, device_scale_factor=1.5 if screenshots else 1)
            page.on('pageerror', lambda error: errors.append(str(error)))
            open_demo(page, url, lang, screenshots)
            if screenshots:
                capture(page, lang, theme)
            check_layout(page)
            if lang == 'zh' and theme == ('dark' if screenshots else 'light'):
                check_tempo(page)
            page.close()
    assert not errors, errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--screenshots', action='store_true')
    args = parser.parse_args()
    (ROOT / '.runtime').mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ROOT / '.runtime') as tmp:
        env = dict(os.environ, SOUNDFRAMES_HOME=tmp + '/home', SOUNDFRAMES_PROJECTS=tmp + '/projects')
        server = subprocess.Popen(['node', 'bin/minimal-daw.mjs', 'serve', '--port', '0',
                                   '--no-open', '--quiet'], env=env, cwd=ROOT)
        try:
            url = server_url(server, env['SOUNDFRAMES_HOME'])
            with sync_playwright() as pw:
                browser = pw.chromium.launch(args=['--mute-audio', '--autoplay-policy=no-user-gesture-required'])
                run(browser, url, args.screenshots)
                browser.close()
        finally:
            server.terminate()
            server.wait(10)


if __name__ == '__main__':
    main()
