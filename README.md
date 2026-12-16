<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-237b57?labelColor=242429" alt="Apache License 2.0"></a>
  <a href="#quick-start"><img src="https://img.shields.io/badge/studio-macOS%20%C2%B7%20Linux-525264?labelColor=242429" alt="Web studio on macOS and Linux"></a>
  <a href="docs/AGENT-TOOLS.md"><img src="https://img.shields.io/badge/CLI%20%2B%20MCP-78%20tools-7351cb?labelColor=242429" alt="78 CLI and MCP tools"></a>
</p>

<h1 align="center">
  <img src="web/mark.svg" width="72" height="72" alt=""><br>
  Minimal-DAW
</h1>

<p align="center">
  <strong>An open-source music studio for video scoring.</strong><br>
  Describe the music in Codex. Get editable tracks, a checked WAV and a video preview.
</p>

<p align="center">
  <a href="#quick-start"><strong>Install the plugin</strong></a> ·
  <a href="docs/media/sunday-sketch-scored.mp4?raw=1">Watch the 19-second demo</a> ·
  <a href="#score-with-codex">Score a video</a> ·
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/studio-en-dark.png">
    <img src="docs/media/studio-en-light.png" width="100%" alt="Minimal-DAW playing Sunday Sketch. A rowboat crosses the lake in the preview beside the editable piano roll, with video, drums, keys, bass and texture on the timeline.">
  </picture>
</p>

<p align="center"><strong>English</strong> · <a href="README.zh-CN.md">简体中文</a></p>

> “Let the first few seconds breathe. Bring in the piano when the birds cross the sun at 4.8 seconds. Add bass at 9.6 seconds, then let the last chord fade with the light.”

**Minimal-DAW** lets Codex score the video you're already editing. Codex writes the notes and controls the local studio, from importing the cut to rendering the music. Ask for another ending in the same conversation. Open the browser editor only if you want to work on the timeline yourself.

## Quick start

Install the local plugin on macOS or Linux. You'll need the Codex CLI, Node.js 20.11+ (24 recommended), stable Rust with edition 2024 support, FFmpeg and ffprobe. Use an FFmpeg build with AAC and, for video transcoding, libx264. Clone the source and run the installer.

```sh
git clone https://github.com/open-string/Minimal-DAW.git
cd Minimal-DAW
node bin/minimal-daw.mjs install --codex
```

