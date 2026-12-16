---
name: export
description: Export a verified music-only WAV, stems, a scored MP4 preview or the full mix with Minimal-DAW. 导出纯配乐、分轨、带配乐的视频预览或完整混音。
argument-hint: "[music only or full mix] [destination] [stems] [MP4 preview]"
---

Deliver the requested files from `$ARGUMENTS` without a browser or a manual export step. Read `daw_status`, `daw_capabilities` and `daw_project_snapshot` first.

## Score and preview

1. Use `daw_export_score` with the current `expected_revision`. It isolates the score without changing the preview mix. MIDI tracks are selected by default. Set `music_tracks` to the complete list of selected music track IDs if the cue uses audio lanes, imported loops or only some MIDI tracks.
2. Set `stems:true` when requested (default false). For a requested destination, pass an absolute `directory`. The tool creates a new child folder there. Use the paths it actually returns.
3. For an MP4 preview set `video_preview:true` only with a single untrimmed video starting at zero. The preview mixes original sound and music unless the video track is muted. Respect the requested audio treatment and avoid changing the working mix. A music-only WAV excludes the original soundtrack regardless of preview settings.
4. Require `passed:true` from the score render and check that requested outputs exist. Report `output`, any requested `stems`, and `videoPath` if present. The score has its own verification against the isolated arrangement. A full-project `daw_check` would compare it to the wrong mix.

## Full mix

For the current mix including all audible tracks, use `daw_export`. Map the requested path and options to `output`, `normalize`, `target_lufs` and `stems`. Here stems default on. Run `daw_check` on the returned WAV while the project still matches it. Report the output, duration, LUFS, true peak and check result. Investigate unexpected silence or clipping before delivery.
