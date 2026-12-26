import {exportedSoundtrack} from './soundtrack.ts';
import type {EditDoc, RenderStatus} from './types.ts';

export type DesktopExportOptions = {
  filename?: string;
  quality: 'standard' | 'high';
  includeAudio: boolean;
  includeMusic: boolean;
};

export type DesktopExportJob = {
  status: RenderStatus;
  revision: string;
  options: DesktopExportOptions;
  at: number;
};

export class DesktopExportError extends Error {}

export function desktopExportFilename(input: string): string {
  const stem = typeof input === 'string' ? input.trim().replace(/\.mp4$/i, '').trim() : '';
  if (!stem || /[\\/:\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(input) || /^\.|\.$|\.(tmp|temp|part|partial)$/i.test(stem)) {
    throw new DesktopExportError('Choose a visible filename without folders, colons or temporary file extensions.');
  }
  const name = stem + '.mp4';
  if (new TextEncoder().encode(name).length > 200) throw new DesktopExportError('Choose a shorter filename.');
  return name;
}

export function desktopExportOptions(input: unknown = {}): DesktopExportOptions {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !['filename', 'quality', 'includeAudio', 'includeMusic'].includes(key))) {
    throw new DesktopExportError('Check the export options.');
  }
  const {filename, quality = 'standard', includeAudio = true, includeMusic = true} = input as Partial<DesktopExportOptions>;
  if ((quality !== 'standard' && quality !== 'high') || typeof includeAudio !== 'boolean' || typeof includeMusic !== 'boolean') {
    throw new DesktopExportError('Check the export quality and audio settings.');
  }
  return {quality, includeAudio, includeMusic, ...(filename === undefined ? {} : {filename: desktopExportFilename(filename)})};
}

export function exportEdit(saved: EditDoc, options: DesktopExportOptions): EditDoc {
  const edit = structuredClone(saved);
  if (!options.includeAudio) {
    for (const clip of edit.clips) clip.muted = true;
    delete edit.sounds;
  }
  // Export settings can leave out a track, never opt a preview-only track into an MP4.
  if (!options.includeAudio || !options.includeMusic || !exportedSoundtrack(edit)) delete edit.soundtrack;
  return edit;
}
