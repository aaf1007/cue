import type {DesktopMedia} from '../../shared/desktopLibrary.ts';
import {mediaUrl} from '../api.ts';

export function libraryUrl(media: DesktopMedia, asset?: string): string {
  const url = mediaUrl(media.projectId, asset ?? media, media.revision);
  return url + (url.includes('?') ? '&' : '?') + 'view=library';
}
