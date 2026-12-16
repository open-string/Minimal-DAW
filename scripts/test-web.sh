#!/bin/bash
# Web app, CLI and agent-bridge regression: engine unit tests, HTTP/SSE/CLI/MCP smoke, browser acceptance.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
mkdir -p .runtime
cargo build --release --manifest-path core/Cargo.toml --locked
cargo test --manifest-path core/Cargo.toml --locked
npm test
node tests/agent-vst.mjs
node tests/agent-vst-control.mjs
if ls "$HOME/Library/Audio/Plug-Ins/VST3"/OpenSound\ *.vst3 >/dev/null 2>&1 &&
  { [ -x .runtime/soundframes-host ] || [ -x "${SOUNDFRAMES_HOME:-$HOME/.minimal-daw}/bin/soundframes-host" ]; }; then
  node tests/opensound-web.mjs
  python3 tests/opensound-vst.py
else
  echo 'SKIP OpenSound VST3 acceptance: bundles or soundframes-host not installed.'
fi
if command -v python3 >/dev/null && python3 -c "import playwright" 2>/dev/null; then
  python3 tests/web-layout.py
  python3 tests/web-ui.py
  python3 tests/agent-ui.py
  python3 tests/opensound-ui.py
elif [ -x /opt/homebrew/opt/python@3.14/bin/python3.14 ] && /opt/homebrew/opt/python@3.14/bin/python3.14 -c "import playwright" 2>/dev/null; then
  /opt/homebrew/opt/python@3.14/bin/python3.14 tests/web-layout.py
  /opt/homebrew/opt/python@3.14/bin/python3.14 tests/web-ui.py
  /opt/homebrew/opt/python@3.14/bin/python3.14 tests/agent-ui.py
  /opt/homebrew/opt/python@3.14/bin/python3.14 tests/opensound-ui.py
else
  echo 'SKIP browser acceptance: install Playwright for Python (pip install playwright && playwright install chromium).'
fi
