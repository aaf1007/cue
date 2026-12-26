import type {MediaInfo, StyleName} from './types.ts';
import type {DesktopStyle} from './desktopStyle.ts';

// Files Cue could not verify when it opened them. Nothing is repaired without an explicit request.
export type DesktopDamage = {message: string};

export type DesktopProject = {
  id: string;
  title: string;
  createdAt: number;
  defaultStyleId?: string | null;
  damage?: DesktopDamage; // privacy masks can't be verified, so the whole project is closed
};

export type DesktopVideo = {
  id: string;
  projectId: string;
  title: string;
  mediaIds: string[];
  createdAt: number;
  brief?: string;
  styleId?: string | null;
  damage?: DesktopDamage; // this video's files are the broken ones. Its project is closed until they are recovered
};

export type DesktopLibrary = {
  projects: DesktopProject[];
  videos: DesktopVideo[];
  unavailable?: {id: string; damage: DesktopDamage}[]; // folders whose membership can't be verified
};

export type DamagedVideo = {
  id: string;
  title: string;
  files: {path: string; problem: 'missing' | 'damaged'}[];
  // restore: put the revision in place of edit.json. set-aside: only damaged saved versions need moving.
  action: 'restore' | 'set-aside' | null;
  revision?: {stamp: number; kind: 'history' | 'named'; clips: number; texts: number; seconds: number};
  masksUncertain: boolean; // masks saved only in a missing or damaged file may be lost
  token: string;
};

export type DesktopRecovery = {
  projectId: string;
  damage?: DesktopDamage;
  videos: DamagedVideo[];
};

export type RecoveryRequest = {
  videoId: string;
  token: string;
  acceptUnverifiedMasks?: true;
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
