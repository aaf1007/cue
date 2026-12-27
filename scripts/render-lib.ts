import {recordingSources} from '../shared/visuals.ts';
// Shared by the still scripts: a media server for a videos/ folder, bundles, and Chrome settings.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {cachedBundle} from '../server/bundle.ts';
import {matteUrls} from '../server/mattes.ts';
import {picturesOf} from '../shared/cards.ts';
import {scenePictures} from '../shared/motionTimeline.ts';
import {VIDEO_EXT, renderSource} from '../server/media.ts';
import {VIDEOS, mediaUrl, same} from '../server/paths.ts';
import type {Clip, EditDoc} from '../shared/types.ts';

// System Chrome, as in server/render.ts (the bundled headless shell hangs on this Mac).
export const browserOpts = {
  browserExecutable: process.env.STUDIO_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  chromeMode: 'chrome-for-testing' as const,
};

const TYPES: Record<string, string> = {'.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.jpg': 'image/jpeg', '.png': 'image/png'};

// Serves <videos>/<project>/<file> at /media/<project>/<file> on a free local port, with ranges.
export async function serveVideos(videos: string): Promise<{origin: string; close: () => void}> {
  const server = http.createServer((req, res) => {
    // mediaUrl encodes each path segment with encodeURIComponent; a bad escape is a 404.
    let rel: string[] = [];
    try {
      rel = (req.url ?? '').split('?')[0].split('/').map(decodeURIComponent);
    } catch {}
    const m = rel.length >= 4 && rel[0] === '' && rel[1] === 'media' && rel[2] ? [rel[2], rel.slice(3).join('/')] : null;
    const abs = m && m[1] ? path.resolve(videos, m[0], m[1]) : '';
    if (!m || !abs.startsWith(path.resolve(videos) + path.sep) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      res.writeHead(404).end();
      return;
    }
    const size = fs.statSync(abs).size;
    const type = TYPES[path.extname(abs).toLowerCase()] ?? 'application/octet-stream';
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? '');
    if (range) {
      const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
      res.writeHead(206, {'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1});
      fs.createReadStream(abs, {start, end}).pipe(res);
    } else {
      res.writeHead(200, {'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': size});
      fs.createReadStream(abs).pipe(res);
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as {port: number}).port;
  return {origin: `http://127.0.0.1:${port}`, close: () => server.close()};
}

const RAW = /^raw\/[^/]+$/i;
const stem = (file: string): string => path.basename(file).replace(/\.[^.]+$/, '');

// In a separate videos/ folder, use the recording whenever it exists. If it's gone, an archived
// mezz/<name>.mp4 stands in, unless another recording (on disk or in the edit) shares that name.
function separateSource(root: string, src: string, clips: Clip[]): string {
  if (!RAW.test(src) || fs.statSync(path.join(root, src), {throwIfNoEntry: false})) return src;
  const mezz = `mezz/${stem(src)}.mp4`;
  const copy = fs.statSync(path.join(root, mezz), {throwIfNoEntry: false});
  if (!copy?.isFile() || !copy.size) return src;
  const rawDir = path.join(root, 'raw');
  const onDisk = fs.existsSync(rawDir) ? fs.readdirSync(rawDir).filter((file) => VIDEO_EXT.test(file)) : [];
  const inEdit = [...recordingSources({clips})].filter(name => RAW.test(name)).map(name => path.basename(name));
  const key = (file: string): string => stem(file).normalize('NFC').toLowerCase();
  const sharing = [...onDisk, ...inEdit].filter((file) => key(file) === key(src));
  return new Set(sharing.map((file) => file.normalize('NFC'))).size === 1 ? mezz : src;
}

// What a render reads for each clip. The configured library makes the same choice as an export
// (server/media.ts); any other folder is judged only by its own files.
export async function renderUrls(videos: string, project: string, edit: EditDoc, origin: string): Promise<Record<string, string>> {
  const configured = same(videos, VIDEOS);
  const pictures = [...picturesOf(edit.texts).map(({src}) => src), ...scenePictures(edit)];
  const urls: Record<string, string> = Object.fromEntries(pictures.map(src => [src, mediaUrl(project, src, origin)]));
  for (const src of recordingSources(edit)) {
    if (Object.hasOwn(urls, src)) continue;
    const rel = configured ? await renderSource(project, src) : separateSource(path.join(videos, project), src, edit.clips);
    urls[src] = mediaUrl(project, rel, origin);
  }
  return configured ? {...urls, ...await matteUrls(project, edit, origin)} : urls; // elsewhere, backdrops are left out
}

// Reused while the composition code is unchanged (server/bundle.ts).
export const bundleOf = (studioDir: string) => cachedBundle(studioDir);

// Runs fn over items with at most n at a time.
export async function pool<T>(items: T[], n: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({length: Math.min(n, items.length)}, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}
