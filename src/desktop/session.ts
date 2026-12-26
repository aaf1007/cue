import type {DesktopMedia, DesktopVideo} from '../../shared/desktopLibrary.ts';
import type {Preferences} from './preferences.ts';

export type Screen = 'new' | 'agent' | 'timeline' | 'library' | 'styles' | 'settings';
export type Location = {view: Screen; videoId: string};
export type FrameRange = {from: number; to: number};
export type VideoRange = FrameRange & {videoId: string};

export function initialScreen({prefs, videos, lastId, reloadView}: {
  prefs: Preferences; videos: DesktopVideo[]; lastId: string; reloadView?: string;
}): Location {
  const last = videos.some(video => video.id === lastId);
  if (last && (reloadView === 'agent' || reloadView === 'timeline')) return {view: reloadView, videoId: lastId};
  if (last && prefs.startup === 'last') return {view: prefs.view, videoId: lastId};
  return {view: prefs.startup === 'library' ? 'library' : 'new', videoId: ''};
}

export function selectedFootage(video: DesktopVideo, rows: DesktopMedia[]): DesktopMedia[] {
  const selected = new Map(rows.filter(m => m.projectId === video.projectId).map(m => [m.id, m]));
  return video.mediaIds.flatMap(id => selected.get(id) ?? []);
}

// The user marks the last frame they want to keep. The API takes the first frame after it.
export function boundRange(start: number, end: number, duration: number): FrameRange {
  const from = Math.max(0, Math.min(start, end, duration - 1));
  return {from, to: Math.min(duration, Math.max(start, end, from) + 1)};
}

export function scopedSelection(range: VideoRange | undefined, videoId: string, duration: number): FrameRange | undefined {
  if (!range || range.videoId !== videoId || range.from >= duration) return;
  return {from: range.from, to: Math.min(range.to, duration)};
}

export function previewClock(frame: number, fps: number): string {
  const seconds = Math.floor(frame / fps);
  const two = (n: number): string => String(n).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  return (hours ? hours + ':' : '') + two(Math.floor(seconds / 60) % 60) + ':' + two(seconds % 60);
}
