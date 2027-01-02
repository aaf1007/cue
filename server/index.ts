import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {watch} from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import {promisify} from 'node:util';
import {getKeptCut, keepCut, KeptCutError, listKeptCuts, removeKeptCut} from './keptCuts.ts';
import express from 'express';
import type {Request, Response} from 'express';
import {desktopHost, desktopMediaAllowed, reportDesktopExport, serveDesktopUI} from './desktop.ts';
import {allowDesktopMedia, editorMedia, readSpeech, registerDesktopRoutes, validateRecordingChanges} from './desktopRoutes.ts';
import {DesktopDamageError, desktopLibrary, importDesktopMedia, isImportedEdit, onDesktopRestriction, requireDesktopSource, requireDesktopVideo} from './desktopLibrary.ts';
import {withProjectWrite} from './desktopWrites.ts';
import type {DesktopVideo} from '../shared/desktopLibrary.ts';
import {invalidatePrivatePreviews} from './desktopStorage.ts';
import {DesktopExportConflict, desktopExportJobs, frozenExportMedia, recoverDesktopExports} from './desktopExports.ts';
import {registerDesktopTransfer} from './desktopTransfer.ts';
import {removedRecordingFile} from './desktopRemoval.ts';
import {assertSourcePrivacy, registerSourceAlias, registerSourcePrivacy, SourcePrivacyError} from './sourcePrivacy.ts';
import {registerFrameExport} from './frameExport.ts';
import {normalizeEdit, orderEdit, requireMotionSupport} from '../shared/texts.ts';
import {isExportFormat, type ExportFile} from '../shared/exports.ts';
import {timelineFrames, emptyEdit} from '../shared/types.ts';
import type {ProjectSummary, RenderStatus} from '../shared/types.ts';
import {CHAT_STUB, editHash as hash, runChat, turnFile} from './chat.ts';
import {currentCover, readCut} from './covers.ts';
import {VIDEO_EXT, frameTimes, importMedia, isSetAside, makeProxies, stopMediaPreviews} from './media.ts';
import {makeMatte} from './mattes.ts';
import {makePicture} from './pictureMaker.ts';
import {searchPictures, takePicture} from './pictureSearch.ts';
import {cutOut, importPicture, listPictures} from './pictures.ts';
import {discoverProviders, shutdownProviders} from './providers.ts';
import {requireRenderInputs} from './renderInputs.ts';
import {DESKTOP, HOST, PORT, STUDIO, VIDEOS, checkPort, projectPath} from './paths.ts';
import {startDesktopRender, startRender} from './render.ts';
import {cancelRender, renderStatus} from './renderJobs.ts';
import {registerTimelineMedia} from './timelineMedia.ts';
import {importAudio, studioSound} from './soundtrack.ts';
import {dictated} from './speech.ts';
import {downloadVoices, readAloud, voiceModel} from './voices.ts';
import {validate} from './validate.ts';
import {assertShareableExport, exportFiles, listExports, watchExportAccess} from './exports.ts';
import {currentShare, startShare, stopShare} from './share.ts';
import {getVersion, listVersions, versionNames, VERSION_LIMIT} from './versions.ts';

checkPort();
await fs.mkdir(VIDEOS, {recursive: true});

const app = express();
const server = http.createServer(app);
const desktopReady = DESKTOP ? desktopHost(app) : undefined;

