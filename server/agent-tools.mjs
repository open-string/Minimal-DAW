// MCP (Model Context Protocol) stdio server for Claude Code, Codex and other agents.
// Tools map onto the same HTTP API and engine verbs the web app and CLI use.
import path from 'node:path';
import { APP_NAME, VERSION, formatSeconds, projectFile, openInBrowser } from './util.mjs';
import { DawClient, parsePosition } from './client.mjs';
import { validate } from './schema.mjs';
import { engine, EngineError } from './engine.mjs';
import { describeSchema, parametersSchema, probeSchema } from './vst-control.mjs';

const str = (description, extra = {}) => ({ type: 'string', minLength: 1, description, ...extra });
const pos = (description) => ({ type: ['number', 'string'], minimum: 0, minLength: 1, description });
const integer = (description, minimum = 0, maximum = 127) => ({ type: 'integer', description, minimum, maximum });
const strings = (description) => ({ type: 'array', items: str('Value'), minItems: 1, uniqueItems: true, description });
const num = (description, extra = {}) => ({ type: 'number', description, ...extra });
const bool = (description) => ({ type: 'boolean', description });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const POS = 'Position: seconds as a number, or a string "bar:beat" (1-based, e.g. "3:1") or "8b" for 8 beats.';
const FIELD_DESC = { name: str('Display name'), lane: str('Target lane id (same type)'), at: pos(POS), dur: pos('Length; ' + POS), offset: num('Seconds trimmed from the start of the source'), gain: num('Clip gain in dB (-60…12); for MIDI clips scales note velocity'), loop: bool('Repeat the source to fill the clip'), fade_in: num('Fade-in seconds'), fade_out: num('Fade-out seconds'), instrument: str('Built-in instrument for MIDI clips', { enum: ['soft-keys', 'warm-pad', 'round-bass'] }) };

