import {desktopExportFilename, DesktopExportError, type DesktopExportOptions} from '../../shared/desktopExports.ts';
import type {ExportFormat} from '../../shared/exports.ts';

export type DesktopExportDefaults = {
  title: string;
  projectTitle: string;
  format?: ExportFormat;
  quality: 'standard' | 'high';
  music: boolean;
};
type Mix = {silent: boolean; label: string};
export type ExportAudio = Mix & {musicAllowed?: boolean; withoutMusic?: Mix};
export type ExportDraft = DesktopExportOptions & {filename: string};

export function suggestedFilename(title: string, format: ExportFormat = 'mp4'): string {
  const stem = title.trim().replace(/\.(?:mp4|mov)$/i, '').replace(/[\\/:\p{Cc}\p{Cs}\p{Bidi_Control}]/gu, '-').replace(/^[. ]+/, '');
  // Leave room for the extension without splitting a multi-byte character.
  const encoder = new TextEncoder();
  let remaining = 196;
  let name = '';
  for (const character of stem) {
    remaining -= encoder.encode(character).length;
    if (remaining < 0) break;
    name += character;
  }
  try {
    return desktopExportFilename(name.replace(/[. ]+$/, ''), format);
  } catch (error) {
    if (!(error instanceof DesktopExportError)) throw error;
    return 'Video.' + format;
  }
}

export function exportDraft(defaults: DesktopExportDefaults, retry?: DesktopExportOptions): ExportDraft {
  // Receipts saved before MOV was available always describe MP4s.
  const format = (retry ?? defaults).format ?? 'mp4';
  return {
    ...(format === 'mov' && {format}),
    filename: retry?.filename ?? suggestedFilename(defaults.title, format),
    quality: retry?.quality ?? defaults.quality,
    includeAudio: retry?.includeAudio ?? true,
    includeMusic: retry?.includeMusic ?? defaults.music,
  };
}

export function changeExportFormat(draft: ExportDraft, format: ExportFormat): ExportDraft {
  const {filename, format: previous, ...settings} = draft;
  if ((previous ?? 'mp4') === format) return draft;
  // Keep unfinished filenames editable while switching containers.
  return {...settings, ...(format === 'mov' && {format}), filename: filename.replace(/\.(?:mp4|mov)$/i, '.' + format)};
}

export function exportMix(audio: ExportAudio, draft: ExportDraft): {musicDisabled: boolean; includeMusic: boolean; label: string} {
  // A retry may refer to another soundtrack. Only the current cut can authorize music.
  const musicDisabled = !audio.musicAllowed || !draft.includeAudio;
  const includeMusic = !musicDisabled && draft.includeMusic;
  const mix = audio.musicAllowed && !includeMusic ? audio.withoutMusic : audio;
  return {musicDisabled, includeMusic, label: draft.includeAudio && mix ? mix.label : 'This video will be silent.'};
}
