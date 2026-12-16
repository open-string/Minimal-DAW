import test from 'node:test';
import assert from 'node:assert/strict';
import { measureProbe } from '../server/vst-control.mjs';
import { sfxSemantics } from '../server/vst-semantics.mjs';
test('probe measurement distinguishes silence, high frequency and antiphase stereo', () => {
  const silent = measureProbe(Buffer.alloc(48000 * 8));
  assert.equal(silent.silent, true); assert.equal(silent.onset_s, null); assert.equal(silent.sample_peak_dbfs, null);
  const tone = Buffer.alloc(48000 * 8);
  for (let i = 4800; i < 9600; i++) { const v = .5 * Math.sin(2 * Math.PI * 6000 * i / 48000); tone.writeFloatLE(v, i * 8); tone.writeFloatLE(-v, i * 8 + 4); }
  const m = measureProbe(tone);
  assert.ok(Math.abs(m.onset_s - .1) < .0001);
  assert.ok(Math.abs(m.effective_duration_s - .1) < .0001);
  assert.ok(Math.abs(m.sample_peak_dbfs + 6.0206) < .001);
  assert.ok(Math.abs(m.spectral_centroid_hz - 6000) < 10);
  assert.ok(m.energy_above_4khz_ratio > .99);
  assert.equal(m.tail_may_be_truncated, false);
});
test('unknown plugins do not inherit guessed trigger behavior', () => {
  assert.equal(sfxSemantics({ name: 'OpenSound Tick', cid: 'UNKNOWN' }).known, false);
  assert.equal(sfxSemantics({ name: 'OpenSound Tick', cid: '4F70656E536F756E645469636B303031' }, []).known, false);
});
