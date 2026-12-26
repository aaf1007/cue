import fs from 'node:fs/promises';
import path from 'node:path';
import type {ExportFile} from '../shared/exports.ts';
import {sourcePrivacyProblem} from '../shared/sourcePrivacy.ts';
import {DESKTOP, mediaOwner, projectPath} from './paths.ts';
import {onDesktopRestriction, requireDesktopVideo} from './desktopLibrary.ts';
import {publishedCoverage} from './desktopExports.ts';
import {sourcePrivacyRules} from './sourcePrivacy.ts';

// Leaves out dot files, partial copies, blank names and characters a media URL shouldn't carry.
const isExportName = (name: string): boolean => name.endsWith('.mp4') && !!name.slice(0, -4).trim()
  && !/^\.|[\\/\x00-\x1f\x7f]|\.(?:tmp|temp|part|partial)\.mp4$/i.test(name);

// The regular, non-empty MP4s directly inside an out/ folder, newest first. Symlinks (the folder
// itself included) are never followed, and a file deleted meanwhile is left out.
export async function exportFiles(folder: string): Promise<ExportFile[]> {
  let names: string[];
  try {
    if (!(await fs.lstat(folder)).isDirectory()) return [];
    names = (await fs.readdir(folder)).filter(isExportName);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error('The exports folder could not be read.', {cause: error});
  }
  const files = await Promise.all(names.map(async (name): Promise<ExportFile | null> => {
    const stats = await fs.lstat(path.join(folder, name)).catch(() => null);
    return stats?.isFile() && stats.size > 0 && (!DESKTOP || stats.nlink === 1)
      ? {file: `out/${name}`, at: stats.mtimeMs, size: stats.size} : null;
  }));
  // Cue's names end in a timestamp, so the later name comes first when the times are equal.
  return files.filter(item => item !== null).sort((a, b) => b.at - a.at || (a.file < b.file ? 1 : -1));
}

// The caller names a project, never a path.
export async function listExports(project: string): Promise<ExportFile[]> {
  const files = await exportFiles(projectPath(project, 'out'));
  if (!DESKTOP || !files.length) return files;
  const review = await exportReview(project, files.map(item => item.file)).catch(() => () => true);
  return files.map(item => ({...item, review: review(item.file)}));
}

async function exportReview(project: string, files: string[]): Promise<(file: string) => boolean> {
  if (!(await sourcePrivacyRules(project)).length) return () => false;
  const verified = await publishedCoverage(project, files);
  const rules = await sourcePrivacyRules(project); // Again, as a mask may have been added while files were read.
  return file => {
    const coverage = verified.get(file);
    return !coverage || sourcePrivacyProblem(coverage, rules) !== null;
  };
}

export async function assertShareableExport(project: string, file: string): Promise<void> {
  if (DESKTOP) requireDesktopVideo(project);
  const item = (await listExports(project)).find(row => row.file === file);
  if (DESKTOP) requireDesktopVideo(project);
  if (!item) throw new Error('That export is not in this project any more. Export again, then share it.');
  if (item.review) throw new Error('Review the privacy masks and export again before sharing. Cue cannot recall copies already shared.');
  if (DESKTOP) projectPath(project, file);
}

export function watchExportAccess(video: string, revoke: () => void): () => void {
  const project = mediaOwner(video);
  return onDesktopRestriction(changed => {
    if (changed === project) revoke();
  });
}