export const TOOLS = [
  { name: 'daw_status', description: `Check whether ${APP_NAME} is running. Read the open project, tracks, clip timing, transport position and browser connection.`, inputSchema: obj({}) },
  { name: 'daw_serve', description: `Start ${APP_NAME} if needed and optionally open it in the browser to preview the score with the video.`, inputSchema: obj({ open_browser: bool('Open the browser for live review (default false)') }) },
  { name: 'daw_open', description: 'Open an existing project (a folder containing soundframes.json). Starts the web server when needed.', inputSchema: obj({ path: str('Project folder or soundframes.json path'), open_browser: bool('Also open the browser (default false)') }, ['path']) },
  { name: 'daw_new', description: 'Create a new empty project (one audio track + one instrument track) and open it.', inputSchema: obj({ dir: str('Folder to create (must not exist or be empty). If omitted, ~/Music/Minimal-DAW/<name> is used.'), name: str('Project name'), bpm: num('Tempo 30–300 (default 120)'), bars: num('Length in bars 1–512 (default 16)') }) },
  { name: 'daw_demo', description: 'Open Sunday Sketch with drums, keys, bass and texture. Use video=true for a fresh video scoring demo.', inputSchema: obj({ fresh: bool('Create a fresh copy instead of reopening the existing audio demo'), video: bool('Include the demo video and always create a fresh project (default false)') }) },
  { name: 'daw_score_video', description: 'Create and open a new scoring project from a local video. Copies the file, fits the timeline to whole bars and returns timing in seconds, revision and track IDs. Use midiTrackId with daw_clip_new. Use daw_import to add video to the current project instead.', inputSchema: obj({ path: str('Absolute path of a local MP4, MOV, M4V or WebM file') }, ['path']) },
  { name: 'daw_project', description: 'Return the full project JSON (tracks, clips, notes, master, loop). Times are seconds; loop range is in beats.', inputSchema: obj({}) },
  { name: 'daw_track_add', description: 'Add a track. "audio" tracks hold audio files; "midi" tracks hold instrument clips with notes; "video" tracks hold video clips whose picture is previewed in the web app and whose sound mixes like audio.', inputSchema: obj({ type: str('audio, midi or video', { enum: ['audio', 'midi', 'video'] }), name: str('Track name') }, ['type']) },
  { name: 'daw_track_set', description: 'Set track name, gain (dB), pan (-1…1), mute or solo. Applies live during playback.', inputSchema: obj({ id: str('Track id, e.g. a1 or m1'), name: str('Name'), gain: num('dB -60…12'), pan: num('-1 left … 1 right'), muted: bool('Mute'), solo: bool('Solo') }, ['id']) },
  { name: 'daw_track_remove', description: 'Remove a track. Set force=true to delete its clips too.', inputSchema: obj({ id: str('Track id'), force: bool('Delete clips on the track as well') }, ['id']) },
  { name: 'daw_track_instrument', description: 'Choose the instrument of a MIDI track: a built-in sound (soft-keys, warm-pad, round-bass) or a scanned VST3 instrument id from daw_vst_library.', inputSchema: obj({ id: str('MIDI track id'), instrument: str('soft-keys | warm-pad | round-bass | VST3 descriptor id "<path>:<cid>"') }, ['id', 'instrument']) },
  { name: 'daw_import', description: 'Import an audio file (wav/mp3/aiff/flac/m4a…), a .mid file or a video (mp4/mov/webm…) as a clip. Media is copied into the project folder; a video clip lands on a video track with its sound demuxed so it plays and exports in sync.', inputSchema: obj({ path: str('Absolute file path'), kind: str('audio, midi or video (auto-detected from extension)', { enum: ['audio', 'midi', 'video'] }), lane: str('Target track id (defaults to the first matching track; created if none)'), at: pos(POS), name: str('Clip name') }, ['path']) },
  { name: 'daw_clip_new', description: 'Create an editable MIDI clip on an instrument track. Set at in seconds for a video cue. Pass up to 10,000 notes relative to the clip start in seconds or beats, or add them later.', inputSchema: obj({ lane: str('MIDI track id (defaults to first MIDI track)'), at: pos(POS), dur: pos('Length; ' + POS + ' Default 1 bar.'), instrument: str('soft-keys | warm-pad | round-bass', { enum: ['soft-keys', 'warm-pad', 'round-bass'] }), name: str('Clip name') }) },
  { name: 'daw_clip_set', description: 'Edit clip properties.', inputSchema: obj({ id: str('Clip id, e.g. r1'), ...FIELD_DESC }, ['id']) },
  { name: 'daw_clip_duplicate', description: 'Duplicate a clip right after itself (or at a given position).', inputSchema: obj({ id: str('Clip id'), at: pos(POS) }, ['id']) },
  { name: 'daw_clip_split', description: 'Split a clip at a position (clip loop must be off).', inputSchema: obj({ id: str('Clip id'), at: pos(POS) }, ['id', 'at']) },
  { name: 'daw_clip_remove', description: 'Delete one or more clips.', inputSchema: obj({ ids: { type: 'array', items: { type: 'string' }, description: 'Clip ids' } }, ['ids']) },
  { name: 'daw_notes_get', description: 'List the notes of a MIDI clip with their indexes (times in seconds and beats).', inputSchema: obj({ clip: str('Clip id') }, ['clip']) },
  { name: 'daw_notes_set', description: 'Replace all notes of a MIDI clip. Note times are relative to the clip source; use unit "beats" to write musical positions.', inputSchema: obj({ clip: str('Clip id'), unit: str('seconds (default) or beats', { enum: ['seconds', 'beats'] }), notes: { type: 'array', description: 'Notes', items: obj({ at: num('Start'), dur: num('Length'), key: num('MIDI key 0–127 (60 = C4)'), velocity: num('1–127 (default 96)') }, ['at', 'dur', 'key']) } }, ['clip', 'notes']) },
  { name: 'daw_note_add', description: 'Add one note to a MIDI clip.', inputSchema: obj({ clip: str('Clip id'), at: num('Start'), dur: num('Length'), key: num('MIDI key 0–127'), velocity: num('1–127'), unit: str('seconds (default) or beats', { enum: ['seconds', 'beats'] }) }, ['clip', 'at', 'dur', 'key']) },
  { name: 'daw_note_update', description: 'Change one note by index.', inputSchema: obj({ clip: str('Clip id'), index: num('Note index from daw_notes_get'), at: num('Start'), dur: num('Length'), key: num('Key'), velocity: num('Velocity'), unit: str('seconds (default) or beats', { enum: ['seconds', 'beats'] }) }, ['clip', 'index']) },
  { name: 'daw_note_remove', description: 'Remove notes by index.', inputSchema: obj({ clip: str('Clip id'), indexes: { type: 'array', items: { type: 'number' }, description: 'Note indexes' } }, ['clip', 'indexes']) },
  { name: 'daw_tempo', description: 'Set the tempo. Clips keep their bar positions; MIDI timing scales; audio keeps its speed.', inputSchema: obj({ bpm: num('30–300') }, ['bpm']) },
  { name: 'daw_length', description: 'Set the project length in bars (cannot cut off existing clips).', inputSchema: obj({ bars: num('1–512') }, ['bars']) },
  { name: 'daw_loop', description: 'Enable/disable loop playback and set the loop range in beats from 0 (4 beats per bar).', inputSchema: obj({ enabled: bool('Loop on/off'), start: num('Start beat'), end: num('End beat') }) },
  { name: 'daw_master', description: 'Master output: gain (dB), and export normalization settings.', inputSchema: obj({ gain: num('Master gain dB -60…6'), normalize: bool('Normalize loudness on export'), target_lufs: num('Target LUFS -24…-9'), ceiling: num('True-peak ceiling dBTP -6…-0.1') }) },
  { name: 'daw_play', description: 'Start playback through the native player or controller browser. Check executed for confirmation.', inputSchema: obj({ at: pos(POS) }) },
  { name: 'daw_record', description: 'Start recording in the connected browser on the selected track (audio track: microphone; instrument track: musical typing / MIDI device notes). Stop with daw_stop; the take becomes a clip.', inputSchema: obj({ at: pos(POS), track: str('Track id to record onto (selects it first)') }) },
  { name: 'daw_pause', description: 'Pause playback.', inputSchema: obj({}) },
  { name: 'daw_stop', description: 'Stop playback and return to the start.', inputSchema: obj({}) },
  { name: 'daw_seek', description: 'Move the playhead.', inputSchema: obj({ position: pos(POS) }, ['position']) },
  { name: 'daw_metronome', description: 'Toggle the monitoring click (never exported).', inputSchema: obj({ enabled: bool('On/off') }, ['enabled']) },
  { name: 'daw_select', description: 'Select a track or clip in the web UI and show its editor.', inputSchema: obj({ id: str('Track or clip id') }, ['id']) },
  { name: 'daw_undo', description: 'Undo the last edit.', inputSchema: obj({}) },
  { name: 'daw_redo', description: 'Redo.', inputSchema: obj({}) },
  { name: 'daw_export', description: 'Export a 48 kHz / 24-bit stereo WAV and optional stems. Reports measured loudness and true peak. The mix includes audible video sound. For a music-only mix from a video project use daw_export_score. No picture is rendered.', inputSchema: obj({ output: str('Output .wav path (default <project>/exports/<name>.wav)'), stems: bool('Also write per-track stems (default true)'), normalize: bool('Loudness-normalize'), target_lufs: num('Target LUFS'), ceiling: num('True-peak ceiling') }) },
  { name: 'daw_export_score', description: 'Export and verify a music-only WAV from a video project without changing the mix or history. Defaults to MIDI tracks. Specify music_tracks to include selected audio. Video tracks are always excluded. Check passed on this result, since daw_check compares against the full project.', inputSchema: obj({
    music_tracks: strings('Exact list of music track IDs, replacing the MIDI default. Mute and solo apply within this selection.'),
    directory: str('Absolute parent directory for a new unique output folder (default <project>/exports)'),
    stems: bool('Include individual music stems (default false)'),
    video_preview: bool('Also render an MP4 listening copy with the score and unmuted video audio. Requires a single untrimmed video at zero (default false)'),
  }) },
  { name: 'daw_check', description: 'Verify an exported WAV still matches the current project and passes clipping/loudness/duration checks.', inputSchema: obj({ output: str('Exported .wav path') }, ['output']) },
  { name: 'daw_analyze', description: 'Measure LUFS, true peak, loudness range and format of any audio file.', inputSchema: obj({ path: str('Audio file path') }, ['path']) },
  { name: 'daw_vst_library', description: 'List scanned VST3 plugins; optionally search names, categories and verified SFX tags before designing a sound.', inputSchema: obj({ query: str('Optional name/category/SFX keyword filter') }) },
  { name: 'daw_vst_scan', description: 'Scan installed VST3 plugins (system and user folders, or given .vst3 paths). Each bundle is scanned in an isolated process.', inputSchema: obj({ paths: { type: 'array', items: { type: 'string' }, description: 'Optional .vst3 bundle paths' } }) },
  { name: 'daw_effect_add', description: 'Insert VST3 effects into a track or the master chain (max 16 per chain).', inputSchema: obj({ target: str('Track id or "master"'), plugins: { type: 'array', items: { type: 'string' }, description: 'VST3 descriptor ids "<path>:<cid>" from daw_vst_library' }, before: str('Insert before this plugin id') }, ['target', 'plugins']) },
  { name: 'daw_effect_set', description: 'Bypass, move or remove a plugin instance by its id.', inputSchema: obj({ id: str('Plugin instance id'), action: str('bypass | move | remove', { enum: ['bypass', 'move', 'remove'] }), value: bool('For bypass: true/false (toggle when omitted)'), before: str('For move: plugin id to move before (end when omitted)') }, ['id', 'action']) },
  { name: 'daw_command', description: 'Advanced: run a raw engine verb (lane/audio/midi/region/note/project/state/check/analyze…) with CLI-style arguments.', inputSchema: obj({ args: { type: 'array', items: { type: 'string' }, description: 'e.g. ["lane","set","a1","gain","-6"]' } }, ['args']) },
];