// Local only: /api/chat runs the selected CLI, so refuse other hosts (DNS rebinding)
// and cross-site pages (CSRF).
if (!DESKTOP) {
  const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (!HOSTS.has(req.headers.host ?? '') || (origin && !HOSTS.has(origin.replace(/^https?:\/\//, '')))) {
      res.status(403).end('forbidden');
      return;
    }
    next();
  });
}
app.use(express.json({limit: '5mb'}));
if (DESKTOP) {
  await registerDesktopRoutes(app, {onRelink: preparePreview});
  registerDesktopTransfer(app, preparePreview);
  const library = await desktopLibrary();
  const locked = new Set(library.projects.filter(project => project.damage).map(project => project.id));
  for (const video of library.videos) {
    if (!video.damage && !locked.has(video.projectId)) recoverDesktopExports(video.id);
  }
}

// ---------- live events (SSE) ----------
const clients = new Set<Response>();
const broadcast = (event: object) => {
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const c of clients) c.write(data);
};
app.get('/api/events', (req, res) => {
  res.writeHead(200, {'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive'});
  res.write('retry: 1000\n\n');
  clients.add(res);
  req.on('close', () => clients.delete(res));
});
setInterval(() => broadcast({type: 'ping'}), 25000).unref();
if (DESKTOP) onDesktopRestriction(project => broadcast({type: 'protection', project}));


// One task at a time per key (a file, a project's history): the next starts when the last settles.
const queues = new Map<string, Promise<unknown>>();
function queued<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).then(fn, fn);
  queues.set(key, next.catch(() => {}));
  return next;
}

function writeVideo<T>(id: string, task: () => Promise<T>): Promise<T> {
  return withProjectWrite(id, () => {
    if (DESKTOP) requireDesktopVideo(id);
    return task();
  });
}

// History keeps the last 60 versions. One snapshot at a time per project, so two never prune the same
// oldest file. A file event with nothing new (the file written again as it is, or an APFS clone of the
// folder, which signals the original) adds no version.
const snapshot = (project: string, text: string) =>
  queued(`history:${project}`, async () => {
    const dir = projectPath(project, '.studio/history');
    await fs.mkdir(dir, {recursive: true});
    const files = await versionNames(project);
    const last = files.at(-1);
    if (last && (await fs.readFile(path.join(dir, last), 'utf8').catch(() => null)) === text) return;
    const stamp = Math.max(Date.now(), last ? Number(last.slice(5, -5)) + 1 : 0);
    await writeAtomic(path.join(dir, `edit-${stamp}.json`), text);
    for (const f of files.slice(0, Math.max(0, files.length + 1 - VERSION_LIMIT))) await fs.rm(path.join(dir, f), {force: true});
  });

// A whole file or nothing: readers (the watcher, Claude, a render) never see half of it.
async function writeAtomic(file: string, text: string, expected?: string | null): Promise<string | null> {
  const tmp = file + '.' + randomUUID() + '.tmp';
  const handle = await fs.open(tmp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(text);
      if (DESKTOP) await handle.sync();
    } finally {
      await handle.close();
    }
    if (expected !== undefined) {
      // Preparing history and flushing the new cut can take time. Don't replace a newer external edit.
      const latest = await readDocument(file);
      if (latest === text) return null;
      if (latest !== expected) return latest === null ? '' : hash(latest);
    }
    await fs.rename(tmp, file);
    return null;
  } finally {
    await fs.rm(tmp, {force: true});
  }
}

