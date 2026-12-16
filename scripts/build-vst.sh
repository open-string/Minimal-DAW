#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
SDK_COMMIT=3cdf9ca5d1f5b1b21e0a86832aa4abe55607bd96
if [ ! -d .deps/vst3sdk ]; then
  mkdir -p .deps
  git clone --depth 1 --branch v3.8.1_build_84 https://github.com/steinbergmedia/vst3sdk.git .deps/vst3sdk
fi
if [ "$(git -C .deps/vst3sdk rev-parse HEAD)" != "$SDK_COMMIT" ]; then
  echo 'VST3 SDK revision differs from the pinned build.' >&2; exit 1
fi
git -C .deps/vst3sdk submodule update --init --depth 1 base cmake pluginterfaces public.sdk
# A build directory generated from another checkout path (moved/renamed repo) must be recreated.
if [ -f .runtime/vst-build/CMakeCache.txt ] && ! grep -Fq "CMAKE_HOME_DIRECTORY:INTERNAL=$ROOT/host/macos/vst" .runtime/vst-build/CMakeCache.txt; then
  rm -rf .runtime/vst-build
fi
cmake -S host/macos/vst -B .runtime/vst-build -DCMAKE_BUILD_TYPE=Release -DCMAKE_OSX_ARCHITECTURES="$(uname -m)"
cmake --build .runtime/vst-build --config Release --target SoundFramesVST -j 4
