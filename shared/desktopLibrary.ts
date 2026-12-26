import type {MediaInfo, StyleName} from './types.ts';
import type {DesktopStyle} from './desktopStyle.ts';

export type DesktopProject = {
  id: string;
  title: string;
  createdAt: number;
  defaultStyleId?: string | null;
};

export type DesktopVideo = {
  id: string;
  projectId: string;
  title: string;
  mediaIds: string[];
  createdAt: number;
  brief?: string;
  styleId?: string | null;
};

export type DesktopLibrary = {
  projects: DesktopProject[];
  videos: DesktopVideo[];
};

export type DesktopMedia = MediaInfo & {
  id: string;
  projectId: string;
  importedAt?: number;
  missing?: boolean;
  protected?: boolean;
};

export type NewVideoInput = Pick<DesktopVideo, 'projectId' | 'title' | 'mediaIds' | 'brief' | 'styleId'> & {
  style?: StyleName;
  format?: 'portrait';
  preset?: DesktopStyle;
};
