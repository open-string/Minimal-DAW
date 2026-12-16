# Minimal-DAW privacy notice

Minimal-DAW runs its audio engine and project service on your computer. The service listens on `127.0.0.1` by default. The command line, optional browser editor and Codex plugin can access the same project. The service can read and write files with the permissions of the account running it.

## What stays on disk

| Default location | Contents |
| --- | --- |
| `~/Music/Minimal-DAW/` | Project folders, including the autosaved `soundframes.json`, imported media in `assets/`, recordings and render caches |
| A project's `exports/` folder | Rendered music, optional stems, verification records and requested MP4 previews. You can select another destination. |
| `~/.minimal-daw/` | Installation and service metadata, recent project paths, logs, local plugin files and saved presets |

Importing a video copies the original into the project and extracts audio for mixing. A music-only WAV excludes the video track. The full mix can include its audio. An MP4 preview includes the picture and, when available, the original sound unless the video track is muted.

The optional browser editor stores preferences locally and may cache audio. Microphone recording and MIDI input use browser permissions.

## Connected tools and sharing

Codex and other connected clients may process prompts, tool arguments and results, including paths, project snapshots, notes, plugin state, device details and diagnostics. Client settings and provider policies govern how they handle that information and any media you share. Local rendering alone does not make the whole conversation private.

FFmpeg and ffprobe process media locally. Installation can download dependencies. Optional third-party audio plugins run native code and may communicate with their own services.

Keep the service private. Review project folders, exports and logs before sharing. Removing the Codex plugin leaves project files on disk. You can manage local files and clear browser site data separately. For sensitive reports, see [SECURITY.md](SECURITY.md). For general questions, see [Support](SUPPORT.md).
