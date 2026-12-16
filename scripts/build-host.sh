#!/bin/bash
# Build the macOS audio/VST3 helper used by the web studio, CLI and MCP.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
mkdir -p .runtime
scripts/build-vst.sh
# Preserve running helpers by publishing a new executable inode after linking.
HOST_STAGE="$(mktemp "$ROOT/.runtime/.soundframes-host.XXXXXX")"
trap 'rm -f "$HOST_STAGE"' EXIT
swiftc -O host/macos/Localization.swift -I host/macos/VSTBridge -L .runtime/vst-build \
  -Xlinker -rpath -Xlinker '@executable_path/../Frameworks' \
  -Xlinker -rpath -Xlinker "$ROOT/.runtime/vst-build" \
  host/macos/NativeAudio.swift host/macos/PluginSupport.swift host/macos/main.swift -o "$HOST_STAGE"
mv -f "$HOST_STAGE" .runtime/soundframes-host
trap - EXIT
.runtime/soundframes-host --capabilities