const extraTools = [
  ['vst_describe', 'Inspect an existing VST3: current/default values, real units/ranges, enumerated options, flags, conversion curve, presets and verified SFX behavior. Choose id or instrument. Reads saved state; an open editor may have newer unsaved edits.', describeSchema],
  ['vst_parameters_set', 'Set a batch of VST3 parameters by numeric id using exactly one of plain, normalized or text per edit. Validates in isolation and verifies saved-state roundtrip; one undo step. Close its editor first. dry_run leaves the project untouched.', { ...parametersSchema, properties: { ...parametersSchema.properties, expected_revision: integer('Required project snapshot revision', 0, Number.MAX_SAFE_INTEGER) }, required: [...parametersSchema.required, 'expected_revision'] }],
  ['vst_probe', 'Render an isolated existing VST3 MIDI instrument with optional preset/parameter edits. Returns audible WAV, reusable recipe and measured onset, effective duration, sample peak and high-frequency energy. No project changes, no normalization, no external synthesis. Tail truncation is reported; extend duration when necessary. Excludes track/master FX.', probeSchema],
  ['capabilities', 'Discover tool coverage, units and runtime limitations.', obj({})],
  ['doctor', 'Check the engine, ffmpeg and native host capabilities.', obj({})],
  ['close', 'Close the current project and stop its native audition helpers.', obj({})],
  ['recent', 'List recently opened projects.', obj({})],
  ['browse', 'List files and project folders in a local directory.', obj({ dir: str('Directory path') })],
  ['instruments', 'List built-in instruments.', obj({})],
  ['project_snapshot', 'Read the complete project with its revision for conditional edits.', obj({})],
  ['project_replace', 'Validate and atomically replace project JSON as one undo step. Read a snapshot first.', obj({ project: { type: 'object' }, expected_revision: integer('Revision from daw_project_snapshot', 0, Number.MAX_SAFE_INTEGER), label: str('Undo label') }, ['project', 'expected_revision'])],
  ['rename', 'Rename the open project.', obj({ name: str('Project name') }, ['name'])],
  ['track_move', 'Reorder a track before another, or at the end when before is omitted.', obj({ id: str('Track id'), before: str('Track to insert before') }, ['id'])],
  ['batch', 'Apply 1–128 engine editing commands atomically, as one undo step; dry_run previews without saving. Supports lane, region, note, project, midi new. Imports and exports are separate tools.', obj({ commands: { type: 'array', minItems: 1, maxItems: 128, items: { type: 'array', minItems: 1, items: str('Engine argument') } }, label: str('Undo label'), dry_run: bool('Validate and return preview only') }, ['commands'])],
  ['prepare', 'Request preparation of playback audio.', obj({})],
  ['plan', 'Read prepared clip URLs and VST freeze status.', obj({})],
  ['wait_ready', 'Wait up to timeout_ms for the current audio plan and VST stems. Reports failure or timeout explicitly.', obj({ timeout_ms: integer('Wait budget in milliseconds (default 30000)', 1, 60000) })],
  ['vst_presets', 'List factory and user presets for a plugin instance.', obj({ id: str('Plugin instance id') }, ['id'])],
  ['vst_preset_apply', 'Apply a listed .vstpreset to a plugin instance.', obj({ id: str('Plugin instance id'), file: str('Preset file or id from daw_vst_presets') }, ['id', 'file'])],
  ['vst_preset_save', 'Save the persisted plugin state as a user .vstpreset; close its editor first to capture edits.', obj({ id: str('Plugin instance id'), name: str('Preset name') }, ['id', 'name'])],
  ['vst_preset_delete', 'Delete a user preset file. Factory presets cannot be deleted.', obj({ id: str('Plugin instance id'), file: str('User preset file') }, ['id', 'file'])],
  ['vst_relocate', 'Update a missing plugin bundle path.', obj({ id: str('Plugin instance id'), path: str('New .vst3 bundle path') }, ['id', 'path'])],
  ['vst_editor', 'Open a native plugin window; returns only after host readiness. State is saved when it closes.', obj({ id: str('Plugin instance id') }, ['id'])],
  ['vst_editor_close', 'Close a plugin window and wait for its state to be saved.', obj({ id: str('Plugin instance id') }, ['id'])],
  ['live_status', 'List native live audition helpers.', obj({})],
  ['live_note', 'Send a MIDI note on/off through a track native chain. velocity is 0–1. live:false means no native sound was played. Use daw_browser_note for the built-in browser synth.', obj({ lane: str('MIDI track id'), key: integer('MIDI key'), on: bool('Note on (true) or off (false)'), velocity: num('Normalized velocity 0–1', { minimum: 0, maximum: 1 }), channel: integer('MIDI channel', 0, 15) }, ['lane', 'key', 'on'])],
  ['live_panic', 'Release all held notes in native helpers and plugin windows.', obj({ lane: str('Optional track id') })],
  ['live_stop', 'Stop native live helpers and return any capture paths.', obj({ lane: str('Optional track id') })],
  ['browser_status', 'Read the connected controller browser, settings, device inventory, selection and last acknowledged command. No device permission is requested.', obj({})],
  ['settings_get', 'Request fresh settings and device capabilities from the controller browser.', obj({})],
  ['settings_set', 'Apply browser audio/recording/MIDI/interface preferences and await acknowledgement. Browser permission errors are reported.', obj({ settings: { type: 'object' } }, ['settings'])],
  ['ui_set', 'Control selection, editor tab, library visibility, zoom, snap and video-preview layout; await browser acknowledgement.', obj({ select: str('Track or clip id'), deck: str('Editor tab; video opens the video preview window docked in the editor area', { enum: ['track', 'piano', 'mixer', 'video'] }), library: bool('Show left column'), zoom: num('Timeline zoom', { minimum: 1, maximum: 80 }), snap: num('Beat grid', { enum: [0, 0.125, 0.25, 0.5, 1, 2, 4] }), leftPane: str('Video preview window: preview shows it docked in the editor area, library hides it', { enum: ['library', 'preview'] }), videoRatio: str('Preview ratio', { enum: ['auto', '16:9', '9:16', '4:3', '1:1', '21:9', '2.39:1'] }), videoFit: str('Fit mode', { enum: ['contain', 'cover'] }), libraryWidth: integer('Left-column width in pixels', 220, 1100) })],
  ['browser_note', 'Send a note on/off to the selected browser instrument track, including note recording. Requires a connected browser with unlocked audio.', obj({ lane: str('MIDI track id'), key: integer('MIDI key'), on: bool('Note on or off'), velocity: integer('MIDI velocity', 1, 127) }, ['lane', 'key', 'on'])],
  ['browser_panic', 'Release notes in the controller browser and its native live helpers.', obj({})],
];
TOOLS.push(...extraTools.map(([name, description, inputSchema]) => ({ name: `daw_${name}`, description, inputSchema })));

