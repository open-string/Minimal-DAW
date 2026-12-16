<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-237b57?labelColor=242429" alt="Apache 2.0 许可证"></a>
  <a href="#快速开始"><img src="https://img.shields.io/badge/studio-macOS%20%C2%B7%20Linux-525264?labelColor=242429" alt="macOS 与 Linux 网页工作台"></a>
  <a href="docs/AGENT-TOOLS.md"><img src="https://img.shields.io/badge/CLI%20%2B%20MCP-78%20tools-7351cb?labelColor=242429" alt="78 个 CLI 和 MCP 工具"></a>
</p>

<h1 align="center">
  <img src="web/mark.svg" width="72" height="72" alt=""><br>
  Minimal-DAW
</h1>

<p align="center">
  <strong>一间为视频配乐的开源音乐工作室</strong><br>
  在 Codex 里说出配乐想法，拿到可编辑音轨、纯音乐和带配乐的视频预览。
</p>

<p align="center">
  <a href="#快速开始"><strong>安装插件</strong></a> ·
  <a href="docs/media/sunday-sketch-scored.mp4?raw=1">看 19 秒配乐演示</a> ·
  <a href="#用-codex-配乐">给视频配乐</a> ·
  <a href="CONTRIBUTING.md">参与贡献</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/studio-zh-dark.png">
    <img src="docs/media/studio-zh-light.png" width="100%" alt="Minimal-DAW 正在播放 Sunday Sketch。小船划过湖面，视频预览旁是可编辑的钢琴卷帘，上方有视频、鼓、钢琴、贝斯和氛围轨。">
  </picture>
</p>

<p align="center"><a href="README.md">English</a> · <strong>简体中文</strong></p>

> “开头先留几秒安静。4.8 秒，鸟群飞过太阳时，让钢琴进来。9.6 秒加贝斯，最后一个和弦跟着湖面的光慢慢消失。”

**Minimal-DAW** 让 Codex 在剪视频的同一段对话里完成配乐。从导入成片、写下每个音符，到导出并检查音频，整个过程都由 Codex 调用本机工作室完成。觉得结尾太满，直接说「最后两秒只留钢琴」。想亲手改一个音时，再打开浏览器里的时间线。

## 快速开始

支持 macOS 和 Linux。准备好 Codex CLI、Node.js 20.11+（推荐 24）、支持 2024 edition 的稳定版 Rust，以及 FFmpeg 和 ffprobe。预览需要 AAC 编码，需转码的视频还会用到 libx264。下载源码后运行安装命令。

```sh
git clone https://github.com/open-string/Minimal-DAW.git
cd Minimal-DAW
node bin/minimal-daw.mjs install --codex
```

