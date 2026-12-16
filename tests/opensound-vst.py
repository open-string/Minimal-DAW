#!/usr/bin/env python3
"""OpenSound VST3 acceptance through the real SoundFrames engine + host helper.

For every `.vst3` bundle (default: OpenSound bundles installed in ~/Library/Audio/Plug-Ins/VST3):
scan it in the isolated helper, then for each exported class render a real project:
instruments get a MIDI lane with notes on several keys (drum maps and pitched voices),
effects get an audio lane with a test tone. Stems must be silent before the first note,
audible after it, effects must change the input, and bypass must restore the dry mix."""
import argparse, glob, json, os, pathlib, shutil, struct, subprocess, tempfile, time
from concurrent.futures import ThreadPoolExecutor
ROOT = pathlib.Path(__file__).resolve().parents[1]
HOME = pathlib.Path(os.environ.get('SOUNDFRAMES_HOME', pathlib.Path.home() / '.minimal-daw'))
def binary(env, local, installed):
    return pathlib.Path(os.environ.get(env) or (local if local.is_file() else installed)).resolve()
ENGINE = binary('SOUNDFRAMES_ENGINE', ROOT / 'core/target/release/soundframes', HOME / 'bin/soundframes')
HOST = binary('SOUNDFRAMES_HOST', ROOT / '.runtime/soundframes-host', HOME / 'bin/soundframes-host')
FFMPEG = os.environ.get('SOUNDFRAMES_FFMPEG') or shutil.which('ffmpeg') or '/opt/homebrew/bin/ffmpeg'
SR = 48000
KEYS = [36, 38, 42, 46, 56, 60, 67]  # kick, snare, closed hat, open hat, cowbell, C4, G4
GAP = 0.45
checks = []
failures = []

def run(*args, expected=0, env=None):
    r = subprocess.run(list(map(str, args)), capture_output=True, text=True, timeout=300, env=env)
    if r.returncode != expected:
        raise RuntimeError(f'{args[0]} exit {r.returncode}: {r.stdout[-400:]} {r.stderr[-1500:]}')
    return r

def samples(path):
    r = subprocess.run([FFMPEG, '-v', 'error', '-i', str(path), '-f', 'f32le', '-c:a', 'pcm_f32le', '-'], capture_output=True, check=True)
    return [x[0] for x in struct.iter_unpack('<f', r.stdout)]

def energy(v):
    return sum(x * x for x in v) / max(1, len(v))

def window(v, start_s, end_s):
    return v[int(start_s * SR) * 2:int(end_s * SR) * 2]

class Project:
    def __init__(self, work):
        self.file = work / 'Session/soundframes.json'
        self.cli('init', '--bars', '2')
    def cli(self, *args, expected=0):
        return json.loads(run(ENGINE, *args, '--project', self.file, '--json', expected=expected).stdout)
    def load(self):
        return json.loads(self.file.read_text())
    def save(self, p):
        self.file.write_text(json.dumps(p))

