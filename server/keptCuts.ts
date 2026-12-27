// Cuts the creator named, in <project>/.studio/kept, which the automatic history never prunes. Each is
// one JSON file {name, edit}, called after the time it was kept. The name is only ever text inside it.
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {CUT_NAME_MAX, type KeptCut, type KeptCuts} from '../shared/keptCuts.ts';
import {openingScene} from '../shared/comparison.ts';
import {normalizeEdit, orderEdit} from '../shared/texts.ts';
import {hasContent, timelineFrames, type EditDoc} from '../shared/types.ts';
import {editHash} from './chat.ts';
import {projectPath} from './paths.ts';
import {validate} from './validate.ts';

export const KEPT_LIMIT = 100;

// Why one named cut can't be used, as an HTTP status: 404 gone, 409 changed, 422 damaged.
export class KeptCutError extends Error {
  readonly status: 404 | 409 | 422;
  constructor(status: 404 | 409 | 422, message: string, cause?: unknown) {
    super(message, {cause});
    this.status = status;
  }
}

type SavedFile = {name: string; edit: EditDoc; hash: string};

const keptDir = (project: string): string => projectPath(project, '.studio/kept');
const keptFile = (stamp: number | string): string => `cut-${stamp}.json`;
const gone = (): KeptCutError => new KeptCutError(404, 'This named cut is no longer available. Reopen saved versions.');

function readEdit(input: unknown): EditDoc {
  const {edit} = normalizeEdit(input);
  validate(edit);
  return edit;
}

function cutName(value: unknown): string {
  const name = typeof value === 'string' ? value.normalize('NFC').replace(/\s+/g, ' ').trim() : '';
  // Something visible: a zero-width character alone would show as an empty name.
  if (!/[\p{L}\p{N}\p{P}\p{S}]/u.test(name)) throw new Error('Enter a name for this cut.');
  if (name.length > CUT_NAME_MAX) throw new Error(`Use a name of ${CUT_NAME_MAX} characters or fewer.`);
  if (/[\p{Cc}\\/]/u.test(name)) throw new Error('Use a name without slashes or control characters.');
  return name;
}

async function keptNames(project: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(keptDir(project), {withFileTypes: true});
    return entries.filter(entry => entry.isFile() && /^cut-\d{13}\.json$/.test(entry.name)).map(entry => entry.name).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error('Named cuts could not be read. Check that this project folder is available, then reopen saved versions.', {cause: error});
  }
}

// As with automatic versions, the stamp picks an entry of this project's own list, never a path.
async function findKept(project: string, stamp: string): Promise<string> {
  const filename = (await keptNames(project)).find(name => name === keptFile(stamp));
  if (!filename) throw gone();
  return filename;
}

// normalizeEdit fills in what an edit.json lacks. A kept file was whole when written, so one that has
// lost its clips, words or sounds is damaged, not a shorter cut.
export function parseKept(text: string): SavedFile {
  const saved = JSON.parse(text) as {name?: unknown; edit?: Partial<EditDoc>} | null;
  const edit = readEdit(saved?.edit);
  const whole = (['clips', 'texts', 'sounds', 'scenes'] as const).every(list => edit[list]?.length === saved?.edit?.[list]?.length);
  if (!hasContent(edit) || !whole) {
    throw new Error('Part of the cut is missing.');
  }
  return {name: cutName(saved?.name), edit, hash: editHash(text)};
}

async function readKept(project: string, filename: string): Promise<SavedFile> {
  const text = await fs.readFile(path.join(keptDir(project), filename), 'utf8').catch((error: NodeJS.ErrnoException): never => {
    if (error.code === 'ENOENT') throw gone();
    throw new Error('This named cut could not be read. Check the permissions of your video folder, then reopen saved versions.', {cause: error});
  });
  try {
    return parseKept(text);
  } catch (error) {
    throw new KeptCutError(422, 'This named cut is damaged and cannot be restored. Its file was left as it is.', error);
  }
}

const summarize = (stamp: number, {name, edit, hash}: SavedFile): KeptCut => ({
  stamp, name, hash, summary: name, frame: openingScene(edit)?.frame ?? 0,
  clips: edit.clips.length,
  texts: edit.texts.length,
  ...(edit.scenes?.length && {scenes: edit.scenes.length}),
  seconds: timelineFrames(edit) / edit.fps,
});

