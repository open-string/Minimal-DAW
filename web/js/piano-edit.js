// Shared note bounds for pointer gestures and numeric editing. Times are source-relative seconds.
export const MIN_NOTE = 0.01;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round = (v) => +v.toFixed(6);

// A trim or split keeps the original MIDI source. Only notes that intersect
// the audible portion of this clip may be selected through its piano roll.
export function intersectsClip(note, { offset, dur }) {
  return note.at + note.dur > offset && note.at < offset + dur;
}

export function drawNote(anchor, end, key, velocity, { offset, dur }, step = 0) {
  const snap = (v) => step ? Math.round(v / step) * step : v;
  const left = clamp(snap(Math.min(anchor, end)), 0, Math.max(0, dur - MIN_NOTE));
  const right = clamp(snap(Math.max(anchor, end)), left + Math.min(MIN_NOTE, dur), dur);
  return { at: round(offset + left), dur: round(right - left), key: clamp(Math.round(key), 0, 127), velocity: clamp(Math.round(velocity), 1, 127), channel: 0 };
}

export function resizeNotes(notes, ids, delta, edge, { offset, dur }, minimum = MIN_NOTE) {
  const selected = ids.map(i => notes[i]).filter(Boolean);
  if (!selected.length) return notes.map(n => ({ ...n }));
  let lo, hi;
  if (edge === 'start') {
    lo = Math.max(...selected.map(n => offset - n.at));
    hi = Math.min(...selected.map(n => n.dur - Math.min(minimum, n.dur)));
  } else {
    lo = Math.max(...selected.map(n => Math.min(minimum, n.dur) - n.dur));
    hi = Math.min(...selected.map(n => offset + dur - n.at - n.dur));
  }
  const d = lo <= hi ? clamp(delta, lo, hi) : 0;
  const set = new Set(ids);
  return notes.map((n, i) => !set.has(i) ? { ...n } : edge === 'start'
    ? { ...n, at: round(n.at + d), dur: round(n.dur - d) }
    : { ...n, dur: round(n.dur + d) });
}

export function setNoteLengths(notes, ids, seconds, { offset, dur }) {
  const selected = new Set(ids);
  return notes.map((n, i) => selected.has(i)
    ? { ...n, dur: round(clamp(seconds, Math.min(MIN_NOTE, Math.max(0.001, offset + dur - n.at)), Math.max(0.001, offset + dur - n.at))) }
    : { ...n });
}

export const velocityFromY = (y, height) => clamp(Math.round((height - 8 - y) / (height - 20) * 126 + 1), 1, 127);
export const velocityY = (velocity, height) => height - 8 - (velocity - 1) / 126 * (height - 20);
