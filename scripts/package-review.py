"""Build a desktop submission draft for the host architecture, without publishing it."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
from urllib.parse import urlsplit
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
SCHEMAS = 'https://agent-plugins.org/schemas/1.0.0/'


def encoded(data):
    return (json.dumps(data, indent=2, ensure_ascii=False) + '\n').encode()


def build():
    target = ROOT / '.runtime/portable'
    # Do not ship the build user's absolute paths in panic strings.
    flags = [f'--remap-path-prefix={p}={alias}' for p, alias in
             [(Path.home(), '/build'), (ROOT, '/minimal-daw')]]
    env = dict(os.environ, CARGO_ENCODED_RUSTFLAGS='\x1f'.join(flags))
    subprocess.run(['cargo', 'build', '--locked', '--release', '--manifest-path',
                    'core/Cargo.toml', '--target-dir', target], cwd=ROOT, env=env, check=True)
    return target / 'release/soundframes'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--walkthrough', help='Public HTTPS recording URL for reviewers')
    args = parser.parse_args()
    source = json.loads((ROOT / 'plugin/.codex-plugin/plugin.json').read_text())
    review = json.loads((ROOT / 'plugin/review.json').read_text())
    if args.walkthrough:
        url = urlsplit(args.walkthrough)
        if url.scheme != 'https' or not url.hostname or url.username or url.password:
            parser.error('Provide a public HTTPS URL without credentials.')
        review['demo_recording_url'] = args.walkthrough
    identity = {k: source[k] for k in ('name', 'version', 'description', 'author', 'repository', 'license', 'keywords')}
    interface = dict(source['interface'])
    system = 'macOS' if platform.system() == 'Darwin' else platform.system()
    interface['longDescription'] += (
        f' This build is for {system} {platform.machine()}. It requires Node.js 20.11 or newer '
        'and local FFmpeg and ffprobe. Preview supports one intact video starting at zero.'
    )
    extension = {'interface': interface, 'review': review, 'publication': {
        'release_notes': 'Compose MIDI to picture, export verified music WAVs and stems, and render an MP4 preview without opening a browser.'}}
    manifest = {'$schema': SCHEMAS + 'plugin.schema.json', **identity, 'extensions': {'com.openai': extension}}
    mcp = {'$schema': SCHEMAS + 'mcp.schema.json', 'mcpServers': {identity['name']: {
        'type': 'stdio', 'command': 'node', 'args': ['${PLUGIN_ROOT}/bin/mcp.mjs'], 'cwd': '${PLUGIN_ROOT}'}}}
    engine = build()
    files = {'plugin.json': encoded(manifest), 'mcp.json': encoded(mcp),
             'bin/mcp.mjs': ROOT / 'plugin/bin/mcp.mjs', 'assets/mark.svg': ROOT / 'web/mark.svg',
             'runtime/core/target/release/soundframes': engine}
    for skill in (ROOT / 'plugin/skills').glob('*/SKILL.md'):
        files[skill.relative_to(ROOT / 'plugin').as_posix()] = skill
    for name in ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'package.json', 'bin/minimal-daw.mjs',
                 'bin/soundframes-web.mjs', 'docs/media/sunday-sketch.mp4', 'web/index.html',
                 'web/app.css', 'web/mark.svg', 'web/sunday-sketch.jpg']:
        files['runtime/' + name] = ROOT / name
    for pattern in ['server/*.mjs', 'web/js/*.js', 'web/third-party/*.png', 'docs/third-party/*.txt']:
        for item in ROOT.glob(pattern):
            files['runtime/' + item.relative_to(ROOT).as_posix()] = item
    destination = ROOT / 'dist' / f"Minimal-DAW-{identity['version']}-review-{platform.system()}-{platform.machine()}.zip"
    destination.parent.mkdir(exist_ok=True)
    temp = destination.with_suffix('.tmp')
    with ZipFile(temp, 'w', ZIP_DEFLATED) as archive:
        for name, file in sorted(files.items()):
            if isinstance(file, bytes):
                archive.writestr(name, file)
            else:
                if file.is_symlink() or not file.resolve().is_relative_to(ROOT):
                    raise ValueError(f'Unexpected file outside the package: {name}')
                archive.write(file, name)
    with ZipFile(temp) as archive:
        if archive.testzip() is not None:
            raise ValueError('ZIP verification failed')
        for entry in archive.namelist():
            if str(Path.home()).encode() in archive.read(entry):
                raise ValueError(f'Absolute home path in {entry}')
    temp.replace(destination)
    print(destination)
    print('SHA-256', hashlib.sha256(destination.read_bytes()).hexdigest())
    if not review.get('demo_recording_url'):
        print('Draft only. Add a reviewer-accessible recording URL before submission.')


if __name__ == '__main__':
    main()
