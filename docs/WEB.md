# Minimal-DAW on the web

The web studio is the maintained DAW interface. The old standalone desktop app was archived. A small Node server wraps the Rust engine; the browser plays the engine-prepared PCM through Web Audio. As soon as a project carries a VST3 plugin, playback moves to the native helper (`soundframes-host --play`), which runs the whole timeline in real time — plugins, master-bus effects and delay compensation included — on the system default output while the page follows its playhead and meters.

```
browser (web/)  ──HTTP + SSE──▶  server/ (Node, zero deps)  ──spawn──▶  core/ (Rust engine: validate · prepare · render)
      │                                 │                                    └──▶ soundframes-host (VST3 scan · play · freeze · editor)
      └── Web Audio: clip WAVs, lane gain/pan/mute/solo, master, loop, click
```

## Run

```sh
cargo build --release --manifest-path core/Cargo.toml   # once
node bin/minimal-daw.mjs serve                        # http://127.0.0.1:4850, opens the browser
node bin/minimal-daw.mjs demo --video                 # new Sunday Sketch video project
```

`scripts/install-web.sh` builds the engine and (on macOS) the VST3 host, copies them into `~/.minimal-daw/bin`, and `node bin/minimal-daw.mjs install` adds the `minimal-daw` shortcut plus the Claude Code and Codex registrations. The server has no external npm packages.

Requirements: macOS/Linux with Node 20.11+, stable Rust for the engine, ffmpeg and ffprobe. VST3 features need macOS with Xcode command line tools and CMake (`scripts/install-web.sh` builds `soundframes-host`).

## Score a video

Select or drop one video on the welcome screen. The studio builds a new project with a video track, an audio track and an instrument track. It fits the timeline to whole bars at 100 BPM, reducing the tempo for longer clips that would exceed 512 bars. The video preview sits beside the editor when space allows. **Codex prompt** builds a prompt with the picture range and tempo. Add a cue using **Insert playhead time**. The prompt stays in the browser until you copy it and share it with your agent.

## Layout

The studio follows a familiar timeline layout with a transport bar on top, a full-height left column with the library (instruments / effects / media tabs; its foot holds the import button and the VST3 scan button), track headers beside the arrangement, an editor deck below (track & effects chain / piano roll / mixer, plus the docked video preview window) and a status line. The visual style is new: a warm neutral canvas, one accent, blue for audio tracks, violet for instrument tracks and amber for video tracks, plain-language labels, tooltips with shortcuts, and a welcome screen for starting a score, trying the bundled scene or opening an existing project.

The interface is Chinese or English. It defaults to English, even in a Chinese browser. Settings → Interface → Language can select English, Chinese, or opt into following the browser (the page reloads); existing explicit preferences are preserved, and `?lang=zh` / `?lang=en` in the URL overrides it for one visit (tests, agents). Source strings are Chinese; `web/js/i18n.js` holds the English table, `t()` translates a string (with `{name}` placeholders), and `serverText()` translates status, toast, progress and undo text that arrives from the server or the engine.

Key interactions:

