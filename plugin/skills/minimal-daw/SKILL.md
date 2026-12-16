---
name: minimal-daw
description: Use Minimal-DAW whenever Codex needs to score a video, add background music, or compose a soundtrack as part of a larger video edit or production. 为视频配乐、加背景音乐、剪视频时需要 BGM、按画面写音乐、对白留白、导出纯音乐或分轨时自动使用。Also use for MIDI composition, mixing, playback, recording and audio export. Codex handles the local project and checked WAV delivery without a browser by default.
version: 0.8.0
---

# Minimal-DAW

Use this skill when music is part of the requested video workflow, even if the user never names a plugin. A video task without a music requirement needs no added soundtrack. Honor any request for silence, a plan only, a specific musical style, a review before export or a particular delivery format.

Codex handles the project, writes the music and delivers the files. Work headlessly by default. Complete ordinary scoring and export without asking the user to open the browser, copy a prompt or confirm each edit. The user can ask for a live preview or hands-on editing at any time.

## Score the cut

1. Read `daw_status` and `daw_capabilities`. Identify the actual authorized local video from the supplied file, the intended project or the cut already produced in this task. Use the latest intended edit. Resolve its absolute path yourself. If several unrelated videos are equally plausible or the input is inaccessible, resolve that specific ambiguity before importing. Never substitute demo footage.
2. Reuse the intended project if the cut is already on its timeline. For a new scoring project, pass the real absolute path to `daw_score_video` in the `path` field. It starts the service, copies the cut and creates an editable project sized to whole bars. Keep the returned project path, revision and `midiTrackId`. Use `videoDurationSeconds` for the musical ending. The bar-aligned `projectDurationSeconds` may be longer. Use `daw_import` instead when adding a new clip to an existing project. If an explicit server start is needed, use `daw_serve {"open_browser":false}`.
3. Read `daw_project_snapshot` for clip timing and track IDs. Derive cue points from available footage, dialogue, captions, the edit timeline and the brief. Distinguish observed timing from musical choices. For an unlooped video, convert a visible source time T to `clip.at + T - clip.offset`. Set the tempo before placing music and recheck cue timing after any tempo change.
4. Write the score. Reuse the empty MIDI track, add parts with `daw_track_add`, assign instruments with `daw_track_instrument` and create named clips with `daw_clip_new` and complete note arrays. Use built-in `soft-keys`, `warm-pad` or `round-bass` when no plugins are installed. Keep parts editable. Vary density around speech, align accents with selected cuts and let the final note release before picture ends.
5. Check the arrangement against the brief. Read the latest snapshot, verify note placement and gain, and wait for `daw_wait_ready` to report `ready`. Continue directly to the requested delivery unless the user explicitly wants a draft, a pause for review or no export.

For example, on a 20-second cut, leave the opening quiet, introduce soft keys at 3 seconds, rest through a line of speech at 6–10 seconds and bring in bass on the cut at 12 seconds. Keep the bass fixed if the user later moves only the piano entrance. Numeric clip `at` and `dur` use seconds. `unit:"beats"` applies to the notes within the clip.

## Deliver the music

- Use `daw_export_score` for the music-only WAV. Pass the current `expected_revision`. The default includes MIDI tracks. Check mute and solo within the selection. To include music on audio tracks or select a subset, pass the complete list of intended MIDI and audio track IDs as `music_tracks`. Exclude dialogue, guide audio, effects and video tracks. Request `stems:true` for individual parts (default false). To deliver to a specific folder, pass its absolute path as `directory`. The tool creates a fresh child folder there. The score render leaves the working mix intact, so no temporary mute or solo edits are needed.
- When the task calls for a scored MP4 preview, pass `video_preview:true` if the project has one untrimmed original video starting at zero. The MP4 combines original sound and music unless the video track is muted. Check that state against the requested audio treatment. The separate WAV remains music only. For other edits, continue the authorized video workflow with the WAV and the actual edit timeline. Avoid doubling the original audio.
- Verify `passed:true` from `daw_export_score`. Return the paths from `output`, requested `stems`, and `videoPath` when produced, plus the editable project path. Use those paths in downstream editing steps. If verification fails, inspect the result and fix the render before claiming success. Do not compare the isolated score to the full audible mix with `daw_check`.
- For the full working mix, use `daw_export` and verify it with `daw_check`. Audible video sound participates in that mix. Check `lufs`, `truePeakDbtp`, `clipped` and duration. Provide the requested filenames and destinations without overwriting source material.

