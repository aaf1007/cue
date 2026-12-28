import type {DesktopMedia, DesktopProject, DesktopVideo} from '../../shared/desktopLibrary.ts';
import type {StyleName} from '../../shared/types.ts';
import type {DesktopStyle} from '../../shared/desktopStyle.ts';
import {sizeHint, validFormat, type VideoFormat} from '../../shared/videoFormat.ts';
import {isVideo} from '../newProject.ts';
import type {desktopApi} from './api.ts';
import {clipKey, currentSelection, filename} from './library.ts';

export type VideoStyle = DesktopStyle | {id: string; title: string; style: StyleName};
export type Footage = {media: DesktopMedia} | {file: File; stored?: {projectId: string; id: string}};
export type VideoSelection = {project?: DesktopProject; footage: Footage[]};
type Draft = VideoSelection & {title: string; brief: string; style?: VideoStyle; format?: VideoFormat};
type DraftApi = Pick<typeof desktopApi, 'createProject' | 'importMedia' | 'createVideo' | 'media'>;

export const footageName = (item: Footage): string =>
  'file' in item ? item.file.name : filename(item.media);
export const recording = (item: Footage): {projectId: string; id: string} | undefined =>
  'media' in item ? item.media : item.stored;

const fileKey = (file: File): string => `${file.name}:${file.size}:${file.lastModified}`;

export function addFootage(previous: Footage[], files: File[]): {
  footage: Footage[]; unsupported: string[]; duplicates: number;
} {
  const footage = [...previous];
  const known = new Set(previous.flatMap(item => 'file' in item ? [fileKey(item.file)] : []));
  const unsupported: string[] = [];
  let duplicates = 0;
  for (const file of files) {
    if (!isVideo(file.name)) {
      unsupported.push(file.name);
      continue;
    }
    const key = fileKey(file);
    if (known.has(key)) {
      duplicates++;
      continue;
    }
    known.add(key);
    footage.push({file});
  }
  return {footage, unsupported, duplicates};
}

// A Library handoff replaces the project selection. Local files awaiting import belong to the draft.
export function fromLibrary(projectId: string, media: DesktopMedia[], previous: Footage[]): Footage[] {
  const seen = new Set<string>();
  const selected: Footage[] = [];
  for (const item of media) {
    if (item.projectId !== projectId || seen.has(item.id)) continue;
    selected.push({media: item});
    seen.add(item.id);
  }
  return [...selected, ...previous.filter(item => !recording(item))];
}

export function suggestedTitle(brief: string, footage: Footage[]): string {
  const firstLine = brief.trim().split(/\r?\n/, 1)[0];
  const filename = footage.length ? footageName(footage[0]).replace(/\.[^.]*$/, '') : '';
  const text = (firstLine || filename).replace(/[\p{Cc}\s]+/gu, ' ').trim();
  if (!/[\p{L}\p{N}\p{P}\p{S}]/u.test(text)) return 'New video';
  if (text.length <= 64) return text;
  const head = text.slice(0, 63).replace(/[\uD800-\uDBFF]$/, '');
  const space = head.lastIndexOf(' ');
  return (space > 32 ? head.slice(0, space) : head) + '…';
}

type StyleChoices = {choice?: string | null; projectDefault?: string | null; appDefault?: string | null};

export function resolvedStyle(styles: VideoStyle[], {choice, projectDefault, appDefault}: StyleChoices): VideoStyle | undefined {
  for (const id of [choice, projectDefault, appDefault]) {
    if (id === null) return undefined;
    const style = styles.find(option => option.id === id);
    if (style) return style;
  }
}

export class FootageError extends Error {}

async function checkSelection({project, footage}: VideoSelection, api: DraftApi): Promise<void> {
  const existing: DesktopMedia[] = [];
  for (const item of footage) {
    const saved = recording(item);
    if (saved && saved.projectId !== project?.id) throw new FootageError('Choose footage from this project.');
    if ('media' in item) existing.push(item.media);
  }
  if (!project || !existing.length) return;
  if (existing.some(media => media.missing)) {
    throw new FootageError('Footage is missing. Relink it in Library or remove it from this video.');
  }
  currentSelection(existing.map(clipKey), await api.media(project.id), existing, 'attach');
}

export async function createDraft(
  draft: Draft, api: DraftApi, checkpoint: (selection: VideoSelection) => void,
  beforeCreate?: (project:string, selected:ReadonlySet<string>) => Promise<void>,
): Promise<DesktopVideo> {
  const format = draft.format ?? 'portrait';
  if (!validFormat(format)) throw new FootageError(sizeHint);
  await checkSelection(draft, api);
  const project = draft.project ?? await api.createProject('New project');
  const footage = [...draft.footage];
  if (!draft.project) checkpoint({project, footage: draft.footage});
  const mediaIds = new Set<string>();
  // Persist each receipt in the mounted draft before starting another operation that might fail.
  for (const [index, item] of footage.entries()) {
    if ('media' in item) {
      mediaIds.add(item.media.id);
      continue;
    }
    if (item.stored) {
      mediaIds.add(item.stored.id);
      continue;
    }
    try {
      const {mediaId} = await api.importMedia(project.id, item.file);
      if (!mediaId) throw new FootageError('The project did not return a recording ID.');
      mediaIds.add(mediaId);
      footage[index] = {...item, stored: {projectId: project.id, id: mediaId}};
      checkpoint({project, footage: [...footage]});
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Import failed.';
      throw new FootageError(`Couldn’t add ${item.file.name}. ${reason}`, {cause: error});
    }
  }
  await beforeCreate?.(project.id, mediaIds);
  return api.createVideo({
    projectId: project.id, title: draft.title.trim() || suggestedTitle(draft.brief, footage),
    mediaIds: [...mediaIds], format, styleId: draft.style?.id ?? null,
    ...(draft.style && 'version' in draft.style && {preset: draft.style}),
    ...(draft.style && {style: draft.style.style}), ...(draft.brief.trim() && {brief: draft.brief}),
  });
}
