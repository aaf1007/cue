import {recordingSources} from '../shared/visuals.ts';
import {constants} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {isRendering, type EditDoc, type RenderStatus} from '../shared/types.ts';
import {renderSource} from './media.ts';
import {projectPath} from './paths.ts';

const NAMED_FILES = 3;

async function readable(project: string, rel: string): Promise<boolean> {
  try {
    const abs = projectPath(project, rel);
    const file = await fs.stat(abs);
    if (!file.isFile() || !file.size) return false;
    await fs.access(abs, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

// What stops this cut from exporting, before the renderer starts: checks only the file a render
// would read for each recording in the cut. Null when all of them can be read.
export async function renderInputProblem(project: string, edit: EditDoc): Promise<string | null> {
  const unreadable: string[] = [];
  for (const src of recordingSources(edit)) {
    const rel = await renderSource(project, src);
    if (await readable(project, rel)) continue;
    unreadable.push(path.isAbsolute(rel) ? path.basename(rel) : rel);
  }
  if (!unreadable.length) return null;
  const names = unreadable.slice(0, NAMED_FILES).join(', ');
  const more = unreadable.length > NAMED_FILES ? ` and ${unreadable.length - NAMED_FILES} more` : '';
  const [it, its] = unreadable.length === 1 ? ['it', 'its'] : ['them', 'their'];
  return `Can’t read ${names}${more}. Restore ${it} in the project folder, or replace or remove ${its} clips, then export again.`;
}

// Refuses an export its files would fail. A running export keeps its status, including one another
// tab starts while the files are checked.
export async function requireRenderInputs(
  project: string, edit: EditDoc, renderStatus: (project: string) => RenderStatus | null,
): Promise<void> {
  if (isRendering(renderStatus(project))) return;
  const problem = await renderInputProblem(project, edit);
  if (!problem || isRendering(renderStatus(project))) return;
  throw new Error(problem);
}