## Live review on request

For explicit playback, live picture review or manual editing, reuse an available controller or open the studio with `daw_serve {"open_browser":true}`. Use `daw_ui_set {"deck":"video"}` for picture. Once ready, audition from just before the requested cue using `daw_play`. Check `executed` and `daw_status.transport`. A request for a preview file alone does not require opening a window.

## Other music tasks

- For a standalone song use the selected project, `daw_open` or `daw_new`. Use `daw_demo` for a requested demo. A new song needs no video.
- Arrange with `daw_clip_new`, `daw_notes_set` and `daw_clip_set`. Prefer one complete note list per phrase. Mix with `daw_track_set`, `daw_master`, `daw_tempo`, `daw_length` and `daw_loop`.
- Record only when asked. `daw_record` captures microphone audio on an audio track or MIDI input on an instrument track through the browser. `daw_stop` commits the take.
- Check MCP `isError` and error codes. After a conflict or timeout, inspect the current session before retrying. Imports or interrupted exports may leave files on disk.

## Units and positions

- Clip and note times inside the project are **seconds**. Clip and transport positions also accept `"bar:beat"` strings (1-based, 4/4) such as `"3:1"`, or beats like `"8b"`. Convert video timestamps such as 00:12 to the number `12` first.
- Notes: `key` is MIDI 0–127 (60 = C4), `velocity` 1–127 (default 96). Note `at` is relative to the clip's source; with `unit: "beats"` the tool converts using the project tempo.
- Loop range (`daw_loop`) is in **beats from 0**. Track/master gain is dB (track −60…12, master −60…6). Pan is −1 (left) … 1 (right), linear balance.
- Tempo 30–300 BPM; 1–512 bars; at most one hour. Changing the tempo keeps clips on their bars, rescales MIDI, leaves audio at its original speed.

## Concepts an agent must respect

- A MIDI clip with `loop: true` repeats its source phrase to fill its length; looped clips cannot be split (turn loop off first).
- Instrument tracks have exactly one instrument: a built-in id or a VST3 instrument in chain slot 0. `daw_track_instrument` handles both; VST3 ids come from `daw_vst_library` (`"<path>:<cid>"`).
- OpenSound engine plugins (vendor `OpenSound`, names `OpenSound KIT-909`, `OpenSound Pad`, `OpenSound Cistern`, …) appear in `daw_vst_library` once installed; drum kits follow GM-style keys (36 kick, 38 snare, 42/46 hats), pitched engines follow the note.
- Effects (`daw_effect_add`) are VST3 only; max 16 per chain. Native playback includes the master chain. With frozen browser playback, master-bus effects apply at export. Live playing (musical keyboard, MIDI, piano-roll previews) of a VST3 instrument track goes through the native helper on the system output. Export always processes VST3 fully.
- Importing audio copies the file into `<project>/assets/`; `.mid` files become editable notes.
- Silent exports report `lufs: null`; that is honest, not an error.
- IDs: tracks `a1`, `m1`…; clips `r1`…; get them from `daw_status` / `daw_project`.

## Musical recipes

- Four-bar chord progression on `m1` at 120 BPM: `daw_clip_new {lane:"m1", at:"1:1", dur:"16b"}` then `daw_notes_set` with chords every 4 beats, e.g. C (60,64,67) → A minor (57,60,64) → F (53,57,60) → G (55,59,62), `dur: 3.6`, velocity 70–80.
- Bass line: new clip on a `round-bass` track, root notes two octaves down (`key - 24`), `dur: 0.85`, on beats 0, 1.5, 2.5 of each bar.
- Drum loop from a file: `daw_import {path, lane:"a1", at:"1:1"}` then `daw_clip_set {id, loop:true, dur:"32b"}` to fill 8 bars.
- Level check: `daw_export` → aim for roughly −14 LUFS and true peak below −1 dBTP for streaming; below 0 dBTP always.