安装器会构建音频引擎、打包本地运行文件并向 Codex 注册 **Minimal-DAW**。在本机新建一个 Codex 对话即可使用。可以问一句「Minimal-DAW 有哪些配乐工具？」来检查连接。这是本地安装，插件自带技能和 MCP 服务。[安装与更新说明](docs/AGENTS.md#install)

## 用 Codex 配乐

> 给刚剪好的视频配乐。开头 3 秒留白，标题出现时进轻柔的钢琴，12 秒转场加贝斯。采访时少弹几个音。给我纯音乐、分轨和保留视频原声的 MP4 预览。

可以在剪辑需求里直接写上配乐要求，也可以点名 **Minimal-DAW**。Codex 能沿用当前任务中的成片，或读取你指定的本地视频。插件本身不做场景和语音识别，重要切点可以直接告诉 Codex。

| 交付物 | 内容 |
| --- | --- |
| 可编辑工程 | 保留视频和原声，每个声部写进独立 MIDI 轨，可以在对话里反复修改 |
| 纯音乐 WAV | 已校验的 48 kHz、24-bit 立体声配乐，结尾按小节对齐，可能略长于画面 |
| 按需导出分轨 | 每条选定的配乐轨单独一份音频 |
| 按需生成 MP4 预览 | 支持从零秒开始的一条未裁剪视频，保留原声并叠加配乐。静音视频轨可只听音乐 |

插件会按需在后台启动本机服务，每次导出写入新文件夹，保留原视频和工程中的混音设置。多片段剪辑可以直接使用导出的 WAV。

### 体验可选的网页工作室

```sh
node bin/minimal-daw.mjs demo --video
```

按空格播放 **Sunday Sketch**，一段 19.2 秒的湖景短片，配有鼓、钢琴、贝斯和氛围四条音乐轨。去掉 `--video` 可打开纯音频示例。只想使用网页工作室时，先运行 `cargo build --locked --release --manifest-path core/Cargo.toml` 即可。

也可以在欢迎页拖入 MP4、MOV、M4V 或 WebM，单个文件最大 512 MB。「Codex 提示词」提供可选的卡点模板。首次启动默认英文，在 **Settings → Interface → Language** 选择「简体中文」。录音需授予麦克风权限，外接 MIDI 和切换输出设备建议使用 Chrome 或 Edge。

[观看 48 秒工具调用演示](docs/media/codex-walkthrough.mp4?raw=1) · [插件安装和提示词示例](plugin/README.md) · [单听配乐](docs/media/sunday-sketch.mp3?raw=1) · [下载无声画面](docs/media/sunday-sketch.mp4?raw=1)

## 亲手修改配乐

1. **听听贝斯的作用。** 点击 *Round Bass* 上的 **M** 静音，再点一次恢复。按住 Shift 在标尺上拖出几小节，用 **L** 开关循环。
2. **换一个和弦。** 双击 *Late morning chords* 打开钢琴卷帘。按 **V** 选中并拖动音符，按 **P** 画音符。在底部力度栏拖动手柄，改变每个音的轻重。
3. **加一轨自己的演奏。** 按 **A** 建音频轨，按 **I** 建乐器轨。选中轨道，按 **R** 录麦克风或 MIDI，再按空格结束。没有 MIDI 键盘也能按 **⌘K** 用电脑键盘演奏。Linux 下用 **Ctrl** 代替 **⌘**。
4. **混音、导出。** 按 **3** 打开混音器，调推子和声像。点「导出」或按 **⇧⌘E**。按 **?** 查看全部快捷键。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/media/mixer-zh-dark.png">
    <img src="docs/media/mixer-zh-light.png" width="530" alt="一条视频轨、四条音乐轨和立体声主输出，可调声像、查看电平、静音、独奏并导出">
  </picture>
</p>

总混导出为 **48 kHz / 24-bit 立体声 WAV**。还可以同时导出 float32 分轨，保留轨道处理和混音电平，不含主输出效果与响度规范化。响度报告直接测量导出的文件。用 FFmpeg 8.0 把[这份示例](scripts/render-demo.mjs)的目标响度设为 −14 LUFS，实测 WAV 长 **19.2 秒**，综合响度 **−14.72 LUFS**，真峰值 **−1.12 dBTP**。单独试听的配乐是由它转出的 192 kb/s MP3。

### 换成自己的素材

- 将 WAV、MP3、M4A 拖进时间线，可以裁剪、拆分、做淡入淡出，按 Alt 拖出副本。网格从 1/32 音符到整小节可选，调整时按 Alt 可暂时绕过吸附。
- 导入 MIDI 或使用内置的 Soft Keys、Warm Pad 和 Round Bass。在设置里调整录音数拍、节拍器、输入监听和录音量化。
- 将另一段视频拖到时间线上，或从音色库导入。拖动播放头时，右下角的「视频预览」会同步更新。

工程会自动保存到文件夹，通常位于 `~/Music/Minimal-DAW/`。备份时带上 `soundframes.json` 和整个 `assets/`。换电脑后可能还要安装原工程使用的插件。目前支持 4/4 拍、30–300 BPM、1–512 小节，最长一小时，最多 64 条轨道、512 个片段。暂不支持自动化曲线、时间拉伸、多次录音拼接和穿插录音。

## CLI 与 MCP

保持示例打开，在仓库根目录另开一个终端。下面的命令先读取快照，再把贝斯从 −1 dB 降到 −4 dB，最后撤销。可以同时观察网页里的推子。

```sh
node bin/minimal-daw.mjs call daw_project_snapshot '{}' --json
node bin/minimal-daw.mjs call daw_track_set '{"id":"m2","gain":-4}' --json
node bin/minimal-daw.mjs undo
```

命令行快捷方式为 `minimal-daw`，旧工程 `soundframes.json` 和脚本入口 `bin/soundframes-web.mjs` 保持兼容。使用 Claude Code 时运行 `node bin/minimal-daw.mjs install --claude --no-build`。

浏览器没自动打开时，用 `node bin/minimal-daw.mjs status` 查看本地网址。用 `doctor` 检查引擎和媒体工具，用 `stop-server` 退出服务。

用 `tools --json` 查询参数。多人或多个客户端改同一工程时，通过同一个服务提交，把快照版本填入 `expected_revision`。如有冲突，先重读工程。可以用 `dry_run` 预览批量修改，再把最多 128 条命令作为一次可撤销操作提交。播放、暂停等操作以 `executed` 为准。

[安装与操作示例](docs/AGENTS.md) · [全部 78 个工具](docs/AGENT-TOOLS.md) · [Web API](docs/WEB.md)

## macOS 原生插件

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="web/third-party/vst-compatible-negative.png">
  <img src="web/third-party/vst-compatible.png" width="84" alt="VST® Compatible">
</picture>

在装有 Xcode 命令行工具和 CMake 3.25+ 的 macOS 14+ 上运行 `./scripts/install-web.sh`，把引擎和可选的 **VST® 3** 宿主安装到 `~/.minimal-daw/`。首次构建会下载[固定版本的 SDK](scripts/build-vst.sh)。重启本地服务，点击音色库的「扫描 VST3」。请自行安装可信的插件，也可试试配套的 [Open Sound Engine](https://github.com/open-string/open-sound-engine)。

把乐器或效果器拖到轨道上，从效果链卡片选预设，也可以打开插件原厂界面，关闭窗口后保存状态。每条链最多 16 个插件。原生实时播放能听到主输出效果。回退到浏览器冻结分轨试听时，主输出效果在导出时生效。[宿主说明](host/macos/README.md) · [参数控制](docs/VST-AGENT-CONTROL.md)

VST is a registered trademark of Steinberg Media Technologies GmbH.

## 参与贡献

按上面的步骤构建引擎后，运行 `npm test`。[贡献指南](CONTRIBUTING.md) 列出了 Rust、浏览器和原生宿主的测试方式，以及如何更新截图和报告问题。[架构](docs/ARCHITECTURE.md) · [验证记录](docs/VALIDATION.md)

## 隐私和许可

Minimal-DAW 由独立团队开发，与 OpenAI 无隶属、赞助或背书关系。Codex 是 OpenAI 的商标。

请把服务限制在本机，只接入可信的智能助手与插件。它们可能按各自的隐私政策处理工程数据。分享工程或成片前，请核对录音、采样和视频素材的授权。

[使用支持](SUPPORT.md) · [隐私说明](PRIVACY.md) · [使用条款](TERMS.md)

[Apache-2.0](LICENSE) · [第三方许可和素材权利](THIRD_PARTY_NOTICES.md) · [安全问题反馈](SECURITY.md)