async function readDocument(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

// Check the base and publish under one per-file lock. A closing tab may
// send the very same edit twice, which is safe even on a stale base.
function writeOnBase(project: string, text: string, base?: string): Promise<string | null> {
  const file = projectPath(project, 'edit.json');
  return queued(file, async () => {
    const current = await readDocument(file);
    if (current === text) return null;
    const now = current === null ? '' : hash(current);
    if (base != null && now !== base) return now;
    if (DESKTOP) {
      const edit = JSON.parse(text);
      await validateRecordingChanges(project, edit, current === null ? null : normalizeEdit(JSON.parse(current)).edit);
      await registerSourcePrivacy(project, edit);
      if (edit.clips.some((clip: {blur?: unknown[]}) => clip.blur?.length)) {
        await invalidatePrivatePreviews(project);
      }
      // A crash immediately after the rename must still leave a version to restore.
      if (current !== null) {
        try {
          await snapshot(project, current);
        } catch (cause) {
          throw new Error('Cue couldn’t keep the previous cut. Check free space and folder permissions, then save again.', {cause});
        }
      }
      requireDesktopVideo(project);
      return writeAtomic(file, text, current);
    }
    await writeAtomic(file, text);
    // The watcher only sees the new file. Also keep the cut from before the first edit
    // and intermediate saves made faster than the watcher's debounce.
    if (current !== null) {
      await snapshot(project, current).catch(e => console.error('Could not save the previous version:', e.message));
    }
    return null;
  });
}

// Watch edit.json files so changes made in other windows show up live.
const pending = new Map<string, NodeJS.Timeout>();
watch(VIDEOS, {recursive: true}, (_ev, filename) => {
  if (!filename) return;
  const rel = filename.toString();
  if (!/^[^/]+\/edit\.json$/.test(rel)) return;
  if (DESKTOP) {
    try {requireDesktopVideo(rel.split('/')[0]);} catch {return;}
  }
  clearTimeout(pending.get(rel));
  pending.set(rel, setTimeout(() => {
    pending.delete(rel);
    const name = rel.split('/')[0];
    void writeVideo(name, () => onEditFile(name, rel)).catch(error => {
      if (!(error instanceof DesktopDamageError)) console.error('Could not update saved versions:', error.message);
    });
  }, 150));
});

async function onEditFile(name: string, rel: string): Promise<void> {
  let text: string;
  try {
    text = await fs.readFile(projectPath(name, 'edit.json'), 'utf8');
    if (DESKTOP && isImportedEdit(name, text)) return;
    const doc = JSON.parse(text);
    if (DESKTOP) {
      const saved = normalizeEdit(doc).edit;
      await registerSourcePrivacy(name, saved);
      if (saved.clips.some(clip => clip.blur?.length)) {
        await invalidatePrivatePreviews(name);
      }
    }
  } catch {
    return; // gone, half-written or invalid JSON: wait for the next change
  }
  // The editors hear first: a snapshot that fails (a full disk) must not hide the change.
  broadcast({type: 'file', path: rel, hash: hash(text)});
  await snapshot(name, text);
}

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response) =>
  fn(req, res).catch((e) => res.status(e instanceof SourcePrivacyError || e instanceof DesktopExportConflict || e instanceof DesktopDamageError ? e.status : 400)
    .json({error: String(e?.message || e)}));

// ---------- projects ----------
const ls = (abs: string) => fs.readdir(abs).catch(() => [] as string[]);
const mtime = (abs: string) => fs.stat(abs).then((s) => s.mtimeMs, () => 0);

async function summarize(name: string): Promise<ProjectSummary | null> {
  const dir = path.join(VIDEOS, name);
  // No raw/ is an archived project; null is a raw/ that can't be read, so its originals are unknown.
  const originals = await fs.readdir(path.join(dir, 'raw')).then(
    (files): string[] | null => files.filter((f) => VIDEO_EXT.test(f)),
    (error: NodeJS.ErrnoException): string[] | null => (error.code === 'ENOENT' ? [] : null),
  );
  const cut = await readCut(readDocument(path.join(dir, 'edit.json')));
  const {edit} = cut;
  if (!edit && !(await mtime(path.join(dir, 'raw')))) return null; // not a video folder
  const thumbs = (await ls(path.join(dir, 'thumbs'))).filter((f) => f.endsWith('.jpg')).sort();
  // Only a thumbnail needs the earlier scans: the names of archived originals, and when one was replaced.
  const scans = originals && thumbs.length ? readDocument(path.join(dir, '.studio/probe.json')) : Promise.resolve(null);
  const cover = await currentCover(cut, thumbs, originals, scans, {
    stat: (file) => fs.stat(path.join(dir, file)),
    isSetAside: (file, size, setAside) => isSetAside(path.join(dir, file), size, setAside),
  });
  const renders = await Promise.all(
    (await exportFiles(path.join(dir, 'out')).catch(() => [] as ExportFile[])).map(({file, at}) => ({file, at})),
  );
  const render = renders[0] ?? null; // newest first
  const clips = edit?.clips.length ?? 0;
  return {
    name,
    hasEdit: !!edit,
    style: edit?.style ?? null,
    // The opening title (not a clip's own one further in), else the first title shown.
    coverTitle: edit?.texts.find((t) => t.kind === 'title' && !t.hidden && !t.clip) ?? edit?.texts.find((t) => t.kind === 'title' && !t.hidden) ?? null,
    clips,
    seconds: edit ? timelineFrames(edit) / edit.fps : 0,
    raw: originals?.length ?? 0,
    ...cover,
    render,
    updated: Math.max(await mtime(path.join(dir, 'edit.json')), render?.at ?? 0),
  };
}