This builds the engine, packages a local copy and registers **Minimal-DAW** with Codex. Start a new local Codex chat. For a quick check, ask “Which Minimal-DAW tools are available?” The plugin includes both skills and the MCP server. This is a local installation. [Installation details and updates](docs/AGENTS.md#install)

## Score with Codex

> Score the video we just edited. Keep the first 3 seconds quiet. Add soft piano under the title and bass at 12 seconds. Leave space for the interview. Give me the music, individual stems and an MP4 with the original sound.

Codex can use the current cut or a local path you provide. Include music in the editing brief or mention **Minimal-DAW** explicitly. Give important timecodes when available. The plugin doesn't analyze scenes or speech by itself.

| What you get | What it contains |
| --- | --- |
| Editable project | Original picture and soundtrack, plus separate MIDI parts you can revise in chat |
| Music WAV | Verified 48 kHz, 24-bit stereo mix of the music alone, extending to the next bar if necessary |
| Stems on request | Separate audio files for the selected music tracks |
| MP4 preview on request | A viewing copy of one untrimmed video starting at zero, with music and the original sound unless its track is muted |

The plugin starts a local service on demand and exports into a fresh folder. It leaves the working mix and source video intact. For a multi-clip edit, use the exported WAV in the video timeline.

### Try the optional editor

```sh
node bin/minimal-daw.mjs demo --video
```

Press **Space** to play **Sunday Sketch**, a 19.2-second lake scene with four music tracks. Use `demo` without `--video` for the audio version. To run without installing the plugin, first build the engine with `cargo build --locked --release --manifest-path core/Cargo.toml`.

You can also drop a video onto the welcome screen (MP4, MOV, M4V or WebM, up to 512 MB). **Codex prompt** is an optional template with timing cues. For MIDI devices and selectable audio output use Chrome or Edge. Recording needs microphone permission.

[Watch the 48-second tool walkthrough](docs/media/codex-walkthrough.mp4?raw=1) · [Plugin setup and example prompts](plugin/README.md) · [Listen to the score alone](docs/media/sunday-sketch.mp3?raw=1) · [Get the silent picture](docs/media/sunday-sketch.mp4?raw=1)

## Edit the score by hand

1. **Hear the groove.** Click **M** on *Round Bass* to mute it, then click again. Shift-drag across the ruler to loop a few bars. **L** toggles the loop.
2. **Change the chords.** Double-click *Late morning chords*. Press **V** to select and move notes, or **P** to draw. Drag the handles in the velocity lane to change how hard each note plays.
3. **Record a part.** Press **A** for an audio track or **I** for an instrument. Press **R** to record a microphone or MIDI performance, then **Space** to finish. **⌘K** opens the musical keyboard. Use **Ctrl** in place of **⌘** on Linux.
4. **Mix and export.** Press **3** for the mixer. Adjust the faders and pan, then choose **Export** or press **⇧⌘E**. Press **?** for the full shortcut list.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/mixer-en-dark.png">
    <img src="docs/media/mixer-en-light.png" width="530" alt="Video, four music tracks and a stereo master with pan controls, level meters, mute, solo and export">
  </picture>
</p>

The stereo mix is **48 kHz / 24-bit WAV**. Optional float32 stems include track processing and mix levels, before master processing and normalization. The report measures the exported file. On [this demo](scripts/render-demo.mjs), targeting −14 LUFS produced a **19.2 s WAV at −14.72 LUFS and −1.12 dBTP** with FFmpeg 8.0. The audio preview is a 192 kb/s MP3 of that mix.

### Bring your own material

- Drop WAV, MP3 or M4A files onto the timeline. Trim, split, fade or Alt-drag a copy. Choose a grid from 1/32 notes to bars, or hold Alt while adjusting to bypass snapping.
- Import MIDI or use Soft Keys, Warm Pad and Round Bass. Count-in, click, input monitoring and recording quantization live in Settings.
- Drag another video onto the timeline or import it through the library. **Video preview** follows the playhead as you scrub.

Projects autosave as `soundframes.json` and `assets/`, normally inside `~/Music/Minimal-DAW/`. Copy the whole folder for backups. A project may also require installed plugins. The current editor supports 4/4, 30–300 BPM, 1–512 bars, up to one hour, 64 tracks and 512 clips. Automation, time stretching, comping and punch recording remain outside the current editor.

## CLI and MCP

With a fresh demo open, run these commands in a second terminal at the repository root. Watch the bass fader move from −1 to −4 dB, then back.

```sh
node bin/minimal-daw.mjs call daw_project_snapshot '{}' --json
node bin/minimal-daw.mjs call daw_track_set '{"id":"m2","gain":-4}' --json
node bin/minimal-daw.mjs undo
```

The CLI shortcut is `minimal-daw`. Existing `soundframes.json` projects and `bin/soundframes-web.mjs` remain compatible. For Claude Code use `node bin/minimal-daw.mjs install --claude --no-build`.

If the browser does not open, `node bin/minimal-daw.mjs status` prints the URL. Use `doctor` to check dependencies and `stop-server` to stop the service. The interface starts in English. **Settings → Interface → Language** also offers Simplified Chinese.

Use `tools --json` for schemas. Pass the snapshot revision as `expected_revision` for concurrent edits. On a conflict, read the project again. Preview a batch with `dry_run`, then commit up to 128 edits as one undo step. For transport commands, check `executed` before reporting success.

[Agent setup and examples](docs/AGENTS.md) · [All 78 tools](docs/AGENT-TOOLS.md) · [Web API](docs/WEB.md)

## Native plugins on macOS

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="web/third-party/vst-compatible-negative.png">
  <img src="web/third-party/vst-compatible.png" width="84" alt="VST® Compatible">
</picture>

On macOS 14+ with Xcode Command Line Tools and CMake 3.25+, run `./scripts/install-web.sh` to build the engine and optional **VST® 3** host under `~/.minimal-daw/`. The first build downloads a [pinned SDK](scripts/build-vst.sh). Restart the local server and choose **Scan VST3** in the library. Install trusted plugins separately, including the optional [Open Sound Engine collection](https://github.com/open-string/open-sound-engine).

Drag an instrument or effect onto a track, choose a preset in its chain card, or open its native editor. Close the editor to persist its state. Each chain holds up to 16 plugins. Native playback includes the master chain. With the browser's frozen-track fallback, master effects are applied at export. [Host details](host/macos/README.md) · [Plugin controls](docs/VST-AGENT-CONTROL.md)

VST is a registered trademark of Steinberg Media Technologies GmbH.

## Contribute

Build the release engine as above, then run `npm test`. See [Contributing](CONTRIBUTING.md) for Rust, browser and native suites, screenshots and bug reports. [Architecture](docs/ARCHITECTURE.md) · [Validation](docs/VALIDATION.md)

## Privacy and license

Minimal-DAW is independently developed. Codex is a trademark of OpenAI. OpenAI does not sponsor, endorse or operate this project.

Keep the local service private. Only connect agents and plugins you trust. They may process project data under their own policies. Check rights to recordings, samples and footage before sharing a project or render.

[Support](SUPPORT.md) · [Privacy](PRIVACY.md) · [Terms](TERMS.md)

[Apache-2.0](LICENSE) · [Third-party licenses and media rights](THIRD_PARTY_NOTICES.md) · [Security and reporting](SECURITY.md)
