# Minimal-DAW for Codex

**Give Codex a video. Get an editable score and a checked WAV.** Minimal-DAW runs locally in the background. When a video edit includes music, Codex can handle the whole scoring step in the same conversation.

## Install once

Install the [project prerequisites](../README.md) and the Codex CLI. Run this command from the repository root, then start a new Codex session.

```sh
node bin/minimal-daw.mjs install --codex
```

The installer prepares the plugin runtime and engine in `~/.minimal-daw/marketplace/` and registers `minimal-daw@minimal-daw-local`. The plugin includes the `minimal-daw` skill and MCP server. You can skip separate skill installation and MCP registration.

The CLI shortcut is `minimal-daw`. Settings live under `~/.minimal-daw/` and new projects default to `~/Music/Minimal-DAW/`. Existing `soundframes.json` projects still open.

## Ask for music in the edit

Use plain language in English or Chinese. There is no separate prompt to copy and no browser or manual export step.

> Score the cut we just made. Bring in a soft piano when the title appears, leave space for the interview and bring back the theme at the end. Send me the parts too.

> 把刚才那段剪成 20 秒短片，配一段轻快的音乐。前 3 秒留白，12 秒转场时加入贝斯，最后给我一个保留原声的 MP4 预览。

Codex uses the local video you authorized or reuses the clip already in your project. It writes the music as MIDI tracks you can revise in chat. For example, ask to move the piano half a second earlier while keeping the bass in place. You can also ask for live playback or open the studio to adjust individual notes.

## What comes back

- **Music-only WAV and editable project.** Codex checks the rendered score and returns the files. The video soundtrack stays out of the WAV and the working mix stays intact.
- **Stems on request.** Get separate music tracks for your video editor.
- **MP4 preview on request.** A single untrimmed video starting at zero can be previewed with the new score and original sound. Muting the video track leaves just the music in the preview.

## How Codex runs it

For a new cut, Codex calls `daw_score_video` with the real absolute path, reads the track IDs and writes the arrangement with `daw_clip_new`. It then calls `daw_export_score` using the current project revision. This renders MIDI tracks by default. The `music_tracks` option selects an exact set of MIDI and audio parts when the score uses loops or other recorded material.

The result includes `passed` and `output`, plus `stems` and `videoPath` when requested. The full project mix remains available through `daw_export`. [Agent guide](../docs/AGENTS.md) · [Tool catalog](../docs/AGENT-TOOLS.md)

Claude Code retains the plugin ID `soundframes`, the marketplace `soundframes-local` and the existing `/soundframes:*` commands. Install this integration separately with `node bin/minimal-daw.mjs install --claude`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../web/third-party/vst-compatible-negative.png">
  <img src="../web/third-party/vst-compatible.png" width="84" alt="VST® Compatible">
</picture>

VST is a registered trademark of Steinberg Media Technologies GmbH. [Third-party notices](../THIRD_PARTY_NOTICES.md)