// A project whose edit.json holds something that can't be summed up (a clip that is null) stays in the list, bare,
// so it can be opened and repaired, and the others still show.
const bareSummary = (name: string): ProjectSummary => ({
  name, hasEdit: true, style: null, coverTitle: null, clips: 0, seconds: 0, raw: 0, cover: null, render: null, updated: 0,
});

app.get('/api/projects', wrap(async (_req, res) => {
  if (DESKTOP) {
    const {projects, videos} = await desktopLibrary();
    const locked = new Set(projects.filter(project => project.damage).map(project => project.id));
    async function summary(video: DesktopVideo): Promise<ProjectSummary> {
      const {id} = video;
      if (video.damage || locked.has(video.projectId)) return bareSummary(id);
      const {edit} = await readCut(readDocument(projectPath(id, 'edit.json')));
      if (!edit) return bareSummary(id);
      const [output] = await listExports(id);
      const first = edit.clips[0]?.src;
      const source = first && (await editorMedia(id, edit, [])).media.find(row => row.src === first);
      return {
        ...bareSummary(id), style: edit.style ?? null, clips: edit.clips.length, raw: video.mediaIds.length,
        seconds: timelineFrames(edit) / edit.fps, render: output ?? null,
        cover: source ? source.thumb : null, coverRevision: source ? source.revision : undefined,
        updated: Math.max(video.createdAt, await mtime(projectPath(id, 'edit.json')), output?.at ?? 0),
      };
    }
    const summaries = await Promise.all(videos.map(video => summary(video).catch(() => bareSummary(video.id))));
    res.json(summaries);
    return;
  }
  const dirs = (await fs.readdir(VIDEOS, {withFileTypes: true})).filter((d) => d.isDirectory() && !d.name.startsWith('.'));
  const out = await Promise.all(dirs.map((d) => summarize(d.name).catch(() => bareSummary(d.name))));
  res.json(out.filter(Boolean));
}));

// Every finished movie in the project's out/ folder. Playing and downloading one goes through /media.
app.get('/api/project/:name/exports', wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store').json({exports: await listExports(String(req.params.name))});
}));

// One export for a phone on the same network, and where it is on this Mac.
app.get('/api/share', (_req, res) => void res.set('Cache-Control', 'no-store').json({share: currentShare()}));
app.delete('/api/share', (_req, res) => {
  stopShare();
  res.json({share: null});
});
app.post('/api/project/:name/share', wrap(async (req, res) => {
  res.json({share: await queued('share', () => startShare(String(req.params.name), String(req.body?.file ?? '')))});
}));
if (DESKTOP) app.post('/api/desktop/projects/:id/removed/:mediaId/reveal', wrap(async (req, res) => {
  const file = await removedRecordingFile(String(req.params.id), String(req.params.mediaId));
  await promisify(execFile)('/usr/bin/open', ['-R', file]);
  res.json({});
}));

app.post('/api/project/:name/show-in-finder', wrap(async (req, res) => {
  const {name} = req.params;
  const file = (await listExports(String(name))).find((one) => one.file === req.body?.file)?.file;
  if (!file) throw new Error('That export is not in this project any more.');
  await promisify(execFile)(DESKTOP ? '/usr/bin/open' : 'open', ['-R', projectPath(String(name), file)]);
  res.json({});
}));

