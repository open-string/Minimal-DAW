---
name: open
description: Load an existing Minimal-DAW project, a local video for scoring or the demo. 打开已有配乐工程、载入本地视频或体验示例。
argument-hint: "[video file | project folder | demo | new <name>]"
---

Load the requested material from `$ARGUMENTS`. Read `daw_status` and `daw_capabilities` first.

- For a video, reuse the intended project if the cut is already on its timeline. For a new score call `daw_score_video` with the absolute `path` of the local file authorized for this task. It opens a project with editable tracks and enough bars to cover the cut.
- For a project folder or `soundframes.json` path, call `daw_open` with `open_browser:false`.
- For `new`, call `daw_new` with the requested name, tempo and length. For a requested demo, use `daw_demo` or `daw_demo {"video":true}` for the video example. Reuse the active project if the user wants to see it.
- Only when the user wants a visible studio, playback or live review, open the interface with `daw_serve {"open_browser":true}` if needed. For picture review use `daw_ui_set {"deck":"video"}` once the browser is ready.

Read the resulting project snapshot and report the path and timing. Continue the requested workflow automatically if loading is part of a larger task.
