# macOS audio and VST3 host

This maintained helper powers the Minimal-DAW web application, CLI and MCP on macOS. It provides real-time playback, live instrument audition, plugin scanning, factory editor windows, parameter/state control and offline rendering. It does not contain a standalone desktop workspace.

- `main.swift`: `soundframes-host` command-line modes and helper windows.
- `NativeAudio.swift`: the AVAudioEngine player and shared live/offline audio kernel.
- `PluginSupport.swift`: plugin instances and processor/controller state.
- `VSTBridge/` and `vst/`: Swift module declarations and the C++/Objective-C++ VST3 bridge.
- `Localization.swift`: helper message localization.

From the repository root:

```sh
./scripts/build-host.sh       # build .runtime/soundframes-host and its bridge
./scripts/test-host.sh        # engine/audio parity and installed-plugin regressions
./scripts/install-web.sh     # install the engine and host under SOUNDFRAMES_HOME
```

The former SwiftUI/AppKit desktop application was extracted to a separate local archive on 2026-09-15 and is no longer maintained. This helper remains part of the active studio.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../web/third-party/vst-compatible-negative.png">
  <img src="../../web/third-party/vst-compatible.png" width="84" alt="VST® Compatible">
</picture>

VST is a registered trademark of Steinberg Media Technologies GmbH. [Third-party notices](../../THIRD_PARTY_NOTICES.md)
