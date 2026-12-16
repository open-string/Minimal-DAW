import test from 'node:test';
import assert from 'node:assert/strict';
import { intersectsClip, drawNote, resizeNotes, setNoteLengths, velocityFromY, velocityY } from '../web/js/piano-edit.js';
import { Engine, engine } from '../web/js/audio.js';
import { Recorder } from '../web/js/record.js';
import { liveNoteOn, liveNoteOff, liveAllOff, liveSustain } from '../web/js/live.js';
import { S } from '../web/js/state.js';
import { act } from '../web/js/api.js';

const clip = { offset: 3, dur: 4 };
const notes = [{ at: 3.5, dur: 1, key: 60, velocity: 80 }, { at: 6, dur: 0.75, key: 64, velocity: 100 }];
test('drawing in either direction preserves trimmed source offsets and snap', () => {
  const forward = drawNote(0.5, 2.07, 64, 96, clip, 0.25);
  assert.deepEqual(forward, drawNote(2.07, 0.5, 64, 96, clip, 0.25));
  assert.equal(forward.at, 3.5); assert.equal(forward.dur, 1.5);
});
test('drawing beyond a clip or MIDI range clamps to playable bounds', () => {
  const n = drawNote(5, 10, 150, 0, clip, 0.25);
  assert.equal(n.at + n.dur, 7); assert.ok(n.dur >= 0.01); assert.equal(n.key, 127); assert.equal(n.velocity, 1);
});
test('group end resize stops at the first clip boundary and preserves relative lengths', () => {
  const result = resizeNotes(notes, [0, 1], 3, 'end', clip);
  assert.equal(result[0].dur, 1.25); assert.equal(result[1].at + result[1].dur, 7);
  assert.equal(notes[0].dur, 1);
});
test('group start resize cannot move before the trimmed clip or invert a note', () => {
  const left = resizeNotes(notes, [0, 1], -2, 'start', clip);
  assert.equal(left[0].at, 3); assert.equal(left[0].at + left[0].dur, 4.5);
  const right = resizeNotes(notes, [0, 1], 10, 'start', clip, 0.125);
  assert.equal(right[1].dur, 0.125); assert.equal(right[0].at + right[0].dur, 4.5);
});
test('numeric lengths clamp each selected note without changing others', () => {
  const result = setNoteLengths(notes, [1], 5, clip);
  assert.deepEqual(result[0], notes[0]); assert.equal(result[1].dur, 1);
});
test('every velocity uses the same painted and draggable coordinate', () => {
  for (let v = 1; v <= 127; v++) assert.equal(velocityFromY(velocityY(v, 80), 80), v);
  assert.equal(velocityFromY(-100, 80), 127); assert.equal(velocityFromY(200, 80), 1);
});
test('releasing a preview before audio resumes never starts a stuck voice', async () => {
  const engine = new Engine(); let resume, created = false;
  engine.ensure = () => new Promise(resolve => { resume = resolve; });
  engine.ctx = { createGain() { created = true; throw new Error('Released voice must not be created'); } };
  const release = engine.startAudition(60); release(); resume(true); await Promise.resolve();
  assert.equal(created, false);
});
test('held preview voices release independently and release is idempotent', async () => {
  const stopped = [], engine = new Engine();
  const param = { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, setTargetAtTime() {}, cancelAndHoldAtTime() {} };
  engine.ensure = async () => true; engine.master = {};
  engine.ctx = { currentTime: 1, createGain: () => ({ gain: { ...param }, connect() {}, disconnect() {} }), createOscillator: () => ({ frequency: {}, connect() {}, start() {}, disconnect() {}, stop(t) { stopped.push(t); } }) };
  const c = engine.startAudition(60), e = engine.startAudition(64);
  await Promise.resolve(); c(); c(); assert.equal(stopped.length, 3); e(); assert.equal(stopped.length, 6);
});

test('trims exclude hidden source notes but preserve notes crossing a boundary', () => {
  assert.equal(intersectsClip({ at: 0, dur: 3 }, clip), false);
  assert.equal(intersectsClip({ at: 1, dur: 3 }, clip), true);
  assert.equal(intersectsClip({ at: 6, dur: 2 }, clip), true);
  assert.equal(intersectsClip({ at: 7, dur: 1 }, clip), false);
});

test('failure to connect a microphone releases every acquired track', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const stopped = [];
  const stream = { getAudioTracks: () => [{}], getTracks: () => [1, 2].map(id => ({ stop: () => stopped.push(id) })) };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: async () => stream } } });
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'navigator', previous); else delete globalThis.navigator; });
  const recorder = new Recorder({ workletReady: true, ctx: { audioWorklet: {}, sampleRate: 48000, createMediaStreamSource() { throw new Error('No input'); } } });
  await assert.rejects(recorder.start(), /No input/);
  assert.deepEqual(stopped, [1, 2]);
  assert.equal(recorder.stream, null);
});

test('releasing a live MIDI key during resume cannot sound a delayed note', async t => {
  let resume;
  const starts = [];
  t.mock.method(engine, 'ensure', () => new Promise(resolve => { resume = resolve; }));
  t.mock.method(engine.live, 'noteOn', key => starts.push(key));
  const pending = liveNoteOn(60);
  liveNoteOff(60); resume(true); await pending;
  assert.deepEqual(starts, []);
  const next = liveNoteOn(61);
  liveSustain(true); liveAllOff(); resume(true); await next;
  assert.deepEqual(starts, []);
  assert.equal(engine.live.sustain, false);
});

test('stopping a native count-in cancels both delayed play and remaining clicks', async t => {
  const previous = { project: S.project, player: S.player, freeze: S.freeze };
  t.after(() => Object.assign(S, previous));
  S.project = { bars: 8, bpm: 100 }; S.freeze = { native: true };
  const actions = [];
  t.mock.method(act, 'transport', async action => actions.push(action));
  const audio = new Engine();
  audio.ctx = { currentTime: 0 };
  let stopped = false;
  audio.clicks.add({ stop() { stopped = true; } });
  await audio.play(0, { ctxStart: 0.03 });
  audio.stop();
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.deepEqual(actions, ['stop']);
  assert.equal(stopped, true);
});

test('recording after the loop starts at the requested position', async t => {
  const previous = S.project;
  t.after(() => { S.project = previous; });
  S.project = { bars: 16, bpm: 120, loop: { enabled: true, start: 0, end: 4 } };
  const audio = new Engine();
  audio.ctx = { currentTime: 1 };
  audio.ensure = async () => true;
  await audio.startRecording({ lane: 'm1', kind: 'midi', position: 8 });
  assert.equal(audio.position(), 8);
  assert.equal(audio.segments[0].loopsBack, false);
});