if (!DESKTOP) app.post('/api/projects', wrap(async (req, res) => {
  const name = String(req.body?.name || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  const edit = projectPath(name, 'edit.json');
  await fs.mkdir(projectPath(name, 'raw'), {recursive: true});
  if (!(await fs.stat(edit).then(() => true, () => false))) {
    await fs.writeFile(edit, JSON.stringify(orderEdit(emptyEdit()), null, 2) + '\n');
  }
  res.json({name});
}));

app.get('/api/project/:name', wrap(async (req, res) => {
  const name = String(req.params.name);
  const text = await readDocument(projectPath(name, 'edit.json'));
  if (DESKTOP && text === null) throw new Error('The saved video is missing. Check its library folder before editing.');
  const h = text === null ? '' : hash(text);
  // Any version reads as version 2; warnings say what an old-style field turned into.
  const {edit, warnings} = normalizeEdit(text === null ? emptyEdit() : JSON.parse(text));
  const unreadable: string[] = [];
  const sources = await editorMedia(name, edit, unreadable);
  res.json({edit, warnings, hash: h, ...sources, unreadable});
}));

// Only the hash of edit.json as it is on disk ('' when there is none): what the editor checks after a
// file event, without reading the whole project (and its media) again.
app.get('/api/project/:name/hash', wrap(async (req, res) => {
  const text = await fs.readFile(projectPath(String(req.params.name), 'edit.json'), 'utf8').catch(() => null);
  res.json({hash: text == null ? '' : hash(text)});
}));

registerFrameExport(app);

app.get('/api/project/:name/versions', wrap(async (req, res) => {
  const project = String(req.params.name);
  const raw = await readDocument(projectPath(project, 'edit.json'));
  const current = raw == null ? emptyEdit() : normalizeEdit(JSON.parse(raw)).edit;
  res.json(await listVersions(project, current));
}));

app.get('/api/project/:name/versions/:stamp', wrap(async (req, res) => {
  res.json(await getVersion(String(req.params.name), String(req.params.stamp)));
}));

// Cuts saved by name, apart from the automatic history. Only the cut the editor has on screen is kept:
// if edit.json changed since (X-Base-Hash, as for a save), nothing is written.
app.get('/api/project/:name/kept', wrap(async (req, res) => {
  res.json(await listKeptCuts(String(req.params.name)));
}));

app.post('/api/project/:name/kept', wrap(async (req, res) => {
  const id = String(req.params.name);
  const cut = await writeVideo(id, () => keepCut(id, req.body?.name, req.get('X-Base-Hash')));
  if (!cut) return res.status(409).json({error: 'The cut changed, so nothing was saved. Reopen saved versions and try again.'});
  res.json(cut);
}));

// One named cut: gone, changed and damaged each answer with their own status.
const keptRoute = (fn: (req: Request, res: Response) => Promise<unknown>): ReturnType<typeof wrap> =>
  wrap((req, res) => fn(req, res).catch((error: unknown) => {
    if (!(error instanceof KeptCutError)) throw error;
    res.status(error.status).json({error: error.message});
  }));

app.get('/api/project/:name/kept/:stamp', keptRoute(async (req, res) => {
  res.json(await getKeptCut(String(req.params.name), String(req.params.stamp)));
}));

// X-Base-Hash: the named cut as it was listed. Removed only if its name and content are still those.
app.delete('/api/project/:name/kept/:stamp', keptRoute(async (req, res) => {
  const id = String(req.params.name);
  await writeVideo(id, () => removeKeptCut(id, String(req.params.stamp), req.body?.name, req.get('X-Base-Hash')));
  res.json({removed: true});
}));

app.put('/api/project/:name/edit', wrap(async (req, res) => {
  const name = String(req.params.name);
  validate(req.body);
  // X-Base-Hash: the version the editor started from. If edit.json changed since (Claude wrote it), the
  // save is refused, so the editor asks instead of overwriting. No header: overwrite ("Keep mine").
  const base = req.get('X-Base-Hash');
  const text = JSON.stringify(orderEdit(req.body), null, 2) + '\n';
  const now = await writeVideo(name, () => writeOnBase(name, text, base));
  if (now != null) return res.status(409).json({error: 'edit.json changed on disk since this edit started', hash: now});
  res.json({hash: hash(text)});
}));

app.post('/api/project/:name/import', wrap(async (req, res) => {
  const project = String(req.params.name);
  if (!req.is('application/octet-stream')) throw new Error('Upload a video file.');
  const filename = String(req.query.name ?? '');
  const upload = DESKTOP ? await importDesktopMedia(project, filename, req, {
    scope: req.query.scope === 'project' ? 'project' : 'video',
    onAlias: async (id, oldSrc, newSrc, proof) => {
      await registerSourceAlias(id, oldSrc, newSrc, proof);
      await invalidatePrivatePreviews(id);
    },
  })
    : {src: await queued('import:' + project, () => importMedia(project, filename, req))};
  preparePreview(project, upload.src);
  res.json(upload);
}));

function preparePreview(project: string, src?: string): void {
  void makeProxies(project, (msg, done, total) => broadcast({type: 'proxy', project, msg, done, total}), src)
    .catch(error => broadcast({type: 'proxy', project, msg: 'error: ' + error.message, done: 0, total: 0}));
}

app.get('/api/project/:name/frame-times', wrap(async (req, res) => {
  if (DESKTOP) await requireDesktopSource(String(req.params.name), String(req.query.src ?? ''));
  res.json({times: await frameTimes(String(req.params.name), String(req.query.src ?? ''))});
}));

for (const [route, kind] of [['soundtrack', 'music'], ['sounds', 'sound'], ['voice', 'voice']] as const) {
  app.post(`/api/project/:name/${route}`, wrap(async (req, res) => {
    if (!req.is('application/octet-stream')) throw new Error(`Upload a ${kind} file.`);
    res.json(await importAudio(String(req.params.name), kind, String(req.query.name ?? ''), req));
  }));
}

app.get('/api/project/:name/pictures', wrap(async (req, res) => {
  res.json({pictures: await listPictures(String(req.params.name))});
}));
app.post('/api/project/:name/pictures', wrap(async (req, res) => {
  if (!req.is('application/octet-stream')) throw new Error('Upload a picture.');
  res.json(await importPicture(String(req.params.name), String(req.query.name ?? ''), req));
}));
app.post('/api/project/:name/cut-out', wrap(async (req, res) => {
  res.json(await cutOut(String(req.params.name), String(req.query.src ?? '')));
}));
// Pictures from Wikimedia Commons, and ones made with AI. Nobody waits for one whose panel is gone.
const whileOpen = (res: Response): AbortSignal => {
  const left = new AbortController();
  res.on('close', () => left.abort());
  return left.signal;
};
app.get('/api/pictures/search', wrap(async (req, res) => {
  res.json(await searchPictures(String(req.query.q ?? ''), Math.min(1000, Math.max(0, Math.floor(Number(req.query.from) || 0))), whileOpen(res)));
}));
app.post('/api/project/:name/pictures/found', wrap(async (req, res) => {
  res.json(await takePicture(String(req.params.name), Number(req.body?.id), whileOpen(res)));
}));
app.post('/api/project/:name/pictures/made', wrap(async (req, res) => {
  res.json(await makePicture(String(req.params.name), req.body?.words, req.body?.shape, whileOpen(res)));
}));

// Finds the person in one recording. It can take as long as the recording, so how far it is goes out as events.
app.post('/api/project/:name/matte', wrap(async (req, res) => {
  const project = String(req.params.name);
  const src = String(req.query.src ?? '');
  if (DESKTOP) await requireDesktopSource(project, src);
  res.json({matte: await makeMatte(project, src, (progress) => broadcast({type: 'matte', project, src, progress}))});
}));

// The words said in one recording or sound of the project.
app.get('/api/project/:name/speech', wrap(async (req, res) => {
  res.json(await readSpeech(String(req.params.name), String(req.query.src ?? ''), 'transcribe'));
}));

// Text read aloud: the model behind it, and one reading as a WAV. The editor sends the ones it keeps to /voice.
app.get('/api/voices', wrap(async (_req, res) => {
  res.set('Cache-Control', 'no-store').json(await voiceModel());
}));
app.post('/api/voices', wrap(async (_req, res) => {
  res.json(await downloadVoices());
}));
app.post('/api/say', wrap(async (req, res) => {
  res.type('audio/wav').send(await readAloud(req.body ?? {}));
}));

// What was said into the microphone, as words. Nothing of it is kept.
app.post('/api/dictate', wrap(async (req, res) => {
  if (!req.is('application/octet-stream')) throw new Error('Upload a recording.');
  res.json({text: await dictated(req)});
}));

app.get('/api/sounds/:name.flac', wrap(async (req, res) => {
  const {root, file} = await studioSound(String(req.params.name));
  res.sendFile(file, {root});
}));

app.post('/api/project/:name/proxies', wrap(async (req, res) => {
  const name = String(req.params.name);
  preparePreview(name);
  res.json({started: true});
}));

app.get('/api/project/:name/render', (req, res) => {
  res.set('Cache-Control', 'no-store').json(renderStatus(req.params.name));
});

if (DESKTOP) app.get('/api/project/:name/render/history', wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store').json({jobs: desktopExportJobs(String(req.params.name))});
}));

