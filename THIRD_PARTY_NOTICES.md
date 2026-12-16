# Third-party notices and distribution

Minimal-DAW (web studio, CLI, plugin integration and engine) uses the [Apache License 2.0](LICENSE). Keep the license, applicable notices and attribution with copies. Identify modifications in modified files when redistributing a derivative. The [license terms](https://www.apache.org/licenses/LICENSE-2.0) cover redistribution in section 4 and trademarks in section 6.

## Product names

Minimal-DAW is an independent project. Codex is a trademark of OpenAI and identifies a supported client. OpenAI does not sponsor, endorse or operate Minimal-DAW. Refer to the [OpenAI brand guidelines](https://openai.com/brand/) when preparing listings and promotional material.

## Rust engine

The [dependency notices](docs/third-party/RUST-LICENSES.txt) list every external crate in the locked Cargo graph, including build dependencies, the upstream license expression and the license selected for distribution. They include the MIT texts, the Unicode License v3 for unicode-ident, and attribution for Hound under the accompanying Apache license. Regenerate with `node scripts/collect-licenses.mjs` after changing dependencies. Review new notices and the actual linked components before publishing binaries.

The web app and Node server have no npm runtime dependencies. Node.js, Rust tooling, browser, operating system frameworks and Python/Playwright test tools are supplied separately.

## Optional macOS host for VST® 3

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="web/third-party/vst-compatible-negative.png">
  <img src="web/third-party/vst-compatible.png" width="84" alt="VST Compatible">
</picture>

VST is a registered trademark of Steinberg Media Technologies GmbH.

The bridge builds against [Steinberg's SDK v3.8.1_build_84](https://github.com/steinbergmedia/vst3sdk/tree/3cdf9ca5d1f5b1b21e0a86832aa4abe55607bd96) and uses its base, interfaces, build tooling and hosting sources. Include the [SDK MIT license](docs/third-party/VST3-SDK-LICENSE.txt) with host distributions. The build excludes VSTGUI and the sample plugins. Check the [SDK licensing overview](https://steinbergmedia.github.io/vst3_dev_portal/pages/VST%2B3%2BLicensing/Index.html) before adding components.

Both unmodified compatibility marks in `web/third-party/` come from the SDK's [pinned artwork directory](https://github.com/steinbergmedia/vst3_doc/tree/8bfca19d3b76a61d093951ba9297047f544caea1/artwork). Use them only in accordance with [Steinberg's trademark guidelines](https://steinbergmedia.github.io/vst3_dev_portal/pages/VST%2B3%2BLicensing/Usage%2Bguidelines.html). The project claims no ownership or endorsement. Check each new download page, package, manual and video individually.

## External programs and media

- **FFmpeg and ffprobe** run as separate executables from the user's installation. This repository and its installer do not supply those binaries. If you bundle either, record the exact build, configuration, linked libraries, license, source and redistribution requirements. Some builds include GPL components or non-redistributable options. See [FFmpeg's legal guidance](https://ffmpeg.org/legal.html).
- **Plugins and agent clients** are separate installations. Review the terms for each plugin, its presets, samples, dependencies and services. A saved project can contain paths and opaque plugin state. Check whether this data may be shared before uploading it.
- **Sunday Sketch** uses the project's own [note patterns and procedural audio](https://github.com/open-string/Minimal-DAW/blob/main/server/demo.mjs). The [picture generator](https://github.com/open-string/Minimal-DAW/blob/main/scripts/render-picture.py) draws the original lake scene and welcome poster with Pillow. The silent picture is the video track in the editable demo. The [demo renderer](https://github.com/open-string/Minimal-DAW/blob/main/scripts/render-demo.mjs) exports a normalized WAV, encodes the 192 kb/s MP3 and makes the scored MP4 using external FFmpeg. The screenshots show the editable session. No third-party footage, recordings or plugin bundles are included.
- **Your work** stays subject to its own rights. Before releasing a mix, stems or video, check the composition, master, samples, footage, voices, applicable consents and any attribution or commercial-use conditions. No rights in independently supplied assets or trademarks are granted by the software license.
