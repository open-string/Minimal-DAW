# Agent tool catalog

Generated from server/agent-tools.mjs. 78 tools share CLI and MCP validation and execution. Regenerate with `node scripts/generate-agent-docs.mjs`.

Every tool is callable as `minimal-daw call daw_name '{"field":"value"}' --json`, or with `--args-file file.json` (`-` reads stdin). `soundframes-web tools daw_name --json` returns the full JSON Schema. The same name and JSON arguments work through MCP.

Short forms use hyphens or namespaces: `track move m1 --before a1`, `vst preset apply <id> <file>`, `settings get`, `live note --lane m1 --key 60 --on true`. Legacy engine verbs remain available; use `call` when a short form overlaps one of them.

| MCP tool | Required arguments | Optional arguments | Behavior |
| --- | --- | --- | --- |
| `daw_status` | — | — | Check whether Minimal-DAW is running. Read the open project, tracks, clip timing, transport position and browser connection. |
| `daw_serve` | — | open_browser | Start Minimal-DAW if needed and optionally open it in the browser to preview the score with the video. |
| `daw_open` | path | open_browser | Open an existing project (a folder containing soundframes.json). Starts the web server when needed. |
| `daw_new` | — | dir, name, bpm, bars | Create a new empty project (one audio track + one instrument track) and open it. |
| `daw_demo` | — | fresh, video | Open Sunday Sketch with drums, keys, bass and texture. Use video=true for a fresh video scoring demo. |
| `daw_score_video` | path | — | Create and open a new scoring project from a local video. Copies the file, fits the timeline to whole bars and returns timing in seconds, revision and track IDs. Use midiTrackId with daw_clip_new. Use daw_import to add video to the current project instead. |
| `daw_project` | — | — | Return the full project JSON (tracks, clips, notes, master, loop). Times are seconds; loop range is in beats. |
| `daw_track_add` | type | name, expected_revision | Add a track. "audio" tracks hold audio files; "midi" tracks hold instrument clips with notes; "video" tracks hold video clips whose picture is previewed in the web app and whose sound mixes like audio. |
| `daw_track_set` | id | name, gain, pan, muted, solo, expected_revision | Set track name, gain (dB), pan (-1…1), mute or solo. Applies live during playback. |
| `daw_track_remove` | id | force, expected_revision | Remove a track. Set force=true to delete its clips too. |
| `daw_track_instrument` | id, instrument | expected_revision | Choose the instrument of a MIDI track: a built-in sound (soft-keys, warm-pad, round-bass) or a scanned VST3 instrument id from daw_vst_library. |
| `daw_import` | path | kind, lane, at, name, expected_revision | Import an audio file (wav/mp3/aiff/flac/m4a…), a .mid file or a video (mp4/mov/webm…) as a clip. Media is copied into the project folder; a video clip lands on a video track with its sound demuxed so it plays and exports in sync. |
| `daw_clip_new` | — | lane, at, dur, instrument, name, notes, unit, expected_revision | Create an editable MIDI clip on an instrument track. Set at in seconds for a video cue. Pass up to 10,000 notes relative to the clip start in seconds or beats, or add them later. |
| `daw_clip_set` | id | name, lane, at, dur, offset, gain, loop, fade_in, fade_out, instrument, expected_revision | Edit clip properties. |
| `daw_clip_duplicate` | id | at, expected_revision | Duplicate a clip right after itself (or at a given position). |
| `daw_clip_split` | id, at | expected_revision | Split a clip at a position (clip loop must be off). |
| `daw_clip_remove` | ids | expected_revision | Delete one or more clips. |
| `daw_notes_get` | clip | — | List the notes of a MIDI clip with their indexes (times in seconds and beats). |
| `daw_notes_set` | clip, notes | unit, expected_revision | Replace all notes of a MIDI clip. Note times are relative to the clip source; use unit "beats" to write musical positions. |
| `daw_note_add` | clip, at, dur, key | velocity, unit, channel, expected_revision | Add one note to a MIDI clip. |
| `daw_note_update` | clip, index | at, dur, key, velocity, unit, channel, expected_revision | Change one note by index. |
| `daw_note_remove` | clip, indexes | expected_revision | Remove notes by index. |
| `daw_tempo` | bpm | expected_revision | Set the tempo. Clips keep their bar positions; MIDI timing scales; audio keeps its speed. |
| `daw_length` | bars | expected_revision | Set the project length in bars (cannot cut off existing clips). |
| `daw_loop` | — | enabled, start, end, expected_revision | Enable/disable loop playback and set the loop range in beats from 0 (4 beats per bar). |
| `daw_master` | — | gain, normalize, target_lufs, ceiling, expected_revision | Master output: gain (dB), and export normalization settings. |
| `daw_play` | — | at, expected_revision | Start playback through the native player or controller browser. Check executed for confirmation. |
| `daw_record` | — | at, track, expected_revision | Start recording in the connected browser on the selected track (audio track: microphone; instrument track: musical typing / MIDI device notes). Stop with daw_stop; the take becomes a clip. |
| `daw_pause` | — | expected_revision | Pause playback. |
| `daw_stop` | — | expected_revision | Stop playback and return to the start. |
| `daw_seek` | position | expected_revision | Move the playhead. |
| `daw_metronome` | enabled | expected_revision | Toggle the monitoring click (never exported). |
| `daw_select` | id | expected_revision | Select a track or clip in the web UI and show its editor. |
| `daw_undo` | — | expected_revision | Undo the last edit. |
| `daw_redo` | — | expected_revision | Redo. |
| `daw_export` | — | output, stems, normalize, target_lufs, ceiling, expected_revision | Export a 48 kHz / 24-bit stereo WAV and optional stems. Reports measured loudness and true peak. The mix includes audible video sound. For a music-only mix from a video project use daw_export_score. No picture is rendered. |
| `daw_export_score` | — | music_tracks, directory, stems, video_preview, expected_revision | Export and verify a music-only WAV from a video project without changing the mix or history. Defaults to MIDI tracks. Specify music_tracks to include selected audio. Video tracks are always excluded. Check passed on this result, since daw_check compares against the full project. |
| `daw_check` | output | — | Verify an exported WAV still matches the current project and passes clipping/loudness/duration checks. |
| `daw_analyze` | path | — | Measure LUFS, true peak, loudness range and format of any audio file. |
| `daw_vst_library` | — | query | List scanned VST3 plugins; optionally search names, categories and verified SFX tags before designing a sound. |
| `daw_vst_scan` | — | paths, expected_revision | Scan installed VST3 plugins (system and user folders, or given .vst3 paths). Each bundle is scanned in an isolated process. |
| `daw_effect_add` | target, plugins | before, expected_revision | Insert VST3 effects into a track or the master chain (max 16 per chain). |
| `daw_effect_set` | id, action | value, before, expected_revision | Bypass, move or remove a plugin instance by its id. |
| `daw_command` | args | expected_revision | Advanced: run a raw engine verb (lane/audio/midi/region/note/project/state/check/analyze…) with CLI-style arguments. |
| `daw_vst_describe` | — | id, instrument, preset | Inspect an existing VST3: current/default values, real units/ranges, enumerated options, flags, conversion curve, presets and verified SFX behavior. Choose id or instrument. Reads saved state; an open editor may have newer unsaved edits. |
| `daw_vst_parameters_set` | id, parameters, expected_revision | dry_run | Set a batch of VST3 parameters by numeric id using exactly one of plain, normalized or text per edit. Validates in isolation and verifies saved-state roundtrip; one undo step. Close its editor first. dry_run leaves the project untouched. |
| `daw_vst_probe` | notes | id, instrument, preset, parameters, bpm, duration, expected_revision | Render an isolated existing VST3 MIDI instrument with optional preset/parameter edits. Returns audible WAV, reusable recipe and measured onset, effective duration, sample peak and high-frequency energy. No project changes, no normalization, no external synthesis. Tail truncation is reported; extend duration when necessary. Excludes track/master FX. |
| `daw_capabilities` | — | — | Discover tool coverage, units and runtime limitations. |
| `daw_doctor` | — | — | Check the engine, ffmpeg and native host capabilities. |
| `daw_close` | — | expected_revision | Close the current project and stop its native audition helpers. |
| `daw_recent` | — | — | List recently opened projects. |
| `daw_browse` | — | dir | List files and project folders in a local directory. |
| `daw_instruments` | — | — | List built-in instruments. |
| `daw_project_snapshot` | — | — | Read the complete project with its revision for conditional edits. |
| `daw_project_replace` | project, expected_revision | label | Validate and atomically replace project JSON as one undo step. Read a snapshot first. |
| `daw_rename` | name | expected_revision | Rename the open project. |
| `daw_track_move` | id | before, expected_revision | Reorder a track before another, or at the end when before is omitted. |
| `daw_batch` | commands | label, dry_run, expected_revision | Apply 1–128 engine editing commands atomically, as one undo step; dry_run previews without saving. Supports lane, region, note, project, midi new. Imports and exports are separate tools. |
| `daw_prepare` | — | expected_revision | Request preparation of playback audio. |
| `daw_plan` | — | — | Read prepared clip URLs and VST freeze status. |
| `daw_wait_ready` | — | timeout_ms | Wait up to timeout_ms for the current audio plan and VST stems. Reports failure or timeout explicitly. |
| `daw_vst_presets` | id | — | List factory and user presets for a plugin instance. |
| `daw_vst_preset_apply` | id, file | expected_revision | Apply a listed .vstpreset to a plugin instance. |
| `daw_vst_preset_save` | id, name | expected_revision | Save the persisted plugin state as a user .vstpreset; close its editor first to capture edits. |
| `daw_vst_preset_delete` | id, file | expected_revision | Delete a user preset file. Factory presets cannot be deleted. |
| `daw_vst_relocate` | id, path | expected_revision | Update a missing plugin bundle path. |
| `daw_vst_editor` | id | expected_revision | Open a native plugin window; returns only after host readiness. State is saved when it closes. |
| `daw_vst_editor_close` | id | expected_revision | Close a plugin window and wait for its state to be saved. |
| `daw_live_status` | — | — | List native live audition helpers. |
| `daw_live_note` | lane, key, on | velocity, channel, expected_revision | Send a MIDI note on/off through a track native chain. velocity is 0–1. live:false means no native sound was played. Use daw_browser_note for the built-in browser synth. |
| `daw_live_panic` | — | lane, expected_revision | Release all held notes in native helpers and plugin windows. |
| `daw_live_stop` | — | lane, expected_revision | Stop native live helpers and return any capture paths. |
| `daw_browser_status` | — | — | Read the connected controller browser, settings, device inventory, selection and last acknowledged command. No device permission is requested. |
| `daw_settings_get` | — | — | Request fresh settings and device capabilities from the controller browser. |
| `daw_settings_set` | settings | — | Apply browser audio/recording/MIDI/interface preferences and await acknowledgement. Browser permission errors are reported. |
| `daw_ui_set` | — | select, deck, library, zoom, snap, leftPane, videoRatio, videoFit, libraryWidth | Control selection, editor tab, library visibility, zoom, snap and video-preview layout; await browser acknowledgement. |
| `daw_browser_note` | lane, key, on | velocity | Send a note on/off to the selected browser instrument track, including note recording. Requires a connected browser with unlocked audio. |
| `daw_browser_panic` | — | — | Release notes in the controller browser and its native live helpers. |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../web/third-party/vst-compatible-negative.png">
  <img src="../web/third-party/vst-compatible.png" width="84" alt="VST® Compatible">
</picture>

VST is a registered trademark of Steinberg Media Technologies GmbH. [Third-party notices](../THIRD_PARTY_NOTICES.md)