app.post('/api/project/:name/render', wrap(async (req, res) => {
  const project = String(req.params.name);
  const format = req.body?.format;
  if (!DESKTOP && format !== undefined && !isExportFormat(format)) {
    return res.status(400).json({error: 'Choose MP4 or MOV for the export.'});
  }
  // Render exactly the cut the editor just saved, even if another tab edits it a moment later.
  const raw = await fs.readFile(projectPath(project, 'edit.json'), 'utf8');
  const base = req.get('X-Base-Hash');
  if (base != null && hash(raw) !== base) {
    return res.status(409).json({error: 'The cut changed. Check the current edit before exporting again.'});
  }
  const source = JSON.parse(raw);
  const {edit} = normalizeEdit(source);
  // Reading a hand-written edit.json leaves out music and sounds it can't use. An export must not do that quietly.
  if (source.soundtrack && !edit.soundtrack) throw new Error('The soundtrack in edit.json was not imported into this project. Import the music in Sounds, then export.');
  const pictures = (doc: {texts?: {kind?: string}[]}) => (Array.isArray(doc.texts) ? doc.texts.filter((text) => text?.kind === 'picture').length : 0);
  if (pictures(source) > pictures(edit)) throw new Error('A picture in edit.json was not imported into this project. Take it out or add it in Images, then export.');
  if (Array.isArray(source.sounds) && source.sounds.length > (edit.sounds?.length ?? 0)) throw new Error('A sound in edit.json is neither one of Studio’s nor imported into this project. Take it out or import it in Sounds, then export.');
  validate(edit);
  requireMotionSupport(edit);
  await registerSourcePrivacy(project, edit);
  await assertSourcePrivacy(project, edit);
  await requireRenderInputs(project, edit, renderStatus);
  const notify = (status: RenderStatus): void => {
    if (DESKTOP) reportDesktopExport(status);
    broadcast({type: 'render', project, ...status});
  };
  res.json(DESKTOP
    ? await startDesktopRender(project, edit, notify, {revision: hash(raw), options: req.body})
    : startRender(project, edit, notify, format));
}));

