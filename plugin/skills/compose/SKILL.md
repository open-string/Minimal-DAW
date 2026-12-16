---
name: compose
description: Compose editable MIDI in Minimal-DAW. Use for video scoring, soundtrack revisions or standalone songs. 给视频写配乐、按剪辑点调整节奏、给口播加背景音乐或单独编曲。
argument-hint: "quiet piano at 3 seconds, pause for dialogue, bass on the cut at 12 seconds"
---

Compose from `$ARGUMENTS` using the `minimal-daw` skill. Complete the task in the background unless the user requests interaction.

1. Read `daw_status` and `daw_capabilities`. Reuse the intended project if it already contains the video. Otherwise pass the authorized cut's actual absolute `path` to `daw_score_video`. A standalone song can use `daw_new`.
2. Read `daw_project_snapshot`. Set the tempo before placing cues. Plan entrances, rests, transitions and endings using the available timing evidence and the user's brief.
3. Use the returned `midiTrackId` or another suitable empty instrument track. Add MIDI tracks for other parts, set instruments, then create named clips with `daw_clip_new` and full note arrays. Use clip positions in seconds and `unit:"beats"` for relative note timing.
4. Verify the arrangement with `daw_wait_ready` and a fresh snapshot. For a finished video score, call `daw_export_score`, check `passed` and return the actual WAV and project paths. Include music audio lanes in the explicit `music_tracks` selection alongside MIDI when needed. Follow the main skill for stems and MP4 delivery.
5. Respect requests to work on a draft only or wait for review. For live review use the play skill. Keep the browser closed during routine composition and file delivery.
