// A listening copy for a single intact picture. The editable mix and the original stay untouched.
import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { EngineError } from './engine.mjs';

const run = promisify(execFile);
function tool(name) {
  return process.env['SOUNDFRAMES_' + name.toUpperCase()] ||
    ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'].map(dir => path.join(dir, name)).find(existsSync) || name;
}
async function streams(file) {
  const { stdout } = await run(tool('ffprobe'), ['-v', 'error', '-show_streams', '-of', 'json', file],
    { timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
  const items = JSON.parse(stdout).streams;
  const video = items.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  if (!video) throw new EngineError('No picture stream in preview source.');
  return { video, audio: items.find(s => s.codec_type === 'audio') };
}

export async function renderScorePreview({ project, root, output, directory }) {
  const clips = project.regions.filter(r => r.type === 'video');
  const clip = clips[0];
  if (clips.length !== 1 || clip.at !== 0 || clip.offset !== 0 || clip.loop ||
      Math.abs(clip.dur - clip.source_duration) > 0.001) {
    throw new EngineError('MP4 preview needs one untrimmed video at 0 seconds. Use the exported music WAV with your edit.');
  }
  const file = realpathSync(path.resolve(root, clip.video));
  if (!file.startsWith(realpathSync(root) + path.sep + 'assets' + path.sep)) {
    throw new EngineError('The preview source must be in the project assets folder.');
  }
  const { video, audio } = await streams(file);
  const lane = project.lanes.find(l => l.id === clip.lane);
  const original = !!audio && !lane.muted;
  const duration = Number(video.duration) || clip.dur;
  const videoPath = path.join(directory, 'preview.mp4');
  // Render the reference soundtrack once. Keep room for speech in the listening copy.
  const mix = original
    ? '[0:a:0]aresample=48000,volume=' + (lane.gain + clip.gain) + 'dB[ref];' +
      '[1:a:0]volume=-12dB[score];[ref][score]amix=inputs=2:normalize=0:duration=longest'
    : '[1:a:0]volume=-1.5dB';
  const codec = video.codec_name === 'h264' && video.pix_fmt === 'yuv420p' ? ['-c:v', 'copy'] :
    ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-pix_fmt', 'yuv420p'];
  await run(tool('ffmpeg'), ['-nostdin', '-v', 'error', '-n', '-i', file, '-i', output,
    '-filter_complex', mix + ',alimiter=limit=0.8:level=0:latency=1,apad,atrim=duration=' + duration + '[out]',
    '-map', '0:' + video.index, '-map', '[out]', ...codec, '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '192k',
    '-map_metadata', '-1', '-map_chapters', '-1', '-movflags', '+faststart', videoPath], { timeout: 30 * 60 * 1000 });
  const result = await streams(videoPath);
  const videoDurationSeconds = Number(result.video.duration);
  if (!result.audio || !videoDurationSeconds || Math.abs(videoDurationSeconds - duration) > 0.1 ||
      !(Math.abs(Number(result.audio.duration) - videoDurationSeconds) <= 0.1)) {
    throw new EngineError('Could not verify picture and audio duration in the MP4 preview.');
  }
  return { videoPath, videoDurationSeconds, originalAudioIncluded: original };
}
