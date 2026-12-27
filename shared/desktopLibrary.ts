import type {EditDoc, MediaInfo, StyleName} from './types.ts';
import type {DesktopStyle} from './desktopStyle.ts';
import type {VideoFormat} from './videoFormat.ts';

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
  draftReceipt?: string; // restore this reviewed draft instead of a saved version
  acceptUnverifiedMasks?: true;
};

// Unsaved work the editor kept on this Mac, for a video with no complete saved cut left. The server can't
// prove who wrote it, only that it is a complete cut of this video's own recordings. Reviewing writes nothing.
export type DraftReviewRequest = {
  videoId: string;
  token: string;
  draft: {project: string; edit: EditDoc}; // project: the video it was kept for
};

export type DraftOffer = {
  videoId: string;
  token: string;
  receipt: string; // stands for exactly the draft that was reviewed. It works once
  clips: number;
  texts: number;
  seconds: number;
  masks: number;
};

export type DesktopMedia = MediaInfo & {
  id: string;
  projectId: string;
  sourceRevision?: string; // The verified original, independent of the current playback proxy.
  importedAt?: number;
  missing?: boolean;
  unverified?: boolean; // A retained cut names this file but the imported project had no original to verify.
  protected?: boolean;
};

export type NewVideoInput = Pick<DesktopVideo, 'projectId' | 'title' | 'mediaIds' | 'brief' | 'styleId'> & {
  style?: StyleName;
  format?: VideoFormat;
  preset?: DesktopStyle;
};
