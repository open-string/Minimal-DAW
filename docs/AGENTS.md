# Minimal-DAW for Codex and Claude Code

Minimal-DAW runs locally. Codex selects musical cues, writes MIDI and returns files to the video editing workflow. Open the editor only for live playback or manual changes.

## Install

Run `node bin/minimal-daw.mjs install --codex` from the repository with Codex CLI, Node, Rust, FFmpeg and ffprobe installed. Use `--no-build` to package an existing release engine for this machine.

- The installer prepares `~/.minimal-daw/marketplace` with the engine, server, browser, local demo and license notices. It runs `codex plugin marketplace add` and `codex plugin add minimal-daw@minimal-daw-local`. Codex receives the launcher, MCP server and skills together. The installed runtime doesn't need the source checkout.
- The optional shell shortcut is `~/.local/bin/minimal-daw`. The plugin works without that directory on your PATH. Existing user commands and skills are left alone.
- Start a new local conversation after installation. Request `daw_status` from Minimal-DAW. For updates, stop the service after finishing current work with `node bin/minimal-daw.mjs stop-server`, repeat installation and open a new conversation.
- Run `codex plugin remove minimal-daw@minimal-daw-local` to uninstall the plugin. Projects under `~/Music/Minimal-DAW/` are independent of the plugin cache.
- For Claude Code use `node bin/minimal-daw.mjs install --claude`. It retains the legacy `soundframes@soundframes-local` identity and falls back to MCP registration if necessary.

## Score a cut

1. Read `daw_status` and `daw_capabilities`. Reuse the intended project or call `daw_score_video {"path":"/absolute/path/cut.mp4"}`. For a sample use `daw_demo {"video":true}`.
2. Time the ending to `videoDurationSeconds`. Write notes with `daw_clip_new` on the returned `midiTrackId`, adding tracks as needed. Check the latest `daw_project_snapshot` before each conditional edit.
3. Call `daw_export_score` with the latest `expected_revision`. It checks an isolated snapshot of MIDI tracks by default. To include recorded music, pass the complete list of intended IDs as `music_tracks`. For Sunday Sketch these are `["a1","m1","m2","a2"]`. Add `stems:true` or `video_preview:true` when requested.
4. Check `passed` and deliver `output`, `projectPath` and requested `stems` or `videoPath`. If preview encoding fails, inspect `videoError`. The checked WAV is retained. A preview takes one intact video at zero. Its original soundtrack is included unless the video track is muted, and music sits 12 dB lower under reference audio. The standard `daw_export` and `daw_check` pair applies to the full mix.

[Plugin examples](../plugin/README.md) · [Parameter control](VST-AGENT-CONTROL.md)

## CLI and MCP contract (0.8)

The shared registry exposes **78 tools**. See [the complete generated catalog](AGENT-TOOLS.md). Every tool is available in both interfaces with identical JSON arguments and validation:

```sh
minimal-daw tools --json
minimal-daw tools daw_track_move --json
minimal-daw call daw_track_move '{"id":"m1","before":"a1"}' --json
minimal-daw track move m1 --before a1 --json
minimal-daw vst presets <plugin-id> --json
minimal-daw vst preset apply <plugin-id> <preset-file> --json
minimal-daw call daw_batch --args-file edits.json --json
minimal-daw call daw_settings_set '{"settings":{"countIn":0,"theme":"dark"}}' --json
minimal-daw call daw_ui_set '{"deck":"video","videoRatio":"9:16","videoFit":"contain"}' --json
minimal-daw mcp
```

`--args-file -` reads JSON from stdin. Use `call` for nested data or names that overlap legacy engine verbs. Global `--json` may precede or follow the command. Exit codes are 0 for success, 1 for a failed file check or browser command that did not execute, and 2 for invalid input or an operational error. Machine mode emits one JSON value, including on errors. MIDI velocity is 1–127; native `daw_live_note` velocity is 0–1.

Legacy commands (`serve/open/new/demo`, `lane/audio/video/midi/region/note/project/state/check/analyze`, import/export, transport, install/doctor) remain supported. Use the shared tool equivalents for schema discovery and conditional edits. `daw_capabilities` reports practical runtime limits.