- Timeline: click to select, drag to move (snaps; hold Alt to bypass), drag clip edges to trim, Alt-drag to copy, drag to another track of the same type, double-click a clip to edit, double-click empty space to create a clip (instrument) or import (audio / video). Shift-drag on the ruler sets the loop range; the amber band can be moved or resized. ⌘ + wheel zooms, trackpad scrolls horizontally, drop files from Finder onto a track.
- Piano roll: double-click to write, drag to move, drag the right edge to change length, Shift-click / rubber band to multi-select, velocity strip below, notes audition while you drag, `P` pencil mode, arrow keys nudge, ⌘A/⌘C/⌘V/⌘D.
- Video preview (`web/js/video.js`): the clip under the playhead on the topmost video track plays muted in a window docked in the bottom-right corner of the editor deck — the 视频预览 button in the deck head shows or hides it, the first video clip of a session opens it once, and `daw_ui_set` opens it with `deck: "video"` (or `leftPane: "preview"`) — driven by the `playhead` bus event (Web Audio clock; the clip's sound is an ordinary audio clip in the mix). Between clips the next clip's first frame waits, after the last clip the last frame holds; drift above 120 ms while playing or 30 ms while stopped re-seeks the element. The frame keeps a chosen aspect ratio inside the window — 自动 follows the video, or 16:9 / 9:16 / 4:3 / 1:1 / 21:9 / 2.39:1 by hand — with 适应 (letterbox) or 填满 (crop to the ratio); the deck height (drag the divider above it) is the size control. Double-click the picture to jump to the clip start.
- Tracks: drag a track header's icon up or down to reorder (a drop line shows the target; undoable), or use 上移 / 下移 in the track menu.
- Mixer: pan knobs, faders, meters, M/S, master fader with stereo meter and export.
- Track deck: instrument selector (built-in or VST3), gain/pan/mute/solo, clip properties in plain words, and a left-to-right effects chain (drag to reorder, drop effects from the library, bypass, open the plugin window). Every chain card has a preset menu: factory `.vstpreset` files shipped inside the bundle (`Contents/Resources/Presets`), presets from the standard folders (`~/Library/Audio/Presets/<Vendor>/<Plugin>`), and the user's own snapshots (`保存` writes a `.vstpreset` under `~/.minimal-daw/presets`, readable by other hosts). Applying a preset restores the plugin state, so it works with any VST3 plugin; a plugin without preset files still gets user snapshots. Once the plugin window changes the state the card shows `已修改`.

Press `?` in the app for the shortcut list.

## Playback engine

`web/js/audio.js` builds one Web Audio graph: per-track input → gain → linear stereo balance (same law as the engine) → analyser → master gain → destination. Clips are the engine's prepared float32 WAVs (`prepare`), parsed exactly and scheduled with `AudioBufferSourceNode.start(when, offset, duration)`. Loop playback pre-schedules the next pass at the exact loop boundary; the metronome is synthesized in a look-ahead scheduler and never rendered. Gain, pan, mute, solo, master and loop changes apply live; structural edits re-prepare in the background and reschedule from the current position.

Projects with active VST3 plugins (on a track or on the master) play **natively**: the server keeps one `soundframes-host --play` process that runs the export kernel in real time on the default output device. Every edit reaches it live — gain, pan, mute, solo, master gain, loop and tempo as a small mix update; a bypass toggle in place, without reloading the plugin; note, clip and plugin-state changes as a reload that keeps unchanged plugin instances and keeps playing. Master-bus effects are audible in this mode. The page shows the helper's position and meters and sends play, pause, stop, seek, loop and metronome commands to `POST /api/transport`; CLI and agent transport commands execute natively too, even with no browser connected. Lanes render on a thread pool (`SOUNDFRAMES_RENDER_THREADS=1` forces one thread), and the status bar shows the helper's audio-thread load.

`POST /api/player {enabled:false}` (Settings → Audio) switches back to **frozen** playback: the server renders post-plugin, pre-fader stems through `soundframes-host` (same kernel as export) and the browser plays those stems while gain/pan/mute/solo stay live; master-bus effects are then export-only. Projects without plugins always play in the browser. Both cases are labelled in the effects chain panel.

Live playing is different: when the selected instrument track carries a VST3 instrument, the musical keyboard (`⌘K`), Web MIDI input and the piano roll's key strip / note previews post each note to `POST /api/live/note`, and the server keeps one `soundframes-host --live` process per track that runs the plugin (with its saved state and the project tempo) on the system default output. The helper restarts automatically when the instrument, its saved state or the tempo changes, stops after ten idle minutes or when the project closes, and the browser falls back to its built-in voice for 30 s if the helper fails. While the native player runs, live notes for a track with a VST3 instrument go into the player's own chain instead (`{live:true, native:true}`), so they sound together with the timeline. Recording still captures the notes.

The OpenSound engines (22 classes in 17 bundles from `plugins/` in the opensound-engine repository) are ordinary VST3 plugins in `~/Library/Audio/Plug-Ins/VST3`: scan them like any other, pick an OpenSound instrument in the track's instrument selector, drop the OpenSound reverbs or Patina into a chain. `tests/opensound-web.mjs` exercises exactly this path through the HTTP API (scan → instrument slot → frozen stem → effect chain → export + check) and skips when no OpenSound bundle is installed.

## Recording, live input and settings

- **Audio takes** (`web/js/record.js`): the microphone stream feeds an `AudioWorklet` that posts float32 blocks with their context time. The transport starts playback at a scheduled context time (after the optional count-in), so the take is aligned by `ctxStart − firstCapturedFrameTime + latencyCompensation` and trimmed accordingly (or shifted later when the capture began after playback). The result is encoded as a float32 WAV in the browser and uploaded through `/api/upload`, which runs the engine's `audio add`; the clip is named 录音 N.
- **Note takes**: musical typing (`⌘K`, `web/js/keyboard.js`) and Web MIDI inputs (`web/js/midi.js`) route through `web/js/live.js` to a polyphonic monitoring synth that reproduces the engine's built-in voices and plays into the selected track's channel (so fader, pan and mute apply). While recording on an instrument track, note on/off positions are captured from the transport clock; on stop the server creates the clip and its notes in one undo step (`POST /api/region/midi` with `notes`). Optional quantization comes from Settings.
- **Settings** (`⌘,`, `web/js/settings.js`) live in the browser's localStorage: output device (`AudioContext.setSinkId`), microphone with a live meter, channels, monitoring, count-in, click while recording, latency override, note quantization, MIDI device enable list, theme, default snap, auto-scroll, hints, musical-typing octave.
- Remote control: `POST /api/transport {action:"record", position}`, `minimal-daw record`, MCP `daw_record`. The browser reports `recording` in its transport state.

Opening Settings does not start the microphone. Use **Test microphone** to inspect levels. Leaving the pane or closing Settings releases the test stream. Audio recording and MIDI recording use separate track types.

## Server API

All mutations are validated by the engine (`put`) and saved atomically to `soundframes.json`; each one is an undo step. Mutating requests need the `X-SoundFrames: 1` header (the app and CLI set it) and are refused from other origins.

| Route | Purpose |
| --- | --- |
| `GET /api/status`, `GET /api/events` (SSE) | Snapshot and live events: `state`, `plan`, `freeze`, `player`, `progress`, `status`, `toast`, `transport`, `ui`, `library` |
| `POST /api/export/score` | Export a verified music WAV and optional stems or MP4 preview without changing the project. [Parameters](AGENTS.md#score-a-cut). |
| `POST /api/score?name=cut.mp4` | Raw video body, up to 512 MiB. Requires an empty session. The server stages and validates the project before opening it. |
| `POST /api/score/file` | Pass an absolute local video path in `path`. Open a new score after the file is imported successfully. Returns timing, revision and track IDs for the agent. |
| `POST /api/demo` with `{"video":true}` | Open a fresh scored copy of Sunday Sketch. Omit `video` for the audio-only demo. |
| `POST /api/open` `/api/new` `/api/demo` `/api/close` | Project lifecycle |
| `GET/PUT /api/project`, `POST /api/command {args}` | Whole-project replace (validated) / engine verbs (`lane`, `region`, `note`, `project`, …) |
| `POST /api/lane`, `PATCH/DELETE /api/lane/:id`, `POST /api/lane/:id/move`, `POST /api/lane/:id/instrument` | Tracks |
| `POST /api/region/midi`, `PATCH /api/region/:id`, `PUT /api/region/:id/notes`, `POST /api/region/:id/duplicate|split`, `DELETE /api/region/:ids` | Clips and notes |
| `POST /api/tempo` `/api/bars` `/api/loop` `/api/master` `/api/name` | Session settings |
| `POST /api/import {paths}`, `POST /api/upload?name=&kind=&lane=&at=` (raw body), `POST /api/choose` (native file dialog on macOS), `GET /api/browse` | Import |
| `POST /api/undo` `/api/redo` | History |
| `GET /api/plan`, `GET /api/clip/:key.wav`, `GET /api/freeze/:sig/:lane.wav` | Prepared audio for the browser (content-addressed, immutable) |
| `GET/POST /api/player` | Native real-time playback: state, and `{enabled}` to switch between native and frozen playback |
| `GET /api/asset/:path` | Files under the open project's `assets/` (video, poster) with HTTP range support for the `<video>` preview |
| `POST /api/transport {action, position}`, `POST /api/transport/state`, `POST /api/ui {select}` | Remote control of the connected browser and its reported state |
| `POST /api/export {output, stems, normalize, targetLufs, ceiling}`, `POST /api/check {output}` | Render and verify |
| `GET /api/vst/library`, `POST /api/vst/scan`, `POST /api/vst/chain/:target`, `PATCH /api/vst/plugin/:id` (bypass / move / remove / relocate / `preset` / `savePreset` / `deletePreset`), `GET /api/vst/presets/:id`, `POST /api/vst/editor/:id` | VST3 |
| `GET /api/live`, `POST /api/live/note`, `POST /api/live/panic`, `POST /api/live/stop` | live audition of a track's VST3 instrument through the native helper |

The server also watches the project file: edits made by the CLI, an agent or a text editor are reloaded and broadcast (and remain undoable in the browser).

## Files

- `server/index.mjs` HTTP/SSE, `session.mjs` project state + undo + prepare + native player / freeze, `player.mjs` the `--play` helper bridge, `engine.mjs` engine discovery/spawning, `vst.mjs` scan/freeze/editor, `cli.mjs` command line, `client.mjs` shared client, `mcp.mjs` MCP bridge, `demo.mjs` bundled session.
- `web/index.html`, `web/app.css`, `web/js/*` (no build step, no dependencies).
- `plugin/` Claude Code + Codex plugin; `.claude-plugin/marketplace.json` and `.agents/plugins/marketplace.json` expose the repo as a local marketplace.
- Runtime state lives in `~/.minimal-daw/` (`web.json` running server, `recent.json`, `vst3-library.json`, `install.json`); projects default to `~/Music/Minimal-DAW/`.

## Export consistency

The server starts a render from a project snapshot. An unseen external edit returns `409 REVISION_CONFLICT` before rendering. Refresh the project before trying again. A mix, each stem and each manifest are published individually using temporary files and renames. A failed multi-file export can leave a partial set of finished files. Use a fresh destination for each delivery, keep the previous export until verification finishes, and retain the adjacent `.wav.soundframes.json` for `daw_check`.

## Limits

One project per server; one browser drives playback and recording (others follow the same state). No automation, no time-stretch, no take comping or punch recording. Browser preview requires a supported video codec. Use `daw_export_score` for an MP4 listening copy of one intact clip. The editor and native helper export audio.

Output-device selection and Web MIDI need Chrome or Edge. VST3 plugin windows and live audition run through the native helper on macOS only, and live audition uses the system default output rather than the browser's chosen device; parameter lists are not shown in the browser. Live audition runs a track's whole chain (its VST3 instrument or the engine's built-in voice, then its active effects) in the helper, so effects are heard while playing. Preset menus list `.vstpreset` files only — plugins that keep patches in their own formats (Surge XT's patch browser, for example) expose nothing to list, but snapshots saved from the DAW still work for them. Native playback uses the system default output (not the browser's chosen device) and its recording alignment relies on the latency setting, since the microphone is captured in the browser while the backing plays natively; a plugin that cannot keep up in real time is heard as dropouts (the status bar shows the load), where frozen playback would still render it.


## Agent reliability (0.8)

The CLI and MCP use the same 78-tool registry ([catalog](AGENT-TOOLS.md)). Browser commands go through `/api/browser/command` and are acknowledged by exactly one ready controller; `/api/browser` reports its state and capabilities. SSE hello includes a connection ID. The browser reports settings/devices through `/api/browser/state` and results through `/api/browser/ack`. `/api/transport` returns a command ID; `/api/browser/result/:id` exposes its acknowledgement. A connection alone does not prove playback happened.

Project mutations and callbacks use a serialized session queue. `If-Match: <revision>` rejects stale edits, and `X-SoundFrames-Project: <absolute manifest path>` prevents editing the wrong open project. For paths containing non-ASCII characters, send the value through `encodeURIComponent` and add `X-SoundFrames-Project-Encoding: uri`. Before publishing a validated draft the server compares the on-disk manifest with its last snapshot. Independent processes still need coordination. `/api/batch` stages pure engine editing commands and commits one validated state/undo entry. Preparation, freezing and export share a separate audio queue to avoid cache-lock contention. Project close clears prepared file handles and stops live helpers/editors.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../web/third-party/vst-compatible-negative.png">
  <img src="../web/third-party/vst-compatible.png" width="84" alt="VST® Compatible">
</picture>

VST is a registered trademark of Steinberg Media Technologies GmbH. [Third-party notices](../THIRD_PARTY_NOTICES.md)
