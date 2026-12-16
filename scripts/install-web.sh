#!/bin/bash
# Build the engine (Rust), the VST3 bridge + host helper (macOS) and install them under ~/.minimal-daw
# so the web app, CLI and agent plugins find them regardless of where the repo lives.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
HOME_DIR="${SOUNDFRAMES_HOME:-$HOME/.minimal-daw}"
mkdir -p "$HOME_DIR/bin" "$HOME_DIR/Frameworks" .runtime
echo "==> Rust engine"
mkdir -p "$HOME_DIR/licenses/docs/third-party" "$HOME_DIR/licenses/web/third-party"
cp web/third-party/vst-compatible{,-negative}.png "$HOME_DIR/licenses/web/third-party/"
cp LICENSE THIRD_PARTY_NOTICES.md "$HOME_DIR/licenses/"
cp docs/third-party/{RUST-LICENSES,VST3-SDK-LICENSE}.txt "$HOME_DIR/licenses/docs/third-party/"
cargo build --release --manifest-path core/Cargo.toml --locked
# Replace loaded Mach-O files with new inodes; in-place copies can invalidate the
# code-signing pages of running helpers on macOS.
ENGINE_STAGE="$(mktemp "$HOME_DIR/bin/.soundframes.XXXXXX")"
cp core/target/release/soundframes "$ENGINE_STAGE"
chmod 755 "$ENGINE_STAGE"
mv -f "$ENGINE_STAGE" "$HOME_DIR/bin/soundframes"
if [ "$(uname)" = "Darwin" ] && command -v cmake >/dev/null && command -v swiftc >/dev/null; then
  echo "==> macOS audio and VST3 host"
  if scripts/build-host.sh; then
    BRIDGE_STAGE="$(mktemp "$HOME_DIR/Frameworks/.SoundFramesVST.XXXXXX")"
    HOST_STAGE="$(mktemp "$HOME_DIR/bin/.soundframes-host.XXXXXX")"
    trap 'rm -f "$BRIDGE_STAGE" "$HOST_STAGE"' EXIT
    cp .runtime/vst-build/libSoundFramesVST.dylib "$BRIDGE_STAGE"
    cp .runtime/soundframes-host "$HOST_STAGE"
    chmod 755 "$BRIDGE_STAGE" "$HOST_STAGE"
    install_name_tool -delete_rpath "$ROOT/.runtime/vst-build" "$HOST_STAGE"
    codesign --force --sign - "$BRIDGE_STAGE" >/dev/null 2>&1
    codesign --force --sign - "$HOST_STAGE" >/dev/null 2>&1
    mv -f "$BRIDGE_STAGE" "$HOME_DIR/Frameworks/libSoundFramesVST.dylib"
    mv -f "$HOST_STAGE" "$HOME_DIR/bin/soundframes-host"
    trap - EXIT
  else
    echo "VST3 host build failed; the web app can use its built-in instruments without VST3." >&2
  fi
else
  echo "Skipping VST3 host (needs macOS, cmake and swiftc)."
fi
node --input-type=module - "$ROOT" "$HOME_DIR" <<'JS'
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [, , root, home] = process.argv;
const info = { root, installed: new Date().toISOString(), engine: join(home, 'bin', 'soundframes') };
writeFileSync(join(home, 'install.json'), JSON.stringify(info, null, 2) + '\n');
JS
echo "Installed to $HOME_DIR"
"$HOME_DIR/bin/soundframes" doctor >/dev/null && echo "engine ok"
if [ -x "$HOME_DIR/bin/soundframes-host" ]; then "$HOME_DIR/bin/soundframes-host" --capabilities; fi
