"""Install into a private Codex home, then call the installed tools via the app server."""
import argparse
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
CLI = ROOT / 'bin/minimal-daw.mjs'


def exercise(server, home):
    sequence = 0

    def rpc(method, params, notify=False):
        nonlocal sequence
        sequence += 1
        msg = {'jsonrpc': '2.0', 'method': method, 'params': params}
        if not notify:
            msg['id'] = sequence
        print(json.dumps(msg), file=server.stdin, flush=True)
        if notify:
            return
        for line in server.stdout:
            response = json.loads(line)
            if response.get('id') != sequence:
                continue
            assert 'error' not in response, response
            return response['result']
        raise RuntimeError('Codex exited before answering ' + method)

    rpc('initialize', {'clientInfo': {'name': 'minimal_daw_test', 'version': '1.0.0'},
                       'capabilities': {'experimentalApi': True}})
    rpc('initialized', {}, notify=True)
    manifest = home / '.minimal-daw/marketplace/.agents/plugins/marketplace.json'
    info = rpc('plugin/read', {'marketplacePath': str(manifest), 'pluginName': 'minimal-daw'})['plugin']
    assert info['summary']['installed'] and info['summary']['enabled']
    assert info['mcpServers'] == ['minimal-daw']
    skills = rpc('skills/list', {'cwds': [str(home)], 'forceReload': True})
    assert any(s['name'] == 'minimal-daw:minimal-daw' and s['enabled']
               for r in skills['data'] for s in r['skills'])
    registered = rpc('mcpServerStatus/list', {'serverName': 'minimal-daw', 'detail': 'toolsAndAuthOnly'})
    tools = next(s['tools'] for s in registered['data'] if s['name'] == 'minimal-daw')
    assert {'daw_score_video', 'daw_clip_new', 'daw_export_score'} <= set(tools)
    print(f'PASS plugin enabled, scoring skill and {len(tools)} tools available')

    # No model request or prompts. Use a fresh ephemeral thread to exercise the real transport.
    thread = rpc('thread/start', {'cwd': str(home), 'ephemeral': True})['thread']['id']

    def call(tool, **args):
        result = rpc('mcpServer/tool/call', {'server': 'minimal-daw', 'threadId': thread,
                                             'tool': tool, 'arguments': args})
        assert not result.get('isError'), result
        return result['structuredContent']

    assert not call('daw_status')['running']
    score = call('daw_score_video', path=str(ROOT / 'docs/media/sunday-sketch.mp4'))
    assert Path(score['path']).is_relative_to(home)
    call('daw_clip_new', expected_revision=score['revision'], lane=score['midiTrackId'],
         at=4.8, dur=14.4, unit='beats',
         notes=[dict(at=i, dur=0.9, key=k) for i, k in enumerate([60, 67, 71, 76, 74, 67, 72, 64])])
    revision = call('daw_project_snapshot')['revision']
    files = call('daw_export_score', expected_revision=revision, video_preview=True, stems=True)
    assert files['passed'] and files['videoDurationSeconds'] == 19.2
    assert not files['originalAudioIncluded'] and len(files['stems']) == 1
    for file in [files['output'], files['videoPath'], *files['stems']]:
        assert Path(file).is_file() and Path(file).is_relative_to(home)
    assert not call('daw_status')['browserConnected']
    assert call('daw_project_snapshot')['revision'] == revision
    print('PASS headless video import, MIDI composition, score WAV, stem and MP4 preview')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--package', type=Path, help='Test a trusted ZIP built by scripts/package-review.py')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='minimal-daw-test-') as temp:
        home = Path(temp).resolve()
        (home / '.codex').mkdir()
        env = {k: v for k, v in os.environ.items() if not k.startswith('SOUNDFRAMES_')}
        env.update(HOME=str(home), CODEX_HOME=str(home / '.codex'))
        if args.package:
            market = home / '.minimal-daw/marketplace'
            config = market / '.agents/plugins/marketplace.json'
            config.parent.mkdir(parents=True)
            config.write_bytes((ROOT / '.agents/plugins/marketplace.json').read_bytes())
            with ZipFile(args.package) as package:
                package.extractall(market / 'plugin')
            (market / 'plugin/runtime/core/target/release/soundframes').chmod(0o755)
            subprocess.run(['codex', 'plugin', 'marketplace', 'add', market], env=env, cwd=home, check=True)
            subprocess.run(['codex', 'plugin', 'add', 'minimal-daw@minimal-daw-local'],
                           env=env, cwd=home, check=True)
        else:
            subprocess.run(['node', CLI, 'install', '--codex', '--no-build'], env=env, cwd=ROOT, check=True)
        # Keep the test out of the source checkout to catch relative path mistakes.
        server = subprocess.Popen(['codex', 'app-server', '--listen', 'stdio://'], cwd=home, env=env,
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        try:
            def timeout(*_):
                raise TimeoutError('Codex app server took longer than 90 seconds')
            signal.signal(signal.SIGALRM, timeout)
            signal.alarm(90)
            exercise(server, home)
        finally:
            signal.alarm(0)
            server.terminate()
            server.wait(timeout=10)
            if (home / '.minimal-daw/web.json').exists():
                subprocess.run(['node', CLI, 'stop-server'], cwd=home, env=env, check=True)


if __name__ == '__main__':
    main()