app.post('/api/project/:name/render/:id/cancel', (req, res) => {
  res.json(cancelRender(req.params.name, req.params.id));
});

// ---------- project conversations ----------
if (DESKTOP) app.get('/api/agents', wrap(async (_req, res) => {
  const attempt = new AbortController();
  res.once('close', () => attempt.abort());
  const availability = await discoverProviders(attempt.signal);
  if (!res.destroyed) res.set('Cache-Control', 'no-store').json(availability);
}));

if (!DESKTOP) app.post('/api/chat', (req, res) => {
  const b = req.body ?? {};
  const project = typeof b.project === 'string' && b.project ? b.project : undefined;
  const turn = typeof b.turn === 'string' && b.turn ? b.turn : undefined;
  void runChat({
    message: String(b.message || ''), context: String(b.context || ''), project, turn, selection: b.selection,
    base: b.base, frames: b.frames === true, role: b.role, model: b.model, effort: b.effort, policy: b.policy,
    history: Array.isArray(b.history) ? b.history.slice(-14) : [],
  }, res);
});
// Whether chat is the test stub (scripts/ui-check.mjs refuses to send a message otherwise).
app.get('/api/chat/stub', (_req, res) => {
  res.json({stub: CHAT_STUB});
});
// The project as it was just before and just after a chat turn, for "Undo this turn".
app.get('/api/project/:name/turn/:turn', wrap(async (req, res) => {
  const name = String(req.params.name);
  const turn = String(req.params.turn);
  const read = async (after: boolean) => {
    try {
      return normalizeEdit(JSON.parse(await fs.readFile(turnFile(name, turn, after), 'utf8'))).edit;
    } catch {
      return null;
    }
  };
  const before = await read(false);
  if (!before) throw new Error(`no copy of ${name} from before that turn`);
  res.json({before, after: await read(true)});
}));
registerTimelineMedia(app);