const noteSchema = obj({ at: num('Start', { minimum: 0 }), dur: num('Duration', { exclusiveMinimum: 0 }), key: integer('MIDI key'), velocity: integer('MIDI velocity', 1, 127), channel: integer('MIDI channel', 0, 15) }, ['at', 'dur', 'key']);
const settingsSchema = obj({ outputId: { type: 'string' }, inputId: { type: 'string' }, channels: integer('Audio channels', 1, 2), monitor: bool('Monitor input'), latencyMs: { type: ['number', 'null'], minimum: 0, maximum: 500 }, countIn: integer('Count-in bars', 0, 2), clickWhileRecording: bool('Recording click'), quantizeRecord: num('Beat grid', { enum: [0, 0.125, 0.25, 0.5, 1, 2, 4] }), midi: bool('Enable MIDI'), midiInputs: { type: 'object', additionalProperties: { type: 'boolean' } }, theme: str('Theme', { enum: ['auto', 'light', 'dark'] }), autoScroll: bool('Follow playhead'), hints: bool('Show hints'), keyboardOctave: integer('Typing keyboard octave', 1, 5) });
export { settingsSchema };
const readonly = new Set(['status', 'project', 'project_snapshot', 'notes_get', 'capabilities', 'doctor', 'recent', 'browse', 'instruments', 'plan', 'wait_ready', 'check', 'analyze', 'vst_library', 'vst_presets', 'vst_describe', 'live_status', 'browser_status', 'settings_get']);
for (const tool of TOOLS) {
  const name = tool.name.slice(4), p = tool.inputSchema.properties;
  if (p.bpm) Object.assign(p.bpm, { minimum: 30, maximum: 300 });
  if (p.bars) Object.assign(p.bars, { type: 'integer', minimum: 1, maximum: 512 });
  if (p.gain) Object.assign(p.gain, { minimum: -60, maximum: name === 'master' ? 6 : 12 });
  if (p.pan) Object.assign(p.pan, { minimum: -1, maximum: 1 });
  if (p.target_lufs) Object.assign(p.target_lufs, { minimum: -24, maximum: -9 });
  if (p.ceiling) Object.assign(p.ceiling, { minimum: -6, maximum: -0.1 });
  if (['notes_set', 'clip_new'].includes(name)) { p.notes = { type: 'array', maxItems: 10000, items: noteSchema }; p.unit = str('Note timing unit', { enum: ['seconds', 'beats'] }); }
  if (['note_add', 'note_update'].includes(name)) { for (const k of ['at', 'dur', 'key', 'velocity', 'channel']) p[k] = noteSchema.properties[k]; }
  if (p.index) p.index = integer('Note index', 0, 100000);
  if (p.indexes) Object.assign(p.indexes, { minItems: 1, uniqueItems: true, items: integer('Note index', 0, 100000) });
  if (p.ids) Object.assign(p.ids, { minItems: 1, uniqueItems: true, items: str('Clip id') });
  if (p.plugins) Object.assign(p.plugins, { minItems: 1 });
  if (name === 'settings_set') p.settings = settingsSchema;
  if (!readonly.has(name) && !['serve', 'open', 'new', 'demo', 'score_video', 'browser_note', 'browser_panic', 'settings_set', 'ui_set'].includes(name)) p.expected_revision ??= integer('Optional revision precondition; stale edits fail with REVISION_CONFLICT', 0, Number.MAX_SAFE_INTEGER);
  tool.annotations = { readOnlyHint: readonly.has(name), destructiveHint: !readonly.has(name), openWorldHint: false };
}

