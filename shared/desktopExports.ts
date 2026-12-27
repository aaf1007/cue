import {exportedSoundtrack} from './soundtrack.ts';
import type {EditDoc, RenderStatus} from './types.ts';
import {isExportFormat, type ExportFormat} from './exports.ts';

export type DesktopExportOptions = {
  format?: ExportFormat; // MP4 stays implicit in requests and saved receipts.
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

function checkFormat(format: ExportFormat): void {
  if (!isExportFormat(format)) throw new DesktopExportError('Choose MP4 or MOV for the export.');
}

export function desktopExportFilename(input: string, format: ExportFormat = 'mp4'): string {
  checkFormat(format);
  const stem = typeof input === 'string' ? input.trim().replace(/\.(?:mp4|mov)$/i, '').trim() : '';
  if (!stem || /[\\/:\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(input) || /^\.|\.$|\.(tmp|temp|part|partial)$/i.test(stem)) {
    throw new DesktopExportError('Choose a visible filename without folders, colons or temporary file extensions.');
  }
  const name = stem + '.' + format;
  if (new TextEncoder().encode(name).length > 200) throw new DesktopExportError('Choose a shorter filename.');
  return name;
}

export function desktopExportOptions(input: unknown = {}): DesktopExportOptions {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !['filename', 'format', 'quality', 'includeAudio', 'includeMusic'].includes(key))) {
    throw new DesktopExportError('Check the export options.');
  }
  const {filename, format = 'mp4', quality = 'standard', includeAudio = true, includeMusic = true} = input as Partial<DesktopExportOptions>;
  checkFormat(format);
  if ((quality !== 'standard' && quality !== 'high') || typeof includeAudio !== 'boolean' || typeof includeMusic !== 'boolean') {
    throw new DesktopExportError('Check the export quality and audio settings.');
  }
  return {quality, includeAudio, includeMusic, ...(format === 'mov' ? {format} : {}),
    ...(filename === undefined ? {} : {filename: desktopExportFilename(filename, format)})};
}

export function exportEdit(saved: EditDoc, options: DesktopExportOptions): EditDoc {
  const edit = structuredClone(saved);
  if (!options.includeAudio) {
    for (const clip of edit.clips) clip.muted = true;
    delete edit.sounds;
  }
  // Export settings can leave out a track, never opt a preview-only track into a movie.
  if (!options.includeAudio || !options.includeMusic || !exportedSoundtrack(edit)) delete edit.soundtrack;
  return edit;
}
