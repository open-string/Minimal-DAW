#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
mkdir -p .runtime
scripts/build-host.sh
cargo build --release --manifest-path core/Cargo.toml --locked
cargo test --manifest-path core/Cargo.toml --locked
swiftc host/macos/Localization.swift tests/LocalizationTests.swift -o .runtime/localization-tests
.runtime/localization-tests
swiftc -O host/macos/Localization.swift -I host/macos/VSTBridge -L .runtime/vst-build -Xlinker -rpath -Xlinker "$ROOT/.runtime/vst-build" host/macos/NativeAudio.swift host/macos/PluginSupport.swift tests/NativeAudioTests.swift -o .runtime/native-audio-tests
SOUNDFRAMES_HOST="$ROOT/.runtime/soundframes-host" python3 tests/smoke.py
swiftc -O host/macos/Localization.swift -I host/macos/VSTBridge -L .runtime/vst-build -Xlinker -rpath -Xlinker "$ROOT/.runtime/vst-build" host/macos/PluginSupport.swift tests/PluginHostTests.swift -o .runtime/plugin-host-tests
swiftc -O host/macos/Localization.swift -I host/macos/VSTBridge -L .runtime/vst-build -Xlinker -rpath -Xlinker "$ROOT/.runtime/vst-build" host/macos/PluginSupport.swift tests/OpenSoundHostTests.swift -o .runtime/opensound-host-tests
if ls "$HOME/Library/Audio/Plug-Ins/VST3"/OpenSound\ *.vst3 >/dev/null 2>&1; then
  : > .runtime/opensound-scan.json; echo '[]' > .runtime/opensound-scan.json
  for b in "$HOME/Library/Audio/Plug-Ins/VST3"/OpenSound\ *.vst3; do
    .runtime/soundframes-host --scan "$b" --result .runtime/opensound-scan-one.json
    python3 -c "import json; a=json.load(open('.runtime/opensound-scan.json')); a+=json.load(open('.runtime/opensound-scan-one.json')); json.dump(a,open('.runtime/opensound-scan.json','w'))"
  done
  .runtime/opensound-host-tests .runtime/opensound-scan.json .runtime/opensound-host-results.json
else
  echo 'SKIP OpenSound host tests: no OpenSound bundles installed.'
fi
if [ -d '/Library/Audio/Plug-Ins/VST3/Surge XT.vst3' ] && [ -d '/Library/Audio/Plug-Ins/VST3/Surge XT Effects.vst3' ]; then
  python3 tests/vst-smoke.py
else
  echo 'SKIP real-plugin acceptance: install Surge XT and Surge XT Effects VST3 first.'
fi