/** Shared entry point for CLI and MCP. Validation precedes server startup and any mutation. */
export async function callTool(name, args = {}, client = new DawClient()) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new EngineError(`Unknown tool ${name}`, { code: 'UNKNOWN_TOOL' });
  validate(tool.inputSchema, args);
  const { expected_revision, ...a } = args;
  const scoped = expected_revision === undefined ? client : Object.create(client);
  scoped.expectedRevision = expected_revision;
  return executeTool(name, a, scoped);
}

async function projectJSON(client) {
  if (client.server()) { const s = await client.api('GET', '/api/status'); if (!s.open) throw new EngineError('No project is open.'); return s.project; }
  return (await client.command(['state'])).state;
}
function bpmOf(project) { return project?.bpm || 120; }
function ensureNoteUnits(notes, unit, bpm) { const f = unit === 'beats' ? 60 / bpm : 1; return notes.map((n) => ({ at: n.at * f, dur: n.dur * f, key: n.key, velocity: n.velocity ?? 96, channel: n.channel ?? 0 })); }

async function executeTool(name, a, client) {
  const viaServer = async () => { await client.ensureServer({ open: false }); return client.api('GET', '/api/status'); };
  switch (name) {
    case 'daw_capabilities': return { version: VERSION, tools: TOOLS.map((t) => t.name), laneTypes: ['audio', 'midi', 'video'], units: { project: 'seconds', notes: 'seconds or beats', loop: 'beats', gain: 'dB', liveVelocity: '0–1', noteVelocity: '1–127' }, concurrency: 'serialized edits, optional expected_revision, atomic batch', limitations: ['MP4 score previews require one untrimmed video starting at zero', 'projects with VST3 plugins play through the native helper on the system default output (master effects included); projects without plugins play in the browser, where master VST effects are export-only', 'microphone, MIDI devices and browser audio require browser permission', 'native VST host requires macOS', 'one controller browser per server'] };
    case 'daw_doctor': { await client.ensureServer(); return client.api('GET', '/api/doctor'); }
    case 'daw_close': return client.api('POST', '/api/close');
    case 'daw_recent': { await client.ensureServer(); return client.api('GET', '/api/recent'); }
    case 'daw_browse': { await client.ensureServer(); return client.api('GET', `/api/browse${a.dir ? '?dir=' + encodeURIComponent(path.resolve(a.dir)) : ''}`); }
    case 'daw_instruments': { await client.ensureServer(); return client.api('GET', '/api/instruments'); }
    case 'daw_project_snapshot': { await viaServer(); return client.api('GET', '/api/project'); }
    case 'daw_project_replace': { await viaServer(); return client.api('PUT', '/api/project', { project: a.project, label: a.label }); }
    case 'daw_rename': { await viaServer(); return client.api('POST', '/api/name', a); }
    case 'daw_track_move': { await viaServer(); return client.api('POST', `/api/lane/${encodeURIComponent(a.id)}/move`, { before: a.before }); }
    case 'daw_batch': { await viaServer(); return client.api('POST', '/api/batch', a); }
    case 'daw_prepare': { await viaServer(); return client.api('POST', '/api/prepare'); }
    case 'daw_plan': { await viaServer(); return client.api('GET', '/api/plan'); }
    case 'daw_wait_ready': {
      const until = Date.now() + (a.timeout_ms ?? 30000);
      do {
        const s = await client.api('GET', '/api/status');
        if (!s.open) throw new EngineError('No project open');
        const needsFreeze = s.project.lanes.some((l) => l.plugins?.some((p) => !p.bypass));
        if (s.lastError) throw new EngineError(s.lastError.message, { code: 'PREPARATION_FAILED' });
        if (needsFreeze && s.freeze?.unavailable) throw new EngineError('Native host unavailable for VST playback', { code: 'HOST_UNAVAILABLE' });
        if (s.plan?.revision === s.structuralRevision && !s.preparing && (!needsFreeze || (!s.freeze.busy && s.freeze.revision === s.structuralRevision))) return { ready: true, revision: s.revision, structuralRevision: s.structuralRevision, plan: s.plan, freeze: s.freeze };
        await new Promise((r) => setTimeout(r, 100));
      } while (Date.now() < until);
      throw new EngineError('Timed out waiting for audio preparation', { code: 'TIMEOUT' });
    }
    case 'daw_vst_presets': { await viaServer(); return client.api('GET', `/api/vst/presets/${encodeURIComponent(a.id)}`); }
    case 'daw_vst_describe': { await viaServer(); return client.api('POST', '/api/vst/describe', a); }
    case 'daw_vst_parameters_set': { await viaServer(); return client.api('POST', '/api/vst/parameters', a); }
    case 'daw_vst_probe': { await viaServer(); return client.api('POST', '/api/vst/probe', a); }
    case 'daw_vst_preset_apply': case 'daw_vst_preset_save': case 'daw_vst_preset_delete': case 'daw_vst_relocate': {
      await viaServer(); const action = { daw_vst_preset_apply: 'preset', daw_vst_preset_save: 'savePreset', daw_vst_preset_delete: 'deletePreset', daw_vst_relocate: 'relocate' }[name];
      return client.api('PATCH', `/api/vst/plugin/${encodeURIComponent(a.id)}`, { action, file: a.file, name: a.name, path: a.path ? path.resolve(a.path) : undefined });
    }
    case 'daw_vst_editor': { await viaServer(); return client.api('POST', `/api/vst/editor/${encodeURIComponent(a.id)}`); }
    case 'daw_vst_editor_close': { await viaServer(); return client.api('POST', `/api/vst/editor/${encodeURIComponent(a.id)}/close`); }
    case 'daw_live_status': { await viaServer(); return client.api('GET', '/api/live'); }
    case 'daw_live_note': { await viaServer(); return client.api('POST', '/api/live/note', a); }
    case 'daw_live_panic': { await viaServer(); return client.api('POST', '/api/live/panic', a); }
    case 'daw_live_stop': { await viaServer(); return client.api('POST', '/api/live/stop', a); }
    case 'daw_browser_status': { await client.ensureServer(); return client.api('GET', '/api/browser'); }
    case 'daw_settings_get': case 'daw_settings_set': case 'daw_ui_set': case 'daw_browser_note': case 'daw_browser_panic': {
      await viaServer(); const kind = { daw_settings_get: 'snapshot', daw_settings_set: 'settings', daw_ui_set: 'ui', daw_browser_note: 'note', daw_browser_panic: 'panic' }[name];
      return client.api('POST', '/api/browser/command', { kind, args: a });
    }
    case 'daw_status': {
      const s = await client.status();
      if (!s.running) return { running: false, hint: 'Use daw_score_video for a new cut or daw_open for an existing project. Both start the service automatically.', engine: s.engine };
      const t = s.transport || {};
      return { running: true, url: s.url, revision: s.revision, structuralRevision: s.structuralRevision, browserConnected: s.clients > 0, nativePlayback: !!s.player?.active, project: s.open ? { path: s.path, name: s.project.name, bpm: s.project.bpm, bars: s.project.bars, duration: formatSeconds(s.project.bars * 240 / s.project.bpm), tracks: s.project.lanes.map((l) => ({ id: l.id, type: l.type, name: l.name, gain: l.gain, pan: l.pan, muted: l.muted, solo: l.solo, plugins: (l.plugins || []).map((p) => ({ id: p.id, name: p.name, instrument: p.instrument, bypass: p.bypass })) })), clips: s.project.regions.map((r) => ({ id: r.id, lane: r.lane, type: r.type, name: r.name, at: r.at, dur: r.dur, loop: r.loop, notes: r.notes?.length, instrument: r.instrument })), loop: s.project.loop, master: s.project.master } : null, transport: { ...t, playing: !!t.playing, position: t.position || 0, positionLabel: formatSeconds(t.position || 0) }, status: s.status, preparing: s.preparing, canUndo: s.canUndo, canRedo: s.canRedo };
    }
    case 'daw_serve': { const info = await client.ensureServer({ open: a.open_browser === true }); return { url: info.url, opened: a.open_browser === true }; }
    case 'daw_open': { const r = await client.open(a.path, { browser: !!a.open_browser }); return { path: r.path, name: r.project?.name, url: client.server().url }; }
    case 'daw_new': { await client.ensureServer(); const r = await client.api('POST', '/api/new', { dir: a.dir ? path.resolve(a.dir) : undefined, name: a.name, bpm: a.bpm, bars: a.bars }); return { path: r.path, name: r.project?.name, url: client.server().url }; }
    case 'daw_demo': {
      await client.ensureServer();
      const body = a.video ? { fresh: true, video: true } : { fresh: !!a.fresh };
      const r = await client.api('POST', '/api/demo', body);
      return { path: r.path, name: r.project?.name, url: client.server().url };
    }
    case 'daw_score_video': {
      if (!path.isAbsolute(a.path) || a.path.includes('\0')) throw new EngineError('Provide the absolute path of a local video file.', { code: 'INVALID_ARGUMENTS' });
      const { url } = await client.ensureServer();
      return { ...await client.api('POST', '/api/score/file', { path: a.path }), url };
    }
    case 'daw_project': return projectJSON(client);
    case 'daw_track_add': { const s = await viaServer(); if (!s.open) throw new EngineError('No project open'); return (await client.api('POST', '/api/lane', { type: a.type, name: a.name })).lane; }
    case 'daw_track_set': { await viaServer(); const { id, ...fields } = a; return client.api('PATCH', `/api/lane/${encodeURIComponent(id)}`, fields); }
    case 'daw_track_remove': { await viaServer(); await client.api('DELETE', `/api/lane/${encodeURIComponent(a.id)}${a.force ? '?force=1' : ''}`); return { ok: true }; }
    case 'daw_track_instrument': {
      await viaServer();
      let instrument = a.instrument;
      if (!['soft-keys', 'warm-pad', 'round-bass'].includes(instrument)) {
        const lib = await client.api('GET', '/api/vst/library');
        const d = lib.library.find((x) => `${x.path}:${x.cid}` === instrument || x.name === instrument);
        if (!d || !d.instrument) throw new EngineError('Unknown instrument. Use soft-keys, warm-pad, round-bass or a VST3 instrument id from daw_vst_library.');
        instrument = d;
      }
      await client.api('POST', `/api/lane/${encodeURIComponent(a.id)}/instrument`, { instrument });
      return { ok: true };
    }
    case 'daw_import': { const s = await viaServer(); const r = await client.api('POST', '/api/import', { paths: [path.resolve(a.path)], kind: a.kind, lane: a.lane, at: parsePosition(a.at, bpmOf(s.project)) ?? 0, name: a.name }); return r.regions[0]; }
    case 'daw_clip_new': { const s = await viaServer(); const bpm = bpmOf(s.project); return (await client.api('POST', '/api/region/midi', { lane: a.lane, at: parsePosition(a.at, bpm) ?? 0, dur: parsePosition(a.dur, bpm), instrument: a.instrument, name: a.name, notes: a.notes ? ensureNoteUnits(a.notes, a.unit, bpm) : undefined })).region; }
    case 'daw_clip_set': { const s = await viaServer(); const bpm = bpmOf(s.project); const { id, ...fields } = a; if (fields.at !== undefined) fields.at = parsePosition(fields.at, bpm); if (fields.dur !== undefined) fields.dur = parsePosition(fields.dur, bpm); await client.api('PATCH', `/api/region/${id}`, fields); return { ok: true }; }
    case 'daw_clip_duplicate': { const s = await viaServer(); return (await client.api('POST', `/api/region/${encodeURIComponent(a.id)}/duplicate`, { at: parsePosition(a.at, bpmOf(s.project)) })).region; }
    case 'daw_clip_split': { const s = await viaServer(); return (await client.api('POST', `/api/region/${encodeURIComponent(a.id)}/split`, { at: parsePosition(a.at, bpmOf(s.project)) })).region; }
    case 'daw_clip_remove': { await viaServer(); await client.api('DELETE', `/api/region/${a.ids.join(',')}`); return { ok: true }; }
    case 'daw_notes_get': { const snapshot = await viaServer(); const p = snapshot.project; const r = p.regions.find((r) => r.id === a.clip); if (!r || r.type !== 'midi') throw new EngineError('Not a MIDI clip'); const beat = 60 / p.bpm; return { clip: r.id, revision: snapshot.revision, instrument: r.instrument, offset: r.offset, dur: r.dur, notes: r.notes.map((n, i) => ({ index: i, ...n, atBeats: +(n.at / beat).toFixed(4), durBeats: +(n.dur / beat).toFixed(4) })) }; }
    case 'daw_notes_set': { const s = await viaServer(); await client.api('PUT', `/api/region/${encodeURIComponent(a.clip)}/notes`, { notes: ensureNoteUnits(a.notes, a.unit, bpmOf(s.project)) }, { revision: s.revision }); return { ok: true, count: a.notes.length }; }
    case 'daw_note_add': { const s = await viaServer(); const r = s.project.regions.find((r) => r.id === a.clip); if (!r || r.type !== 'midi') throw new EngineError('MIDI clip not found'); const notes = [...r.notes, ...ensureNoteUnits([{ at: a.at, dur: a.dur, key: a.key, velocity: a.velocity, channel: a.channel }], a.unit, bpmOf(s.project))]; await client.api('PUT', `/api/region/${encodeURIComponent(a.clip)}/notes`, { notes, label: '添加音符' }, { revision: s.revision }); return { ok: true, index: notes.length - 1 }; }
    case 'daw_note_update': { const s = await viaServer(); const r = s.project.regions.find((r) => r.id === a.clip); if (!r || r.type !== 'midi') throw new EngineError('MIDI clip not found'); const notes = r.notes.map((n) => ({ ...n })); const n = notes[a.index]; if (!n) throw new EngineError('Note index out of range'); const f = a.unit === 'beats' ? 60 / bpmOf(s.project) : 1; if (a.at !== undefined) n.at = a.at * f; if (a.dur !== undefined) n.dur = a.dur * f; if (a.key !== undefined) n.key = a.key; if (a.velocity !== undefined) n.velocity = a.velocity; if (a.channel !== undefined) n.channel = a.channel; await client.api('PUT', `/api/region/${encodeURIComponent(a.clip)}/notes`, { notes }, { revision: s.revision }); return { ok: true }; }
    case 'daw_note_remove': { const s = await viaServer(); const r = s.project.regions.find((r) => r.id === a.clip); if (!r || r.type !== 'midi') throw new EngineError('MIDI clip not found'); if (a.indexes.some((i) => i >= r.notes.length)) throw new EngineError('Note index out of range'); const drop = new Set(a.indexes); await client.api('PUT', `/api/region/${encodeURIComponent(a.clip)}/notes`, { notes: r.notes.filter((_, i) => !drop.has(i)), label: '删除音符' }, { revision: s.revision }); return { ok: true }; }
    case 'daw_tempo': { await viaServer(); return client.api('POST', '/api/tempo', { bpm: a.bpm }); }
    case 'daw_length': { await viaServer(); return client.api('POST', '/api/bars', { bars: a.bars }); }
    case 'daw_loop': { await viaServer(); return client.api('POST', '/api/loop', a); }
    case 'daw_master': { await viaServer(); return client.api('POST', '/api/master', a); }
    case 'daw_play': { const s = await viaServer(); const r = await client.transport('play', { position: parsePosition(a.at, bpmOf(s.project)) }); return transportReport(r); }
    case 'daw_record': { const s = await viaServer(); if (a.track) { if (!s.project?.lanes.some((l) => l.id === a.track && ['audio', 'midi'].includes(l.type))) throw new EngineError('Recording needs an audio or MIDI track'); const selected = await client.api('POST', '/api/browser/command', { kind: 'ui', args: { select: a.track } }); if (!selected.executed) return selected; } const r = await client.transport('record', { position: parsePosition(a.at, bpmOf(s.project)) }); return { ...transportReport(r), recording: !!r.transport?.recording }; }
    case 'daw_pause': return transportReport(await client.transport('pause'));
    case 'daw_stop': return transportReport(await client.transport('stop'));
    case 'daw_seek': { const s = await viaServer(); return transportReport(await client.transport('seek', { position: parsePosition(a.position, bpmOf(s.project)) })); }
    case 'daw_metronome': return transportReport(await client.transport('metronome', { enabled: !!a.enabled }));
    case 'daw_select': { await viaServer(); return client.api('POST', '/api/browser/command', { kind: 'ui', args: { select: a.id } }); }
    case 'daw_undo': { await viaServer(); await client.api('POST', '/api/undo'); return { ok: true }; }
    case 'daw_redo': { await viaServer(); await client.api('POST', '/api/redo'); return { ok: true }; }
    case 'daw_export': { await viaServer(); const r = await client.api('POST', '/api/export', { output: a.output ? path.resolve(a.output) : undefined, stems: a.stems !== false, normalize: a.normalize, targetLufs: a.target_lufs, ceiling: a.ceiling }); const x = r.result; return { output: x.output, duration: formatSeconds(x.duration), lufs: x.analysis?.lufs, truePeakDbtp: x.analysis?.true_peak, loudnessRange: x.analysis?.lra, clipped: x.analysis?.true_peak != null && x.analysis.true_peak >= 0, normalized: x.normalized, stems: (x.stems || []).map((s) => s.file), hint: x.analysis?.true_peak >= 0 ? 'Mix reaches 0 dBFS; lower track or master gain and export again to avoid clipping.' : undefined }; }
    case 'daw_export_score': { await client.ensureServer(); return client.api('POST', '/api/export/score', a); }
    case 'daw_check': return client.command(['check', '--output', path.resolve(a.output)]);
    case 'daw_analyze': return engine(['analyze', path.resolve(a.path)]);
    case 'daw_vst_library': { await viaServer(); const r = await client.api('GET', `/api/vst/library${a.query ? `?query=${encodeURIComponent(a.query)}` : ''}`); return { host: r.host, plugins: r.library.map((d) => ({ id: `${d.path}:${d.cid}`, name: d.name, vendor: d.vendor, instrument: d.instrument, category: d.category, sfx: d.sfx })), installed: r.installed, hint: r.host ? undefined : 'VST3 helper not built; run scripts/install-web.sh on macOS.' }; }
    case 'daw_vst_scan': { await viaServer(); const r = await client.api('POST', '/api/vst/scan', { paths: a.paths }); return { found: r.found.map((d) => ({ id: `${d.path}:${d.cid}`, name: d.name, instrument: d.instrument })), failures: r.failures, total: r.library.length }; }
    case 'daw_effect_add': { await viaServer(); await client.api('POST', `/api/vst/chain/${encodeURIComponent(a.target)}`, { plugins: a.plugins, before: a.before }); return { ok: true }; }
    case 'daw_effect_set': { await viaServer(); await client.api('PATCH', `/api/vst/plugin/${encodeURIComponent(a.id)}`, { action: a.action, value: a.value, before: a.before }); return { ok: true }; }
    case 'daw_command': return client.command(a.args.map(String));
    default: throw new EngineError('Unknown tool');
  }
}
function transportReport(r) {
  return { ok: !!r.executed, accepted: !!r.accepted, executed: !!r.executed, native: !!r.native, commandId: r.commandId, reason: r.reason, browserConnected: r.clients > 0, playing: !!r.transport?.playing, position: r.transport?.position || 0, positionLabel: formatSeconds(r.transport?.position || 0), hint: r.native || r.clients > 0 ? undefined : 'No browser is connected: call daw_serve with open_browser=true first.' };
}
