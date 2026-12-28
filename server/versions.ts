import fs from 'node:fs/promises';
import path from 'node:path';
import {normalizeEdit, orderEdit, textName} from '../shared/texts.ts';
import {focusFrame} from '../shared/assistant.ts';
import {openingScene, reviewMoments} from '../shared/comparison.ts';
import {timelineFrames, type EditDoc, type VersionList, type VersionSummary} from '../shared/types.ts';
import {projectPath} from './paths.ts';
import {validate} from './validate.ts';

export const VERSION_LIMIT = 60;

export async function versionNames(project: string): Promise<string[]> {
  const directory = projectPath(project, '.studio/history');
  try {
    const entries = await fs.readdir(directory, {withFileTypes: true});
    return entries.filter(entry => entry.isFile() && /^edit-\d{13}\.json$/.test(entry.name))
      .map(entry => entry.name).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function readVersion(project: string, filename: string): Promise<EditDoc> {
  const file = path.join(projectPath(project, '.studio/history'), filename);
  const {edit} = normalizeEdit(JSON.parse(await fs.readFile(file, 'utf8')));
  validate(edit);
  return edit;
}

// A version is a timestamp from this project's own list. No caller supplies a file path.
export async function getVersion(project: string, stamp: string): Promise<EditDoc> {
  const filename = (await versionNames(project)).find(name => name === 'edit-' + stamp + '.json');
  if (!filename) throw new Error('This version is no longer available. Reopen saved versions.');
  return readVersion(project, filename);
}

export async function listVersions(project: string, current: EditDoc): Promise<VersionList> {
  const names = (await versionNames(project)).slice(-VERSION_LIMIT);
  const currentText = JSON.stringify(orderEdit(current));
  const versions: VersionSummary[] = [];
  let previous: EditDoc | undefined;
  let skipped = 0;
  for (const name of names) {
    try {
      const edit = await readVersion(project, name);
      // Compare consecutive saves. A later reorder would otherwise give every older
      // caption edit the same label and take its preview to the wrong shot.
      const before = previous;
      previous = edit;
      if (JSON.stringify(orderEdit(edit)) === currentText) continue;
      const change = before ? reviewMoments(before, edit)[0] : openingScene(edit);
      const first = edit.texts.find(t => !t.hidden && t.text.trim());
      const initial = first ? first.kind + ' · ' + textName(first) : edit.clips[0]?.src.split('/').at(-1) ?? 'Empty sequence';
      const music = JSON.stringify(before?.soundtrack) !== JSON.stringify(edit.soundtrack);
      const details = before?.style !== edit.style ? (edit.style ?? 'clean') + ' style'
        : music ? 'Soundtrack · ' + (edit.soundtrack?.name ?? 'removed') : 'Project details';
      const start = !before && first ? focusFrame(edit, {kind: 'text', id: first.id}) : undefined;
      versions.push({
        stamp: Number(name.slice(5, -5)),
        clips: edit.clips.length,
        texts: edit.texts.length,
        ...(edit.scenes?.length && {scenes: edit.scenes.length}),
        seconds: timelineFrames(edit) / edit.fps,
        summary: (change?.label ?? (before ? details : initial)).slice(0, 120),
        frame: change?.frame ?? start ?? 0,
      });
    } catch {
      // A damaged or concurrently pruned file must not hide older, valid cuts.
      skipped++;
    }
  }
  return {versions: versions.reverse(), skipped};
}