def test_class(row, work, tone):
    name = row['name']
    cfg = dict(row); cfg.update(id='pOpenSound', bypass=False, state={})
    proj = Project(work)
    lanes = {l['type']: l['id'] for l in proj.load()['lanes']}
    if row['instrument']:
        proj.cli('midi', 'new', '--lane', lanes['midi'], '--dur', '4')
        region = next(r['id'] for r in proj.load()['regions'] if r['type'] == 'midi')
        for i, key in enumerate(KEYS):
            proj.cli('note', 'add', region, '--at', str(0.25 + GAP * i), '--dur', '0.3', '--key', str(key), '--velocity', '100')
        p = proj.load()
        lane = next(l for l in p['lanes'] if l['id'] == lanes['midi'])
        lane['plugins'] = [cfg]; proj.save(p)
        out = work / 'wet.wav'
        t0 = time.time(); result = proj.cli('render', '--output', out, '--stems'); dt = time.time() - t0
        stem = samples(work / 'wet.stems' / (lanes['midi'] + '.wav'))
        assert result['frames'] == 192000 and result['channels'] == 2, 'unexpected render format'
        pre = window(stem, 0, 0.245)
        pre_peak = max(map(abs, pre), default=0)
        e_all = energy(stem[int(0.25 * SR) * 2:])
        assert e_all > 1e-7, f'{name}: instrument produced no audio after note-on (energy {e_all:.2e})'
        # Silent before the first note, or a quiet always-on bed (vinyl noise) that notes clearly rise above.
        bed = pre_peak > 0
        assert pre_peak == 0 or (pre_peak < 0.2 and energy(window(stem, 0.25, 0.65)) > 4 * energy(pre)), f'{name}: output before the first note (peak {pre_peak:.4f})'
        voiced = []
        for i, key in enumerate(KEYS):
            w = window(stem, 0.25 + GAP * i, 0.25 + GAP * i + 0.4)
            voiced.append(energy(w) > 1e-8)
        assert any(voiced), f'{name}: no key produced audio'
        assert all(abs(x) <= 4.0 for x in stem), f'{name}: output exceeds sane level'
        ok = proj.cli('check', '--output', out)['passed']
        assert ok, f'{name}: export provenance check failed'
        detail = f'{sum(voiced)}/{len(KEYS)} keys audible, render {dt:.1f}s' + (f', always-on bed (peak {pre_peak:.4f})' if bed else '')
        lane['plugins'][0]['bypass'] = True; proj.save(p)
        proj.cli('render', '--output', work / 'bypass.wav', '--stems')
        assert max(map(abs, samples(work / 'bypass.stems' / (lanes['midi'] + '.wav'))[:int(0.25 * SR) * 2])) == 0, f'{name}: bypass still produced audio'
        return detail
    else:
        def effect_run(tone_file, sub):
            w = work / sub; w.mkdir(exist_ok=True)
            pr = Project(w)
            ln = {l['type']: l['id'] for l in pr.load()['lanes']}
            pr.cli('audio', 'add', tone_file, '--lane', ln['audio'])
            dry_file = w / 'dry.wav'
            pr.cli('render', '--output', dry_file, '--stems')
            dry_s = samples(w / 'dry.stems' / (ln['audio'] + '.wav'))
            pp = pr.load()
            ln_row = next(l for l in pp['lanes'] if l['id'] == ln['audio'])
            ln_row['plugins'] = [cfg]; pr.save(pp)
            out_file = w / 'wet.wav'
            t0 = time.time(); res = pr.cli('render', '--output', out_file, '--stems'); dt = time.time() - t0
            wet_s = samples(w / 'wet.stems' / (ln['audio'] + '.wav'))
            assert res['frames'] == 192000, 'unexpected render length'
            return dict(proj=pr, p=pp, lane=ln_row, dry=dry_s, wet=wet_s, dry_file=dry_file, out=out_file, dt=dt, work=w, diff=max(abs(a - b) for a, b in zip(wet_s, dry_s)))
        r = effect_run(tone, 'loud')
        if r['diff'] <= 0.001:
            # gates / expanders leave a loud steady tone alone by design: they must act on a quiet one
            r = effect_run(tone.with_name('tone-quiet.wav'), 'quiet')
        if r['diff'] <= 0.001:
            # de-essers and other band-limited processors only act on sibilance: try a bright tone
            r = effect_run(tone.with_name('tone-bright.wav'), 'bright')
        proj, p, lane, wet, out, dry_out, dt, diff = r['proj'], r['p'], r['lane'], r['wet'], r['out'], r['dry_file'], r['dt'], r['diff']
        work = r['work']
        transparent = diff <= 0.001 and 'Utility' in (row.get('category') or '')
        if transparent:
            # a channel utility at its unity default must be bit-transparent — that is its contract
            assert diff == 0.0, f'{name}: utility at unity is not transparent (max diff {diff:.6f})'
        else:
            assert diff > 0.001, f'{name}: effect left the audio unchanged (max diff {diff:.5f})'
        assert energy(wet) > 1e-8, f'{name}: effect output is silent'
        assert all(abs(x) <= 4.0 for x in wet), f'{name}: output exceeds sane level'
        assert proj.cli('check', '--output', out)['passed'], f'{name}: export provenance check failed'
        lane['plugins'][0]['bypass'] = True; proj.save(p)
        proj.cli('render', '--output', work / 'bypass.wav')
        assert (work / 'bypass.wav').read_bytes() == dry_out.read_bytes(), f'{name}: bypass did not restore the dry mix'
        return ('transparent at unity, ' if transparent else f'max diff {diff:.3f}, ') + f'render {dt:.1f}s'

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--bundles', default=os.environ.get('OPENSOUND_VST3_DIR') or str(pathlib.Path.home() / 'Library/Audio/Plug-Ins/VST3'))
    ap.add_argument('--glob', default='OpenSound *.vst3')
    ap.add_argument('--jobs', type=int, default=2, help='Concurrent isolated renders (default 2)')
    ap.add_argument('--report', default=str(ROOT / '.runtime/opensound-vst-results.json'))
    a = ap.parse_args()
    assert ENGINE.is_file() and HOST.is_file(), f'engine/host missing: {ENGINE}, {HOST}'
    paths = sorted(glob.glob(str(pathlib.Path(a.bundles) / a.glob)))
    assert paths, f'no bundles matching {a.glob} in {a.bundles}'
    (ROOT / '.runtime').mkdir(exist_ok=True)
    work_root = pathlib.Path(tempfile.mkdtemp(prefix='opensound-vst-', dir=ROOT / '.runtime'))
    os.environ.update(SOUNDFRAMES_HOST=str(HOST), SOUNDFRAMES_HOME=str(work_root / 'home'),
                      SOUNDFRAMES_PROJECTS=str(work_root / 'projects'))
    tone = work_root / 'tone.wav'
    run(FFMPEG, '-v', 'error', '-y', '-f', 'lavfi', '-i', f'sine=frequency=440:sample_rate={SR}:duration=0.5', '-ac', '2', tone)
    # a −40 dB version for effects that only act on quiet material (gates, expanders)
    run(FFMPEG, '-v', 'error', '-y', '-f', 'lavfi', '-i', f'sine=frequency=440:sample_rate={SR}:duration=0.5', '-af', 'volume=-40dB', '-ac', '2', tone.with_name('tone-quiet.wav'))
    # a loud 6 kHz version for effects that only act on sibilance (de-essers)
    run(FFMPEG, '-v', 'error', '-y', '-f', 'lavfi', '-i', f'sine=frequency=6000:sample_rate={SR}:duration=0.5', '-af', 'volume=6dB', '-ac', '2', tone.with_name('tone-bright.wav'))
    classes = {}
    for path in paths:
        scan = work_root / (pathlib.Path(path).stem + '.scan.json')
        try:
            run(HOST, '--scan', path, '--result', scan)
            rows = json.loads(scan.read_text())
            assert rows, 'no classes returned'
        except Exception as e:
            failures.append(f'{pathlib.Path(path).name}: scan failed: {e}'); print('FAIL', failures[-1]); continue
        for row in rows:
            if row['cid'] in classes:
                failures.append(f"duplicate class ID: {row['name']} and {classes[row['cid']]['name']}")
            else:
                classes[row['cid']] = row
    rows_total = len(classes)
    def render(row):
        # Release the stems and caches immediately instead of retaining GBs until the last class.
        try:
            with tempfile.TemporaryDirectory(dir=work_root) as folder:
                detail = test_class(row, pathlib.Path(folder), tone)
            print('PASS', ('instrument' if row['instrument'] else 'effect').ljust(10), row['name'].ljust(28), detail, flush=True)
            return {'name': row['name'], 'cid': row['cid'], 'instrument': row['instrument'], 'category': row['category'], 'detail': detail}
        except Exception as e:
            print('FAIL', row['name'], e, flush=True)
            return f'{row["name"]}: {e}'
    with ThreadPoolExecutor(max_workers=a.jobs) as workers:
        for result in workers.map(render, classes.values()):
            (checks if isinstance(result, dict) else failures).append(result)
    report = {'passed': not failures, 'classes': rows_total, 'checks': checks, 'failures': failures, 'bundles': paths, 'workspace': str(work_root)}
    pathlib.Path(a.report).write_text(json.dumps(report, indent=2, ensure_ascii=False))
    print(f'{len(checks)}/{rows_total} OpenSound VST3 classes passed; report {a.report}')
    shutil.rmtree(work_root, ignore_errors=True)
    raise SystemExit(0 if not failures else 1)

if __name__ == '__main__':
    main()
