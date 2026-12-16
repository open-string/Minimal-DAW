// Assemble a complete project before switching the active session. A bad video
// must not open a blank project or replace a previous take with the same name.
import fs from 'node:fs';
import path from 'node:path';
import { engine, putProject, EngineError } from './engine.mjs';
import { PROJECTS_DIR, ROOT } from './util.mjs';
import { writeDemo } from './demo.mjs';

export async function createScore({ filename, data, sourcePath } = {}) {
  const demo = data === undefined && sourcePath === undefined;
  if (sourcePath !== undefined) {
    if (typeof sourcePath !== 'string' || !path.isAbsolute(sourcePath) || sourcePath.includes('\0')) {
      throw new EngineError('Provide the absolute path of a local video file.', { code: 'INVALID_ARGUMENTS' });
    }
    if (!fs.statSync(sourcePath, { throwIfNoEntry: false })?.isFile()) {
      throw new EngineError('Video file not found.', { code: 'VIDEO_NOT_FOUND' });
    }
    filename = path.basename(sourcePath);
  }
  const extension = demo ? '.mp4' : path.extname(filename).toLowerCase();
  if (!['.mp4', '.m4v', '.mov', '.webm'].includes(extension)) {
    throw new EngineError('Choose an MP4, MOV, M4V or WebM video.');
  }
  const title = demo ? 'Sunday Sketch' : path.parse(filename).name
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim().replace(/^[.\s-]+/, '').slice(0, 60) || 'Video';
  const name = title + ' · Score';
  fs.mkdirSync(PROJECTS_DIR, { recursive: true });
  const stage = fs.mkdtempSync(path.join(PROJECTS_DIR, '.score-'));
  try {
    const file = path.join(stage, 'soundframes.json');
    // Only a browser upload owns a temporary source. Pass local files directly
    // to the engine, which copies their contents into the staged assets folder.
    const upload = data !== undefined ? path.join(stage, 'picture' + extension) : null;
    const source = demo ? path.join(ROOT, 'docs/media/sunday-sketch.mp4') : sourcePath ?? upload;
    if (demo) writeDemo(stage, { scored: true });
    else {
      // Start at the slowest supported tempo to allow the full video length.
      await engine(['init', '--name', name, '--bpm', '30', '--bars', '1'], { project: file });
      if (upload) fs.writeFileSync(upload, data, { flag: 'wx' });
    }
    const p = (await engine(['state'], { project: file })).state;
    p.name = name;
    p.lanes.unshift({ id: 'v1', type: 'video', name: 'Video', gain: 0, pan: 0, muted: false, solo: false });
    await putProject(file, p);
    const { state } = await engine(['video', 'add', source, '--lane', 'v1', '--name', title], { project: file });
    if (!demo) {
      if (upload) fs.unlinkSync(upload);
      const seconds = state.regions[0].dur;
      state.bpm = Math.min(100, Math.floor(512 * 240 / seconds));
      state.bars = Math.min(512, Math.ceil(seconds * state.bpm / 240 - 1e-9));
      state.loop.end = Math.min(16, state.bars * 4);
      await putProject(file, state);
    }
    for (let i = 1; ; i++) {
      const dir = path.join(PROJECTS_DIR, i === 1 ? name : name + ' ' + i);
      if (fs.lstatSync(dir, { throwIfNoEntry: false })) continue;
      fs.renameSync(stage, dir);
      return path.join(dir, 'soundframes.json');
    }
  } catch (error) {
    fs.rmSync(stage, { recursive: true, force: true });
    throw error;
  }
}