export async function listKeptCuts(project: string): Promise<KeptCuts> {
  const versions: KeptCut[] = [];
  let skipped = 0;
  for (const filename of (await keptNames(project)).reverse()) {
    try {
      versions.push(summarize(Number(filename.slice(4, -5)), await readKept(project, filename)));
    } catch (error) {
      // A damaged file must not hide the others. One removed meanwhile is simply not listed.
      if (!(error instanceof KeptCutError && error.status === 404)) skipped++;
    }
  }
  return {versions, skipped};
}

export async function getKeptCut(project: string, stamp: string): Promise<EditDoc> {
  return (await readKept(project, await findKept(project, stamp))).edit;
}

// The whole file or nothing, and never over another one: a link fails when its name is taken, even by
// another server a moment ago, and the next stamp is tried. Returns the stamp it got.
async function publish(dir: string, text: string): Promise<number> {
  const tmp = path.join(dir, `.keep-${randomUUID()}.tmp`);
  try {
    await fs.mkdir(dir, {recursive: true});
    await fs.writeFile(tmp, text, {flag: 'wx'});
    for (let stamp = Date.now(); ; stamp++) {
      try {
        await fs.link(tmp, path.join(dir, keptFile(stamp)));
        return stamp;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
  } catch (error) {
    throw new Error('This cut could not be saved. Check the free space and permissions of your video folder, then try again.', {cause: error});
  } finally {
    await fs.rm(tmp, {force: true}).catch(() => {});
  }
}

async function keep(project: string, label: unknown, base: string | undefined): Promise<KeptCut | null> {
  const name = cutName(label);
  // One read: the text that matches the base is the text that is kept, whatever is written next.
  const current = await fs.readFile(projectPath(project, 'edit.json'), 'utf8').catch((error: NodeJS.ErrnoException): null => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if ((current === null ? '' : editHash(current)) !== base) return null;
  if (current === null) throw new Error('This project has no saved cut yet. Make an edit first.');
  const edit = readEdit(JSON.parse(current));
  if (!hasContent(edit)) throw new Error('Add a clip or a motion scene before you keep this cut.');
  if ((await keptNames(project)).length >= KEPT_LIMIT) {
    throw new Error(`This project already has ${KEPT_LIMIT} named cuts, the most it can keep. Select one you no longer need in the list and remove it, then try again.`);
  }
  const {versions} = await listKeptCuts(project);
  const taken = versions.find(cut => cut.name.toLowerCase() === name.toLowerCase());
  if (taken) throw new Error(`“${taken.name}” is already saved in this project. Choose another name.`);
  const text = JSON.stringify({name, edit: orderEdit(edit)}, null, 2) + '\n';
  return summarize(await publish(keptDir(project), text), {name, edit, hash: editHash(text)});
}

async function remove(project: string, stamp: string, name: unknown, hash: string | undefined): Promise<void> {
  const filename = await findKept(project, stamp);
  const saved = await readKept(project, filename);
  if (saved.name !== name || saved.hash !== hash) {
    throw new KeptCutError(409, 'This named cut changed after it was listed. Reopen saved versions and check it again.');
  }
  await fs.unlink(path.join(keptDir(project), filename)).catch((error: NodeJS.ErrnoException): never => {
    if (error.code === 'ENOENT') throw gone();
    throw new Error('Its file could not be deleted. Check the permissions of your video folder, then try again.', {cause: error});
  });
}

// One at a time, so two requests can't both find a name free, or a removal pass a save half way.
let last: Promise<unknown> = Promise.resolve();
function queued<T>(task: () => Promise<T>): Promise<T> {
  const next = last.then(task);
  last = next.catch(() => {});
  return next;
}

// Keeps the cut on disk if it is still the one `base` is the hash of, else null.
export function keepCut(project: string, label: unknown, base: string | undefined): Promise<KeptCut | null> {
  return queued(() => keep(project, label, base));
}

// Removes one named cut for good, only while its file still has the name and hash it was listed with.
export function removeKeptCut(project: string, stamp: string, name: unknown, hash: string | undefined): Promise<void> {
  return queued(() => remove(project, stamp, name, hash));
}
