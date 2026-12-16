# Validation

## 2026-12-16 · video scoring with Minimal-DAW

- In a temporary home, Codex CLI 0.163.0 installed `minimal-daw@minimal-daw-local`. The Codex app server reported six enabled skills and 78 tools. An ephemeral thread invoked those tools to import the silent picture, write piano and bass parts, and return a checked WAV, two stems and an MP4. The clip and preview both lasted 19.2 seconds. Project revision stayed unchanged throughout export. This was a scripted tool call test without a hosted model turn or an open editor. The locally registered copy also passed the two-track check. Run `npm run test:codex` for the isolated [single-track smoke test](../tests/codex-plugin.py).

- The [API tests](../tests/agent-api.mjs) cover the 4.8 s piano cue, 9.6 s bass cue, repeated creation, Unicode paths and failed imports. The [browser checks](../tests/web-layout.py) use a simulated clipboard to test the editable prompt and time insertion.
- The [scored demo](media/sunday-sketch-scored.mp4) contains 19.2 seconds each of H.264 video and AAC audio. The underlying normalized WAV measured −14.72 LUFS and −1.12 dBTP. The viewing copy has 1.5 dB of extra headroom for AAC encoding.

## 2026-12-16 · editing and release checks

Local runs on macOS 26.4.1 arm64 used Node 24.5.0, Cargo 1.94.1, FFmpeg 8.0 and Playwright 1.60.0 with Chromium. The checks cover the following paths.

- `scripts/test-host.sh` passed engine tests, native localization, 35 DAW checks, 176 OpenSound classes and 23 Surge XT checks.
- `scripts/test-web.sh` passed the CLI and API suites, 64 server checks, 13 plugin integration checks, 11 parameter/probe checks, 360 OpenSound Web checks and per-class rendering of all 176 installed classes. This is the tested installation, independent of the number of plugins in a clean checkout.
- Browser runs passed 61 editor checks, 10 agent checks and 13 OpenSound checks. The [layout test](../tests/web-layout.py) checks 10 window sizes for each UI language. The README capture run also exercised light and dark themes.
- A clean installation under a temporary `SOUNDFRAMES_HOME` with spaces and quotes opened Sunday Sketch under a Chinese path. Changing and undoing a fader, exporting the mix and four stems, and checking the WAV all succeeded.
- Microphone tests used simulated input. No physical microphone, external MIDI controller, hardware latency, Linux host or hosted Actions runner was tested in this run.
