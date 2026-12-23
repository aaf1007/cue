// Starting a project from recordings: what is picked on Home, its folder's name, the copy into it, and what Chat is
// asked.
import {api} from './api.ts';

// still: '' when this browser can't show it. stored: it is in the project's folder.
export type Recording = {id: string; file: File; still?: string; seconds?: number; stored?: boolean; error?: string};
// What is being set up on Home. project: its folder, once made. leftOut: files of the last pick that aren't videos.
export type Draft = {recordings: Recording[]; words: string; name: string; project: string; leftOut: string[]};
export const newDraft = (): Draft => ({recordings: [], words: '', name: suggestName(new Date()), project: '', leftOut: []});

export function addFiles(draft: Draft, files: File[]): Draft {
  const recordings = [...draft.recordings];
  const leftOut: string[] = [];
  for (const file of files) {
    const id = `${file.name}:${file.size}:${file.lastModified}`; // the same file picked twice comes in once
    if (!isVideo(file.name)) leftOut.push(file.name);
    else if (!recordings.some((r) => r.id === id)) recordings.push({id, file});
  }
  return {...draft, recordings, leftOut};
}

// What the server imports (VIDEO_EXT in server/media.ts).
export const ACCEPT = '.mov,.mp4,.m4v,.mkv,.webm';
export const isVideo = (file: string): boolean => /\.(mov|mp4|m4v|mkv|webm)$/i.test(file);

// The folder name the server makes from what was typed (server/index.ts, POST /api/projects).
export const slug = (s: string): string => s.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');

export const suggestName = (day: Date): string =>
  slug('reel ' + day.toLocaleDateString('en-US', {month: 'short', day: 'numeric'}));

// A folder no project has yet: the server opens an existing one of that name, and the recordings would land in it.
// A Mac's folder names ignore case.
export function freeName(wanted: string, taken: string[]): string {
  const used = new Set(taken.map((name) => name.toLowerCase()));
  let name = wanted;
  for (let i = 2; used.has(name.toLowerCase()); i++) name = `${wanted}-${i}`;
  return name;
}

// A new project's folder. Its name is for good: nothing in Studio renames one.
export async function makeProject(typed: string): Promise<string> {
  const wanted = slug(typed).replace(/^[^a-z0-9]+/, '') || suggestName(new Date());
  return (await api.createProject(freeName(wanted, (await api.projects()).map((p) => p.name)))).name;
}

// Chat's first message. It says that this is a first cut: "make it cosy" alone doesn't, on an empty timeline.
export const firstCutRequest = (words: string): string =>
  'Make a first cut of this vertical reel from the recordings I just added. '
  + (words.trim() || 'Start with a strong hook, keep the camera sound and attach any labels to their shots.');

// Nothing answered at all, so the next recording won't fare better.
export class NoAnswer extends Error {
  constructor() {
    super('Studio’s server isn’t answering. Check that it is running, then try again.');
  }
}
export const reason = (error: unknown): string =>
  error instanceof TypeError ? new NoAnswer().message // fetch's "Failed to fetch"
    : error instanceof Error ? error.message : String(error);

// Copies one recording into the project, and answers with its path there. XMLHttpRequest, because fetch can't say how
// far an upload has come.
export function importClip(project: string, file: File, signal: AbortSignal, onShare: (share: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/project/${encodeURIComponent(project)}/import?name=${encodeURIComponent(file.name)}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.responseType = 'json';
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onShare(e.loaded / e.total);
    };
    xhr.onload = () => (xhr.status === 200 ? resolve(xhr.response.src) : reject(new Error(xhr.response?.error || 'It could not be copied.')));
    xhr.onerror = () => reject(new NoAnswer());
    xhr.onabort = () => reject(new DOMException('Stopped', 'AbortError'));
    signal.addEventListener('abort', () => xhr.abort(), {once: true});
    xhr.send(file);
  });
}

// A small still and the length of a picked file, as this browser plays it. Some recordings don't play here and still
// import (ProRes, some MKV): those have neither.
export async function peek(file: File): Promise<{still: string; seconds?: number}> {
  const video = document.createElement('video');
  const url = URL.createObjectURL(file);
  const until = (event: string, begin: () => void): Promise<void> => new Promise((resolve, reject) => {
    const limit = setTimeout(reject, 8000);
    video.addEventListener(event, () => {clearTimeout(limit); resolve();}, {once: true});
    video.addEventListener('error', () => {clearTimeout(limit); reject();}, {once: true});
    begin();
  });
  try {
    video.muted = true;
    video.preload = 'auto';
    await until('loadeddata', () => {video.src = url;});
    const seconds = Number.isFinite(video.duration) ? video.duration : undefined;
    await until('seeked', () => {video.currentTime = Math.min(1, (seconds ?? 0) / 2);});
    const canvas = document.createElement('canvas');
    canvas.height = 256;
    canvas.width = Math.round(256 * video.videoWidth / video.videoHeight);
    canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
    return {still: canvas.toDataURL('image/jpeg', 0.8), seconds};
  } catch {
    return {still: ''};
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}
