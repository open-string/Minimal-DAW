# Minimal-DAW support

For setup questions, bugs and feature requests, search [GitHub Issues](https://github.com/open-string/Minimal-DAW/issues) or open an issue there. For a security or privacy concern, follow [SECURITY.md](SECURITY.md) before posting anything publicly.

## Troubleshooting

- **Codex cannot find the tools.** After [installing the plugin](docs/AGENTS.md#install), start a new local Codex conversation and ask for the Minimal-DAW project status. The plugin can score and export without a browser.
- **Import or export fails.** Run `node bin/minimal-daw.mjs doctor` from the repository root or use `minimal-daw doctor` if the shortcut is installed. Check the engine, FFmpeg and ffprobe. MP4 previews need AAC encoding and may require libx264.
- **The score is missing a recorded part.** Score export selects MIDI tracks by default. Ask Codex to include the recorded music track alongside the other parts. For an MP4 preview, use one untrimmed video starting at zero.

## Reporting a bug

Include the plugin version or commit, operating system, steps to reproduce, expected behavior and actual result. For timing issues, include the affected timestamp and whether the issue occurs during playback, export or both.

Use the [Sunday Sketch demo](README.md#try-the-optional-editor) or synthetic media where possible. Remove private paths, credentials, device IDs, project data and recordings from diagnostics. See the [privacy notice](PRIVACY.md) for what a project or export may contain.