### Safe editing and targeting

Read `daw_project_snapshot` for `{path,project,revision}`. `daw_project_replace` requires that revision as `expected_revision`; other project editing tools accept it optionally. `daw_notes_get` also returns a revision to use when editing note indexes. A 409 / `REVISION_CONFLICT` means the project changed: read again and reconsider the operation. Do not blindly replay stale full-project or note-list writes.

Project mutations are serialized within the server. `daw_batch` applies 1–128 engine commands as one undo step, and rolls the project back on any failure. `dry_run:true` returns a preview without saving. Allowed commands are lane, region, note, project and midi new. Imports are separate: a multi-file HTTP import commits all project references together, although copied media/cache files can remain after an import failure.

`--project <path>` binds requests to that project. When a server runs, a different open project yields `PROJECT_MISMATCH`; a matching project is edited through the server and retains undo. Without a server, legacy engine verbs can operate on the file directly; high-level tools start a server. Independent Rust/native processes do not share the server's edit queue.

### Browser and native operations

`daw_browser_status` reports the controller browser. `daw_settings_get/set` handle browser preferences and device capabilities. `daw_ui_set` controls selection, deck, zoom/snap and preview layout. Input/output IDs come from the browser snapshot; ungranted microphone/MIDI permissions can prevent execution.

Transport and browser tools return `accepted`, `executed`, `commandId` and a reason on failure. When the project carries VST3 plugins the server's native player executes transport itself and answers `executed:true, native:true` (no browser needed); otherwise only `executed:true` confirms that the controller browser completed the command. `NO_BROWSER`, `ACK_TIMEOUT` and `BROWSER_ERROR` are distinct. A timeout is an unknown outcome; inspect current state before retrying. Stop/pause acknowledgements wait for recording save. Native live notes return `live`; `live:false` means the native helper did not play the note.

`daw_vst_presets`, `daw_vst_preset_apply/save/delete`, `daw_vst_editor`, `daw_vst_editor_close` and `daw_vst_relocate` complete plugin management. Close the native editor before saving/applying a preset so the latest window state has been persisted. `daw_live_status/note/panic/stop` control native audition. Only DAW-owned user presets may be deleted. `daw_browser_note` also feeds an active MIDI recording.

`daw_wait_ready` observes preparation and native-player loading or VST freezing (at most 60 seconds per call); `daw_status` reports `nativePlayback`. `daw_export` produces audio including audible video sound. Use `daw_export_score` for music alone and optional MP4 previews. Master VST processing is audible in native playback and export-only in browser playback.

### MCP wire behavior

Resources: `soundframes://project`, `soundframes://status`, `soundframes://capabilities`, `soundframes://tools`. Tool results contain both JSON text and `structuredContent`; validation/execution errors set `isError:true` with an error code and message. Protocol errors use JSON-RPC error responses. Piped stdin is drained before exit, so a final edit is not dropped at EOF.

The Rust engine's own `soundframes mcp` remains an engine-only legacy interface. The supported 78-tool integration is `node bin/minimal-daw.mjs mcp`, also launched by `plugin/bin/mcp.mjs`.

## Typical agent session

```
daw_demo → daw_serve {open_browser:true} → daw_status
daw_track_add {type:"midi", name:"Pad"} → daw_track_instrument {id:"m3", instrument:"warm-pad"}
daw_clip_new {lane:"m3", at:"1:1", dur:"16b", name:"Pad"} → daw_notes_set {clip:"r5", unit:"beats", notes:[…]}
daw_loop {enabled:true, start:0, end:16} → daw_play
daw_export {normalize:true, target_lufs:-14} → report LUFS / true peak
```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../web/third-party/vst-compatible-negative.png">
  <img src="../web/third-party/vst-compatible.png" width="84" alt="VST® Compatible">
</picture>

VST is a registered trademark of Steinberg Media Technologies GmbH. [Third-party notices](../THIRD_PARTY_NOTICES.md)
