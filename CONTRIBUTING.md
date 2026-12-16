# Contributing to Minimal-DAW

A good first report starts with a clean **Sunday Sketch** project. Tell us what you heard, where it happened in the song and whether it survives export. Include your OS, browser, commit and the smallest sequence of clicks or commands that reproduces the problem. For sensitive reports use [Security](SECURITY.md).

## Local development

Install Node.js 20.11 or newer, current stable Rust, FFmpeg and ffprobe. Run from the repository root. The web studio has no npm install step.

```sh
cargo build --locked --release --manifest-path core/Cargo.toml
node bin/minimal-daw.mjs doctor
node bin/minimal-daw.mjs demo --video
```

The demo command switches the active project on the running studio. For an isolated session, use a fresh directory and a free port. These exports affect the current shell.

```sh
work="$(mktemp -d)"
export SOUNDFRAMES_HOME="$work/home" SOUNDFRAMES_PROJECTS="$work/projects"
node bin/minimal-daw.mjs serve --port 0 --no-open
```

Open the URL printed by the server, then choose **Try the scored demo**. Stop the foreground process with Ctrl+C. This isolates studio configuration and projects. The optional agent installer also changes your home directory and agent settings, so skip it for ordinary development.

## Checks

| Area | Command |
| --- | --- |
| Engine | `cargo test --locked --manifest-path core/Cargo.toml` |
| Rust style | `cargo fmt --manifest-path core/Cargo.toml --check` and `cargo clippy --locked --manifest-path core/Cargo.toml --all-targets -- -D warnings` |
| Node, CLI, MCP, HTTP and docs | `npm test` after building the release engine |
| Local Codex plugin installation and headless delivery | `npm run test:codex` with Codex CLI and Python 3.10+ after building the release engine. Uses a temporary Codex home. |
| Browser and agent control | `npm run test:ui` and `npm run test:agent:ui` |
| Engine, web and installed plugin integration | `./scripts/test-web.sh` |
| Native helper on macOS | `./scripts/test-host.sh` |

For the browser tests use a Python virtual environment with `python3 -m pip install playwright==1.60.0` and `python3 -m playwright install chromium`. The media fixtures use FFmpeg with libx264 and AAC encoding. Web tests use temporary projects and simulated devices. Native tests can open plugin editors and play audio through the default output. Run those only with trusted installations. Optional suites print skips for missing components. Reports are under `.runtime/`.

## Making a change

- Keep engine behavior in `core/`, server coordination in `server/` and browser controls in `web/`. Start with the [architecture](docs/ARCHITECTURE.md). Rebuild release after changing Rust, since the web tests use that binary.
- Add a regression that fails before the fix. For audio changes compare frame counts, timing, levels and the actual exported file. For UI changes try both languages, both themes and a smaller window.
- Update the English and [Chinese](README.zh-CN.md) guides together. Regenerate the tool catalog with `npm run docs:agent`. Update [dependency notices](THIRD_PARTY_NOTICES.md) with `npm run docs:licenses` when Cargo.lock changes.
- Recreate the silent picture and poster with `python3 scripts/render-picture.py` (Pillow and FFmpeg with libx264). Rebuild the listening and viewing examples with `node scripts/render-demo.mjs` (libmp3lame and AAC). Use `python3 tests/web-layout.py --screenshots` for the English and Chinese app captures. Review generated media before committing.
- Use original or clearly licensed fixtures. Document sources, authors, license terms, changes and required attribution. Remove private paths, device information, recordings and proprietary plugin states. Check `git diff --cached` before submitting.

Explain the user-visible change, test results and remaining limitations in the pull request. Submit only work you are entitled to contribute under the [project license](LICENSE).

## Desktop directory review

`python3 scripts/package-review.py` builds a draft for the current architecture in `dist/`. It uses a portable root manifest, local stdio MCP configuration and the release engine. Node.js, FFmpeg and ffprobe are external prerequisites. Test the resulting archive with `python3 tests/codex-plugin.py --package /path/to/review.zip`. The test installs in a temporary home and exercises tool calls without a model turn.

Review the [five positive and three negative cases](plugin/review.json) and the [walkthrough](docs/media/codex-walkthrough.mp4). Confirm that the publisher, current distribution platform, public links and review results are accurate. A local smoke test does not verify model routing. Follow the [desktop eligibility requirements](https://developers.openai.com/plugins/deploy/desktop-only) and [submission instructions](https://developers.openai.com/plugins/deploy/submission) before uploading. The packaging command does not submit, publish or accept any terms.
