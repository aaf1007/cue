import {desktopExportFilename, DesktopExportError, type DesktopExportOptions} from '../../shared/desktopExports.ts';

export type DesktopExportDefaults = {
  title: string;
  projectTitle: string;
  quality: 'standard' | 'high';
  music: boolean;
};
type Mix = {silent: boolean; label: string};
export type ExportAudio = Mix & {musicAllowed?: boolean; withoutMusic?: Mix};
export type ExportDraft = DesktopExportOptions & {filename: string};

export function suggestedFilename(title: string): string {
  const stem = title.trim().replace(/\.mp4$/i, '').replace(/[\\/:\p{Cc}\p{Cs}\p{Bidi_Control}]/gu, '-').replace(/^[. ]+/, '');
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
    return desktopExportFilename(name.replace(/[. ]+$/, ''));
  } catch (error) {
    if (!(error instanceof DesktopExportError)) throw error;
    return 'Video.mp4';
  }
}

export function exportDraft(defaults: DesktopExportDefaults, retry?: DesktopExportOptions): ExportDraft {
  return {
    filename: retry?.filename ?? suggestedFilename(defaults.title),
    quality: retry?.quality ?? defaults.quality,
    includeAudio: retry?.includeAudio ?? true,
    includeMusic: retry?.includeMusic ?? defaults.music,
  };
}

export function exportMix(audio: ExportAudio, draft: ExportDraft): {musicDisabled: boolean; includeMusic: boolean; label: string} {
  // A retry may refer to another soundtrack. Only the current cut can authorize music.
  const musicDisabled = !audio.musicAllowed || !draft.includeAudio;
  const includeMusic = !musicDisabled && draft.includeMusic;
  const mix = audio.musicAllowed && !includeMusic ? audio.withoutMusic : audio;
  return {musicDisabled, includeMusic, label: draft.includeAudio && mix ? mix.label : 'This MP4 will be silent.'};
}
