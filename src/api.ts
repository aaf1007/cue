import {scenePictures} from '../shared/motionTimeline.ts';
import {recordingSources} from '../shared/visuals.ts';
import type {KeptCut, KeptCuts} from '../shared/keptCuts.ts';
import type {ChatOptions} from '../shared/assistant.ts';
import type {SpokenWord} from '../shared/captions.ts';
import type {SourceRule} from '../shared/sourcePrivacy.ts';
import type {ExportFile, ExportFormat, Share} from '../shared/exports.ts';
import {matteKey} from '../shared/backdrop.ts';
import {picturesOf, type PictureFile} from '../shared/cards.ts';
import {isStudioSound, type SoundFile} from '../shared/sounds.ts';
import type {EditDoc, MediaInfo, ProjectSummary, RenderStatus, VersionList} from '../shared/types.ts';
import type {VoiceModel} from '../shared/voices.ts';
import {onStay, startingOver} from './startOver.ts';

export class HttpError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function req<T>(
  method: string, url: string, body?: unknown, headers: Record<string, string> = {},
  {keepalive = false, signal}: {keepalive?: boolean; signal?: AbortSignal} = {},
): Promise<T> {
  if (method !== 'GET' && startingOver()) throw new Error('This page is opening again.');
  const r = await fetch(url, {
    method,
    headers: body === undefined ? headers : {'Content-Type': 'application/json', ...headers},
    body: body === undefined ? undefined : JSON.stringify(body),
    keepalive, signal,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(j.error || `${method} ${url} failed (${r.status})`, r.status);
  return j as T;
}

export type {ProjectSummary};
export type ProjectData = {edit: EditDoc; warnings: string[]; hash: string; media: MediaInfo[]; unreadable?: string[]; sourceRules?: SourceRule[]};

export const api = {
  projects: () => req<ProjectSummary[]>('GET', '/api/projects'),
  createProject: (name: string) => req<{name: string}>('POST', '/api/projects', {name}),
  project: (name: string) => req<ProjectData>('GET', `/api/project/${encodeURIComponent(name)}`),
  exports: (name: string) => req<{exports: ExportFile[]}>('GET', `/api/project/${encodeURIComponent(name)}/exports`),
  share: () => req<{share: Share | null}>('GET', '/api/share'),
  startShare: (name: string, file: string) => req<{share: Share}>('POST', `/api/project/${encodeURIComponent(name)}/share`, {file}),
  stopShare: () => req<{share: null}>('DELETE', '/api/share'),
  showInFinder: (name: string, file: string) => req<void>('POST', `/api/project/${encodeURIComponent(name)}/show-in-finder`, {file}),
  versions: (name: string) => req<VersionList>('GET', `/api/project/${encodeURIComponent(name)}/versions`),
  version: (name: string, stamp: number) => req<EditDoc>('GET', `/api/project/${encodeURIComponent(name)}/versions/${stamp}`),
  // Cuts saved by name. `base`: the hash of the cut on screen; the server keeps no other one (409).
  keptCuts: (name: string) => req<KeptCuts>('GET', `/api/project/${encodeURIComponent(name)}/kept`),
  keptCut: (name: string, stamp: number) => req<EditDoc>('GET', `/api/project/${encodeURIComponent(name)}/kept/${stamp}`),
  keepCut: (name: string, label: string, base: string) =>
    req<KeptCut>('POST', `/api/project/${encodeURIComponent(name)}/kept`, {name: label}, {'X-Base-Hash': base}),
  // Refused if the named cut is gone (404) or no longer as listed (409).
  removeKeptCut: (name: string, cut: KeptCut) =>
    req<{removed: boolean}>('DELETE', `/api/project/${encodeURIComponent(name)}/kept/${cut.stamp}`, {name: cut.name}, {'X-Base-Hash': cut.hash}),
  // Only the hash of edit.json on disk.
  projectHash: (name: string) => req<{hash: string}>('GET', `/api/project/${encodeURIComponent(name)}/hash`),
  // `base`: the hash of the edit.json this edit started from. The server refuses the save (409) when the
  // file has changed since, so a save doesn't overwrite a write by Claude that landed before it (one in
  // the same millisecond as the save's own write can still be lost: Claude doesn't take the server's
  // lock). Without a base, it overwrites ("Keep mine").
  saveEdit: (name: string, edit: EditDoc, base?: string, keepalive = false) =>
    req<{hash: string}>('PUT', `/api/project/${encodeURIComponent(name)}/edit`, edit, base != null ? {'X-Base-Hash': base} : {}, {keepalive}),
  // When each frame of a recording starts, in seconds. null: not known.
  frameTimes: (name: string, src: string) =>
    req<{times: number[] | null}>('GET', `/api/project/${encodeURIComponent(name)}/frame-times?src=${encodeURIComponent(src)}`).then((r) => r.times),
  // The words said in one of its recordings or sounds. The first time takes a moment.
  matte: (name: string, src: string) =>
    req<{matte: string}>('POST', `/api/project/${encodeURIComponent(name)}/matte?src=${encodeURIComponent(src)}`).then((r) => r.matte),
  speech: (name: string, src: string) =>
    req<{words: SpokenWord[]}>('GET', `/api/project/${encodeURIComponent(name)}/speech?src=${encodeURIComponent(src)}`).then((r) => r.words),
  voices: () => req<VoiceModel>('GET', '/api/voices'),
  downloadVoices: () => req<VoiceModel>('POST', '/api/voices'),
  proxies: (name: string) => req('POST', `/api/project/${encodeURIComponent(name)}/proxies`),
  renderStatus: (name: string) => req<RenderStatus | null>('GET', `/api/project/${encodeURIComponent(name)}/render`),
  render: (name: string, base: string, format?: ExportFormat) => req<{started: boolean; status: RenderStatus}>(
    'POST', `/api/project/${encodeURIComponent(name)}/render`, format ? {format} : undefined, {'X-Base-Hash': base}),
  // Only the export with this id. Not accepted: it had finished, or `status` is another one.
  cancelRender: (name: string, id: string) => req<{accepted: boolean; status: RenderStatus | null}>(
    'POST', `/api/project/${encodeURIComponent(name)}/render/${encodeURIComponent(id)}/cancel`),
  chatStub: () => req<{stub: boolean}>('GET', '/api/chat/stub'),
  // The project as it was just before and just after a chat turn (after is null while it runs).
  turn: (name: string, turn: string) => req<{before: EditDoc; after: EditDoc | null}>('GET', `/api/project/${encodeURIComponent(name)}/turn/${encodeURIComponent(turn)}`),
};

// Sends a file or a recording, as it is, and gives back the answer.
export async function sendFile<T>(url: string, body: Blob, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, {method: 'POST', body, headers: {'Content-Type': 'application/octet-stream'}, signal});
  const answer = await response.json();
  if (!response.ok) throw new Error(answer.error || 'Import failed.');
  return answer as T;
}

// Text read aloud, as a WAV.
export async function say(words: {text: string; voice: string; speed: number}, signal: AbortSignal): Promise<Blob> {
  const response = await fetch('/api/say', {method: 'POST', body: JSON.stringify(words), headers: {'Content-Type': 'application/json'}, signal});
  if (!response.ok) throw new Error((await response.json().catch(() => null))?.error || 'The voice could not be made.');
  return response.blob();
}
// A voice made here, recorded or read aloud, kept in the project.
export const keepVoice = (project: string, name: string, sound: Blob): Promise<SoundFile> =>
  sendFile<SoundFile>(`/api/project/${encodeURIComponent(project)}/voice?name=${encodeURIComponent(name)}`, sound);

// A MediaInfo stands for the file its preview plays: the proxy, else the recording itself.
// `revision` (MediaInfo.revision) gives a file replaced at the same path a new URL, so the browser loads it again.
export const mediaUrl = (project: string, rel: string | MediaInfo, revision?: string): string => {
  if (typeof rel === 'object') return mediaUrl(project, rel.proxy || rel.src, rel.revision);
  const url = `/media/${encodeURIComponent(project)}/${rel.split('/').map(encodeURIComponent).join('/')}`;
  return revision ? `${url}?v=${encodeURIComponent(revision)}` : url;
};
export const soundUrl = (project: string, src: string): string => (isStudioSound(src) ? `/api/sounds/${src}.flac` : mediaUrl(project, src));

// Where a preview of a cut finds each of its files.
export function cutUrls(project: string, edit: EditDoc, media: MediaInfo[],
  {desktop = typeof document !== 'undefined' && document.documentElement.dataset.desktop === 'mac'} = {}): Record<string, string> {
  const files = new Map(media.map((file) => [file.src, file]));
  const {clips, soundtrack, sounds = [], texts} = edit;
  const composition = (rel: string | MediaInfo): string => {
    const url = mediaUrl(project, rel);
    return desktop ? url + (url.includes('?') ? '&' : '?') + 'view=cut' : url;
  };
  return Object.fromEntries([
    ...[...recordingSources(edit)].map(src => [src, mediaUrl(project, files.get(src) ?? src)]),
    ...clips.map(({src}) => [src, composition(files.get(src) ?? src)]),
    ...clips.flatMap(({src}) => (files.get(src)?.matte ? [[matteKey(src), composition(files.get(src)!.matte!)]] : [])),
    ...(soundtrack ? [[soundtrack.src, mediaUrl(project, soundtrack.src)]] : []),
    ...sounds.map(({src}) => [src, soundUrl(project, src)]),
    ...scenePictures(edit).map(src => [src, mediaUrl(project, src)]),
    ...picturesOf(texts).map(({src}) => [src, mediaUrl(project, src)]),
  ]);
}

export type StudioEvent =
  | {type: 'file'; path: string; hash: string}
  | {type: 'protection'; project: string}
  | {type: 'proxy'; project: string; msg: string; done: number; total: number}
  | {type: 'matte'; project: string; src: string; progress: number} // how far finding its person is, 0 to 1
  | ({type: 'render'; project: string} & RenderStatus)
  | {type: 'ping'}
  // The event stream reconnected (the server restarted, or the connection dropped): events sent while
  // it was down are lost, so listeners check the files they show.
  | {type: 'resync'};

type Listener = (e: StudioEvent) => void;
const listeners = new Set<Listener>();
let source: EventSource | null = null;

function connect(): void {
  const again = source !== null;
  source = new EventSource('/api/events');
  let opened = again;
  source.onopen = () => {
    if (opened) listeners.forEach((l) => l({type: 'resync'}));
    opened = true;
  };
  source.onmessage = (m) => {
    try {
      const e = JSON.parse(m.data) as StudioEvent;
      listeners.forEach((l) => l(e));
    } catch {}
  };
}

export function onEvent(fn: Listener): () => void {
  if (!source) {
    connect();
    // Chrome keeps a page that is left for Back, with this stream open, and allows six connections to one server: a few
    // such pages, and the next one never gets an answer.
    window.addEventListener('pagehide', () => source?.close());
    onStay(connect);
  }
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Conversation events carry advice or a reference to a staged edit. The editor owns every apply.
export async function* chatStream(message: string, context: string, signal: AbortSignal, options: ChatOptions, turn?: {project: string; turn: string}) {
  const r = await fetch('/api/chat', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({message, context, ...turn, ...options}),
    signal,
  });
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.message || `the chat failed (${r.status})`);
  if (!r.body) throw new Error('no response body');
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const {value, done} = await reader.read();
    if (done) break;
    buf += dec.decode(value, {stream: true});
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) {
        try {
          yield JSON.parse(line);
        } catch {}
      }
    }
  }
}