## CLI and MCP

Use the installed MCP tools directly. When running from the repository root, these equivalent commands can inspect the service and export an existing MIDI score without opening a browser.

```sh
node bin/minimal-daw.mjs tools --json
node bin/minimal-daw.mjs call daw_capabilities '{}' --json
node bin/minimal-daw.mjs call daw_status '{}' --json
node bin/minimal-daw.mjs call daw_export_score '{"stems":true}' --json
```

## Agent contract (0.8)

- Check the live schema with MCP `tools/list` or the CLI. The studio saves edits to `soundframes.json` and keeps an undo history. Projects default to `~/Music/Minimal-DAW/` and local settings to `~/.minimal-daw/`.
- For SFX, search existing VSTs/presets first (`daw_vst_library` with `query`), inspect `daw_vst_describe`, then audition `daw_vst_probe`. Use real units and semantic roles to tune duration, pitch, transient and brightness. Do not bypass an available suitable engine with separately synthesized WAVs merely because its controls have not been inspected. Do not edit base64 plugin state.
- `daw_vst_parameters_set` requires a fresh `expected_revision` and numeric parameter IDs; each edit chooses exactly one of `plain`, `normalized` or `text`. It verifies native state reload and commits one undo step; `dry_run` changes no project state. Close an open editor before setting parameters. Descriptions and probes use saved state, not unsaved editor knobs.
- Probe notes use seconds and velocity 1–127. A WAV probe comes from the actual VST and excludes the rest of the chain; inspect tail truncation and listen before applying settings to MIDI cues. Do not equate note duration with audible duration for one-shots. Unknown semantic profiles remain unknown. Parameter automation is not implemented by these static-state tools.
- Before indexed-note edits or whole-project replacement, read `daw_notes_get` / `daw_project_snapshot` and pass `expected_revision`. A `REVISION_CONFLICT` means read again and reconsider the edit; never blindly overwrite.
- Use `daw_batch` for up to 128 engine edit commands as one atomic undo step. `dry_run:true` returns the preview without committing. Supported verbs: lane, region, note, project, midi new. `daw_clip_new` accepts a complete notes array so creating a phrase is one edit.
- `daw_track_move` reorders tracks. `daw_vst_presets`, `daw_vst_preset_apply/save/delete`, `daw_vst_editor`, `daw_vst_editor_close`, `daw_vst_relocate` cover presets and windows. Close the editor before saving a preset so its latest state is persisted.
- `daw_live_note/status/panic/stop` control native live chains (velocity 0–1). `daw_browser_note` sends MIDI velocity 1–127 to the controller browser and can feed an active note recording.
- `daw_settings_get/set`, `daw_ui_set` and `daw_browser_status` cover audio devices, recording preferences, selection/editor panels, zoom/snap and video preview ratio/fit. Device permissions still belong to the browser. Tests use fake microphones.
- Browser commands return `accepted` and `executed`; only claim an action completed when `executed:true`. `NO_BROWSER`, `ACK_TIMEOUT`, `BROWSER_ERROR` are actionable failures. A timeout is an unknown outcome: inspect state before retrying, especially record or toggle. Stop/pause acknowledgement waits for take saving.
- `daw_wait_ready` waits for preparation and frozen stems, bounded to 60 seconds per call. `daw_plan` inspects progress. Audible video tracks contribute sound to the full mix produced by `daw_export`. With browser playback, the master VST chain applies at export.
- CLI exit codes: 0 success/read result, 1 failed check or unexecuted browser action, 2 invalid input or operational error. `--json` returns one JSON value.
- Project JSON edits and history are serialized inside the server. For parallel agents, share that server. Independent direct Rust processes have no shared edit queue; use the bridge to edit a project that is open in the web UI.
