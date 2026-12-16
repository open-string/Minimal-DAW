---
name: play
description: Control live playback in Minimal-DAW when the user asks to hear music or review it against picture. 播放、暂停、定位时间或对着画面试听配乐。
argument-hint: "[position | stop | pause | loop on|off]"
---

Control playback using `$ARGUMENTS`. Read `daw_status` and `daw_capabilities` first. For a requested preview file, use the export skill and stay headless.

- Wait for `daw_wait_ready` before playing. For a video timecode such as 00:12, use `daw_play {"at":12}`. The string `"3:1"` means bar 3, beat 1. A value such as `"8b"` means eight beats. With no position, call `daw_play` to resume.
- Use `daw_stop`, `daw_pause`, `daw_seek` or `daw_loop` for the corresponding controls. Reuse the active player or controller browser.
- If the user requested live playback and it fails with `NO_BROWSER`, call `daw_serve {"open_browser":true}`, wait for the controller and retry once. For live picture review show `daw_ui_set {"deck":"video"}`. A timeout has an unknown outcome. Inspect the state before retrying.
- Check `executed` and `daw_status.transport` before reporting playback. Include the position in seconds for video cues.