// ---------- media (range requests via sendFile) ----------
if (DESKTOP) app.use('/media', frozenExportMedia);
app.get('/media/:project/*path', async (req, res) => {
  try {
    const rel = ([] as string[]).concat(req.params.path as unknown as string[]).join('/');
    const file = projectPath(String(req.params.project), rel);
    if (DESKTOP) {
      res.set('Cache-Control', 'no-store');
      const cut = res.locals.render === true || req.query.view === 'cut';
      if (rel.startsWith('out/')) {
        const video = String(req.params.project);
        const stop = watchExportAccess(video, () => res.destroy());
        res.once('close', stop);
        await assertShareableExport(video, rel);
      }
      const library = !cut && req.query.view === 'library';
      if (!await desktopMediaAllowed(file) || !await allowDesktopMedia(String(req.params.project), rel, cut, {library})) {
        res.status(403).end();
        return;
      }
    }
    if (res.destroyed) return;
    res.sendFile(file, {dotfiles: 'deny'}, (err) => {
      if (err && !res.headersSent) res.status(404).end();
    });
  } catch (error) {
    res.status((error as NodeJS.ErrnoException).code === 'ENOENT' ? 404 : DESKTOP ? 403 : 400).end();
  }
});

// An /api path with no route here is a 404, not Vite's index page: that would be a 200 that the
// editor reads as an empty answer (a disk check would take it as "edit.json changed").
app.use('/api', (req, res) => {
  res.status(404).json({error: `no such route: ${req.method} ${req.originalUrl}`});
});

if (DESKTOP) {
  await serveDesktopUI(app);
} else {
  const {createServer: createVite} = await import('vite');
  const vite = await createVite({
    root: STUDIO,
    configFile: path.join(STUDIO, 'vite.config.ts'),
    server: {middlewareMode: true, hmr: {server}},
    appType: 'spa',
  });
  app.use(vite.middlewares);
}

server.listen(PORT, HOST, () => {
  if (desktopReady) {
    process.parentPort.on('message', ({data}) => {
      if (data !== 'shutdown') return;
      // A cancelled request can finish after close() sweeps idle sockets.
      server.keepAliveTimeout = 1;
      shutdownProviders();
      const previews = stopMediaPreviews();
      stopShare();
      for (const client of clients) client.end();
      server.close(() => void previews.then(() => process.exit(0)));
    });
    return desktopReady(server);
  }
  console.log(`Studio running at http://${HOST}:${PORT}`);
  console.log(`Video library: ${VIDEOS}`);
});
