# Existing VSTs as agent-controlled SFX engines

Agents can now discover and control the installed plugin's own DSP through the shared CLI/MCP/HTTP API. A WAV produced by `daw_vst_probe` is an audition render of that VST, not a replacement synthesizer. Keep approved cues as MIDI plus saved VST state in the project.

## Production workflow

1. `daw_vst_library {"query":"tick"}` finds existing instruments by name, category or curated SFX tags. Chinese tags include `文字`, `清脆`, `转场` and `低频`.
2. `daw_vst_describe {"instrument":"<descriptor id>"}` inspects an isolated default instance. Use `id` instead for an existing project instance, or add a listed `preset` to inspect that preset in isolation. Exactly one selector is required.
3. Read parameter IDs, current/default **plain values**, units, ranges, discrete options and conversion samples. The normalized midpoint is often not the physical midpoint. A percentage's plain range may be 0–1 even when its formatted label shows 0–100: the plugin's conversion is authoritative.
4. Read `semantics.trigger`, `keymap`, `roles` and `guidance`. Tick, Montage, Foley Kit and Sub Drop have source-reviewed profiles. Unknown plugins explicitly report unknown trigger behavior; use short/long-note probes to learn it. The profiles record their source commit and are checked against parameter names, but are not binary-version certification.
5. `daw_vst_probe` accepts the selector, optional preset/parameters, notes in seconds and a 0.05–20 second render window including tail. Listen to the returned `audio`; compare onset, effective duration, spectral centroid and energy above 4 kHz. If `tail_may_be_truncated`, increase the window. These are sample-peak and power-spectrum measurements, not LUFS/true-peak mastering checks.
6. Load the chosen preset onto a project instrument through the existing tools. Read `daw_project_snapshot`, then `daw_vst_parameters_set` with its required `expected_revision`. All values are validated in an isolated plugin; the resulting native state is reloaded and checked before one undoable project edit. `dry_run:true` validates without saving. Never manufacture or edit base64 VST state.
7. Place MIDI notes using `daw_clip_new` / `daw_notes_set`, audition the complete track chain and export/check the final mix. The probe excludes track/master effects, gains and automation; it does not establish the final mix's loudness or compliance.

For example, after obtaining the numeric IDs from a Montage description:

```json
{
  "instrument": "<descriptor id from daw_vst_library>",
  "parameters": [
    {"id": 123, "text": "Text Tick"},
    {"id": 456, "plain": 0.04},
    {"id": 789, "plain": 0.9}
  ],
  "notes": [{"at": 0.1, "dur": 0.02, "key": 60, "velocity": 100}],
  "duration": 1
}
```

Here **123/456/789 are placeholders**, to be replaced by Model/Duration/Brightness IDs from that plugin's description. Do not guess IDs from titles or copy IDs between plugin classes. Change `plain` Duration to 0.2 to compare the tail; changing note `dur` alone does not shorten Montage's one-shot.

## Interface contract

| Tool | HTTP endpoint | Effect |
|---|---|---|
| `daw_vst_describe` | `POST /api/vst/describe` | Isolated introspection; no project edit |
| `daw_vst_parameters_set` | `POST /api/vst/parameters` | Requires `If-Match`; atomic static state edit or dry run |
| `daw_vst_probe` | `POST /api/vst/probe` | Isolated MIDI render; writes audition WAV and recipe under the local studio directory (`~/.soundframes/` by default) |

Each parameter edit has a numeric VST3 `id` and **exactly one** of `plain`, `normalized` (0–1), or `text` (plugin-defined parser). Invalid IDs, duplicates, read-only values, out-of-range numbers and rejected text fail the batch. Readback reports actual values, including float precision and enum quantization. Large integer domains such as Seed are not expanded into millions of options.

Descriptions read the saved project state; an open native editor may have newer edits. Descriptions report `editor_open`; parameter writes reject an open editor until it closes and saves. Probe output is temporary work material retained for audition/reuse; its recipe records the plugin state and notes. Remove unwanted probe folders when finished.

The native helper runs plugins in a separate process with a timeout. It reports 48 kHz stereo output, latency and sample count. Probe notes must fit the requested window; note-off, gate, envelope and tail behavior belong to the plugin. Effects that need an audio input are not supported by this MIDI probe yet.

## What this exposes, and what still needs engine work

The generic VST3 layer supplies names, IDs, units, ranges, defaults/current values, display conversions, steps/options, read-only/hidden/automation flags and latency. All existing controller parameters are discoverable without rebuilding the VST. An `automatable` flag describes the plugin; these tools currently set static state and do **not** add timeline parameter automation or MPE.

The semantic layer explains which parameters change duration, transient, brightness, pitch or texture, plus key recipes, note-off behavior and dependencies. Extend `server/vst-semantics.mjs` with a class ID, source/version provenance, required parameter names and verified behavior. Profiles resolve roles to actual numeric IDs at inspection time. For future OpenSound releases this same information can be generated as a plugin-side manifest; it is currently a host-maintained catalog for four engines.

An internal DSP variable that the VST never publishes cannot be controlled through introspection. To expose a genuinely missing attack/hold/release, duration, seed or brightness control, add a stable VST parameter in that engine, define its real-unit conversion and saved-state behavior, then update its semantic profile. Introspection cannot make a one-shot respect note-off by itself.

## Build and verify

Run `scripts/install-web.sh` to build/install the native host, then restart the local server and refresh the MCP connection to discover the new tools. CLI `minimal-daw call daw_vst_describe --args-file request.json --json` uses the same registry without relying on an old MCP tool snapshot.

`npm test` includes measurement/schema regression coverage. `npm run test:agent:vst-control` additionally uses real installed OpenSound Tick and Montage plugins in an isolated project, optionally verifies Foley Kit/Sub Drop, and checks parameter persistence, undo, dry-run, revisions, failure atomicity, duration/brightness changes and note-off behavior. It simulates editor registration to test the conflict guard; it does not claim native editor interaction acceptance.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../web/third-party/vst-compatible-negative.png">
  <img src="../web/third-party/vst-compatible.png" width="84" alt="VST® Compatible">
</picture>

VST is a registered trademark of Steinberg Media Technologies GmbH. [Third-party notices](../THIRD_PARTY_NOTICES.md)
