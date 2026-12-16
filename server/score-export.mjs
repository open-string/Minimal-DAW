// Render a private manifest and cache. The active project, including its
// video soundtrack, remains available exactly as it was before the export.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { engine, EngineError } from './engine.mjs';
import { renderScorePreview } from './score-preview.mjs';

function musicSnapshot(project, root, ids) {
  if (!project.regions.some(r => r.type === 'video')) {
    throw new EngineError('Open a video project to export its score.', { code: 'VIDEO_REQUIRED' });
  }
  const selected = project.lanes.filter(l => ids ? ids.includes(l.id) : l.type === 'midi');
  if ((ids && selected.length !== ids.length) || selected.some(l => !['midi', 'audio'].includes(l.type))) {
    throw new EngineError('music_tracks must contain only existing MIDI or audio track IDs.', { code: 'INVALID_ARGUMENTS' });
  }
  // Soloing the picture or dialogue for review must not silence the score.
  const solo = selected.some(l => l.solo);
  const populated = new Set(project.regions.filter(r => r.type === 'audio' ||
    (r.type === 'midi' && r.notes.length)).map(r => r.lane));
  const lanes = selected.filter(l => !l.muted && (!solo || l.solo) && populated.has(l.id));
  if (!lanes.length) {
    throw new EngineError('No audible music tracks. Add MIDI notes or select audio tracks with music_tracks.', { code: 'NO_MUSIC' });
  }
  const keep = new Set(lanes.map(l => l.id));
  const regions = project.regions.filter(r => r.type !== 'video' && keep.has(r.lane))
    .map(r => r.src ? { ...r, src: path.resolve(root, r.src) } : r);
  return { ...project, lanes, regions };
}

export async function exportScore(session, { music_tracks, directory: parent, stems, video_preview }) {
  session.assertDiskCurrent();
  const { file: projectPath, root, revision } = session;
  const project = structuredClone(session.project);
  const score = musicSnapshot(project, root, music_tracks);
  parent ??= path.join(root, 'exports');
  if (!path.isAbsolute(parent) || parent.includes('\0')) {
    throw new EngineError('Provide an absolute directory for the score.', { code: 'INVALID_ARGUMENTS' });
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'minimal-daw-score-'));
  let directory;
  try {
    const file = path.join(work, 'soundframes.json');
    fs.writeFileSync(file, JSON.stringify(score), { mode: 0o600, flag: 'wx' });
    try {
      fs.mkdirSync(parent, { recursive: true });
      directory = fs.mkdtempSync(path.join(parent, 'score-'));
    } catch (error) {
      throw new EngineError(`Cannot create the score directory: ${error.message}`, { code: 'OUTPUT_DIRECTORY' });
    }
    const output = path.join(directory, 'score.wav');
    const rendered = await engine(['render', '--output', output, ...(stems ? ['--stems'] : [])], { project: file });
    const { passed, analysis, ...checks } = await engine(['check', '--output', output], { project: file });
    session.assertDiskCurrent();
    checks.audible = Number.isFinite(analysis.true_peak);
    const result = {
      output, durationSeconds: rendered.duration, stems: rendered.stems.map(s => s.file),
      lufs: analysis.lufs, truePeakDbtp: analysis.true_peak, passed: passed && checks.audible, checks,
      projectPath, revision, musicTracks: score.lanes.map(l => l.id),
    };
    if (video_preview && result.passed) {
      try {
        Object.assign(result, await renderScorePreview({ project, root, output, directory }));
      } catch (error) {
        // The verified WAV is still usable if preview encoding fails.
        result.videoError = error.message;
        result.passed = false;
      }
    }
    return result;
  } catch (error) {
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
