// Render the editable video demo and mux a viewing copy for the README.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const tmp = mkdtempSync(join(tmpdir(), 'sunday-sketch-'));
try {
  process.env.SOUNDFRAMES_PROJECTS = tmp;
  const { createScore } = await import('../server/score.mjs');
  const project = await createScore();
  const session = JSON.parse(readFileSync(project, 'utf8'));
  session.master.normalize = true;
  writeFileSync(project, JSON.stringify(session));
  const wav = join(tmp, 'mix.wav');
  const engine = (verb) => JSON.parse(execFileSync(join(root, 'core/target/release/soundframes'),
    [verb, '--project', project, '--output', wav, '--json'], { encoding: 'utf8' }));
  engine('render');
  const check = engine('check');
  if (!check.passed) throw new Error(JSON.stringify(check));
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', wav, '-map_metadata', '-1', '-c:a', 'libmp3lame',
    '-b:a', '192k', join(root, 'docs/media/sunday-sketch.mp3')]);
  // Leave room for AAC peaks after decoding the viewing copy.
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', join(root, 'docs/media/sunday-sketch.mp4'),
    '-i', wav, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-af', 'volume=-1.5dB', '-c:a', 'aac', '-b:a', '192k',
    '-map_metadata', '-1', '-movflags', '+faststart', join(root, 'docs/media/sunday-sketch-scored.mp4')]);
  console.log('Source WAV', check.analysis);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
