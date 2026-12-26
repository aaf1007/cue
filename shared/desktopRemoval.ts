// What keeps a recording in its project. Nothing is removed while any of these applies.
export type RemovalBlocker = 'in-use' | 'exporting' | 'protected' | 'unverified' | 'unavailable';

export const REMOVAL_BLOCKERS: Record<RemovalBlocker, string> = {
  'in-use': 'A saved cut still uses this recording.',
  exporting: 'An export is running in this project. Wait for it to finish or cancel it.',
  protected: 'This recording has a privacy mask, so Cue keeps it with the project.',
  unverified: 'Cue can’t read every saved cut, so it can’t tell whether one needs this recording.',
  unavailable: 'Cue can’t verify this recording’s file. Relink the original first.',
};

export type AffectedVideo = {
  id: string;
  title: string;
  selected: boolean; // chosen for this video. On its own this never blocks removal
  current: boolean;
  versions: number; // automatic versions
  named: string[];
  chats: number; // cuts from before or after an agent's change, which Undo can bring back
  exporting: boolean; // any export of this video: a running job doesn't say which recordings it reads
  unverified: string[]; // files, relative to the video's folder
};

export type RecordingUsage = {
  projectId: string;
  mediaId: string;
  filename: string;
  size: number;
  blockers: RemovalBlocker[]; // empty when the recording can be removed
  videos: AffectedVideo[];
  detachVideoIds: string[]; // the videos to confirm. Removal takes the recording out of their selection
  token: string;
};

export type RemovalRequest = {token: string; detachVideoIds: string[]};

// Kept in the project's recovery folder, where it takes up as much space as before.
export type RemovedRecording = {
  mediaId: string;
  filename: string;
  size: number;
  removedAt: number;
  available: boolean; // its file is still in the recovery folder
};
