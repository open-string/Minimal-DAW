#!/usr/bin/env python3
"""Plugin delay compensation through the real engine + host helper.

A short click rendered through OpenSound Limiter (2 ms lookahead + true-peak detection = 102 samples
of reported latency at 48 kHz) must land on the same sample as the dry click, both when the limiter
sits on the audio lane (the kernel reads the lane ahead of the transport) and when it sits on the
master chain (the render drops the master latency from the front of the mix). Skips when the
Dynamics bundle is not installed."""
import json, os, pathlib, shutil, struct, subprocess, tempfile
ROOT = pathlib.Path(__file__).resolve().parents[1]
HOME = pathlib.Path(os.environ.get('SOUNDFRAMES_HOME', pathlib.Path.home() / '.minimal-daw'))
ENGINE, HOST = HOME / 'bin/soundframes', HOME / 'bin/soundframes-host'
FFMPEG = shutil.which('ffmpeg') or '/opt/homebrew/bin/ffmpeg'
BUNDLE = pathlib.Path(os.environ.get('OPENSOUND_VST3_DIR', pathlib.Path.home() / 'Library/Audio/Plug-Ins/VST3')) / 'OpenSound Dynamics.vst3'
SR = 48000
if not BUNDLE.exists():
    print(f'SKIP {BUNDLE} not installed'); raise SystemExit(0)

def run(*args):
    r = subprocess.run(list(map(str, args)), capture_output=True, text=True, timeout=300)
    if r.returncode != 0:
        raise RuntimeError(f'{args[0]} exit {r.returncode}: {r.stdout[-400:]} {r.stderr[-1500:]}')
    return r

def samples(path):
    r = subprocess.run([FFMPEG, '-v', 'error', '-i', str(path), '-f', 'f32le', '-c:a', 'pcm_f32le', '-'], capture_output=True, check=True)
    return [x[0] for x in struct.iter_unpack('<f', r.stdout)]

def onset(v, thresh=0.05):
    for i in range(0, len(v), 2):
        if abs(v[i]) > thresh:
            return i // 2
    return None

class Project:
    def __init__(self, work):
        self.file = work / 'Session/soundframes.json'; self.cli('init', '--bars', '2')
    def cli(self, *args):
        return json.loads(run(ENGINE, *args, '--project', self.file, '--json').stdout)
    def load(self): return json.loads(self.file.read_text())
    def save(self, p): self.file.write_text(json.dumps(p))

(ROOT / '.runtime').mkdir(exist_ok=True)
work = pathlib.Path(tempfile.mkdtemp(prefix='opensound-pdc-', dir=ROOT / '.runtime'))
click = work / 'click.wav'
# a 3 ms 1 kHz burst at 0.5 starting at 100 ms (16-bit stereo), well below any ceiling
import math, wave
with wave.open(str(click), 'wb') as w:
    w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR)
    frames = bytearray()
    for i in range(SR // 2):
        t = i / SR
        v = int(0.5 * 32767 * math.sin(2 * math.pi * 1000 * t)) if 0.1 <= t < 0.103 else 0
        frames += struct.pack('<hh', v, v)
    w.writeframes(bytes(frames))
run(HOST, '--scan', BUNDLE, '--result', work / 'scan.json')
row = next(r for r in json.loads((work / 'scan.json').read_text()) if r['name'] == 'OpenSound Limiter')
cfg = dict(row); cfg.update(id='pLimiter', bypass=False, state={})
checks = 0
def check(ok, msg):
    global checks
    if not ok: raise SystemExit('FAIL ' + msg)
    checks += 1; print('PASS', msg)

proj = Project(work)
lanes = {l['type']: l['id'] for l in proj.load()['lanes']}
proj.cli('audio', 'add', click, '--lane', lanes['audio'])
proj.cli('render', '--output', work / 'dry.wav', '--stems')
dry_stem = samples(work / 'dry.stems' / (lanes['audio'] + '.wav')); dry_mix = samples(work / 'dry.wav')
check(onset(dry_stem) is not None and onset(dry_mix) is not None and abs(onset(dry_stem) - onset(dry_mix)) <= 1, f'dry click onset at sample {onset(dry_stem)}')

# 1. limiter on the audio lane
p = proj.load(); lane = next(l for l in p['lanes'] if l['id'] == lanes['audio']); lane['plugins'] = [cfg]; proj.save(p)
proj.cli('render', '--output', work / 'lane.wav', '--stems')
# the limiter's default (2 ms lookahead + true-peak detection) reports 102 samples of latency at
# 48 kHz (pinned by mix-core's tests and OpenSoundHostTests); without compensation the click
# would land 102 samples late
wet_stem = samples(work / 'lane.stems' / (lanes['audio'] + '.wav'))
check(len(wet_stem) == len(dry_stem), 'lane stem keeps its length')
check(abs(onset(wet_stem) - onset(dry_stem)) <= 1, f'lane chain is delay-compensated (wet onset {onset(wet_stem)} vs dry {onset(dry_stem)})')
check(abs(onset(samples(work / "lane.wav")) - onset(dry_mix)) <= 1, 'mix through the lane chain lines up with the dry mix')

# 2. limiter on the master chain
p = proj.load(); lane = next(l for l in p['lanes'] if l['id'] == lanes['audio']); lane['plugins'] = []
p.setdefault('master', {})['plugins'] = [cfg]; proj.save(p)
proj.cli('render', '--output', work / 'master.wav')
master_mix = samples(work / 'master.wav')
check(len(master_mix) == len(dry_mix), 'master mix keeps its length')
check(abs(onset(master_mix) - onset(dry_mix)) <= 1, f'master chain latency is dropped from the front (onset {onset(master_mix)} vs dry {onset(dry_mix)})')
print(f'{checks} PDC checks passed')
shutil.rmtree(work, ignore_errors=True)
